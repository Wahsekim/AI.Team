// ADR 0012 decisions 17 and 18: review-brief routes a batch review. A routed role is claimed before anything is launched,
// its one first call is recorded as a provisional verdict, and every fallback is a recorded claim that names its reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync, existsSync, copyFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { EXTERNAL_FILE, claimsOf, claimBrief, reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING, frozenSetting, routedSetting } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { acquireLease, releaseLease } from '../src/router-worker/lease.mjs';
import { briefsOf, verdictsOf } from '../src/router-worker/review-judge.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { VERDICTS_FILE } from '../src/router-worker/batch.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, transcriptOf, reportOf, failing, refusal } from './fixtures/router-worker/review.mjs';
import { SECRET } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until } from './support/codex-harness.mjs';
import { SYNTHETIC } from './support/external-synthetic.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const PATH = 'src/list/a.js', OTHER = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
const GATE = base => [`test ! -f "${base}/gate-fails"`];
const answered = (variant = 'pass') => ({ session: true, events: turn(), answer: { module: ANSWER, variant } });
const twoTickets = f => runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [OTHER])], { [PATH]: '// a\n', [OTHER]: '// b\n' });

// A team with a batch in review, the fake codex pinned for it under a base folder of its own, and the kit-owned home with a
// login file. `pin: false` and `login: false` leave either out.
async function routed(t, { calls = [answered()], roles = ['security', 'architect'], timeoutSeconds = 60, commands, batch = twoTickets, pin = true, login = true } = {}) {
  const f = live(t, commands ? { commands } : {});
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const ran = await batch(f);
  const s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  if (pin) assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  if (login) { mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 }); }
  const setting = { ...DEFAULT_SETTING, roles, timeoutSeconds, released: true };
  const route = (reviewer, over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly: { setting, base, identify: candidate => candidate.equals(bytes) } });
  const claims = (reviewer, attempt = 1) => claimsOf(f.root, { runId: ran.open.runId, reviewer, attempt });
  const state = () => JSON.parse(f.read(EXTERNAL_FILE));
  return { f, s, base, home, setting, route, claims, state, open: ran.open };
}
const internalBrief = (result, attempt = 1) => {
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  assert.match(result.prompt, new RegExp(`^# Batch review brief: \\w+, run [^,]+, attempt ${attempt}\\n`));
  assert.ok(result.prompt.includes(result.file) && existsSync(result.file), 'the prompt names the kept brief');
};

