// ADR 0012 decisions 12 and 23: a batch whose reviews went to the external reviewer is settled, archived and named by provider.
// External usage is recorded per call in its own unit, never added to the kit's tokens; the per-review folder loses its snapshot,
// home and temporary files once the batch is archived, and keeps the streams the records name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, realpathSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { abortBatch, EXTERNAL_FILE } from '../src/router-worker/batch.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { deliveryOf } from '../src/router-worker/measures.mjs';
import { reviewEstimate } from '../src/router-worker/review-estimate.mjs';
import { reviewEntryReport } from '../src/router-worker/review-entries.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { reviewPaths, disposeRun } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, batchOf, live, runBatch, edits, transcriptOf, refusal } from './fixtures/router-worker/review.mjs';
import { contest } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until, THREAD, OTHER } from './support/codex-harness.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const SECOND_ANSWER = fileURLToPath(new URL('./support/second-answer.mjs', import.meta.url));
const ENGINE = [12000, 6000, 12000, 6000, 5000];
const PATH = 'src/list/a.js', OTHER_PATH = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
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
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>').replace(/\d{4}-\d{2}-\d{2}/g, '<date>').replace(/sha256:[0-9a-f]{64}/g, '<digest>').replace(/\b[0-9a-f]{40}\b/g, '<sha>');
}
// The normalized records of the fixture of router-worker-review-cost.test.mjs, as the kit made them before this change (captured twice).
const BEFORE = 'sha256:0cd80ababcec3fca2524c0f1975db2212fc1168e8efb017e157da4bb11565ede';

test('For a batch with no external review, the settlement record, the ledger line and the archive\'s file list are what they were', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/list/view.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  assert.equal(f.judge('security', transcript).outcome, 'accepted');
  ok(f.resolve()); ok(f.commit());
  const meter = withReviewer(meterOf({ ...f, open, guardianBrief }, ENGINE), transcript, made.record.wrapper, 120000);
  ok(settleBatch({ ...f.common, meter, rules: rulesOf(f), runId: open.runId }));
  assert.ok(!existsSync(join(f.root, 'reviews/external')));
  assert.equal(digest(leftBy(f, open.runId)), BEFORE);
});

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
  const setting = { ...DEFAULT_SETTING, roles, timeoutSeconds: 60, released: true }, testOnly = { setting, base, identify: candidate => candidate.equals(bytes) };
  return { f, s, base, home, open, setting,
    route: (reviewer, over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly }),
    object: objection => objectExternal({ ...f.common, reviewer: 'security', objection, testOnly }),
    judge: () => judgeExternalSecond({ ...f.common, reviewer: 'security', accept: [] }),
    engine: () => meterOf({ ...f, open, guardianBrief }, ENGINE),
    settle: meter => settleBatch({ ...f.common, meter, rules: rulesOf(f), runId: open.runId }),
    paths: reviewer => reviewPaths({ instance: f.root, runId: open.runId, reviewer, attempt: 1 }),
    archived: name => JSON.parse(f.read(`batches/${open.runId}/${name}`)) };
}
// The batch's Security review answered by the fake codex, resolved and committed.
async function committedExternal(t, options) {
  const r = await externalBatch(t, options), done = await r.route('security');
  assert.equal(done.verdict?.provider, 'codex', JSON.stringify(done.errors ?? done.fallback));
  ok(r.f.resolve()); ok(r.f.commit());
  return { ...r, verdict: done.verdict };
}
const usageOf = (input, output) => ({ input_tokens: input, cached_input_tokens: 300, output_tokens: output });

test('A batch whose review was answered externally settles clear, with no REVIEW_NOT_METERED, a codex row and each call\'s usage in codex-tokens', async t => {
  const r = await committedExternal(t), settled = ok(r.settle(r.engine()));
  assert.equal(settled.status, 'clear', JSON.stringify(settled.findings));
  assert.deepEqual(settled.findings, []);
  assert.deepEqual(settled.reviews, [{ reviewer: 'security', attempt: 1, transcript: r.paths('security').first.stream, provider: 'codex', spentTokens: null, overrun: null }]);
  assert.deepEqual(settled.external, { failure: null, calls: [{ reviewer: 'security', attempt: 1, call: 'first', outcome: 'answered',
    usage: { unit: 'codex-tokens', input: 1200, cachedInput: 300, cacheWriteInput: 'unavailable', output: 450, reasoningOutput: 'unavailable' } }] });
  assert.match(r.f.ledger(), /SETTLED \(clear\): .*; no kit reviewer call; external reviewer 1 call\(s\): 1200 in, 450 out codex-tokens; run gate/);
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
  ok(r.f.resolve()); ok(r.f.commit());
  const settled = ok(r.settle(withReviewer(r.engine(), transcript, made.record.wrapper, 1000)));
  assert.equal(settled.reviewCost, 1000, 'only the kit\'s reviewer call');
  assert.deepEqual(settled.limits, []); assert.equal(settled.status, 'clear');
  assert.deepEqual(settled.reviews.map(row => [row.reviewer, row.provider, row.spentTokens, row.overrun]), [['security', 'codex', null, null], ['architect', undefined, 1000, false]]);
  assert.equal(settled.external.calls[0].usage.input, 900000);
  assert.match(r.f.ledger(), /review 1000 token\(s\) on 1 reviewer call\(s\) of 300000 authorized each; external reviewer 1 call\(s\): 900000 in, 400000 out codex-tokens;/);
});

