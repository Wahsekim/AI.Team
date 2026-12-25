// A batch whose flagged tickets would make a reviewer call reach its authorization does not open: the PM moves tickets
// to a later batch. The estimate is a fixed part plus a part per flagged ticket, from the team's settled reviews when it has any.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { reviewEstimate, reviewHistory, estimateReport, recordedEstimate, RECENT_CALLS } from '../src/router-worker/review-estimate.mjs';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, codePassed, withRow } from './fixtures/router-worker/review.mjs';

// Each ticket changes a path the kit's sensitive-word trigger flags for Security; the code reviewer takes every ticket, so its estimate is the same.
const flagged = (n, from = 1) => Array.from({ length: n }, (_, i) => ticket(`US-${String(from + i).padStart(2, '0')}`, [`src/auth${from + i}.js`]));
const security = record => record.reviewEstimate.reviewers.find(entry => entry.reviewer === 'security');

test('with no settled review, 8 tickets flagged for Security reach 300000 by the default estimate and the batch does not open', async t => {
  const f = live(t), stopped = refusal(await f.before(batchOf(...flagged(8))));
  assert.equal(stopped?.code, 'REVIEW_OVER_AUTHORIZATION');
  assert.match(stopped.reason, /security.*8 flagged ticket\(s\) \(US-01, US-02, US-03, US-04, US-05, US-06, US-07, US-08\).*estimated at 300000 tokens.*authorization per reviewer call of 300000/);
  assert.match(stopped.reason, /kit default.*Move flagged tickets to a later batch: at most 7 of them fit/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false, 'nothing was opened');
});

test('6 flagged tickets, at 240000 or 80% of the authorization, open with a warning; 2 open without one', async t => {
  const f = live(t), warned = await f.before(batchOf(...flagged(6)));
  assert.equal(warned.errors, undefined, JSON.stringify(warned.errors));
  assert.deepEqual(security(warned), { reviewer: 'security', tickets: ['US-01', 'US-02', 'US-03', 'US-04', 'US-05', 'US-06'], estimate: 240000, typical: 240000, fixed: 60000, perTicket: 30000, basis: 'default', observations: 0 });
  assert.equal(warned.reviewEstimate.authorization, 300000);
  assert.equal(warned.reviewEstimate.warnings.length, 2);
  assert.match(warned.reviewEstimate.warnings[0], /security.*6 flagged ticket\(s\).*240000 tokens.*, 80% or more of the authorization per reviewer call of 300000/);
  assert.match(warned.reviewEstimate.warnings[1], /code.*6 flagged ticket\(s\).*240000 tokens/);
  assert.equal(abortBatch(f.common).errors, undefined);
  const quiet = await f.before(batchOf(...flagged(2)));
  assert.equal(quiet.errors, undefined, JSON.stringify(quiet.errors));
  assert.equal(security(quiet).estimate, 120000); assert.deepEqual(quiet.reviewEstimate.warnings, []);
});

test('a single flagged ticket is never refused for its estimate: it cannot be split by moving tickets', async t => {
  const f = live(t);
  const opened = await f.before({ ...batchOf(...flagged(1)), tickets: flagged(1) });
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.equal(security(opened).tickets.length, 1);
});

test('the estimate follows the team\'s settled reviews: a Security call of 150000 tokens on one ticket refuses 6 flagged tickets', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/list/view.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  assert.equal(f.judge('security', transcript).outcome, 'accepted');
  const code = codePassed(f);
  assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  const base = withRow(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 12000, 6000, 5000]), code);
  const meter = { ...base, subagents: [...base.subagents, { agentId: 'a-review', workflowRunId: null, agentType: made.record.wrapper, file: transcript, harnessEq: 150000, finished: true }] };
  const settled = settleBatch({ ...f.common, meter, rules: loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root }), runId: open.runId });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  // One observation: 1 ticket for 150000. The part per ticket stays the default; the fixed part rises to 120000.
  const stopped = refusal(await f.before(batchOf(...flagged(6, 3))));
  assert.equal(stopped?.code, 'REVIEW_OVER_AUTHORIZATION');
  assert.match(stopped.reason, /security.*6 flagged ticket\(s\).*estimated at 300000 tokens.*1 settled reviewer call\(s\) of this team.*at most 5 of them fit/);
  const opened = await f.before(batchOf(...flagged(5, 3)));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.deepEqual(security(opened), { reviewer: 'security', tickets: ['US-03', 'US-04', 'US-05', 'US-06', 'US-07'], estimate: 270000, typical: 270000, fixed: 120000, perTicket: 30000, basis: 'history', observations: 1 });
});