test('with the setting frozen off, review-brief writes no rw-batch-external.json and no reviews/external, and prints what reviewBrief prints', async t => {
  const f = live(t);
  await twoTickets(f);
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'review-brief', '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.equal(cli.stderr, '');
  const record = JSON.parse(f.read('rw-batch-review-security.json')).entries.at(-1);
  assert.match(cli.stdout, /^# Batch review brief: security, run [^,]+, attempt 1\n/);
  assert.ok(cli.stdout.endsWith(`briefDigest: ${record.briefDigest}\n`));
  const again = await routeBrief({ ...f.common, reviewer: 'architect', tickets: ['US-01'] });
  assert.equal(again.errors, undefined, JSON.stringify(again.errors)); assert.equal(again.record.reviewer, 'architect');
  assert.ok(!existsSync(join(f.root, EXTERNAL_FILE)) && !existsSync(join(f.root, 'reviews/external')), 'nothing external is written');
  assert.match(refusal(await routeBrief({ ...f.common, reviewer: 'security', dispatch: true })).reason, /--dispatch/);
});

test('a frozen record whose digest does not match, or whose released is not exactly true, routes nothing', () => {
  const on = { ...DEFAULT_SETTING, released: true }, frozen = setting => ({ setting, digest: digest(setting) });
  assert.deepEqual(routedSetting(frozen(on)), on);
  for (const record of [{ ...frozen(on), digest: `sha256:${'0'.repeat(64)}` }, frozen({ ...on, released: 'true' }), frozen({ ...on, released: false }), frozen({ ...on, enabled: 1 }),
    frozenSetting(DEFAULT_SETTING), { setting: on }, undefined, null])
    assert.equal(routedSetting(record), null, JSON.stringify(record));
});

test('a routed role is claimed external before the call, and its answer is recorded as a provisional verdict with provider codex', async t => {
  const r = await routed(t), done = await r.route('security');
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const verdict = done.verdict, brief = briefsOf(r.f.root, 'security', r.open.runId).at(-1);
  assert.equal(verdict.outcome, 'accepted'); assert.equal(verdict.provisional, true); assert.equal(verdict.provider, 'codex');
  const calls = r.s.callsOf();
  assert.equal(calls.length, 1);
  const atStart = JSON.parse(calls[0].recordAtStart).claims['security-1'];
  assert.equal(atStart.length, 1);
  assert.deepEqual([atStart[0].seq, atStart[0].route, atStart[0].provider, atStart[0].briefDigest], [1, 'external', 'codex', brief.briefDigest]);
  assert.equal(atStart[0].manifest.stage, 'external-payload');
  const stream = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'security', attempt: 1 }).first.stream;
  assert.deepEqual(verdict.transcript, { file: stream, bytes: readFileSync(stream).length, digest: bytesDigest(readFileSync(stream)) });
  const kept = JSON.parse(r.f.read(VERDICTS_FILE));
  assert.equal(kept.reviews.security.state, 'provisional'); assert.deepEqual(kept.reviews.security.seal.transcript, verdict.transcript);
  assert.ok(!readFileSync(join(r.s.bin, 'calls', '1', 'stdin.bin'), 'utf8').includes(r.f.product), 'the product root itself is not sent: pwd prints it as .');
});

test('a second review-brief for the same brief launches nothing', async t => {
  const r = await routed(t, { roles: ['architect'] });
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).verdict.outcome, 'accepted');
  assert.match(refusal(await r.route('architect', { tickets: ['US-01'] })).reason, /first answer is sealed/);
  const first = await r.route('security'), again = await r.route('security');
  internalBrief(first); assert.equal(again.prompt, first.prompt);
  assert.equal(r.s.callsOf().length, 1);
  assert.equal(r.claims('security').length, 1); assert.equal(r.claims('architect').length, 1);
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1);
});

test('a role not in roles is claimed internal and gets the internal brief', async t => {
  const r = await routed(t, { roles: ['architect'] }), done = await r.route('security');
  internalBrief(done);
  assert.match(done.fallback, /internal reviewer.*\(role\)/);
  assert.deepEqual(r.claims('security').map(({ seq, route, provider, reason }) => [seq, route, provider, reason.code]), [[1, 'internal', 'internal', 'role']]);
  assert.equal(r.s.callsOf().length, 0); assert.ok(!existsSync(join(r.f.root, 'reviews/external')), 'no snapshot is made');
});

test('a team with no pin gets an internal claim with its reason, no snapshot and no call, and the batch\'s later roles are internal', async t => {
  const r = await routed(t, { pin: false }), done = await r.route('security');
  internalBrief(done);
  assert.equal(r.claims('security').at(-1).reason.code, 'executable'); assert.match(r.claims('security').at(-1).reason.detail, /no executable is pinned/);
  assert.equal(r.state().failure.failure, 'executable');
  const next = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(next); assert.equal(r.claims('architect').at(-1).reason.code, 'batch-failure');
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.s.probesOf().length, 0);
  assert.ok(!existsSync(join(r.f.root, 'reviews/external')), 'no snapshot is made');
});

test('a home with no login gets an internal claim with its reason and no call', async t => {
  const r = await routed(t, { login: false }), done = await r.route('security');
  internalBrief(done);
  assert.equal(r.claims('security').at(-1).reason.code, 'authentication');
  assert.equal(r.state().failure.failure, 'authentication');
  assert.equal(r.s.callsOf().length, 0); assert.ok(!existsSync(join(r.f.root, 'reviews/external')));
});

