// ADR 0012 decisions 12 and 23: a batch whose reviews went to the external reviewer is settled, archived and named by provider.
// External usage is recorded per call in its own unit, never added to the kit's tokens; the per-review folder loses its snapshot,
// home and temporary files once the batch is archived, and keeps the streams the records name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, realpathSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync, renameSync, symlinkSync, lstatSync, statSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { EXTERNAL_FILE, BATCH_FILE, AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { deliveryOf } from '../src/router-worker/measures.mjs';
import { reviewEstimate } from '../src/router-worker/review-estimate.mjs';
import { reviewRoutes } from '../src/router-worker/receipts.mjs';
import { reviewEntryReport } from '../src/router-worker/review-entries.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { reviewPaths, disposeRun, claimBrief } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, batchOf, live, runBatch, edits, transcriptOf, refusal, withRow, withoutCode } from './fixtures/router-worker/review.mjs';
import { contest } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until, THREAD, OTHER } from './support/codex-harness.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const SECOND_ANSWER = fileURLToPath(new URL('./support/second-answer.mjs', import.meta.url));
const ENGINE = [12000, 6000, 12000, 6000, 5000];
const CODE_TOKENS = 1000, PATH = 'src/list/a.js', OTHER_PATH = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
const answered = (variant = 'pass', events = turn()) => ({ session: true, events, answer: { module: ANSWER, variant } });
const rulesOf = f => loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root });
const withReviewer = (meter, transcript, wrapper, tokens, agentId = 'a-review') => ({ ...meter, subagents: [...meter.subagents, { agentId, workflowRunId: null, agentType: wrapper, file: transcript, harnessEq: tokens, finished: true }] });
const ok = result => { assert.equal(result.errors, undefined, JSON.stringify(result.errors)); return result; };

// What a batch with no external review leaves, with what differs between two runs of the same fixture named instead: folders,
// the run id, times, dates, commits and the digests over them.
function leftBy(f, runId) {
  const archive = join(f.root, 'batches', runId), settlement = JSON.parse(f.read(`batches/${runId}/settlement.json`));
  const text = JSON.stringify({ settlement, ledger: f.ledger().split('\n').filter(line => line.includes(' SETTLED ')), files: readdirSync(archive).sort(),
    estimate: JSON.parse(f.read(`batches/${runId}/batch.json`)).reviewEstimate });
  return [[realpathSync(f.base), '<base>'], [f.base, '<base>'], [runId, '<run>']].reduce((out, [from, to]) => out.replaceAll(from, to), text)
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>').replace(/\d{4}-\d{2}-\d{2}/g, '<date>').replace(/sha256:[0-9a-f]{64}/g, '<digest>').replace(/\b[0-9a-f]{40}\b/g, '<sha>')
    // BEFORE holds no searches of the worker calls and no typical figure of a reviewer call, and still holds the count of lifecycle entries that upkeep no longer records; everything else must still match it.
    .replace(/,"searches":\d+/g, '').replace(/,"typical":\d+/g, '').replace('"lastCoaching":"none","triggers"', '"lastCoaching":"none","entriesSince":0,"triggers"');
}
// The normalized records of the fixture of router-worker-review-cost.test.mjs, as the kit made them before this change and before
// its list named the code reviewer (captured twice).
const BEFORE = 'sha256:62e988d273e62ecd3e6f623a530a89cc19eae1ae8e0c7644de10960a3faf1d2b';

