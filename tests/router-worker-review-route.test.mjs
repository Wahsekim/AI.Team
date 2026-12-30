// ADR 0012 decisions 17 and 18: review-brief routes a batch review. A routed role is claimed before anything is launched,
// its one first call is recorded as a provisional verdict, and every fallback is a recorded claim that names its reason.
import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync, existsSync, copyFileSync, symlinkSync, readdirSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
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
import { VERDICTS_FILE, BATCH_FILE, AFTER_FILE, REVIEW_FILE } from '../src/router-worker/batch-files.mjs';
import { git, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, engineRun, transcriptOf, reportOf, failing, refusal, checker, codePassed } from './fixtures/router-worker/review.mjs';
import { leaseHolder, endsReview } from './fixtures/router-worker/lease-holder.mjs';
import { SECRET } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until } from './support/codex-harness.mjs';
import { SECRET_LIKE } from './support/external-synthetic.mjs';
import { gitShim, inTerminal } from './support/git-shim.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const PATH = 'src/list/a.js', OTHER = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
const GATE = base => [`test ! -f "${base}/gate-fails"`];
const answered = (variant = 'pass') => ({ session: true, events: turn(), answer: { module: ANSWER, variant } });
const twoTickets = f => runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [OTHER])], { [PATH]: '// a\n', [OTHER]: '// b\n' });

// A team with a batch in review, the fake codex pinned for it under a base folder of its own, and the kit-owned home with a
// login file. `pin: false` and `login: false` leave either out.
async function routed(t, { calls = [answered()], roles = ['security', 'architect'], timeoutSeconds = 60, maxPromptBytes = DEFAULT_SETTING.maxPromptBytes, commands, batch = twoTickets, pin = true, login = true, under } = {}) {
  const f = live(t, commands ? { commands } : {});
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const ran = await batch(f);
  const s = setup(t, calls, under ? { under } : {}), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  if (pin) assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  if (login) { mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 }); }
  const setting = { ...DEFAULT_SETTING, roles, timeoutSeconds, maxPromptBytes, released: true, profiled: true };
  const route = (reviewer, over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly: { setting, base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });
  const claims = (reviewer, attempt = 1) => claimsOf(f.root, { runId: ran.open.runId, reviewer, attempt });
  const state = () => JSON.parse(f.read(EXTERNAL_FILE));
  return { f, s, base, home, setting, route, claims, state, open: ran.open, identify: candidate => candidate.equals(bytes) };
}
const internalBrief = (result, attempt = 1) => {
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  assert.match(result.prompt, new RegExp(`^# Batch review brief: \\w+, run [^,]+, attempt ${attempt}\\n`));
  assert.ok(result.prompt.includes(result.file) && existsSync(result.file), 'the prompt names the kept brief');
};