test('tickets granted as folders are counted by the files they declare in expectedPaths, as the review flags the changed files', async t => {
  const f = live(t), folders = Array.from({ length: 8 }, (_, i) => ticket(`US-0${i + 1}`, [`src/mod${i + 1}/**`], { expectedPaths: [`src/mod${i + 1}/auth.js`] }));
  const stopped = refusal(await f.before(batchOf(...folders)));
  assert.equal(stopped?.code, 'REVIEW_OVER_AUTHORIZATION');
  assert.match(stopped.reason, /security: 8 flagged ticket\(s\).*estimated at 300000 tokens/);
});

const review = { reviewers: ['security', 'architect'], triggers: [{ id: 'auth', match: { contains: ['auth'] }, reviewers: ['security'] }] };
const estimateOf = history => reviewEstimate({ review, tickets: [{ id: 'US-01', paths: ['src/auth1.js'], declared: [] }, { id: 'US-02', paths: ['src/auth2.js'], declared: [] }], authorization: 300000, history })
  .reviewers.find(entry => entry.reviewer === 'security');
const calls = (...pairs) => pairs.map(([tickets, tokens]) => ({ reviewer: 'security', tickets, tokens }));
const parts = entry => [entry.fixed, entry.perTicket];

test('the line is fitted on the reviewer\'s last ten calls: one heavy call lifts it until it ages out', () => {
  assert.equal(RECENT_CALLS, 10);
  const heavy = calls([5, 169000], [1, 290000]);
  assert.deepEqual(parts(estimateOf(heavy)), [260000, 30000], 'one call of 290000 on one ticket sets the fixed part');
  assert.deepEqual(parts(estimateOf(calls([1, 200000], [5, 100000]))), [170000, 30000], 'a falling slope keeps the default part per ticket');
  assert.equal(estimateOf(calls([1, 10000], [2, 20000])).perTicket, 30000, 'never below the default part per ticket');
  const later = calls(...Array.from({ length: RECENT_CALLS }, (_, i) => [1 + (i % 3), 70000 + 25000 * (i % 3)]));
  assert.equal(estimateOf([...heavy, ...later.slice(1)]).fixed, 260000, 'the heavy call is still among the last ten');
  const aged = estimateOf([...heavy, ...later]);
  assert.deepEqual([...parts(aged), aged.observations, aged.estimate], [40000, 30000, 10, 100000], 'the heavy call aged out');
});

test('the history is ordered by when each batch settled, not by archive name, so the latest calls are the ones kept', t => {
  const root = mkdtempSync(join(tmpdir(), 'rw-review-history-')), sealed = body => ({ ...body, digest: digest(body) });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [id, settledAt, tokens] of [['rw-a', '2026-01-02T00:00:00.000Z', 200000], ['rw-b', '2026-01-01T00:00:00.000Z', 100000]]) {
    mkdirSync(join(root, 'batches', id), { recursive: true });
    writeFileSync(join(root, 'batches', id, 'settlement.json'), JSON.stringify(sealed({ stage: 'batch-settled', runId: id, settledAt, reviews: [{ reviewer: 'security', attempt: 1, spentTokens: tokens }] })));
    writeFileSync(join(root, 'batches', id, 'reviews.json'), JSON.stringify({ entries: [sealed({ stage: 'review-verdict', reviewer: 'security', attempt: 1, tickets: ['US-01'] })] }));
  }
  assert.deepEqual(reviewHistory(root, ['rw-a', 'rw-b']).map(call => call.tokens), [100000, 200000]);
});

test('the report does not say one ticket fits when one alone is estimated at the authorization or past it', () => {
  const one = [{ id: 'T-01', paths: ['src/auth1.js'], declared: [] }], history = [{ reviewer: 'security', tickets: 1, tokens: 350000 }];
  const [over] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history })).reviewers, [line] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history })).lines;
  assert.equal(over.fit, 0);
  assert.match(line, /one flagged ticket alone is estimated at 350000, at or past the authorization per reviewer call of 300000; a batch that flags one ticket is not refused for it$/);
  const [under] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history: [] })).reviewers;
  assert.equal(under.fit, 7);
});

const ticketsOf = n => Array.from({ length: n }, (_, i) => ({ id: `T-0${i + 1}`, paths: [`src/auth${i + 1}.js`], declared: [] }));
const plannedFor = (n, history) => reviewEstimate({ review, tickets: ticketsOf(n), authorization: 300000, history });
const NEAR = [92000, 95000, 97000, 98000, 100000, 101000, 103000, 106000, 115000];
const ONE_HEAVY = calls([1, 330000], ...NEAR.map(tokens => [1, tokens]));
const figures = ({ reviewers: [entry] }) => [entry.estimate, entry.typical];

test('one heavy call among ten of one ticket lifts the bound and leaves the typical figure near the others', () => {
  assert.deepEqual(figures(plannedFor(1, ONE_HEAVY)), [330000, 100500]);
});