test('a timeout supersedes the claim with its reason and makes the batch\'s next role internal with no call', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], sleepMs: 20000 }], timeoutSeconds: 1.5 }), done = await r.route('security');
  internalBrief(done); assert.match(done.fallback, /\(timeout\)/);
  assert.deepEqual(r.claims('security').map(({ seq, route, supersedes, reason }) => [seq, route, supersedes, reason?.code]), [[1, 'external', undefined, undefined], [2, 'internal', 1, 'timeout']]);
  const next = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(next); assert.equal(r.claims('architect').at(-1).reason.code, 'batch-failure');
  assert.equal(r.s.callsOf().length, 1);
});

test('a disclosure finding launches nothing and leaves the next role external', async t => {
  const r = await routed(t, { roles: ['security', 'architect'] }), notes = join(r.f.product, 'notes/scratch.txt');
  mkdirSync(join(r.f.product, 'notes')); writeFileSync(notes, `key ${SYNTHETIC['access-token']}\n`);
  const done = await r.route('security');
  internalBrief(done);
  assert.equal(r.claims('security').at(-1).reason.code, 'SNAPSHOT_FINDING');
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.state().failure, null);
  rmSync(join(r.f.product, 'notes'), { recursive: true });
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).verdict.outcome, 'accepted');
  assert.equal(r.claims('architect')[0].route, 'external'); assert.equal(r.s.callsOf().length, 1);
});

test('a report the validator refuses falls back internal with both internal attempts left', async t => {
  const r = await routed(t, { calls: [answered('refused')] }), done = await r.route('security');
  internalBrief(done); assert.equal(r.claims('security').at(-1).reason.code, 'final-message');
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0, 'the external answer is no attempt of the internal reviewer');
  assert.equal(r.f.judge('security', transcriptOf(r.f, done, { report: { ...reportOf(done), items: [] } })).outcome, 'refused');
  const retry = await r.route('security');
  internalBrief(retry, 2); assert.equal(r.claims('security', 2).at(-1).reason.code, 'final-message');
  assert.equal(r.f.judge('security', transcriptOf(r.f, retry)).outcome, 'accepted');
  assert.equal(r.s.callsOf().length, 1);
});

test('a brief whose verification failed is unclaimed and launches nothing; --dispatch routes it', async t => {
  const r = await routed(t, { commands: GATE });
  writeFileSync(join(r.f.base, 'gate-fails'), '');
  const kept = await r.route('security');
  assert.match(kept.notice, /failed or timed out when this brief was made/); assert.match(kept.unclaimed, /Nothing launched.*--dispatch/);
  assert.equal(kept.prompt, undefined); assert.deepEqual(r.claims('security'), []);
  const sent = await r.route('security', { dispatch: true });
  internalBrief(sent);
  assert.equal(r.claims('security').at(-1).reason.code, 'REQUIRED_UNDELIVERABLE');
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1); assert.equal(r.s.callsOf().length, 0);
  assert.equal(r.f.judge('security', transcriptOf(r.f, sent)).outcome, 'accepted');
});

test('review --transcript and --no-answer are refused for an external claim and accepted after its fallback', async t => {
  const f = live(t), { open } = await twoTickets(f), made = f.brief('security'), ids = { runId: open.runId, reviewer: 'security', attempt: 1 };
  claimBrief(f.root, ids, { seq: 1, route: 'external', provider: 'codex', briefDigest: made.record.briefDigest, claimedAt: new Date().toISOString() });
  const transcript = transcriptOf(f, made);
  assert.match(refusal(f.judge('security', transcript)).reason, /routed to the external reviewer/);
  assert.match(refusal(f.noAnswer('security', 'no transcript was left')).reason, /routed to the external reviewer/);
  assert.equal(verdictsOf(f.root, open.runId).length, 0);
  assert.throws(() => claimBrief(f.root, ids, { seq: 3, route: 'internal', provider: 'internal', briefDigest: made.record.briefDigest, claimedAt: new Date().toISOString() }), /next/);
  claimBrief(f.root, ids, { seq: 2, route: 'internal', provider: 'internal', briefDigest: made.record.briefDigest, claimedAt: new Date().toISOString(), supersedes: 1,
    reason: { row: 'Timeout reached or process stalls', code: 'timeout', detail: 'a synthetic stop' } });
  const judged = f.judge('security', transcript);
  assert.equal(judged.outcome, 'accepted', JSON.stringify(judged.errors));
});