test('For a batch with no external review, the settlement record, the ledger line and the archive\'s file list are what they were', async t => {
  const f = withoutCode(live(t)), paths = ['src/authz.js', 'src/list/view.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  assert.equal(f.judge('security', transcript).outcome, 'accepted');
  ok(f.resolve()); ok(f.commit());
  const meter = withReviewer(meterOf({ ...f, open, guardianBrief }, ENGINE), transcript, made.record.wrapper, 120000);
  ok(settleBatch({ ...f.common, meter, rules: rulesOf(f), runId: open.runId }));
  assert.ok(!existsSync(join(f.root, 'reviews/external')));
  assert.equal(digest(leftBy(f, open.runId)), BEFORE);
});

// The open batch resealed with `setting` frozen, as a released kit freezes it, and the record of after naming it.
function frozenOn(f, setting) {
  const reseal = (file, change) => { const { digest: _old, ...body } = change(JSON.parse(f.read(file))); writeFileSync(join(f.root, file), JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n'); };
  reseal(BATCH_FILE, batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  const batchDigest = JSON.parse(f.read(BATCH_FILE)).digest;
  reseal(AFTER_FILE, after => ({ ...after, batchDigest }));
}
// A batch in review whose tickets the fake codex reviews when routed; `roles` are the frozen setting's.
async function externalBatch(t, { calls = [answered()], roles = ['security', 'architect'] } = {}) {
  const f = live(t);
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const { open, guardianBrief } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [OTHER_PATH])], { [PATH]: '// a\n', [OTHER_PATH]: '// b\n' });
  const s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles, timeoutSeconds: 60, released: true, profiled: true }, testOnly = { setting, base, platform: 'darwin', identify: candidate => candidate.equals(bytes) };
  frozenOn(f, setting);
  // Disposal takes the setup base from its caller: the batch commands of these tests name the test's base.
  const g = { ...f, common: { ...f.common, testOnlyBase: base }, commit: notVerified => f.commit(notVerified, { testOnlyBase: base }), before: batch => f.before(batch, { testOnlyBase: base }) };
  const route = (reviewer, over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly }), read = [];
  // The code reviewer passes every ticket, internally unless the setting routes it, and the batch is resolved and committed.
  const readCode = async () => {
    const made = ok(await route('code'));
    if (made.verdict) return;
    const file = transcriptOf(f, made); assert.equal(f.judge('code', file).outcome, 'accepted');
    read.push({ agentId: 'a-code-review', workflowRunId: null, agentType: made.record.wrapper, file, harnessEq: CODE_TOKENS, finished: true });
  };
  return { f: g, s, base, route, readCode, commit: async () => { if (!read.length) await readCode(); ok(g.resolve()); return ok(g.commit()); }, home, open, setting,
    object: objection => objectExternal({ ...f.common, reviewer: 'security', objection, testOnly }),
    judge: () => judgeExternalSecond({ ...f.common, reviewer: 'security', accept: [] }),
    engine: () => withRow(meterOf({ ...f, open, guardianBrief }, ENGINE), ...read),
    settle: meter => settleBatch({ ...f.common, meter, rules: rulesOf(f), runId: open.runId }),
    paths: reviewer => reviewPaths({ instance: f.root, runId: open.runId, reviewer, attempt: 1, base }),
    archived: name => JSON.parse(f.read(`batches/${open.runId}/${name}`)) };
}
// The batch's Security review answered by the fake codex, resolved and committed.
async function committedExternal(t, options) {
  const r = await externalBatch(t, options), done = await r.route('security');
  assert.equal(done.verdict?.provider, 'codex', JSON.stringify(done.errors ?? done.fallback));
  await r.commit();
  return { ...r, verdict: done.verdict };
}
const usageOf = (input, output) => ({ input_tokens: input, cached_input_tokens: 300, output_tokens: output });

test('A batch whose review was answered externally settles clear, with no REVIEW_NOT_METERED, a codex row and each call\'s usage in codex-tokens', async t => {
  const r = await committedExternal(t, { calls: [answered(), answered('pass', turn(OTHER))], roles: ['security', 'architect', 'code'] }), settled = ok(r.settle(r.engine()));
  assert.equal(settled.status, 'clear', JSON.stringify(settled.findings));
  assert.deepEqual(settled.findings, []);
  assert.deepEqual(settled.reviews, ['security', 'code'].map(reviewer => ({ reviewer, attempt: 1, transcript: r.paths(reviewer).first.stream, provider: 'codex', spentTokens: null, overrun: null })));
  assert.deepEqual(settled.external, { failure: null, calls: ['security', 'code'].map(reviewer => ({ reviewer, attempt: 1, call: 'first', outcome: 'answered',
    usage: { unit: 'codex-tokens', input: 1200, cachedInput: 300, cacheWriteInput: 'unavailable', output: 450, reasoningOutput: 'unavailable' } })) });
  assert.match(r.f.ledger(), /SETTLED \(clear\): .*; no kit reviewer call; external reviewer 2 call\(s\): 2400 in, 900 out codex-tokens; run gate/);
});

test('A usage the stream did not report is recorded as unavailable, never as zero, in the settlement and the ledger line', async t => {
  const r = await committedExternal(t, { calls: [answered('pass', turn(THREAD, { input_tokens: 1200 }))] }), settled = ok(r.settle(r.engine()));
  const [call] = settled.external.calls;
  assert.equal(call.usage.output, 'unavailable'); assert.equal(call.usage.input, 1200);
  assert.ok(Object.values(call.usage).every(value => value !== 0), 'no count is zero');
  assert.match(r.f.ledger(), /external reviewer 1 call\(s\): 1200 in, unavailable out codex-tokens;/);
});

test('External usage is not added to reviewCost and is not set against the authorization per reviewer call', async t => {
  const r = await externalBatch(t, { calls: [answered('pass', turn(THREAD, usageOf(900000, 400000)))], roles: ['security'] });
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  const made = await r.route('architect', { tickets: ['US-01'] }), transcript = transcriptOf(r.f, made);
  assert.equal(r.f.judge('architect', transcript).outcome, 'accepted');
  await r.commit();
  const settled = ok(r.settle(withReviewer(r.engine(), transcript, made.record.wrapper, 1000)));
  assert.equal(settled.reviewCost, 1000 + CODE_TOKENS, 'only the kit\'s reviewer calls');
  assert.deepEqual(settled.limits, []); assert.equal(settled.status, 'clear');
  assert.deepEqual(settled.reviews.map(row => [row.reviewer, row.provider, row.spentTokens, row.overrun]), [['security', 'codex', null, null], ['architect', undefined, 1000, false], ['code', undefined, CODE_TOKENS, false]]);
  assert.equal(settled.external.calls[0].usage.input, 900000);
  assert.match(r.f.ledger(), /review 2000 token\(s\) on 2 reviewer call\(s\) of 300000 authorized each; external reviewer 1 call\(s\): 900000 in, 400000 out codex-tokens;/);
});

