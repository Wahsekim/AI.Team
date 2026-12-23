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
import { reviewEstimate, reviewHistory, estimateReport, RECENT_CALLS } from '../src/router-worker/review-estimate.mjs';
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
  assert.deepEqual(security(warned), { reviewer: 'security', tickets: ['US-01', 'US-02', 'US-03', 'US-04', 'US-05', 'US-06'], estimate: 240000, fixed: 60000, perTicket: 30000, basis: 'default', observations: 0 });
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
  assert.deepEqual(security(opened), { reviewer: 'security', tickets: ['US-03', 'US-04', 'US-05', 'US-06', 'US-07'], estimate: 270000, fixed: 120000, perTicket: 30000, basis: 'history', observations: 1 });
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

// One archived batch per row, settled in the order given: `tokens` for a metered call, `external` for one the external reviewer answered.
const historyOf = (t, rows) => {
  const root = mkdtempSync(join(tmpdir(), 'rw-review-window-')), sealed = body => ({ ...body, digest: digest(body) });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ids = rows.map(({ n = 1, tokens = null, external = false, outcome = 'accepted', ...extra }, i) => {
    const id = `rw-${String(i).padStart(2, '0')}`, provider = external ? { provider: 'codex' } : {}, flaggedIds = outcome === 'refused' ? [] : Array.from({ length: n }, (_, k) => ({ id: `T-${k + 1}` }));
    mkdirSync(join(root, 'batches', id), { recursive: true });
    writeFileSync(join(root, 'batches', id, 'settlement.json'), JSON.stringify(sealed({ stage: 'batch-settled', runId: id, settledAt: new Date(Date.UTC(2030, 0, 1 + i)).toISOString(), reviews: [{ reviewer: 'security', attempt: 1, ...provider, spentTokens: tokens, ...extra }] })));
    writeFileSync(join(root, 'batches', id, 'reviews.json'), JSON.stringify({ entries: [sealed({ stage: 'review-verdict', reviewer: 'security', attempt: 1, outcome, ...provider, tickets: flaggedIds })] }));
    return id;
  });
  return reviewHistory(root, ids);
};
const times = (n, row) => Array.from({ length: n }, () => row);
const HEAVY = { tokens: 290000 }, ANSWERED = { external: true };
const saidOf = history => reviewEstimate({ review, tickets: [{ id: 'T-01', paths: ['src/auth1.js'], declared: [] }, { id: 'T-02', paths: ['src/auth2.js'], declared: [] }], authorization: 100000, history }).over[0].said;

test('ten calls the external reviewer answered after one heavy fallback bring the estimate back to the defaults, nine do not', t => {
  const nine = estimateOf(historyOf(t, [HEAVY, ...times(9, ANSWERED)]));
  assert.deepEqual([...parts(nine), nine.basis, nine.observations], [260000, 30000, 'history', 1]);
  const ten = estimateOf(historyOf(t, [HEAVY, ...times(10, ANSWERED)]));
  assert.deepEqual([...parts(ten), ten.basis, ten.observations], [60000, 30000, 'default', 0]);
});

test('the metered calls inside the window are fitted and the externally answered ones only take their places', t => {
  const mixed = estimateOf(historyOf(t, [HEAVY, ...times(4, ANSWERED), { n: 1, tokens: 80000 }, ...times(4, ANSWERED), { n: 2, tokens: 130000 }]));
  assert.deepEqual([...parts(mixed), mixed.basis, mixed.observations], [30000, 50000, 'history', 2]);
});

test('a call that was neither metered nor answered by the external reviewer takes no place in the window', t => {
  for (const row of [{ countedWith: 2 }, {}, { external: true, outcome: 'refused' }, { tokens: 50000, outcome: 'refused' }]) {
    const entry = estimateOf(historyOf(t, [HEAVY, ...times(10, row)]));
    assert.deepEqual([...parts(entry), entry.observations], [260000, 30000, 1], JSON.stringify(row));
  }
});

test('the history of an internal reviewer gives the parts and the sentence of its last ten metered calls', t => {
  const history = historyOf(t, [HEAVY, ...times(5, { n: 1, tokens: 70000 }), ...times(5, { n: 3, tokens: 170000 })]), entry = estimateOf(history);
  assert.deepEqual(entry, { reviewer: 'security', tickets: ['US-01', 'US-02'], estimate: 120000, fixed: 20000, perTicket: 50000, basis: 'history', observations: 10 });
  assert.match(saidOf(history), /, from the last 10 settled reviewer call\(s\) of this team\)$/);
});

test('the sentence of the estimate says how many calls the window held and how many were metered when they differ', t => {
  assert.match(saidOf(historyOf(t, [HEAVY, ...times(3, ANSWERED)])), /, from the 1 metered of the last 4 settled reviewer call\(s\) of this team\)$/);
  assert.match(saidOf(historyOf(t, times(12, ANSWERED))), /, the kit default: none of the last 10 settled reviewer call\(s\) of this team was metered\)$/);
  assert.match(saidOf([]), /, the kit default: no settled reviewer call of this team\)$/);
});

test('the report does not say one ticket fits when one alone is estimated at the authorization or past it', () => {
  const one = [{ id: 'T-01', paths: ['src/auth1.js'], declared: [] }], history = [{ reviewer: 'security', tickets: 1, tokens: 350000 }];
  const [over] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history })).reviewers, [line] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history })).lines;
  assert.equal(over.fit, 0);
  assert.match(line, /one flagged ticket alone is estimated at 350000, at or past the authorization per reviewer call of 300000; a batch that flags one ticket is not refused for it$/);
  const [under] = estimateReport(reviewEstimate({ review, tickets: one, authorization: 300000, history: [] })).reviewers;
  assert.equal(under.fit, 7);
});