// Batch 1 fails its external call and is closed; batch 2 is a new run.
test('the next batch tries external again after a failed batch', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], exit: 1 }, answered()] });
  const failed = await r.route('security');
  internalBrief(failed); assert.ok(r.state().failure, 'the batch failure is set');
  assert.equal(r.f.judge('security', transcriptOf(r.f, failed)).outcome, 'accepted');
  assert.equal(r.f.resolve().errors, undefined); assert.equal(r.f.commit().errors, undefined);
  git(r.f.product, 'checkout', '-q', '--', '.'); git(r.f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...r.f.common, reason: 'not measured in this test', runId: r.open.runId }).errors, undefined);
  const { open } = await runBatch(r.f, [ticket('US-03', [PATH], SENSITIVE)], { [PATH]: '// again\n' });
  const done = await r.route('security');
  assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback));
  assert.equal(claimsOf(r.f.root, { runId: open.runId, reviewer: 'security', attempt: 1 })[0].route, 'external');
  assert.equal(r.state().failure, null); assert.equal(r.s.callsOf().length, 2);
});

test('a held lease refuses a concurrent review-brief', async t => {
  const r = await routed(t), held = acquireLease({ teamRoot: r.f.root, productRoot: r.f.product, command: true });
  assert.equal(held.errors, undefined);
  t.after(() => releaseLease({ productRoot: r.f.product, lease: held.lease.digest }));
  assert.match(refusal(await r.route('security')).reason, /could not be taken.*still running/);
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 0); assert.equal(r.s.callsOf().length, 0);
});

// Batch 1 holds US-01 on a Security finding; batch 2 runs US-02, which resumes that work and removes MARK, and US-03, a flagged
// ticket whose large diff puts the Security brief over the diff cap, so that the brief names the held patch.
const MARK = 'HELD-ROUTE-MARK-7Q', BIG = Array.from({ length: 2000 }, (_, i) => `// line ${i + 1} of a large synthetic module\n`).join('');
function resumedBatch() {
  const out = {};
  out.batch = async f => {
    const { open: one } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: `// ${MARK}\n` });
    const made = f.brief('security');
    assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', SECRET) })).outcome, 'accepted');
    assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
    git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
    assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: one.runId }).errors, undefined);
    out.held = `reviews/held/${one.runId}/US-01.patch`;
    const replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
    return runBatch(f, [ticket('US-02', [PATH], { resume: out.held, replan }), ticket('US-03', [OTHER], SENSITIVE)], { [PATH]: '// again\n', [OTHER]: BIG });
  };
  return out;
}

test('a held patch that changed since the batch froze it is not sent; under the diff cap no held patch is sent at all', async t => {
  const resumed = resumedBatch(), r = await routed(t, { batch: resumed.batch });
  appendFileSync(join(r.f.root, resumed.held), '\n');
  const done = await r.route('security');
  internalBrief(done); assert.ok(done.brief.includes(resumed.held), 'over the cap the brief names the held patch');
  assert.equal(r.claims('security').at(-1).reason.code, 'CONTENT_CHANGED');
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.state().failure, null);
  // The Architect brief of US-02 alone is under the cap: it names no held patch, so the changed one is neither read nor sent.
  const under = await r.route('architect', { tickets: ['US-02'] });
  assert.equal(under.verdict?.outcome, 'accepted', JSON.stringify(under.errors ?? under.fallback));
  assert.ok(!readFileSync(join(r.s.bin, 'calls', '1', 'stdin.bin'), 'utf8').includes(MARK), 'the held patch is not in the prompt');
  assert.deepEqual(r.state().claims['architect-1'][0].manifest.required.filter(entry => entry.source === 'held-patch'), []);
});