// The open batch frozen with the setting on and released, as a released kit freezes it; `after` names the resealed batch.
function released(f, over = {}) {
  const reseal = (file, change) => { const { digest: _old, ...body } = change(JSON.parse(f.read(file))); writeFileSync(join(f.root, file), JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n'); };
  const setting = { ...DEFAULT_SETTING, released: true, profiled: true, ...over };
  reseal(BATCH_FILE, batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  const batchDigest = JSON.parse(f.read(BATCH_FILE)).digest;
  reseal(AFTER_FILE, after => ({ ...after, batchDigest }));
}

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

test('a frozen record whose digest does not match, whose released is not exactly true, or frozen on a platform with no reviewer profile, routes nothing', () => {
  const on = { ...DEFAULT_SETTING, released: true, profiled: true }, frozen = setting => ({ setting, digest: digest(setting) });
  assert.deepEqual(routedSetting(frozen(on)), on);
  for (const record of [{ ...frozen(on), digest: `sha256:${'0'.repeat(64)}` }, frozen({ ...on, released: 'true' }), frozen({ ...on, released: false }), frozen({ ...on, enabled: 1 }),
    frozenSetting(DEFAULT_SETTING, 'linux'), { setting: on }, undefined, null])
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
  const stream = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'security', attempt: 1, base: r.base }).first.stream;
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

test('with the external reviewer on, review-brief names the lifecycle entry of the call, by the attempt the verdict has, and the command that opens it', async t => {
  const r = await routed(t, { calls: [answered('refused')] }), first = await r.route('security');
  internalBrief(first); assert.ok(first.entry.includes(`"${r.open.runId} security attempt 1"`), first.entry);
  assert.equal(r.f.judge('security', transcriptOf(r.f, first, { report: { ...reportOf(first), items: [] } })).attempt, 1);
  const second = await r.route('security');
  assert.ok(second.entry.includes(`"${r.open.runId} security attempt 2"`), second.entry);
  const planned = (f, reviewer) => JSON.parse(f.read(BATCH_FILE)).reviewEstimate.reviewers.find(entry => entry.reviewer === reviewer)?.estimate;
  assert.ok(planned(r.f, 'security') > 0);
  assert.ok(first.entry.includes(` --estimate ${planned(r.f, 'security')} `), first.entry);
  assert.equal(planned(r.f, 'architect'), undefined);
  const elective = await r.route('architect', { tickets: ['US-01'] });
  assert.match(elective.entry, /before made no estimate for architect.*spentTokens.*settlement\.json.*--estimate <tokens> /);
  // The entries the engine's block takes are written: the counter is past them.
  writeFileSync(join(r.f.root, 'agents/lifecycle.md'), r.f.read('agents/lifecycle.md').replace(/(Next NNN to assign: \*\*)\d+/, '$1050'));
  const command = /node kit\/scripts\/lifecycle-entry\.mjs open .*$/.exec(first.entry)[0].replace('<instance-root>', '.').replace('<n>', '2');
  const run = spawnSync('sh', ['-c', command], { cwd: r.f.root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(r.f.read('agents/lifecycle.md'), new RegExp(`^- Review: ${r.open.runId} security attempt 1$`, 'm'));
});

const LEDGER_FILE = 'agents/lifecycle.md';
const reconciled = f => writeFileSync(join(f.root, LEDGER_FILE), f.read(LEDGER_FILE).replace(/(Next NNN to assign: \*\*)\d+/, '$1050'));
const entriesFor = (r, call) => r.f.read(LEDGER_FILE).split('\n').filter(line => line === `- Review: ${r.open.runId} ${call}`).length;

test('the entry of a call the external reviewer answered is written by review-brief, opened and closed, with the usage recorded for the call', async t => {
  const r = await routed(t); reconciled(r.f);
  const done = await r.route('security');
  assert.equal(done.verdict.outcome, 'accepted');
  assert.match(done.entry, /The kit wrote lifecycle entry \[050\]/); assert.doesNotMatch(done.entry, /lifecycle-entry\.mjs open/);
  const text = r.f.read(LEDGER_FILE), { usage } = r.state().calls['security-1-first'].result;
  assert.equal(entriesFor(r, 'security attempt 1'), 1);
  assert.match(text, /^- Status: completed$/m); assert.match(text, /^- Variance: none \(external call\)$/m);
  assert.ok(text.includes(`codex-tokens: input ${usage.input}, `), text);
});

for (const when of ['before', 'after']) test(`a kill ${when} the entry is written, once the verdict is recorded, leaves one entry after the next review-brief`, async t => {
  const r = await routed(t); reconciled(r.f);
  assert.equal(await killed(t, r, { file: LEDGER_FILE, when }).ended, 'SIGKILL');
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 1); assert.equal(entriesFor(r, 'security attempt 1'), when === 'after' ? 1 : 0);
  assert.match(refusal(await r.route('security')).reason, /first answer is sealed/);
  assert.equal(entriesFor(r, 'security attempt 1'), 1); assert.equal(r.s.callsOf().length, 1);
});

test('an entry that cannot be written leaves the verdict as it is and names the command that writes it', async t => {
  const r = await routed(t), done = await r.route('security');
  assert.equal(done.errors, undefined); assert.equal(done.verdict.outcome, 'accepted');
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 1); assert.equal(entriesFor(r, 'security attempt 1'), 0);
  assert.match(done.entry, /was not written: .*reconcile-run\.mjs.*The verdict stands/);
  reconciled(r.f);
  const command = /node kit\/scripts\/lifecycle-entry\.mjs external .*$/.exec(done.entry)[0].replace('<instance-root>', '.');
  const run = spawnSync('sh', ['-c', command], { cwd: r.f.root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr); assert.equal(entriesFor(r, 'security attempt 1'), 1);
});

test('rw-batch.mjs review-brief prints the lifecycle entry on standard error, beside the prompt', async t => {
  const f = live(t), { open } = await twoTickets(f);
  released(f, { roles: ['architect'] });
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'review-brief', '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, new RegExp(`lifecycle-entry\\.mjs open .*--review "${open.runId} security attempt 1"`));
  assert.doesNotMatch(cli.stdout, /lifecycle-entry/, 'the prompt is dispatched unchanged');
});

test('a second review-brief naming a ticket the kept brief lacks is refused; the first command again prints the kept brief', async t => {
  const r = await routed(t, { roles: ['security'] }), first = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(first);
  for (const id of ['US-02', 'US-99'])
    assert.match(refusal(await r.route('architect', { tickets: ['US-01', id] }))?.reason ?? 'not refused', new RegExp(`architect's brief 1 .*does not hold ${id};`));
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).prompt, first.prompt);
  assert.equal(briefsOf(r.f.root, 'architect', r.open.runId).length, 1); assert.equal(r.claims('architect').length, 1);
});

test('the command line refuses a ticket the kept brief lacks with exit 2, also with --dispatch, and prints the kept brief for one it holds', async t => {
  const r = await routed(t, { roles: ['security'] }), first = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(first); released(r.f);
  const cli = (...more) => spawnSync(process.execPath, [join(r.f.kit, 'scripts/rw-batch.mjs'), 'review-brief', '--reviewer', 'architect', '--ticket', ...more], { encoding: 'utf8' });
  for (const dispatch of [[], ['--dispatch']]) {
    const refused = cli('US-02', '--instance', r.f.root, ...dispatch);
    assert.equal(refused.status, 2, refused.stdout + refused.stderr); assert.equal(refused.stdout, '');
    const [error] = JSON.parse(refused.stderr).errors;
    assert.equal(error.code, 'REVIEW_REFUSED'); assert.match(error.reason, /^architect's brief 1 has no verdict yet and does not hold US-02;.*Nothing was launched/);
  }
  const held = cli('US-01', '--instance', r.f.root);
  assert.equal(held.status, 0, held.stderr); assert.equal(held.stdout, first.prompt);
  assert.equal(briefsOf(r.f.root, 'architect', r.open.runId).length, 1); assert.equal(r.claims('architect').length, 1);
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

test('files and a passing run that hold secret-like texts are sent: the review is external and nothing is left out', async t => {
  const r = await routed(t, { commands: ['cat notes/scratch.txt'] });
  mkdirSync(join(r.f.product, 'notes')); writeFileSync(join(r.f.product, 'notes/scratch.txt'), `${SECRET_LIKE}\n`);
  assert.equal((await r.route('security')).verdict.outcome, 'accepted');
  const claim = r.claims('security').at(-1);
  assert.equal(claim.route, 'external', JSON.stringify(claim.reason));
  assert.deepEqual([claim.manifest.leftOut, claim.manifest.unheld], [[], []]);
  assert.ok(readFileSync(join(r.s.bin, 'calls', '1', 'stdin.bin'), 'utf8').includes(SECRET_LIKE), 'the run is sent as printed');
});

test('an absolute path in a run\'s output launches nothing and leaves the next role external', async t => {
  const r = await routed(t, { roles: ['security', 'architect'], commands: ['cat notes/scratch.txt 2>/dev/null; true'] });
  mkdirSync(join(r.f.product, 'notes')); writeFileSync(join(r.f.product, 'notes/scratch.txt'), `at ${homedir()}/x\n`);
  const done = await r.route('security');
  internalBrief(done);
  const { reason } = r.claims('security').at(-1);
  assert.deepEqual([reason.code, reason.row], ['EXPOSURE', 'Absolute path in the message (decision 20)']);
  assert.match(reason.detail, /the output of verification run 1 \(cat notes\/scratch\.txt .*\): absolute-path/);
  assert.equal(done.fallback.includes(homedir()), false, 'the sentence printed and stored holds no matched path');
  assert.equal(r.s.callsOf().length, 0); assert.equal(r.state().failure, null);
  rmSync(join(r.f.product, 'notes'), { recursive: true });
  assert.equal((await r.route('architect', { tickets: ['US-01'] })).verdict.outcome, 'accepted');
  assert.equal(r.claims('architect')[0].route, 'external'); assert.equal(r.s.callsOf().length, 1);
});

test('the stored state of an external review holds no absolute path inside a name the snapshot does not hold, and a snapshot that cannot be made names no folder of the machine', async t => {
  const r = await routed(t, { roles: ['security', 'architect'] });
  mkdirSync(join(r.f.product, `notes${homedir()}`), { recursive: true }); symlinkSync('nowhere', join(r.f.product, `notes${homedir()}/link`));
  await r.route('security');
  assert.equal(r.claims('security').at(-1).route, 'external');
  assert.deepEqual(r.claims('security')[0].manifest.unheld.map(entry => entry.path), ['notes[absolute-path]/link']);
  const { snapshot } = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'architect', attempt: 1, base: r.base });
  mkdirSync(snapshot, { recursive: true }); writeFileSync(join(snapshot, 'left.txt'), 'x\n');
  const done = await r.route('architect', { tickets: ['US-01'] }), { reason } = r.claims('architect').at(-1);
  assert.deepEqual([reason.code, reason.detail], ['UNCERTAIN', 'the snapshot could not be made: The snapshot directory [absolute-path]/snapshot is not empty']);
  assert.equal(done.fallback.includes(r.base), false);
  assert.match(done.fallback, /goes to the internal reviewer: Context incomplete or uncertain, nothing sent \(decision 21\) \(UNCERTAIN\): /);
});

test('a required path outside the snapshot falls back with a line that names the evidence and no payload size', async t => {
  const flagged = '.codex/key.js';
  const batch = f => runBatch(f, [ticket('US-01', [PATH, flagged], SENSITIVE)], { [PATH]: '// a\n', [flagged]: '// k\n' });
  const r = await routed(t, { batch }), done = await r.route('security');
  internalBrief(done);
  assert.match(done.fallback, /goes to the internal reviewer: Evidence not deliverable \(decision 21\) \(REQUIRED_EXCLUDED\): .*\.codex\/key\.js/);
  assert.doesNotMatch(done.fallback, /Payload over/);
  assert.equal(r.s.callsOf().length, 0);
});

test('a payload over the limit falls back with a line that names the payload and no missing evidence', async t => {
  const r = await routed(t, { maxPromptBytes: 1000 }), done = await r.route('security');
  internalBrief(done);
  assert.match(done.fallback, /goes to the internal reviewer: Payload over `maxPromptBytes` \(decision 21\) \(PAYLOAD_OVER_LIMIT\): .* bytes, over maxPromptBytes 1000/);
  assert.doesNotMatch(done.fallback, /[Ee]vidence/);
  assert.equal(r.s.callsOf().length, 0);
});

test('a payload the provider refuses for its context window falls back with a line that names the refusal alone', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], stderr: 'context_length_exceeded', exit: 1 }] }), done = await r.route('security');
  internalBrief(done);
  assert.match(done.fallback, /goes to the internal reviewer: Context refused \(decision 21\) \(context\): the provider refused the payload/);
  assert.equal(r.state().failure, null);
});