test('A review that fell back names its reason in its settlement row; a role not listed names none', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], exit: 1 }], roles: ['security'] });
  const security = await r.route('security'), architect = await r.route('architect', { tickets: ['US-01'] });
  assert.match(security.fallback, /goes to the internal reviewer/);
  const files = [[security, 'security'], [architect, 'architect']].map(([made, reviewer]) => { const file = transcriptOf(r.f, made); assert.equal(r.f.judge(reviewer, file).outcome, 'accepted'); return file; });
  await r.commit();
  const meter = withReviewer(withReviewer(r.engine(), files[0], security.record.wrapper, 1000, 'a-sec'), files[1], architect.record.wrapper, 1000, 'a-arch');
  const settled = ok(r.settle(meter)), claims = r.archived('external.json').claims;
  const reason = claims['security-1'].at(-1).reason;
  assert.deepEqual(settled.reviews.find(row => row.reviewer === 'security').fallback, { code: reason.code, row: reason.row });
  assert.equal(claims['architect-1'].at(-1).reason.code, 'role');
  assert.equal(Object.hasOwn(settled.reviews.find(row => row.reviewer === 'architect'), 'fallback'), false);
  assert.equal(settled.external.calls[0].outcome, 'internal'); assert.equal(settled.external.failure.reviewer, 'security');
});

// `settle` as the PM runs it, on an archived batch.
function printedBy(r, meter, ...last) {
  const file = join(r.f.base, 'meter.json'); writeFileSync(file, JSON.stringify(meter));
  const run = spawnSync(process.execPath, [join(r.f.kit, 'scripts/rw-batch.mjs'), 'settle', file, '--instance', r.f.root, '--run', r.open.runId, ...last], { encoding: 'utf8' });
  assert.equal(run.stderr, ''); return JSON.parse(run.stdout);
}

test('settle prints the route each review took, with the recorded cause of a fallback', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], exit: 1 }], roles: ['security', 'code'] });
  const security = await r.route('security'), architect = await r.route('architect', { tickets: ['US-01'] });
  const files = [[security, 'security'], [architect, 'architect']].map(([made, reviewer]) => { const file = transcriptOf(r.f, made); assert.equal(r.f.judge(reviewer, file).outcome, 'accepted'); return file; });
  await r.commit();
  const printed = printedBy(r, withReviewer(withReviewer(r.engine(), files[0], security.record.wrapper, 1000, 'a-sec'), files[1], architect.record.wrapper, 1000, 'a-arch'), '--receipt');
  const row = r.archived('external.json').claims['security-1'].at(-1).reason.row;
  assert.deepEqual(printed.reviewRoutes, [`security attempt 1: internal reviewer, in place of the external reviewer (${row})`, 'architect attempt 1: internal reviewer', `code attempt 1: internal reviewer, in place of the external reviewer (${row}, in an earlier review of the batch)`]);
  assert.equal(Object.hasOwn(r.archived('settlement.json'), 'reviewRoutes'), false, 'printed beside the sealed record, whose review rows hold the route');
});

test('settle prints the external route of a review the external reviewer answered, and says when the cause of an internal one cannot be read', async t => {
  const r = await committedExternal(t), printed = printedBy(r, r.engine());
  assert.deepEqual(printed.reviewRoutes, ['security attempt 1: external reviewer', 'code attempt 1: internal reviewer']);
  const broken = await committedExternal(t); writeFileSync(archivedAt(broken), 'not json');
  assert.deepEqual(printedBy(broken, broken.engine()).reviewRoutes, ['security attempt 1: external reviewer', 'code attempt 1: internal reviewer (whether it replaced the external reviewer is not known: the external records were not read)']);
  const incomplete = await committedExternal(t); rewrite(incomplete, state => ({ ...state, calls: {} }));
  assert.deepEqual(printedBy(incomplete, incomplete.engine()).reviewRoutes, ['security attempt 1: external reviewer', 'code attempt 1: internal reviewer (whether it replaced the external reviewer is not known: the external records were read and hold no answered call for a verdict of the external reviewer)']);
});

test('settle prints no route for a batch with no review', () => {
  assert.deepEqual(reviewRoutes({ reviews: [] }), {});
  assert.deepEqual(reviewRoutes({ stage: 'batch-not-metered' }), {});
});

test('A fallback claim whose reason is not an object with a string code gives the row no fallback fields', async t => {
  for (const reason of ['timeout', null, { code: 7, row: 'a row' }, { row: 'a row' }]) {
    const r = await externalBatch(t, { calls: [{ session: true, events: [], exit: 1 }], roles: ['security'] });
    const made = await r.route('security'), file = transcriptOf(r.f, made);
    assert.match(made.fallback, /goes to the internal reviewer/);
    assert.equal(r.f.judge('security', file).outcome, 'accepted');
    await r.commit();
    rewrite(r, state => ({ ...state, claims: { ...state.claims, 'security-1': state.claims['security-1'].map((claim, i, all) => (i === all.length - 1 ? { ...claim, reason } : claim)) } }));
    const settled = ok(r.settle(withReviewer(r.engine(), file, made.record.wrapper, 1000))), row = settled.reviews.find(entry => entry.reviewer === 'security');
    assert.equal(Object.hasOwn(row, 'fallback'), false, JSON.stringify(reason));
  }
});