test('A review that fell back names its reason in its settlement row; a role not listed names none', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], exit: 1 }], roles: ['security'] });
  const security = await r.route('security'), architect = await r.route('architect', { tickets: ['US-01'] });
  assert.match(security.fallback, /goes to the internal reviewer/);
  const files = [[security, 'security'], [architect, 'architect']].map(([made, reviewer]) => { const file = transcriptOf(r.f, made); assert.equal(r.f.judge(reviewer, file).outcome, 'accepted'); return file; });
  ok(r.f.resolve()); ok(r.f.commit());
  const meter = withReviewer(withReviewer(r.engine(), files[0], security.record.wrapper, 1000, 'a-sec'), files[1], architect.record.wrapper, 1000, 'a-arch');
  const settled = ok(r.settle(meter)), claims = r.archived('external.json').claims;
  const reason = claims['security-1'].at(-1).reason;
  assert.deepEqual(settled.reviews.find(row => row.reviewer === 'security').fallback, { code: reason.code, row: reason.row });
  assert.equal(claims['architect-1'].at(-1).reason.code, 'role');
  assert.equal(Object.hasOwn(settled.reviews.find(row => row.reviewer === 'architect'), 'fallback'), false);
  assert.equal(settled.external.calls[0].outcome, 'internal'); assert.equal(settled.external.failure.reviewer, 'security');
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
  assert.deepEqual(reviewEstimate({ review, tickets, authorization: 140000, history: [] }), { ...routed, warnings: routed.warnings.map(line => line.replace(' (external reviewer codex; internal on fallback)', '')) });
});