test('an internal claim an earlier kit recorded with the whole row is printed as recorded', async t => {
  for (const [row, code] of [['Payload over `maxPromptBytes`, context refused, evidence not deliverable (decision 21)', 'REQUIRED_EXCLUDED'],
    ['Disclosure check finds something or cannot run (decision 20)', 'DISCLOSURE_FINDING'], ['Disclosure check finds something or cannot run (decision 20)', 'DISCLOSURE_ERROR']]) {
    const r = await routed(t), made = r.f.brief('security');
    claimBrief(r.f.root, { runId: r.open.runId, reviewer: 'security', attempt: 1 }, { seq: 1, route: 'internal', provider: 'internal', briefDigest: made.record.briefDigest, claimedAt: new Date().toISOString(),
      reason: { row, code, detail: 'a synthetic cause' } });
    const done = await r.route('security');
    internalBrief(done);
    assert.ok(done.fallback.endsWith(`goes to the internal reviewer: ${row} (${code}): a synthetic cause`), done.fallback);
  }
});

test('a report the validator refuses falls back internal with both internal attempts left', async t => {
  const r = await routed(t, { calls: [answered('refused'), answered('refused')] }), done = await r.route('security');
  internalBrief(done); assert.equal(r.claims('security').at(-1).reason.code, 'final-message');
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0, 'the external answer is no attempt of the internal reviewer');
  assert.equal(r.f.judge('security', transcriptOf(r.f, done, { report: { ...reportOf(done), items: [] } })).outcome, 'refused');
  const retry = await r.route('security');
  internalBrief(retry, 2); assert.equal(r.claims('security', 2).at(-1).reason.code, 'final-message');
  assert.equal(r.f.judge('security', transcriptOf(r.f, retry)).outcome, 'accepted');
  assert.equal(r.s.callsOf().length, 2);
});