test('deliveryOf counts a batch with an external review as metered', () => {
  const settlement = { stage: 'batch-settled', calls: [{ tokens: 12000 }], findings: [],
    reviews: [{ reviewer: 'security', attempt: 1, transcript: '/synthetic/first.jsonl', provider: 'codex', spentTokens: null, overrun: null }] };
  const delivery = deliveryOf({ settlement, commit: { commits: [{ ticket: 'US-01' }] } });
  assert.deepEqual([delivery?.committed, delivery?.callTokens, delivery?.reviewTokens], [1, 12000, 0]);
  const { provider, ...unmetered } = settlement.reviews[0];
  assert.equal(deliveryOf({ settlement: { ...settlement, reviews: [unmetered] }, commit: { commits: [{ ticket: 'US-01' }] } }), null, 'an internal call the meter missed is still unmetered');
});

test('The estimate names the external reviewer only for a role the frozen setting routes', () => {
  const review = { reviewers: ['security', 'architect'], triggers: [{ id: 'auth', match: { contains: ['auth'] }, reviewers: ['security', 'architect'] }] };
  const tickets = [{ id: 'US-01', paths: ['src/auth1.js'], declared: [] }, { id: 'US-02', paths: ['src/auth2.js'], declared: [] }];
  const routed = reviewEstimate({ review, tickets, authorization: 140000, history: [], routed: ['security'] });
  assert.match(routed.warnings.find(line => line.startsWith('security')), /^security \(external reviewer codex; internal on fallback\): 2 flagged ticket/);
  assert.match(routed.warnings.find(line => line.startsWith('architect')), /^architect: 2 flagged ticket/);
  assert.deepEqual(reviewEstimate({ review, tickets, authorization: 140000, history: [] }), { ...routed, reviewers: routed.reviewers.map(({ provider: _codex, ...row }) => row), warnings: routed.warnings.map(line => line.replace(' (external reviewer codex; internal on fallback)', '')) });
});