test('a held patch that is a link is not sent and the review stays internal', async t => {
  const resumed = resumedBatch(), r = await routed(t, { batch: resumed.batch }), file = join(r.f.root, resumed.held);
  copyFileSync(file, `${file}.copy`); rmSync(file); symlinkSync(`${file}.copy`, file);
  const done = await r.route('security');
  internalBrief(done);
  assert.deepEqual(r.claims('security').map(({ route, supersedes, reason }) => [route, supersedes, reason?.code]), [['external', undefined, undefined], ['internal', 1, 'REQUIRED_UNDELIVERABLE']]);
  assert.match(r.claims('security').at(-1).reason.detail, /not deliverable/);
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.state().failure, null);
});

// A kit process of its own running review-brief's routing of the Security review. With `file`, it is killed at the `nth` rename
// onto that file of the team folder, `before` or `after` it.
function killed(t, r, { file, when, nth = 1 } = {}) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { routeBrief } from ${JSON.stringify(ROUTE)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync; let n = 0;
    if (input.file) {
      fs.renameSync = (from, to) => { const hit = String(to).endsWith('/' + input.file) && ++n === input.nth;
        if (hit && input.when === 'before') process.kill(process.pid, 'SIGKILL'); rename(from, to); if (hit && input.when === 'after') process.kill(process.pid, 'SIGKILL'); };
      syncBuiltinESMExports();
    }
    await routeBrief({ ...input.options, testOnly: { setting: input.setting, base: input.base, identify: candidate => candidate.equals(bytes) } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, file, when, nth, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: 'security' } })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return { child, ended: new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))) };
}

test('a kill before the claim leaves an unclaimed brief, and the next review-brief briefs again and makes one call', async t => {
  const r = await routed(t);
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'before' }).ended, 'SIGKILL');
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1); assert.ok(!existsSync(join(r.f.root, EXTERNAL_FILE)));
  const done = await r.route('security');
  assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback)); assert.equal(done.verdict.briefAttempt, 2);
  assert.deepEqual(r.claims('security', 1), []); assert.equal(r.claims('security', 2)[0].route, 'external');
  assert.equal(r.s.callsOf().length, 1);
});

test('a kill after the claim and before the call supersedes the claim as uncertain and makes no call', async t => {
  const r = await routed(t);
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after' }).ended, 'SIGKILL');
  assert.deepEqual(r.claims('security').map(claim => claim.route), ['external']);
  const done = await r.route('security');
  internalBrief(done);
  assert.deepEqual(r.claims('security').map(({ route, reason }) => [route, reason?.code]), [['external', undefined], ['internal', 'UNCERTAIN']]);
  assert.equal(r.s.callsOf().length, 0);
});

test('a kill during the call settles it as stopped and launches no second call', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], sleepMs: 20000 }] }), kit = killed(t, r);
  await until(assert, () => r.s.callsOf().length === 1, 'the call starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  const done = await r.route('security');
  internalBrief(done); assert.equal(r.claims('security').at(-1).reason.code, 'timeout');
  assert.equal(r.state().failure.failure, 'timeout');
  assert.equal(r.s.callsOf().length, 1);
});

test('after a kill between the call and the verdict, review-brief records the settled answer with no second call', async t => {
  const r = await routed(t);
  // The fourth write of the state: the claim, the manifest, the launch, then the call's result.
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL');
  assert.equal(r.s.callsOf().length, 1); assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0);
  const done = await r.route('security');
  assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback)); assert.equal(done.verdict.provider, 'codex');
  assert.equal(r.s.callsOf().length, 1);
});