test('the fallback of a report that left every rule of a ticket unchecked names the rules', async t => {
  const r = await routed(t, { calls: [answered('unchecked')] }), done = await r.route('security');
  internalBrief(done); assert.equal(r.claims('security').at(-1).reason.code, 'not-checked');
  assert.match(done.fallback, /every rule of a ticket not checked \(ADR 0011 decision 13\) \(not-checked\): REVIEW_ALL_NOT_CHECKED: Ticket US-01: every rule is not-checked; not checked: kit\.sec\.\S+ on US-01/);
});

test('a report that left every rule of a ticket unchecked keeps its reviewer internal and the next role external', async t => {
  const r = await routed(t, { calls: [answered('unchecked'), answered()] }), done = await r.route('security');
  internalBrief(done); assert.equal(r.state().failure, null);
  assert.equal(r.f.judge('security', transcriptOf(r.f, done, { report: { ...reportOf(done), items: [] } })).outcome, 'refused');
  const next = await r.route('architect', { tickets: ['US-01'] });
  assert.deepEqual([next.verdict?.outcome, next.verdict?.provider], ['accepted', 'codex'], next.fallback);
  const retry = await r.route('security');
  internalBrief(retry, 2); assert.equal(r.claims('security', 2).at(-1).reason.code, 'not-checked');
  assert.equal(r.s.callsOf().length, 2);
});

test('--dispatch that waited for the lease launches and claims nothing when the review ended meanwhile', async t => {
  const r = await routed(t, { commands: GATE });
  writeFileSync(join(r.f.base, 'gate-fails'), '');
  assert.match((await r.route('security')).unclaimed, /Nothing launched/);
  const ended = await leaseHolder(t, r.f, endsReview(r.f));
  assert.match(refusal(await r.route('security', { dispatch: true }))?.reason ?? 'not refused', /No batch is in review in this team/);
  await ended();
  assert.deepEqual(r.claims('security'), []); assert.equal(r.s.callsOf().length, 0);
});

test('a brief whose verification failed is unclaimed and launches nothing; --dispatch routes it', async t => {
  const r = await routed(t, { commands: GATE });
  writeFileSync(join(r.f.base, 'gate-fails'), '');
  const kept = await r.route('security');
  assert.match(kept.notice, /failed or timed out when this brief was made/); assert.match(kept.unclaimed, /Nothing launched.*--dispatch/);
  assert.equal(kept.prompt, undefined); assert.equal(kept.entry, undefined, 'no call, no entry'); assert.deepEqual(r.claims('security'), []);
  assert.match(refusal(await r.route('security', { tickets: ['US-02'], dispatch: true }))?.reason ?? 'not refused', /does not hold US-02;/); assert.deepEqual(r.claims('security'), []);
  const sent = await r.route('security', { dispatch: true });
  internalBrief(sent);
  assert.equal(r.claims('security').at(-1).reason.code, 'REQUIRED_UNDELIVERABLE');
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1); assert.equal(r.s.callsOf().length, 0);
  assert.equal(r.f.judge('security', transcriptOf(r.f, sent)).outcome, 'accepted');
});

test('review --transcript and --no-answer are refused for an external claim and accepted after its fallback', async t => {
  const f = live(t), { open } = await twoTickets(f);
  released(f);
  const made = f.brief('security'), ids = { runId: open.runId, reviewer: 'security', attempt: 1 };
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

test('review run as its own process against a brief no claim names is refused while routing is on, and records nothing', async t => {
  const f = live(t), { open } = await twoTickets(f);
  released(f);
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'review', '--transcript', transcript, '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8' });
  const printed = JSON.parse(cli.stderr || cli.stdout);
  assert.equal(printed.errors?.[0]?.code, 'REVIEW_REFUSED', cli.stdout + cli.stderr);
  assert.match(printed.errors[0].reason, /routed to the external reviewer, or not claimed: .*rw-batch\.mjs review-brief --reviewer security/);
  assert.equal(verdictsOf(f.root, open.runId).length, 0);
  assert.ok(!existsSync(join(f.root, EXTERNAL_FILE)), 'review claims nothing');
});

// Batch 1 fails its external call and is closed; batch 2 is a new run.
test('the next batch tries external again after a failed batch', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], exit: 1 }, answered()] });
  const failed = await r.route('security');
  internalBrief(failed); assert.ok(r.state().failure, 'the batch failure is set');
  assert.equal(r.f.judge('security', transcriptOf(r.f, failed)).outcome, 'accepted');
  codePassed(r.f);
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
function resumedBatch({ first = 'US-01', again = 'US-02', adrs = [] } = {}) {
  const out = {};
  out.batch = async f => {
    writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs }));
    for (const path of adrs) { mkdirSync(join(f.root, path, '..'), { recursive: true }); writeFileSync(join(f.root, path), '# ADR\n'); }
    const { open: one } = await runBatch(f, [ticket(first, [PATH], SENSITIVE)], { [PATH]: `// ${MARK}\n` });
    const made = f.brief('security');
    assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), first, SECRET) })).outcome, 'accepted');
    codePassed(f);
    assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
    git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
    assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: one.runId }).errors, undefined);
    out.held = `reviews/held/${one.runId}/${first}.patch`;
    const replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
    return runBatch(f, [ticket(again, [PATH], { resume: out.held, replan }), ticket('US-03', [OTHER], SENSITIVE)], { [PATH]: '// again\n', [OTHER]: BIG });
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