test('The lifecycle warning names a missing external call as codex and gives the command that writes its entry', t => {
  const root = mkdtempSync(join(tmpdir(), 'rw-entries-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const sealed = body => ({ ...body, digest: digest(body) });
  const verdict = (reviewer, extra = {}) => sealed({ schemaVersion: 1, stage: 'review-verdict', runId: 'rw-a', reviewer, attempt: 1, briefAttempt: 1, outcome: 'accepted', judgedAt: '2026-12-16T10:00:00.000Z', ...extra });
  put('agents/lifecycle.md', '# Lifecycle\n\nReview entries required from: 2026-12-10\n\nNext NNN to assign: 001\n');
  put('batches/rw-a/reviews.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries: [verdict('security', { provider: 'codex' }), verdict('architect')] }));
  const [line] = reviewEntryReport(root);
  assert.match(line, /^WARN 2 of 2 reviewer call\(s\) .*: rw-a security attempt 1 \(codex\) \(2026-12-16\), rw-a architect attempt 1 \(2026-12-16\); /);
  assert.match(line, /for each call answered by the external reviewer \(codex\) the kit writes the entry: node kit\/scripts\/lifecycle-entry\.mjs external --instance \. --review /);
  put('batches/rw-a/reviews.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries: [verdict('architect')] }));
  assert.doesNotMatch(reviewEntryReport(root)[0], /codex|external/, 'an internal call alone is named as before');
});

test('Commit archives the external state as external.json and removes snapshot, user home and tmp, and keeps the streams', async t => {
  const r = await externalBatch(t), done = await r.route('security'), paths = r.paths('security');
  assert.equal(done.verdict?.provider, 'codex');
  await r.readCode();
  const state = r.f.read(EXTERNAL_FILE);
  assert.ok([paths.snapshot, paths.userHome, paths.tmp, paths.first.schema].every(existsSync), 'the review folder is whole while the batch is open');
  assert.ok(!paths.snapshot.startsWith(r.f.root) && paths.snapshot.startsWith(join(realpathSync(r.base), '.ai-team')), 'the snapshot lies in the kit\'s folder of the setup base');
  assert.equal(JSON.parse(state).claims['security-1'][0].setupBase, realpathSync(r.base), 'the external claim records the setup base its place lies under');
  await r.commit();
  assert.equal(r.f.read(`batches/${r.open.runId}/external.json`), state);
  assert.ok(!existsSync(join(r.f.root, EXTERNAL_FILE)), 'the root keeps no external state');
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp, paths.first.schema, paths.place].filter(existsSync), [], 'the place itself goes once empty');
  assert.ok([paths.first.stream, paths.first.last, paths.first.stderr].every(existsSync), 'the streams stay');
  const stream = readFileSync(paths.first.stream), verdict = r.archived('reviews.json').entries.find(entry => entry.provider === 'codex');
  assert.deepEqual(verdict.transcript, { file: paths.first.stream, bytes: stream.length, digest: bytesDigest(stream) });
});

// A kit process of its own routing the Security review, to be killed while its call runs.
function routing(t, r) {
  const runner = `import fs from 'node:fs'; import { routeBrief } from ${JSON.stringify(ROUTE)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex);
    await routeBrief({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: 'security' } })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return { child, ended: new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))) };
}

const archivedAt = r => join(r.f.root, 'batches', r.open.runId, 'external.json');
const rewrite = (r, change) => writeFileSync(archivedAt(r), JSON.stringify(change(r.archived('external.json')), null, 2) + '\n');
const UNAVAILABLE_USAGE = { unit: 'codex-tokens', input: 'unavailable', cachedInput: 'unavailable', cacheWriteInput: 'unavailable', output: 'unavailable', reasoningOutput: 'unavailable' };

test('Abort archives a call a dead kit left unsettled as it is, and the settlement lists it as stopped with unavailable usage', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], sleepMs: 20000 }] }), kit = routing(t, r), paths = r.paths('security');
  await until(assert, () => r.s.callsOf().length === 1 && existsSync(paths.first.stream), 'the call starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  const left = JSON.parse(r.f.read(EXTERNAL_FILE));
  assert.equal(left.calls['security-1-first'].result, undefined, 'the call was not settled when the kit died');
  ok(abortBatch(r.f.common));
  assert.deepEqual(r.archived('external.json'), left, 'archived as it was');
  assert.ok(!existsSync(join(r.f.root, EXTERNAL_FILE)));
  assert.ok(existsSync(paths.first.stream), 'its partial stream is kept like the others');
  assert.ok(!existsSync(join(r.f.root, 'reviews.json')) && !existsSync(join(r.f.root, 'batches', r.open.runId, 'reviews.json')), 'no verdict was ever recorded');
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp, paths.place].filter(existsSync), [], 'the abort disposes of the whole place');
  assert.equal(r.s.callsOf().length, 1);
  const given = ok(r.settle(r.engine()));
  assert.deepEqual([given.reviews, given.external.calls], [[], [{ reviewer: 'security', attempt: 1, call: 'first', outcome: 'stopped', usage: UNAVAILABLE_USAGE }]]);
  const c = await committedExternal(t);
  rewrite(c, state => ({ ...state, calls: { ...state.calls, 'architect-1-first': left.calls['security-1-first'] } }));
  const settled = ok(c.settle(c.engine()));
  assert.deepEqual(settled.external.calls.find(call => call.reviewer === 'architect'), { reviewer: 'architect', attempt: 1, call: 'first', outcome: 'stopped', usage: UNAVAILABLE_USAGE });
  assert.match(c.f.ledger(), /external reviewer 2 call\(s\): unavailable in, unavailable out codex-tokens;/);
});

test('Before finishes a disposal that died after the archive', async t => {
  const r = await committedExternal(t), paths = r.paths('security');
  // What a disposal that died before its first deletion leaves.
  for (const dir of [paths.snapshot, paths.userHome, paths.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'left.txt'), 'left\n'); }
  writeFileSync(paths.first.schema, '{}\n');
  ok(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }));
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  ok(await r.f.before({ ...batchOf(ticket('US-03', [PATH])), verificationCommands: r.f.commands }));
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp, paths.first.schema].filter(existsSync), []);
  assert.ok(existsSync(paths.first.stream), 'the stream stays');
  ok(abortBatch(r.f.common));
});

const listed = dir => readdirSync(dir, { recursive: true }).sort().map(name => [name, lstatSync(join(dir, name)).mode]);

test('Disposal deletes nothing in the kit-owned Codex home: a rollout a first call named without making it keeps its bytes', async t => {
  const r = await externalBatch(t, { calls: [{ ...answered(), session: false }] });
  const rollout = join(r.home, 'sessions', '2026', '01', '01', `rollout-2026-01-01T00-00-00-${THREAD}.jsonl`), bytes = Buffer.from(`{"type":"session_meta","payload":{"id":"${THREAD}"}}\n`);
  mkdirSync(dirname(rollout), { recursive: true }); writeFileSync(rollout, bytes);
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  assert.equal(JSON.parse(r.f.read(EXTERNAL_FILE)).calls['security-1-first'].seal?.rollout, rollout, 'the first call sealed a rollout it did not make');
  await r.commit();
  const home = listed(r.home);
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.deepEqual(listed(r.home), home, 'the home is as it was');
  ok(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }));
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  ok(await r.f.before({ ...batchOf(ticket('US-03', [PATH])), verificationCommands: r.f.commands }));
  assert.deepEqual(readFileSync(rollout), bytes, 'the rollout keeps its bytes');
  ok(abortBatch(r.f.common));
});

test('Disposal goes through no link: a linked place or reviews folder keeps its target whole, and a linked snapshot is only unlinked', async t => {
  const r = await committedExternal(t), paths = r.paths('security'), reviews = join(setupPaths(r.f.root, r.base).dir, 'reviews');
  const fill = dir => { for (const sub of ['tmp', 'snapshot']) { mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 }); writeFileSync(join(dir, sub, 'kept.txt'), 'kept\n', { mode: 0o600 }); } };
  assert.equal(existsSync(paths.place), false, 'the commit disposed of the place');
  const target = join(r.base, 'elsewhere');
  fill(target); mkdirSync(dirname(paths.place), { recursive: true }); symlinkSync(target, paths.place);
  const linkedPlace = listed(target);
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.deepEqual(listed(target), linkedPlace, 'a place that is a link is skipped');
  assert.ok(lstatSync(paths.place).isSymbolicLink());
  rmSync(paths.place); fill(paths.place);
  const moved = join(r.base, 'reviews-moved');
  renameSync(reviews, moved); symlinkSync(moved, reviews);
  const linkedAbove = listed(moved);
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.deepEqual(listed(moved), linkedAbove, 'a place under a linked reviews folder is skipped');
  rmSync(reviews); renameSync(moved, reviews);
  const outside = join(r.base, 'outside');
  mkdirSync(outside, { mode: 0o700 }); writeFileSync(join(outside, 'kept.txt'), 'kept\n', { mode: 0o600 });
  removeSnapshot(paths.snapshot); symlinkSync(outside, paths.snapshot);
  const linkedSnapshot = listed(outside);
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.equal(lstatSync(paths.snapshot, { throwIfNoEntry: false }), undefined, 'the link is removed');
  assert.deepEqual(listed(outside), linkedSnapshot, 'its target is untouched');
  assert.equal(existsSync(paths.tmp), false, 'a real place is still disposed of');
});

test('an archived external file that does not parse makes the settlement not clear and says why', async t => {
  const r = await committedExternal(t);
  writeFileSync(join(r.f.root, 'batches', r.open.runId, 'external.json'), '{ not json');
  const settled = ok(r.settle(r.engine()));
  assert.equal(settled.status, 'review');
  assert.deepEqual(settled.external, { problem: 'external.json is not JSON' });
  assert.match(r.f.ledger(), /SETTLED \(review\): .*; external reviewer records not read: external\.json is not JSON; run gate/);
});

test('A codex verdict whose answered first call is not in the archived external state settles as review and says what is missing', async t => {
  const cases = { 'a missing file': r => rmSync(archivedAt(r)), 'a file of another run': r => rewrite(r, state => ({ ...state, runId: 'rw-another-run' })), 'no calls': r => rewrite(r, state => ({ ...state, calls: {} })) };
  for (const [name, change] of Object.entries(cases)) {
    const r = await committedExternal(t);
    change(r);
    const settled = ok(r.settle(r.engine()));
    assert.equal(settled.status, 'review', name);
    assert.match(settled.external?.problem ?? '', /no answered first call of security brief attempt 1/, name);
    assert.match(r.f.ledger(), /SETTLED \(review\): .*; external reviewer records incomplete: .*no answered first call of security brief attempt 1/, name);
    assert.doesNotMatch(r.f.ledger(), /records not read/, name);
  }
});

test('A codex verdict of one reviewer without its call is named, beside the other reviewer whose call is kept', async t => {
  const r = await externalBatch(t, { calls: [answered(), answered('pass', turn(OTHER))] });
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).verdict?.provider, 'codex');
  await r.commit();
  rewrite(r, ({ calls: { 'architect-1-first': _gone, ...calls }, ...state }) => ({ ...state, calls }));
  const settled = ok(r.settle(r.engine()));
  assert.equal(settled.status, 'review');
  assert.match(settled.external.problem, /architect brief attempt 1/);
  assert.doesNotMatch(settled.external.problem, /security/);
});

test('With the setting frozen off, a malformed rw-batch-external.json is not part of the batch through commit and settle', async t => {
  const f = withoutCode(live(t)), paths = ['src/authz.js', 'src/list/view.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  writeFileSync(join(f.root, EXTERNAL_FILE), 'not json\n');
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  assert.equal(f.judge('security', transcript).outcome, 'accepted');
  ok(f.resolve()); ok(f.commit());
  const meter = withReviewer(meterOf({ ...f, open, guardianBrief }, ENGINE), transcript, made.record.wrapper, 120000);
  ok(settleBatch({ ...f.common, meter, rules: rulesOf(f), runId: open.runId }));
  // The fixture numbers transcripts across the file; the golden one is the first.
  assert.equal(digest(leftBy(f, open.runId).replaceAll(basename(transcript), 'agent-a1.jsonl')), BEFORE, 'the settlement, the ledger line and the archive are those of a batch without the file');
  assert.equal(f.read(EXTERNAL_FILE), 'not json\n', 'the root file is left as it is');
});

test('A review archived before it is final keeps its scratch folders until a later before finalizes it', async t => {
  const r = await externalBatch(t, { calls: [answered('high')] }), paths = r.paths('security');
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  for (const file of ['reviews/findings.jsonl', 'reviews/tickets.jsonl']) mkdirSync(join(r.f.root, file), { recursive: true });
  const aborted = ok(abortBatch(r.f.common));
  assert.match(aborted.unsettled ?? '', /EISDIR/);
  assert.notEqual(r.archived('reviews.json').reviews.security.state, 'final');
  assert.ok([paths.snapshot, paths.userHome, paths.tmp].every(existsSync), 'a review not final keeps them');
  for (const file of ['reviews/findings.jsonl', 'reviews/tickets.jsonl']) rmSync(join(r.f.root, file), { recursive: true });
  ok(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }));
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  ok(await r.f.before({ ...batchOf(ticket('US-03', [OTHER_PATH])), verificationCommands: r.f.commands }));
  assert.equal(r.archived('reviews.json').reviews.security.state, 'final');
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp].filter(existsSync), [], 'finalized by before, then disposed of');
  ok(abortBatch(r.f.common));
});

test('A review folder whose reviewer has no state in the archived reviews.json is disposed of; one in a run whose reviews.json cannot be read is kept', async t => {
  for (const readable of [true, false]) {
    const r = await externalBatch(t), paths = r.paths('architect');
    assert.equal((await r.route('security')).verdict?.provider, 'codex');
    // What a call stopped before any verdict, or a brief aborted before judgment, leaves: an external claim and its place.
    claimBrief(r.f.root, { runId: r.open.runId, reviewer: 'architect', attempt: 1 }, { seq: 1, route: 'external', provider: 'codex', briefDigest: `sha256:${'a'.repeat(64)}`, claimedAt: new Date().toISOString(), setupBase: realpathSync(r.base) });
    for (const dir of [paths.snapshot, paths.userHome, paths.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'left.txt'), 'left\n'); }
    await r.commit();
    assert.equal(r.archived('reviews.json').reviews.architect, undefined, 'Architect reached no state');
    if (readable) { assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp].filter(existsSync), []); continue; }
    for (const dir of [paths.snapshot, paths.userHome, paths.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'left.txt'), 'left\n'); }
    writeFileSync(join(r.f.root, 'batches', r.open.runId, 'reviews.json'), '{ not json');
    disposeRun(r.f.root, r.open.runId, r.base);
    assert.ok([paths.snapshot, paths.userHome, paths.tmp].every(existsSync), 'an unreadable reviews.json disposes of nothing');
  }
});

test('Before leaves a review folder whose attempt number is not a safe integer and still opens the next batch', async t => {
  const r = await committedExternal(t), stray = join(r.f.root, 'reviews', 'external', r.open.runId, 'architect-9007199254740992');
  mkdirSync(join(stray, 'snapshot'), { recursive: true }); writeFileSync(join(stray, 'snapshot', 'left.txt'), 'left\n');
  ok(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }));
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  ok(await r.f.before({ ...batchOf(ticket('US-03', [PATH])), verificationCommands: r.f.commands }));
  assert.equal(readFileSync(join(stray, 'snapshot', 'left.txt'), 'utf8'), 'left\n', 'the stray folder is untouched');
  ok(abortBatch(r.f.common));
});

test('A routed role\'s estimate row names its provider when no warning is made', () => {
  const review = { reviewers: ['security', 'architect'], triggers: [{ id: 'auth', match: { contains: ['auth'] }, reviewers: ['security', 'architect'] }] };
  const estimate = reviewEstimate({ review, tickets: [{ id: 'US-01', paths: ['src/auth1.js'], declared: [] }], authorization: 300000, history: [], routed: ['security'] });
  assert.deepEqual([estimate.warnings, estimate.over], [[], []]);
  assert.equal(estimate.reviewers.find(row => row.reviewer === 'security').provider, 'codex');
  assert.equal(Object.hasOwn(estimate.reviewers.find(row => row.reviewer === 'architect'), 'provider'), false);
});

test('A fallback\'s transcript counted with a later attempt keeps its reason on the earlier row', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], exit: 1 }], roles: ['security'] });
  const made = await r.route('security');
  assert.match(made.fallback, /goes to the internal reviewer/);
  const file = transcriptOf(r.f, made, { report: {} });
  assert.equal(r.f.judge('security', file).outcome, 'refused');
  const again = await r.route('security');
  appendFileSync(file, JSON.stringify({ type: 'user', message: { role: 'user', content: again.brief } }) + '\n');
  r.f.judge('security', file);
  await r.commit();
  const settled = ok(r.settle(withReviewer(r.engine(), file, made.record.wrapper, 1000))), claims = r.archived('external.json').claims;
  const [first, last] = settled.reviews, reasonOf = key => ({ code: claims[key].at(-1).reason.code, row: claims[key].at(-1).reason.row });
  assert.equal(first.countedWith, 2);
  assert.deepEqual(first.fallback, reasonOf('security-1'));
  assert.deepEqual(last.fallback, reasonOf('security-2'));
});

const objectionOf = ids => ({ contested: ids.map(id => contest(id, { evidence: [{ path: PATH, lines: [1, 1] }] })) });
const second = answers => ({ session: true, events: turn(), answer: { module: SECOND_ANSWER, variant: { answers } } });

test('An escalation of a finding the external reviewer kept names the second stream and its digest', async t => {
  const r = await externalBatch(t, { calls: [answered('high'), second(['kept'])] });
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  assert.equal((await r.object(objectionOf(['S-US-01-1']))).second.outcome, 'answered');
  const judged = ok(await r.judge()), paths = r.paths('security');
  const first = readFileSync(paths.first.stream), stream = readFileSync(paths.second.stream);
  const [finding] = r.f.lines('reviews/findings.jsonl');
  assert.equal(finding.result, 'escalated');
  assert.deepEqual(finding.rationale.transcript, { file: paths.first.stream, digest: bytesDigest(first) });
  assert.deepEqual(finding.rationale.answerTranscript, { file: paths.second.stream, bytes: stream.length, digest: bytesDigest(stream) });
  assert.deepEqual(judged.tickets[0].findings[0].rationale, finding.rationale);
  const todo = JSON.parse(r.f.read('owner-todo.json')).items.find(item => item.title.includes('S-US-01-1'));
  assert.ok(todo.steps[0].text.includes(`${paths.first.stream} (${bytesDigest(first)})`) && todo.steps[0].text.includes(`${paths.second.stream} (first ${stream.length} bytes, ${bytesDigest(stream)})`), todo.steps[0].text);
});

test('a continuation the kit refused before sending counts as nothing spent, and one that was launched and left no usage stays unavailable', async t => {
  const otherSession = state => { const call = state.calls['security-1-first']; return { ...state, calls: { ...state.calls, 'security-1-first': { ...call, result: { ...call.result, session: OTHER } } } }; };
  const zero = { unit: 'codex-tokens', input: 0, cachedInput: 0, cacheWriteInput: 0, output: 0, reasoningOutput: 0 };
  for (const [change, launched, usage, total] of [[otherSession, 1, zero, '1200 in, 450 out'], [state => state, 2, UNAVAILABLE_USAGE, 'unavailable in, unavailable out']]) {
    const r = await externalBatch(t, { calls: [answered('high'), { session: true, events: [], exit: 1 }] });
    assert.equal((await r.route('security')).verdict?.provider, 'codex');
    writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify(change(JSON.parse(r.f.read(EXTERNAL_FILE)))));
    assert.equal((await r.object(objectionOf(['S-US-01-1']))).second.outcome, 'unaccepted');
    assert.equal(r.s.callsOf().length, launched);
    ok(await r.judge()); await r.commit();
    const { external } = ok(r.settle(r.engine()));
    assert.deepEqual(external.calls.map(({ call, outcome }) => [call, outcome]), [['first', 'answered'], ['second', 'unaccepted']]);
    assert.deepEqual(external.calls[1].usage, usage);
    assert.ok(r.f.ledger().includes(`external reviewer 2 call(s): ${total} codex-tokens;`), r.f.ledger());
  }
});

test('while an external objection waits, resolve names the judging command', async t => {
  const r = await externalBatch(t, { calls: [answered('high'), second(['kept'])] });
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  assert.equal((await r.object(objectionOf(['S-US-01-1']))).second.outcome, 'answered');
  const said = refusal(r.f.resolve()).reason;
  assert.match(said, /security's review has an objection waiting for its second answer\. Judge it with: rw-batch\.mjs review --reviewer security --instance <instance-root> \[--accept <id> \.\.\.\]/);
  assert.doesNotMatch(said, /--transcript|--no-answer/);
  ok(await r.judge());
});

test('Abort after the snapshot was made and before the first process started disposes of the whole place', async t => {
  const r = await externalBatch(t), paths = r.paths('security'), ids = { runId: r.open.runId, reviewer: 'security', attempt: 1 };
  const brief = await r.f.brief('security');
  claimBrief(r.f.root, ids, { seq: 1, route: 'external', provider: 'codex', briefDigest: brief.record.briefDigest, claimedAt: '2026-12-18T10:00:00.000Z', setupBase: realpathSync(r.base) });
  for (const dir of [paths.snapshot, paths.userHome, paths.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'left.txt'), 'left\n'); }
  ok(abortBatch(r.f.common));
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp, paths.place].filter(existsSync), [], 'nothing of the place is left');
  assert.equal(r.s.callsOf().length, 0);
});

// The archived claims of the run, each external one naming `base` as its setup base.
const claimedAt = (r, base) => rewrite(r, state => ({ ...state, claims: Object.fromEntries(Object.entries(state.claims).map(([key, list]) => [key, list.map(claim => claim.route === 'external' ? { ...claim, setupBase: base } : claim)])) }));
const planted = (r, base) => {
  const elsewhere = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'security', attempt: 1, base });
  for (const dir of [elsewhere.snapshot, elsewhere.userHome, elsewhere.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'kept.txt'), 'kept\n'); }
  return listed(base);
};

test('Disposal takes its setup base from its caller, never from the claim: a claim naming another base is skipped and named, at commit and at the next before', async t => {
  const r = await externalBatch(t), done = await r.route('security'), paths = r.paths('security'), other = join(r.s.base, 'other');
  assert.equal(done.verdict?.provider, 'codex');
  mkdirSync(other);
  const tree = planted(r, other);
  const state = JSON.parse(r.f.read(EXTERNAL_FILE)), claims = state.claims;
  writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ ...state, claims: { ...claims, 'security-1': claims['security-1'].map(claim => ({ ...claim, setupBase: realpathSync(other) })) } }, null, 2) + '\n');
  const committed = await r.commit();
  assert.deepEqual(listed(other), tree, 'the tree under the other base is untouched');
  assert.ok(existsSync(paths.snapshot), 'nothing is deleted for that claim');
  assert.match(committed.disposal?.join('\n') ?? '', /security-1.*another setup base/);
  ok(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }));
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  const opened = ok(await r.f.before({ ...batchOf(ticket('US-03', [PATH])), verificationCommands: r.f.commands }));
  assert.deepEqual(listed(other), tree, 'the next before leaves it untouched too');
  assert.match(opened.disposal?.join('\n') ?? '', /security-1.*another setup base/);
  ok(abortBatch(r.f.common));
});

test('Disposal refuses a claim whose setup base is reached through a link, and deletes nothing for it', async t => {
  const r = await committedExternal(t), paths = r.paths('security'), link = join(r.s.base, 'linked-base');
  symlinkSync(realpathSync(r.base), link);
  for (const dir of [paths.snapshot, paths.userHome, paths.tmp]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'left.txt'), 'left\n'); }
  claimedAt(r, link);
  const named = disposeRun(r.f.root, r.open.runId, r.base);
  assert.ok([paths.snapshot, paths.userHome, paths.tmp].every(existsSync), 'the place is left whole');
  assert.match(named.join('\n'), /security-1.*another setup base/);
});