test('the typical figure is the middle of the recent calls with as many tickets; with none of that size, the middle line through them all', () => {
  const spanning = calls([1, 90000], [2, 125000], [3, 150000], [4, 175000], [5, 260000]);
  assert.deepEqual(figures(plannedFor(4, spanning)), [221000, 175000]);
  assert.deepEqual(figures(plannedFor(6, spanning)), [299000, 281000]);
});

test('calls of other sizes do not pull the typical figure of a size the team has made: mostly two tickets, one of one, one heavy of three', () => {
  const mixed = calls(...Array.from({ length: 8 }, () => [2, 130000]), [1, 100000], [3, 290000]);
  assert.deepEqual([1, 2, 3].map(n => figures(plannedFor(n, mixed))[1]), [100000, 130000, 290000]);
});

test('one larger call of two tickets among calls of one ticket steepens the part per ticket and leaves the typical figure on the calls', () => {
  const steep = calls([2, 330000], ...Array.from({ length: 9 }, () => [1, 100000]));
  const [[, one], [, two]] = [figures(plannedFor(1, steep)), figures(plannedFor(2, steep))];
  assert.ok(Math.abs(one - 100000) <= 2 && Math.abs(two - 330000) <= 2, `${one}, ${two}`);
});

test('off the sizes the team has made the typical figure is never below the default part per ticket for each flagged ticket, and it is a whole number for an even count of calls', () => {
  assert.deepEqual(figures(plannedFor(3, calls([1, 10000], [2, 20000], [1, 40000]))), [100000, 90000]);
  assert.deepEqual(figures(plannedFor(1, calls([1, 90000], [1, 100000], [1, 100001], [1, 330000]))), [330000, 100001]);
});

test('with one observed call the typical figure is the bound, and with none both are the kit default', () => {
  assert.deepEqual(figures(plannedFor(2, calls([1, 150000]))), [180000, 180000]);
  assert.deepEqual(figures(plannedFor(2, [])), [120000, 120000]);
});

test('the lifecycle estimate of a reviewer call is the typical figure', () => {
  assert.deepEqual(recordedEstimate({ reviewEstimate: plannedFor(1, ONE_HEAVY) }, 'security'), { estimate: 100500 });
});

test('a batch record of an earlier kit, with no typical figure, gives the lifecycle entry the estimate it has', () => {
  const { typical: _typical, ...entry } = plannedFor(1, ONE_HEAVY).reviewers[0];
  assert.deepEqual(recordedEstimate({ reviewEstimate: { reviewers: [entry] } }, 'security'), { estimate: 330000 });
});

test('the printed line gives the bound and the typical figure, and says which is which', () => {
  assert.deepEqual(estimateReport(plannedFor(1, ONE_HEAVY)).lines, ['security: 1 flagged ticket(s) (T-01) are estimated at 330000 tokens (300000 + 30000 per ticket, from the last 10 settled reviewer call(s) of this team), the bound that is compared with the authorization; a call of this size typically costs about 100500 tokens, the estimate for its lifecycle entry; one flagged ticket alone is estimated at 330000, at or past the authorization per reviewer call of 300000; a batch that flags one ticket is not refused for it']);
});

test('what is refused, warned and said to fit follows the bound, word for word as before; the warning also names the typical figure', () => {
  const said = (n, ids, bound, fixed, last) => `security: ${n} flagged ticket(s) (${ids}) are estimated at ${bound} tokens (${fixed} + 30000 per ticket, from the last ${last} settled reviewer call(s) of this team)`;
  const warning = typical => `, 80% or more of the authorization per reviewer call of 300000; a call of this size typically costs about ${typical} tokens. A call past it is only found at settle; consider moving flagged tickets to a later batch`;
  const alone = plannedFor(1, ONE_HEAVY), two = plannedFor(2, ONE_HEAVY);
  assert.deepEqual([alone.over, alone.warnings], [[], [said(1, 'T-01', 330000, 300000, 10) + warning(100500)]]);
  assert.deepEqual([two.over.map(({ fit, said }) => [fit, said]), two.warnings], [[[1, said(2, 'T-01, T-02', 360000, 300000, 10)]], []]);
  const lifted = calls([1, 150000], [1, 60000], [1, 62000]), fitting = plannedFor(4, lifted), past = plannedFor(6, lifted);
  assert.deepEqual([fitting.over, fitting.warnings], [[], [said(4, 'T-01, T-02, T-03, T-04', 240000, 120000, 3) + warning(152000)]]);
  assert.deepEqual([past.over.map(({ fit, said }) => [fit, said]), past.warnings], [[[5, said(6, 'T-01, T-02, T-03, T-04, T-05, T-06', 300000, 120000, 3)]], []]);
  assert.deepEqual([alone, two, fitting, past].map(plan => estimateReport(plan).reviewers[0].fit), [0, 0, 5, 5]);
});