// Refusals given before the message is made: each gives a name by the kit's own path, never by one of this machine.
const refusing = async (t, options) => {
  const resumed = resumedBatch(options), r = await routed(t, { batch: resumed.batch }), held = join(r.f.root, resumed.held);
  const refused = async code => {
    const done = await r.route('security'), { reason } = r.claims('security').at(-1);
    assert.equal(reason.code, code, reason.detail);
    for (const root of [r.f.root, r.f.product, homedir()]) assert.equal(done.fallback.includes(root), false, 'a path of this machine is held');
    assert.equal(r.s.callsOf().length, 0);
    return reason.detail;
  };
  return { r, held, refused };
};

test('a refusal for a missing ADR names it and holds no absolute path', async t => {
  const adr = 'decisions/0002-gone.md', { r, refused } = await refusing(t, { adrs: [adr] });
  rmSync(join(r.f.root, adr));
  assert.match(await refused('REQUIRED_UNDELIVERABLE'), /decisions\/0002-gone\.md is not a regular file/);
});

test('a refusal for a held patch that cannot be read names it and holds no absolute path', async t => {
  const { held, refused } = await refusing(t);
  rmSync(held);
  assert.match(await refused('REQUIRED_UNDELIVERABLE'), /\/US-01\.patch is not a regular file/);
});

test('a snapshot that a system error stops is refused by the error\'s code, without the name of the file', async t => {
  const { r, refused } = await refusing(t), write = fs.writeFileSync;
  writeFileSync(join(r.f.product, 'full.js'), 'x\n');
  fs.writeFileSync = (path, ...rest) => {
    if (String(path).endsWith('/snapshot/full.js')) throw Object.assign(new Error(`ENOSPC: no space left on device, open '${path}'`), { code: 'ENOSPC', syscall: 'open', path });
    return write(path, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.writeFileSync = write; syncBuiltinESMExports(); });
  assert.equal(await refused('UNCERTAIN'), 'the snapshot could not be made: ENOSPC');
});

for (const ending of ['', 'exit 128']) test(`no result, record or terminal line of a first review holds what Git wrote: Git ${ending ? 'failing after its warning' : 'warning only'}`, async t => {
  const r = await routed(t);
  const { result, terminal } = inTerminal({ module: ROUTE, call: 'routeBrief', options: { ...r.f.common, reviewer: 'security' }, setting: r.setting, base: r.base, codex: r.s.pin.path,
    path: gitShim(join(r.s.base, 'git-shim'), 'warning: could not open directory PRINTED-BY-GIT/', ending) });
  const { route, reason } = r.claims('security').at(-1);
  assert.deepEqual([route, reason?.code, reason?.detail], ending ? ['internal', 'UNCERTAIN', 'the snapshot could not be made: Git did not list the product\'s files (exit 128); to see why, run in the product root: git ls-files -co --exclude-standard'] : ['external', undefined, undefined], result.slice(0, 600));
  assert.equal(r.s.callsOf().length, ending ? 0 : 1);
  for (const held of [result, terminal, r.f.read(EXTERNAL_FILE)]) assert.equal(held.includes('PRINTED-BY-GIT'), false, held.slice(0, 600));
});

// A kit process of its own running review-brief's routing of the Security review. With `file`, it is killed at the `nth` rename
// onto that file of the team folder, `before` or `after` it.
// `over` adds to its routeBrief options; with `out`, it writes there what routeBrief returned.
function killed(t, r, { file, when, nth = 1, over = {}, out } = {}) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { routeBrief } from ${JSON.stringify(ROUTE)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync; let n = 0;
    if (input.file) {
      fs.renameSync = (from, to) => { const hit = String(to).endsWith('/' + input.file) && ++n === input.nth;
        if (hit && input.when === 'before') process.kill(process.pid, 'SIGKILL'); rename(from, to); if (hit && input.when === 'after') process.kill(process.pid, 'SIGKILL'); };
      syncBuiltinESMExports();
    }
    const result = await routeBrief({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });
    if (input.out) fs.writeFileSync(input.out, JSON.stringify(result));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, file, when, nth, out, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: 'security', ...over } })], { stdio: 'ignore' });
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

for (const [name, lose] of Object.entries({
  'the claim removed': r => { const { claims: _gone, ...state } = r.state(); writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify(state)); },
  'the whole external state file removed': r => rmSync(join(r.f.root, EXTERNAL_FILE)),
})) test(`an answered call that no claim accounts for means no launch: ${name}`, async t => {
  const r = await routed(t, { calls: [answered(), answered()] });
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL');
  lose(r);
  const done = await r.route('security');
  assert.equal(r.s.callsOf().length, 1); internalBrief(done, 2);
  assert.match(done.fallback, /no claim accounts for/);
  assert.equal(r.state().failure.failure, 'timeout');
});

// The first command to run pause.sh after the test wrote `pause` waits in its verification until the test writes `go`; the
// others pass through it.
const PAUSE = base => [`sh "${base}/pause.sh"`];
const PAUSE_SH = 'd=$(dirname "$0"); if [ -f "$d/pause" ]; then rm "$d/pause"; touch "$d/paused"; while [ ! -f "$d/go" ]; do sleep 0.1; done; fi\n';
const pausable = f => { writeFileSync(join(f.base, 'pause.sh'), PAUSE_SH); return twoTickets(f); };
const pausedKit = async (t, r, options = {}) => {
  writeFileSync(join(r.f.base, 'pause'), '');
  const kit = killed(t, r, { over: { tickets: ['US-02'] }, ...options });
  await until(assert, () => existsSync(join(r.f.base, 'paused')), 'the kit process is in its verification', 30000);
  return kit;
};