test('The lifecycle warning names a missing external call as codex and asks for its external usage', t => {
  const root = mkdtempSync(join(tmpdir(), 'rw-entries-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const sealed = body => ({ ...body, digest: digest(body) });
  const verdict = (reviewer, extra = {}) => sealed({ schemaVersion: 1, stage: 'review-verdict', runId: 'rw-a', reviewer, attempt: 1, briefAttempt: 1, outcome: 'accepted', judgedAt: '2026-12-16T10:00:00.000Z', ...extra });
  put('agents/lifecycle.md', '# Lifecycle\n\nReview entries required from: 2026-12-10\n\nNext NNN to assign: 001\n');
  put('batches/rw-a/reviews.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries: [verdict('security', { provider: 'codex' }), verdict('architect')] }));
  const [line] = reviewEntryReport(root);
  assert.match(line, /^WARN 2 of 2 reviewer call\(s\) .*: rw-a security attempt 1 \(codex\) \(2026-12-16\), rw-a architect attempt 1 \(2026-12-16\); /);
  assert.match(line, /for a call answered by the external reviewer \(codex\), its external usage from the settlement in place of the Agent-tool tokens/);
  put('batches/rw-a/reviews.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries: [verdict('architect')] }));
  assert.doesNotMatch(reviewEntryReport(root)[0], /codex|external/, 'an internal call alone is named as before');
});

test('Commit archives the external state as external.json and removes snapshot, user home and tmp, and keeps the streams', async t => {
  const r = await externalBatch(t), done = await r.route('security'), paths = r.paths('security');
  assert.equal(done.verdict?.provider, 'codex');
  const state = r.f.read(EXTERNAL_FILE);
  assert.ok([paths.snapshot, paths.userHome, paths.tmp, paths.first.schema].every(existsSync), 'the review folder is whole while the batch is open');
  ok(r.f.resolve()); ok(r.f.commit());
  assert.equal(r.f.read(`batches/${r.open.runId}/external.json`), state);
  assert.ok(!existsSync(join(r.f.root, EXTERNAL_FILE)), 'the root keeps no external state');
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp, paths.first.schema].filter(existsSync), []);
  assert.ok([paths.first.stream, paths.first.last, paths.first.stderr].every(existsSync), 'the streams stay');
  const stream = readFileSync(paths.first.stream), verdict = r.archived('reviews.json').entries.find(entry => entry.provider === 'codex');
  assert.deepEqual(verdict.transcript, { file: paths.first.stream, bytes: stream.length, digest: bytesDigest(stream) });
});

// A kit process of its own routing the Security review, to be killed while its call runs.
function routing(t, r) {
  const runner = `import fs from 'node:fs'; import { routeBrief } from ${JSON.stringify(ROUTE)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex);
    await routeBrief({ ...input.options, testOnly: { setting: input.setting, base: input.base, identify: candidate => candidate.equals(bytes) } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: 'security' } })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return { child, ended: new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))) };
}

test('Abort after a kill during a call settles that call as stopped, deletes its files unread and archives the state', async t => {
  const r = await externalBatch(t, { calls: [{ session: true, events: [], sleepMs: 20000 }] }), kit = routing(t, r), paths = r.paths('security');
  await until(assert, () => r.s.callsOf().length === 1 && existsSync(paths.first.stream), 'the call starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  assert.equal(JSON.parse(r.f.read(EXTERNAL_FILE)).calls['security-1-first'].result, undefined, 'the call was not settled when the kit died');
  ok(abortBatch(r.f.common));
  const call = r.archived('external.json').calls['security-1-first'];
  assert.equal(call.stopped, true); assert.equal(call.result.outcome, 'internal'); assert.equal(call.result.failure, 'timeout');
  assert.equal(r.archived('external.json').failure.failure, 'timeout');
  assert.ok(!existsSync(join(r.f.root, EXTERNAL_FILE)));
  assert.deepEqual(Object.values(paths.first).filter(existsSync), [], 'the stopped call\'s files are gone');
  assert.deepEqual([paths.snapshot, paths.userHome, paths.tmp].filter(existsSync), []);
  assert.equal(r.s.callsOf().length, 1);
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

test('a final review\'s sealed rollout is deleted at disposal, and a rollout under a claim, the login file and everything else in the home stay', async t => {
  const r = await externalBatch(t, { calls: [answered(), answered('pass', turn(OTHER))] });
  assert.equal((await r.route('security')).verdict?.provider, 'codex');
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).verdict?.provider, 'codex');
  const state = JSON.parse(r.f.read(EXTERNAL_FILE)), own = state.calls['security-1-first'].seal.rollout, claimed = state.calls['architect-1-first'].seal.rollout;
  const other = join(r.home, 'sessions', '2026', '01', '01', 'rollout-2026-01-01T00-00-00-0199aaaa-0000-7000-8000-000000000009.jsonl');
  mkdirSync(dirname(other), { recursive: true }); writeFileSync(other, '{"type":"session_meta","payload":{"id":"0199aaaa-0000-7000-8000-000000000009"}}\n');
  writeFileSync(join(r.home, `${OTHER}.claim`), '{}\n');
  ok(r.f.resolve()); ok(r.f.commit());
  assert.ok(existsSync(own), 'a home other than the kit-owned one of this machine is not touched');
  const bytes = readFileSync(own);
  writeFileSync(own, Buffer.concat([Buffer.from('X'), bytes.subarray(1)]));
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.ok(existsSync(own), 'a rollout whose bytes are not the sealed ones stays');
  writeFileSync(own, bytes);
  disposeRun(r.f.root, r.open.runId, r.base);
  assert.ok(!existsSync(own), 'the final review\'s sealed rollout is deleted');
  assert.ok([claimed, join(r.home, `${OTHER}.claim`), join(r.home, 'auth.json'), join(r.home, 'config.toml'), other].every(existsSync));
});

test('an archived external file that does not parse makes the settlement not clear and says why', async t => {
  const r = await committedExternal(t);
  writeFileSync(join(r.f.root, 'batches', r.open.runId, 'external.json'), '{ not json');
  const settled = ok(r.settle(r.engine()));
  assert.equal(settled.status, 'review');
  assert.deepEqual(settled.external, { problem: 'external.json is not JSON' });
  assert.match(r.f.ledger(), /SETTLED \(review\): .*; external reviewer records not read: external\.json is not JSON; run gate/);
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
  assert.ok(todo.steps[0].text.includes(`${paths.first.stream} (${bytesDigest(first)})`) && todo.steps[0].text.includes(`${paths.second.stream} (${bytesDigest(stream)})`), todo.steps[0].text);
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