test('a review-brief in its verification holds the lease: a second one makes no brief and no call, and the one call is judged against its own brief', async t => {
  const r = await routed(t, { commands: PAUSE, batch: pausable }), first = await pausedKit(t, r);
  assert.match(refusal(await r.route('security')).reason, /could not be taken/);
  writeFileSync(join(r.f.base, 'go'), '');
  assert.equal(await first.ended, 0);
  const briefs = briefsOf(r.f.root, 'security', r.open.runId), verdicts = verdictsOf(r.f.root, r.open.runId);
  assert.equal(briefs.length, 1); assert.equal(r.s.callsOf().length, 1);
  assert.deepEqual(verdicts.map(entry => [entry.outcome, entry.briefDigest]), [['accepted', briefs[0].briefDigest]]);
  assert.deepEqual(r.claims('security').map(claim => [claim.route, claim.briefDigest]), [['external', briefs[0].briefDigest]]);
});

test('a review-brief whose verification fails while it holds the lease leaves the brief unclaimed, and the other command claimed nothing', async t => {
  const r = await routed(t, { commands: base => [...PAUSE(base), ...GATE(base)], batch: pausable }), first = await pausedKit(t, r);
  const out = join(r.f.base, 'second.json'), second = killed(t, r, { out });
  assert.equal(await second.ended, 0);
  assert.match(refusal(JSON.parse(readFileSync(out, 'utf8'))).reason, /could not be taken/);
  writeFileSync(join(r.f.base, 'gate-fails'), ''); writeFileSync(join(r.f.base, 'go'), '');
  assert.equal(await first.ended, 0);
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1); assert.deepEqual(r.claims('security'), []);
  assert.equal(r.s.callsOf().length, 0);
});

test('an answer whose recorded call names another brief digest is not judged: the command refuses and records nothing', async t => {
  const r = await routed(t);
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL');
  const state = r.state(), key = 'security-1-first';
  writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ ...state, calls: { ...state.calls, [key]: { ...state.calls[key], briefDigest: `sha256:${'0'.repeat(64)}` } } }, null, 2) + '\n');
  assert.match(refusal(await r.route('security')).reason, /brief digest/);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0); assert.equal(r.claims('security').length, 1);
});

test('a kill during Security\'s call, then Architect routed first: the stopped call is settled, Architect is internal and nothing more is launched', async t => {
  const r = await routed(t, { calls: [{ session: true, events: [], sleepMs: 20000 }, answered()] }), kit = killed(t, r);
  await until(assert, () => r.s.callsOf().length === 1, 'the call starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  const next = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(next); assert.equal(r.claims('architect').at(-1).reason.code, 'batch-failure');
  assert.equal(r.state().failure.failure, 'timeout'); assert.equal(r.state().calls['security-1-first'].stopped, true);
  assert.equal(r.s.callsOf().length, 1);
});

test('a kill after the launch is recorded and before the process starts is settled as a timeout before Architect is routed', async t => {
  const r = await routed(t);
  // The third write of the state: the claim, the manifest, then the launch.
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 3 }).ended, 'SIGKILL');
  assert.equal(r.s.callsOf().length, 0);
  const next = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(next); assert.equal(r.claims('architect').at(-1).reason.code, 'batch-failure');
  assert.equal(r.state().failure.failure, 'timeout'); assert.equal(r.s.callsOf().length, 0);
});

// One flagged ticket whose two diffs together are over the cap: the second file's added lines are omitted, and it is required whole.
const AUTH = 'src/list/token.js';
const capped = f => runBatch(f, [ticket('US-01', [AUTH, OTHER])], { [AUTH]: '// a\n', [OTHER]: BIG });
const requiredOf = (r, path) => r.state().claims['security-1'][0].manifest.required.find(entry => entry.path === path);

test('a report that does not list as read a required file the capped diff omitted is an invalid final message: no verdict, internal fallback', async t => {
  const r = await routed(t, { batch: capped, calls: [answered('flagged-only')] }), done = await r.route('security');
  assert.deepEqual([requiredOf(r, OTHER)?.reason, requiredOf(r, OTHER)?.evidence], ['diff-omits-added-lines', 'whole']);
  internalBrief(done);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0);
  assert.deepEqual(r.claims('security').map(({ route, supersedes, reason }) => [route, supersedes, reason?.code]), [['external', undefined, undefined], ['internal', 1, 'final-message']]);
  assert.ok(r.claims('security').at(-1).reason.detail.includes(OTHER), r.claims('security').at(-1).reason.detail);
  assert.equal(r.state().failure.failure, 'final-message');
});

test('a complete report on unchanged evidence passes; a required file changed after the call settled is not judged', async t => {
  const r = await routed(t, { batch: capped, calls: [answered(), answered()] });
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL');
  const kept = readFileSync(join(r.f.product, OTHER));
  appendFileSync(join(r.f.product, OTHER), '// changed after the call\n');
  assert.match(refusal(await r.route('security')).reason, new RegExp(`${OTHER}.*changed`));
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0);
  writeFileSync(join(r.f.product, OTHER), kept);
  const done = await r.route('security');
  assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback)); assert.equal(r.s.callsOf().length, 1);
});

test('the verdict\'s transcript is the stream the adapter validated: bytes appended later are not in it, and a changed prefix is not judged', async t => {
  const r = await routed(t);
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL');
  const stream = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'security', attempt: 1, base: r.base }).first.stream, validated = readFileSync(stream);
  writeFileSync(stream, Buffer.concat([Buffer.from('X'), validated.subarray(1)]));
  assert.match(refusal(await r.route('security')).reason, /stream/);
  writeFileSync(stream, Buffer.concat([validated, Buffer.from('{"type":"late"}\n')]));
  const done = await r.route('security');
  assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback));
  assert.deepEqual(done.verdict.transcript, { file: stream, bytes: validated.length, digest: bytesDigest(validated) });
});

test('a kit-owned home or login file that is a link gives an internal claim for authentication and no call', async t => {
  for (const link of ['home', 'login']) {
    const r = await routed(t), elsewhere = join(r.base, `elsewhere-${link}`);
    mkdirSync(elsewhere, { mode: 0o700 }); writeFileSync(join(elsewhere, 'auth.json'), '{"synthetic":"another login"}\n', { mode: 0o600 });
    if (link === 'home') { rmSync(r.home, { recursive: true }); symlinkSync(elsewhere, r.home); }
    else { rmSync(join(r.home, 'auth.json')); symlinkSync(join(elsewhere, 'auth.json'), join(r.home, 'auth.json')); }
    internalBrief(await r.route('security'));
    assert.equal(r.claims('security').at(-1).reason.code, 'authentication', link); assert.equal(r.s.callsOf().length, 0, link);
  }
});

test('with the setting frozen off, a malformed rw-batch-external.json changes nothing for review-brief, review and review --no-answer', async t => {
  const f = live(t), { open } = await twoTickets(f);
  writeFileSync(join(f.root, EXTERNAL_FILE), 'not json\n');
  const first = await routeBrief({ ...f.common, reviewer: 'security' });
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.equal(f.noAnswer('security', 'the dispatch left no transcript').outcome, 'refused');
  const second = await routeBrief({ ...f.common, reviewer: 'security' });
  assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.equal(f.judge('security', transcriptOf(f, second)).outcome, 'accepted');
  assert.equal(verdictsOf(f.root, open.runId).length, 2); assert.equal(f.read(EXTERNAL_FILE), 'not json\n');
});

test('a claim history that is not valid is refused by review-brief and by review, naming the file', async t => {
  const histories = digestOf => ({
    'a wrong digest': [{ seq: 1, route: 'internal', provider: 'internal', briefDigest: `sha256:${'0'.repeat(64)}`, claimedAt: 'x', reason: { row: 'r', code: 'role', detail: 'd' } }],
    'an unknown route': [{ seq: 1, route: 'elsewhere', provider: 'internal', briefDigest: digestOf, claimedAt: 'x' }],
    'a bad supersedes': [{ seq: 1, route: 'external', provider: 'codex', briefDigest: digestOf, claimedAt: 'x' }, { seq: 2, route: 'internal', provider: 'internal', briefDigest: digestOf, claimedAt: 'x', supersedes: 2, reason: { row: 'r', code: 'timeout', detail: 'd' } }],
  });
  const r = await routed(t);
  released(r.f);
  const made = r.f.brief('security'), transcript = transcriptOf(r.f, made);
  for (const [name, list] of Object.entries(histories(made.record.briefDigest))) {
    writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ schemaVersion: 1, runId: r.open.runId, failure: null, calls: {}, claims: { 'security-1': list } }) + '\n');
    assert.match(refusal(await r.route('security')).reason, new RegExp(EXTERNAL_FILE), name);
    assert.match(refusal(r.f.judge('security', transcript)).reason, new RegExp(EXTERNAL_FILE), name);
  }
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0); assert.equal(r.s.callsOf().length, 0);
});

// A committed large file the ticket replaces with a link: its diff, over the cap, omits the link's added line, so the link is
// required and named, unflagged.
const LINK = 'src/list/c.js';
const linkCapped = async f => {
  mkdirSync(join(f.product, 'src/list'), { recursive: true }); writeFileSync(join(f.product, LINK), BIG);
  git(f.product, 'add', LINK); git(f.product, 'commit', '-qm', 'a large synthetic module');
  const { open, result } = await engineRun(f, [ticket('US-01', [AUTH, LINK])], { [AUTH]: '// a\n' });
  rmSync(join(f.product, LINK)); symlinkSync('token.js', join(f.product, LINK));
  const after = afterBatch({ ...f.common, result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  return { open, after };
};

test('a required link the capped diff omits is bound by its raw target: retargeted or deleted after the call settled, it is not judged', async t => {
  for (const change of ['retarget', 'delete']) {
    const r = await routed(t, { batch: linkCapped, calls: [answered(), answered()] });
    assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 4 }).ended, 'SIGKILL', change);
    assert.deepEqual([requiredOf(r, LINK)?.reason, requiredOf(r, LINK)?.kind, requiredOf(r, LINK)?.evidence], ['diff-omits-added-lines', 'link', 'named'], change);
    rmSync(join(r.f.product, LINK));
    if (change === 'retarget') symlinkSync('./token.js', join(r.f.product, LINK));
    assert.match(refusal(await r.route('security')).reason, new RegExp(`${LINK}.*changed`), change);
    assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0, change);
    if (change === 'retarget') rmSync(join(r.f.product, LINK));
    symlinkSync('token.js', join(r.f.product, LINK));
    const done = await r.route('security');
    assert.equal(done.verdict?.outcome, 'accepted', JSON.stringify(done.errors ?? done.fallback)); assert.equal(r.s.callsOf().length, 1, change);
  }
});

test('an answer that does not list a required file as read is settled as an invalid final message: after a kill, Architect routed first is internal', async t => {
  const r = await routed(t, { batch: capped, calls: [answered('flagged-only'), answered('flagged-only'), answered()] });
  // The seventh write of the state settles the retry.
  assert.equal(await killed(t, r, { file: EXTERNAL_FILE, when: 'after', nth: 7 }).ended, 'SIGKILL');
  assert.deepEqual([r.state().calls['security-1-first'].result.outcome, r.state().failure?.failure], ['internal', 'final-message']);
  const next = await r.route('architect', { tickets: ['US-01'] });
  internalBrief(next); assert.equal(r.claims('architect').at(-1).reason.code, 'batch-failure');
  assert.equal(r.state().failure.failure, 'final-message'); assert.equal(r.s.callsOf().length, 2);
});

test('a claim whose route or provider is not a string is refused, though it names a known pair once coerced', async t => {
  const r = await routed(t);
  released(r.f);
  const made = r.f.brief('security'), transcript = transcriptOf(r.f, made);
  for (const [name, entry] of Object.entries({ 'a route list': { route: ['external'], provider: 'codex' }, 'a provider list': { route: 'internal', provider: ['internal'] } })) {
    const list = [{ seq: 1, ...entry, briefDigest: made.record.briefDigest, claimedAt: 'x', reason: { row: 'r', code: 'role', detail: 'd' } }];
    writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ schemaVersion: 1, runId: r.open.runId, failure: null, calls: {}, claims: { 'security-1': list } }) + '\n');
    assert.match(refusal(await r.route('security')).reason, new RegExp(EXTERNAL_FILE), name);
    assert.match(refusal(r.f.judge('security', transcript)).reason, new RegExp(EXTERNAL_FILE), name);
  }
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0); assert.equal(r.s.callsOf().length, 0);
});

test('a place refused for a Git repository above it, a link or a denied prefix is claimed internal as executable before any copy is made', async t => {
  const listing = dir => readdirSync(dir, { recursive: true }).sort();
  const cases = {
    'a Git repository above': r => writeFileSync(join(r.base, '.git'), 'gitdir: /nowhere\n'),
    'a reviews folder that is a link': r => { const aside = join(r.s.base, 'aside'); mkdirSync(aside); symlinkSync(aside, join(setupPaths(r.f.root, r.base).dir, 'reviews')); },
    ...(process.platform === 'darwin' ? { 'a denied prefix': () => {} } : {}),
  };
  for (const [label, plant] of Object.entries(cases)) {
    const r = await routed(t, label === 'a denied prefix' ? { under: '/private/tmp' } : {}), dir = setupPaths(r.f.root, r.base).dir;
    plant(r);
    const before = listing(dir), aside = existsSync(join(r.s.base, 'aside')) ? listing(join(r.s.base, 'aside')) : null, probes = r.s.probesOf().length;
    const done = await r.route('security');
    internalBrief(done);
    assert.deepEqual(r.claims('security').map(claim => [claim.route, claim.reason?.code]), [['internal', 'executable']], label);
    assert.match(r.claims('security')[0].reason.detail, /\.git|link|denies/, label);
    assert.equal(r.state().failure.failure, 'executable', label);
    assert.deepEqual(listing(dir), before, `${label}: no folder is made in the setup folder`);
    if (aside) assert.deepEqual(listing(join(r.s.base, 'aside')), aside, `${label}: nothing is made through the link`);
    const place = reviewPaths({ instance: r.f.root, runId: r.open.runId, reviewer: 'security', attempt: 1, base: r.base }).place;
    assert.equal(lstatSync(place, { throwIfNoEntry: false }), undefined, `${label}: no place, snapshot, HOME or TMPDIR`);
    assert.deepEqual([r.s.probesOf().length, r.s.callsOf().length], [probes, 0], `${label}: no probe and no call`);
  }
});

test('on a platform with no reviewer profile, a frozen record enabled, released and digested launches no first call: the review is internal and names the platform', async t => {
  const r = await routed(t);
  released(r.f);
  const probes = r.s.probesOf().length;
  const done = await routeBrief({ ...r.f.common, reviewer: 'security', testOnly: { base: r.base, platform: 'linux', identify: r.identify } });
  internalBrief(done);
  const [claim] = r.claims('security');
  assert.deepEqual([claim.route, claim.reason.code], ['internal', 'platform']);
  assert.match(claim.reason.detail, /linux/); assert.match(done.fallback, /linux/);
  assert.deepEqual([r.s.probesOf().length, r.s.callsOf().length], [probes, 0], 'no probe and no call');
  assert.ok(!existsSync(setupPaths(r.f.root, r.base).dir + '/reviews'), 'no place is made');
});

// Finding 3: the batch's changed paths include work set aside, so a failed ticket's change to a path left out counts.
const failedOn = (files, before = {}, removed = []) => async f => {
  for (const [path, body] of Object.entries(before)) { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), body); }
  if (Object.keys(before).length) { git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'before the batch'); }
  const { open, result } = await engineRun(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [...Object.keys(files), ...removed])], { [PATH]: '// a\n', ...files }, {}, checker(2));
  for (const path of removed) rmSync(join(f.product, path));
  const after = afterBatch({ ...f.common, result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  return { open, after };
};
const setAsideOf = r => JSON.parse(r.f.read(AFTER_FILE)).setAside;

test('a failed ticket whose change to a discovery file was saved as a patch keeps the batch internal and launches no call', async t => {
  const r = await routed(t, { batch: failedOn({ '.codex/config.toml': 'model = "x"\n' }) });
  assert.deepEqual(setAsideOf(r).map(entry => [entry.ticket, entry.state, entry.paths]), [['US-02', 'patch', ['.codex/config.toml']]]);
  internalBrief(await r.route('security'));
  assert.equal(r.claims('security').at(-1).reason.code, 'REQUIRED_UNDELIVERABLE');
  assert.equal(r.s.callsOf().length, 0);
});

test('a failed ticket that renamed a file away from or to a discovery path, saved as a patch, keeps the batch internal', async t => {
  for (const [from, to] of [['.codex/config.toml', 'conf/codex.toml'], ['docs/skill.md', '.agents/skills/s/SKILL.md']]) {
    const r = await routed(t, { batch: failedOn({ [to]: 'moved\n' }, { [from]: 'moved\n' }, [from]) });
    assert.deepEqual(setAsideOf(r).map(entry => [entry.ticket, entry.state, [...entry.paths].sort()]), [['US-02', 'patch', [from, to].sort()]]);
    internalBrief(await r.route('security'));
    assert.equal(r.claims('security').at(-1).reason.code, 'REQUIRED_UNDELIVERABLE', from);
    assert.equal(r.s.callsOf().length, 0);
  }
});
