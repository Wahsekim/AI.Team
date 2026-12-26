// ADR 0012 decisions 8 to 10 and 22: the external reviewer's second answer. An objection to a review whose first answer came
// from the external reviewer continues the same thread once, with the kit's checked message; `review` with no transcript
// judges the settled call. A continuation that fails, or is never launched, escalates every contested finding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { EXTERNAL_FILE, reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { briefsOf, verdictsOf } from '../src/router-worker/review-judge.mjs';
import { VERDICTS_FILE } from '../src/router-worker/batch-files.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, refusal } from './fixtures/router-worker/review.mjs';
import { sealedReview, contest } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until, THREAD, OTHER } from './support/codex-harness.mjs';
import { FRESH } from './support/second-answer.mjs';
import { gitShim, inTerminal } from './support/git-shim.mjs';

const EXTERNAL = fileURLToPath(new URL('../src/router-worker/review-external.mjs', import.meta.url));
const ROUTE_ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const SECOND_ANSWER = fileURLToPath(new URL('./support/second-answer.mjs', import.meta.url));
const PATH = 'src/list/a.js', OTHER_PATH = 'src/list/b.js', KEY = 'src/server.key', SENSITIVE = { riskFlags: ['payments'] };
const first = variant => ({ session: true, events: turn(), answer: { module: ROUTE_ANSWER, variant } });
const second = (answers, extra = {}) => ({ session: true, events: turn(), answer: { module: SECOND_ANSWER, variant: { answers, ...extra } } });
const passing = { session: true, events: turn(), answer: { module: ROUTE_ANSWER, variant: 'pass' } };
const twoTickets = f => runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [OTHER_PATH])], { [PATH]: '// a\n', [OTHER_PATH]: '// b\n' });
const objectionOf = (ids, path = PATH) => ({ contested: ids.map(id => contest(id, { evidence: [{ path, lines: [1, 1] }] })) });
const ids = n => Array.from({ length: n }, (_, i) => `S-US-01-${i + 1}`);

// A batch in review whose Security review was routed to the fake codex and sealed with `high` HIGH findings ('high' or
// 'highs'); `calls` are the fake's later calls, the continuation first.
async function sealedExternal(t, { high = 'high', calls = [], batch = twoTickets, commands, alter } = {}) {
  const f = live(t, commands ? { commands } : {});
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const ran = await batch(f);
  const s = setup(t, [{ ...first(high), ...(alter ? { alter } : {}) }, ...calls]), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles: ['security', 'architect'], timeoutSeconds: 60, released: true, profiled: true };
  const testOnly = { setting, base, platform: 'darwin', identify: candidate => candidate.equals(bytes) };
  const routed = await routeBrief({ ...f.common, reviewer: 'security', testOnly });
  assert.equal(routed.verdict?.provider, 'codex', JSON.stringify(routed.errors ?? routed.fallback));
  const paths = reviewPaths({ instance: f.root, runId: ran.open.runId, reviewer: 'security', attempt: 1, base });
  return { f, s, home, setting, base, testOnly, paths, open: ran.open, verdict: routed.verdict,
    route: (reviewer, over = {}) => routeBrief({ ...f.common, reviewer, ...over, testOnly }),
    object: objection => objectExternal({ ...f.common, reviewer: 'security', objection, testOnly }),
    judge: (accept = []) => judgeExternalSecond({ ...f.common, reviewer: 'security', accept }),
    kept: () => JSON.parse(f.read(VERDICTS_FILE)), state: () => JSON.parse(f.read(EXTERNAL_FILE)),
    results: () => f.lines('reviews/findings.jsonl').map(line => [line.id, line.result]) };
}
const finalAs = (judged, event) => { assert.equal(judged.errors, undefined, JSON.stringify(judged.errors)); assert.equal(judged.finalizes, event, JSON.stringify(judged)); };
const unresolved = (r, judged, contested, why) => {
  finalAs(judged, 'no-second-answer');
  assert.deepEqual(r.results().filter(([id]) => contested.includes(id)), contested.map(id => [id, 'escalated']));
  for (const line of r.f.lines('reviews/findings.jsonl').filter(entry => contested.includes(entry.id))) assert.match(line.rationale.reason, why);
};

test('an objection to an external review reaches the same thread with the checked bytes, and withdrawn, lowered and kept give decision 9\'s results', async t => {
  const r = await sealedExternal(t, { high: 'highs', calls: [second(['withdrawn', 'lowered', 'kept'])] });
  const objected = await r.object(objectionOf(ids(3)));
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.equal(objected.second.outcome, 'answered', JSON.stringify(objected.second));
  const calls = r.s.callsOf();
  assert.equal(calls.length, 2); assert.equal(calls[1].argv.at(-2), THREAD, 'the first call\'s thread is resumed');
  assert.ok(readFileSync(join(r.s.bin, 'calls', '2', 'stdin.bin')).equals(readFileSync(objected.file)), 'the objection message is sent as the kit wrote it');
  assert.equal(r.kept().reviews.security.state, 'objected', 'the review stays objected until the answer is judged');
  assert.equal(r.state().calls['security-1-second'].result.outcome, 'answered');
  const judged = await r.judge();
  finalAs(judged, 'second-answer');
  assert.deepEqual(r.results(), [['S-US-01-1', 'withdrawn'], ['S-US-01-2', 'lowered'], ['S-US-01-3', 'escalated']]);
  assert.deepEqual(judged.tickets.map(item => [item.id, item.verdict]), [['US-01', 'held-for-owner']]);
  const stream = readFileSync(r.paths.second.stream);
  assert.deepEqual(judged.answerTranscript, { file: r.paths.second.stream, bytes: stream.length, digest: bytesDigest(stream) });
  assert.match(r.f.lines('reviews/findings.jsonl')[2].rationale.reason, /the reviewer kept it/);
  assert.equal(r.s.callsOf().length, 2);
});

test('an objection quoting a path outside the snapshot escalates every contested finding and launches nothing', async t => {
  const r = await sealedExternal(t, { batch: f => {
    mkdirSync(join(f.product, 'src'), { recursive: true }); writeFileSync(join(f.product, KEY), 'a placeholder, not a key\n');
    git(f.product, 'add', KEY); git(f.product, 'commit', '-qm', 'a file the snapshot leaves out');
    return twoTickets(f);
  } });
  const objected = await r.object(objectionOf(ids(1), KEY));
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*outside the snapshot/);
  assert.equal(r.s.callsOf().length, 1);
});

test('another thread or a changed rollout escalates as unresolved', async t => {
  for (const [step, why] of [[{ ...second(['withdrawn']), events: turn(OTHER) }, /^continuation refused: .*thread/], [{ ...second(['withdrawn']), rollout: 'still' }, /^continuation refused: .*rollout/]]) {
    const r = await sealedExternal(t, { calls: [step] });
    assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'unaccepted');
    unresolved(r, await r.judge(), ids(1), why);
    assert.equal(r.s.callsOf().length, 2);
  }
});

test('a first call whose recorded session is not the thread its seal names is not continued, and its findings go to the owner', async t => {
  const r = await sealedExternal(t, { calls: [{ ...second(['withdrawn']), events: turn(OTHER) }] }), state = r.state(), call = state.calls['security-1-first'];
  writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ ...state, calls: { ...state.calls, 'security-1-first': { ...call, result: { ...call.result, session: OTHER } } } }));
  const objected = await r.object(objectionOf(ids(1)));
  assert.equal(r.s.callsOf().length, 1);
  assert.equal(objected.second.outcome, 'unaccepted'); assert.match(objected.next, /nothing was sent to the external reviewer/);
  unresolved(r, await r.judge(), ids(1), /^continuation refused: .*not the thread its seal names/);
});

test('a rollout recording other permissions escalates as unresolved: before the objection is sent, telling that nothing was sent, or for the resumed turn', async t => {
  const roots = '(list => { list.find(item => item.type === "session_meta").payload.runtime_workspace_roots.push("/x"); return list; })';
  const policy = '(list => { list.find(item => item.type === "turn_context").payload.approval_policy = "on-request"; return list; })';
  for (const [alter, calls, sent] of [[{ first: roots }, [second(['withdrawn'])], 1], [{}, [{ ...second(['withdrawn']), alter: policy }], 2]]) {
    const r = await sealedExternal(t, { calls, alter: alter.first });
    const objected = await r.object(objectionOf(ids(1)));
    assert.equal(objected.second.outcome, 'unaccepted');
    if (sent === 1) {
      assert.match(objected.next, /nothing was sent to the external reviewer/);
      assert.doesNotMatch(objected.next, /went to the external reviewer's thread/);
    } else assert.match(objected.next, /went to the external reviewer's thread/);
    unresolved(r, await r.judge(), ids(1), /^continuation refused: .*permissions/);
    assert.equal(r.s.callsOf().length, sent);
  }
});

test('an invalid second answer escalates every contested finding as invalid', async t => {
  const r = await sealedExternal(t, { calls: [second([])] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'unaccepted');
  unresolved(r, await r.judge(), ids(1), /^invalid: /);
});

// A kit process of its own running the objection to the Security review. With `nth`, it is killed at the nth rename onto
// rw-batch-external.json, `before` or `after` it, or that rename throws (`throw`). With `pause`, it copies
// rw-batch-external.json beside that file at each of its writes, and writes that file and waits
// three seconds at the first release of the product's lease after the objection is recorded. With `out`, the result is
// written there.
function objecting(t, r, { when, nth, pause, out } = {}) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { objectExternal } from ${JSON.stringify(EXTERNAL)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync, unlink = fs.unlinkSync; let n = 0, objected = false, paused = false;
    fs.renameSync = (from, to) => { const hit = input.nth && String(to).endsWith('/${EXTERNAL_FILE}') && ++n === input.nth;
      if (hit && input.when === 'before') process.kill(process.pid, 'SIGKILL'); if (hit && input.when === 'throw') throw new Error('the disk refused the write'); rename(from, to); if (hit && input.when === 'after') process.kill(process.pid, 'SIGKILL');
      if (String(to).endsWith('/${VERDICTS_FILE}')) objected = true;
      if (input.pause && String(to).endsWith('/${EXTERNAL_FILE}')) fs.copyFileSync(to, input.pause + '.external'); };
    fs.unlinkSync = path => { unlink(path);
      if (input.pause && objected && !paused && String(path).endsWith('.release-lock')) { paused = true; fs.writeFileSync(input.pause, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000); } };
    syncBuiltinESMExports();
    const result = await objectExternal({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });
    if (input.out) fs.writeFileSync(input.out, JSON.stringify(result));`;
  const options = { ...r.f.common, reviewer: 'security', objection: objectionOf(ids(1)) };
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, when, nth, pause, out, setting: r.setting, base: r.base, options })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return { child, ended: new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))) };
}

test('a kill before the continuation is launched leaves no call, and judging settles it as not obtained', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  assert.equal(await objecting(t, r, { when: 'before', nth: 1 }).ended, 'SIGKILL');
  assert.equal(r.kept().reviews.security.state, 'objected'); assert.equal(r.state().calls['security-1-second'], undefined);
  assert.match(refusal(await r.object(objectionOf(ids(1)))).reason, /already objected/);
  unresolved(r, await r.judge(), ids(1), /^not obtained: /);
  assert.equal(r.s.callsOf().length, 1);
});

test('a kill during the continuation keeps the thread claim, and judging settles it as not obtained with no second launch', async t => {
  const r = await sealedExternal(t, { calls: [{ ...second(['withdrawn']), sleepMs: 20000 }] }), kit = objecting(t, r);
  await until(assert, () => r.s.callsOf().length === 2, 'the continuation starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*stopped/);
  assert.ok(existsSync(join(r.home, `${THREAD}.claim`)), 'the thread\'s claim stays, so no later call continues it');
  assert.equal(r.state().failure, null);
  assert.equal(r.s.callsOf().length, 2);
});

test('after a kill between the continuation and the judgement, judging records the settled answer with no second launch', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  // The second write of the state during the objection: the launch, then the call's result.
  assert.equal(await objecting(t, r, { when: 'after', nth: 2 }).ended, 'SIGKILL');
  assert.equal(r.state().calls['security-1-second'].result.outcome, 'answered');
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [['S-US-01-1', 'withdrawn']]);
  assert.equal(r.s.callsOf().length, 2);
});

test('an objection whose continuation is sent and then fails to settle says the objection may have reached the reviewer and names the judging command', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] }), out = join(r.s.base, 'objected.json');
  // The second write of the state during the objection: the launch, then the call's result.
  assert.equal(await objecting(t, r, { when: 'throw', nth: 2, out }).ended, 0);
  const objected = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(r.s.callsOf().length, 2, 'the continuation was launched');
  assert.equal(objected.second?.outcome, 'unsettled', JSON.stringify(objected));
  assert.doesNotMatch(objected.next, /nothing was sent/);
  assert.match(objected.next, /may have reached the external reviewer/);
  assert.match(objected.next, /rw-batch\.mjs review --reviewer security --instance <instance-root>/);
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*stopped/);
  assert.equal(r.s.callsOf().length, 2);
});

test('a new HIGH in the second answer is accepted only with --accept', async t => {
  const fresh = `S-US-01-${FRESH}`;
  const r = await sealedExternal(t, { calls: [second(['withdrawn'], { fresh: true })] });
  await r.object(objectionOf(ids(1)));
  assert.match(refusal(await r.judge(['S-US-01-1'])).reason, /--accept S-US-01-1: neither a contested finding kept or unanswered nor a HIGH finding first raised in a valid second answer; nothing was recorded/);
  assert.equal(r.kept().reviews.security.state, 'objected');
  finalAs(await r.judge(), 'second-answer');
  assert.deepEqual(r.results(), [['S-US-01-1', 'withdrawn'], [fresh, 'escalated']]);
  const cli = await sealedExternal(t, { calls: [second(['withdrawn'], { fresh: true })] });
  await cli.object(objectionOf(ids(1)));
  const run = spawnSync(process.execPath, [join(cli.f.kit, 'scripts/rw-batch.mjs'), 'review', '--reviewer', 'security', '--instance', cli.f.root, '--accept', fresh], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).finalizes, 'second-answer');
  assert.deepEqual(cli.results(), [['S-US-01-1', 'withdrawn'], [fresh, 'accepted-by-author']]);
});

test('no internal reviewer is dispatched for an external continuation', async t => {
  const r = await sealedExternal(t, { calls: [second(['kept'])] });
  const objected = await r.object(objectionOf(ids(1)));
  assert.doesNotMatch(objected.next, /SendMessage/);
  assert.match(objected.next, /rw-batch\.mjs review --reviewer security --instance <instance-root>/);
  assert.match(refusal(r.f.judge('security', r.verdict.transcript.file)).reason, /external reviewer.*rw-batch\.mjs review --reviewer security --instance <instance-root>/);
  assert.match(refusal(r.f.noAnswer('security', 'no answer came')).reason, /external reviewer/);
  assert.equal(briefsOf(r.f.root, 'security', r.open.runId).length, 1);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 1, 'nothing was recorded');
  finalAs(await r.judge(), 'second-answer');
  assert.equal(r.s.callsOf().length, 2);
});

test('with the setting frozen off, review --object writes what it wrote before and launches nothing', async t => {
  const s = await sealedReview(t), file = join(s.f.base, 'objection.json');
  writeFileSync(file, JSON.stringify({ contested: [contest('S-US-01-1')] }));
  const rw = (...args) => spawnSync(process.execPath, [join(s.f.kit, 'scripts/rw-batch.mjs'), 'review', ...args, '--reviewer', 'security', '--instance', s.f.root], { encoding: 'utf8' });
  const cli = rw('--object', file);
  assert.equal(cli.status, 0, cli.stderr); assert.equal(cli.stderr, '');
  const printed = JSON.parse(cli.stdout);
  assert.deepEqual(Object.keys(printed), ['stage', 'runId', 'reviewer', 'contested', 'objectionDigest', 'file', 'message', 'next']);
  assert.equal(cli.stdout, JSON.stringify(printed, null, 2) + '\n');
  assert.equal(readFileSync(printed.file, 'utf8'), printed.message);
  assert.match(printed.next, /SendMessage/);
  assert.ok(!existsSync(join(s.f.root, EXTERNAL_FILE)) && !existsSync(join(s.f.root, 'reviews/external')), 'nothing external is written');
  const usage = rw();
  assert.equal(usage.status, 1); assert.match(usage.stderr, /^usage:/); assert.equal(usage.stdout, '');
  assert.equal(JSON.parse(s.f.read(VERDICTS_FILE)).reviews.security.state, 'objected');
});

test('a snapshot that changed since the first answer is not continued and every contested finding escalates', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  chmodSync(r.paths.snapshot, 0o755); writeFileSync(join(r.paths.snapshot, 'added.js'), '// added after the first answer\n');
  const objected = await r.object(objectionOf(ids(1)));
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*snapshot/);
  assert.equal(r.s.callsOf().length, 1);
});

test('a failed continuation leaves the batch\'s next role external', async t => {
  const r = await sealedExternal(t, { calls: [{ session: true, events: [], exit: 1 }, passing] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'unaccepted');
  unresolved(r, await r.judge(), ids(1), /^not obtained: /);
  assert.equal(r.state().failure, null);
  const next = await r.route('architect', { tickets: ['US-01'] });
  assert.equal(next.verdict?.provider, 'codex', JSON.stringify(next.errors ?? next.fallback));
  assert.equal(r.s.callsOf().length, 3);
});

test('a second review --object for the same review launches nothing', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'answered');
  assert.match(refusal(await r.object(objectionOf(ids(1)))).reason, /already objected/);
  finalAs(await r.judge(), 'second-answer');
  assert.ok(refusal(await r.object(objectionOf(ids(1)))), 'a final review takes no objection');
  assert.match(refusal(await r.judge()).reason, /already final/);
  assert.equal(r.s.callsOf().length, 2);
});

test('one lease holds from the objection to the settled continuation: another command meanwhile waits for it, and launches only then', async t => {
  const r = await sealedExternal(t, { calls: [{ ...second(['withdrawn']), sleepMs: 3000 }, passing] }), mark = join(r.f.base, 'paused');
  const kit = objecting(t, r, { pause: mark });
  await until(assert, () => existsSync(mark) || r.s.callsOf().length === 2, 'the objection is recorded', 30000);
  const other = await r.route('architect', { tickets: ['US-01'] });
  const settled = JSON.parse(readFileSync(`${mark}.external`, 'utf8'));
  assert.equal(settled.calls['security-1-second'].result?.outcome, 'answered', 'the continuation settled first');
  assert.equal(settled.claims['architect-1'], undefined, 'Architect claimed nothing during it'); assert.equal(r.state().claims['architect-1'].length, 1);
  assert.equal(other.verdict?.provider, 'codex', JSON.stringify(other.errors ?? other.fallback));
  assert.equal(await kit.ended, 0);
  assert.equal(r.s.callsOf().length, 3); assert.equal(r.s.callsOf()[1].argv.at(-2), THREAD, 'the call launched before it is the continuation');
  finalAs(await r.judge(), 'second-answer');
});

test('review waits for the continuation another command is making, and judges its settled answer', async t => {
  const r = await sealedExternal(t, { calls: [{ ...second(['withdrawn']), sleepMs: 3000 }] }), mark = join(r.f.base, 'paused');
  const kit = objecting(t, r, { pause: mark });
  await until(assert, () => existsSync(mark) || r.s.callsOf().length === 2, 'the objection is recorded', 30000);
  finalAs(await r.judge(), 'second-answer');
  assert.equal(await kit.ended, 0); assert.equal(r.s.callsOf().length, 2);
});

test('a second answer is judged only against the brief its claim and its recorded call name: otherwise the command refuses and records nothing', async t => {
  const other = `sha256:${'0'.repeat(64)}`;
  for (const [where, why] of [['call', /recorded second call names another brief digest/], ['claim', /not a valid history/]]) {
    const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
    assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'answered');
    const state = r.state(), file = join(r.f.root, EXTERNAL_FILE);
    const changed = where === 'call' ? { ...state, calls: { ...state.calls, 'security-1-second': { ...state.calls['security-1-second'], briefDigest: other } } }
      : { ...state, claims: { ...state.claims, 'security-1': state.claims['security-1'].map(claim => ({ ...claim, briefDigest: other })) } };
    writeFileSync(file, JSON.stringify(changed, null, 2) + '\n');
    assert.match(refusal(await r.judge()).reason, why, where);
    assert.equal(r.kept().reviews.security.state, 'objected', where); assert.equal(r.kept().reviews.security.intent, undefined, where);
    writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
    finalAs(await r.judge(), 'second-answer');
  }
});

test('a path of the sealed manifest whose content changed after the second call settled is not judged; restored, the answer is judged', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'answered');
  assert.ok(r.state().claims['security-1'][0].manifest.required.some(entry => entry.path === PATH), 'the manifest holds the changed file');
  const file = join(r.f.product, PATH), kept = readFileSync(file);
  appendFileSync(file, '// changed after the second call\n');
  assert.match(refusal(await r.judge()).reason, new RegExp(`${PATH}.*changed`));
  assert.equal(r.kept().reviews.security.state, 'objected'); assert.equal(r.kept().reviews.security.intent, undefined);
  writeFileSync(file, kept);
  finalAs(await r.judge(), 'second-answer');
  assert.equal(r.s.callsOf().length, 2);
});

test('the answer transcript is the second stream the adapter validated: bytes appended later are not in it, and a changed prefix is not judged', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'answered');
  const stream = r.paths.second.stream, validated = readFileSync(stream);
  writeFileSync(stream, Buffer.concat([Buffer.from('X'), validated.subarray(1)]));
  assert.match(refusal(await r.judge()).reason, /stream/);
  assert.equal(r.kept().reviews.security.state, 'objected');
  writeFileSync(stream, Buffer.concat([validated, Buffer.from('{"type":"late"}\n')]));
  const judged = await r.judge();
  finalAs(judged, 'second-answer');
  assert.deepEqual(judged.answerTranscript, { file: stream, bytes: validated.length, digest: bytesDigest(validated) });
});

test('a kill during the continuation, then Architect routed first: the stopped second call is settled, the batch failure stays null, and judging escalates with no second launch', async t => {
  const r = await sealedExternal(t, { calls: [{ ...second(['withdrawn']), sleepMs: 20000 }, passing] }), kit = objecting(t, r);
  await until(assert, () => r.s.callsOf().length === 2, 'the continuation starts', 30000);
  kit.child.kill('SIGKILL'); await kit.ended;
  const next = await r.route('architect', { tickets: ['US-01'] });
  assert.equal(next.verdict?.provider, 'codex', JSON.stringify(next.errors ?? next.fallback));
  assert.equal(r.state().calls['security-1-second'].stopped, true); assert.equal(r.state().failure, null);
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*stopped/);
  assert.equal(r.s.callsOf().length, 3);
});

test('an objection whose continuation throws before launch says nothing went to the thread and names the judging command', async t => {
  const r = await sealedExternal(t, { calls: [second(['kept'])] });
  const state = r.state(), [claim] = state.claims['security-1'];
  writeFileSync(join(r.f.root, EXTERNAL_FILE), JSON.stringify({ ...state, claims: { ...state.claims, 'security-1': [{ ...claim, seq: 5 }] } }));
  const objected = await r.object(objectionOf(ids(1)));
  assert.equal(objected.second?.outcome, 'not-launched', JSON.stringify(objected));
  assert.doesNotMatch(objected.next, /went to the external reviewer's thread/);
  assert.match(objected.next, /nothing was sent/);
  assert.match(objected.next, /rw-batch\.mjs review --reviewer security --instance <instance-root>/);
  assert.equal(r.s.callsOf().length, 1);
});

test('a review record that cannot be trusted is reported by review with no transcript, not taken for an internal review', async t => {
  const r = await sealedExternal(t), file = join(r.f.root, VERDICTS_FILE), kept = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...kept, entries: kept.entries.map(entry => ({ ...entry, judgedAt: 'changed' })) }));
  const cli = spawnSync(process.execPath, [join(r.f.kit, 'scripts/rw-batch.mjs'), 'review', '--reviewer', 'security', '--instance', r.f.root], { encoding: 'utf8' });
  assert.doesNotMatch(cli.stderr, /^usage:/);
  const printed = JSON.parse(cli.stderr);
  assert.equal(printed.errors?.[0]?.code, 'REVIEW_REFUSED', cli.stderr);
  assert.match(printed.errors[0].reason, new RegExp(`${VERDICTS_FILE.replace('.', '\\.')} was changed`));
  const objected = await r.object(objectionOf(ids(1)));
  assert.match(objected.errors?.[0]?.reason ?? '', new RegExp(`${VERDICTS_FILE.replace('.', '\\.')} was changed`), JSON.stringify(objected));
  assert.doesNotMatch(JSON.stringify(objected), /SendMessage/);
  assert.equal(r.s.callsOf().length, 1);
});

test('on a platform with no reviewer profile, the continuation is not launched: every contested finding escalates and names the platform', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  const objected = await objectExternal({ ...r.f.common, reviewer: 'security', objection: objectionOf(ids(1)), testOnly: { ...r.testOnly, platform: 'linux' } });
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*linux/);
  assert.equal(r.s.callsOf().length, 1);
  assert.equal(r.state().calls['security-1-second'], undefined, 'no continuation is recorded');
});

// Review of slice X: a file the snapshot left out, committed before the batch, then the path an objection quotes.
const committed = files => f => {
  for (const [path, body] of Object.entries(files)) { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), body); }
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'files the snapshot leaves out');
  return twoTickets(f);
};
const LEFT = { '.agents/skills/s.md': 's\n', '.codex/config.toml': 'model = "x"\n' };

test('an objection quoting a path left out by another spelling, once the file is gone, launches no continuation', async t => {
  for (const [file, alias] of [['.agents/skills/s.md', './.agents/skills/s.md'], ['.codex/config.toml', './.codex/config.toml']]) {
    const r = await sealedExternal(t, { batch: committed(LEFT) });
    assert.deepEqual(r.state().claims['security-1'][0].manifest.leftOut.map(entry => entry.path), ['.agents/skills/s.md', '.codex/config.toml']);
    rmSync(join(r.f.product, file));
    const objected = await r.object(objectionOf(ids(1), alias));
    assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
    unresolved(r, await r.judge(), ids(1), /^not obtained: .*outside the snapshot: .*canonical form/);
    assert.equal(r.s.callsOf().length, 1, alias);
  }
});

test('an objection quoting a verification run whose output holds an absolute path launches no continuation', async t => {
  const r = await sealedExternal(t, { commands: ['cat probe.txt 2>/dev/null; true'] }), planted = `${homedir()}/planted`;
  writeFileSync(join(r.f.product, 'probe.txt'), `printed ${planted}\n`);
  const other = await r.route('architect', { tickets: ['US-01'] });
  assert.equal(other.errors, undefined, JSON.stringify(other.errors));
  assert.equal(r.s.callsOf().length, 1, 'the brief whose run printed the path went internal');
  const objected = await r.object({ contested: [contest(ids(1)[0], { evidence: [{ run: 'architect-1-1' }] })] });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.equal(objected.message.includes(planted), true, 'the objection quotes a run the first payload did not hold');
  unresolved(r, await r.judge(), ids(1), /^not obtained: EXPOSURE: the objection message line \d+: absolute-path/);
  assert.equal(r.s.callsOf().length, 1);
});

test('an objection whose sealed manifest lost its list of paths left out launches no continuation', async t => {
  const r = await sealedExternal(t, { batch: committed(LEFT) }), file = join(r.f.root, EXTERNAL_FILE), state = r.state();
  delete state.claims['security-1'][0].manifest.leftOut;
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
  const objected = await r.object(objectionOf(ids(1)));
  unresolved(r, await r.judge(), ids(1), /^not obtained: .*manifest/);
  assert.equal(r.s.callsOf().length, 1);
});

// The whole objection as the PM runs it, with a Git that writes a name on its standard error, and fails after it or not.
for (const ending of ['', 'exit 128']) test(`no result, record or terminal line of an objection holds what Git wrote: Git ${ending ? 'failing after its warning' : 'warning only'}`, async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  const { result, terminal } = inTerminal({ module: EXTERNAL, call: 'objectExternal', options: { ...r.f.common, reviewer: 'security', objection: objectionOf(ids(1)) }, setting: r.setting, base: r.base, codex: r.s.pin.path,
    path: gitShim(join(r.s.base, 'git-shim'), 'warning: could not open directory PRINTED-BY-GIT/', ending) });
  assert.equal(JSON.parse(result).second?.outcome, 'answered', result);
  finalAs(await r.judge(), 'second-answer');
  for (const held of [result, terminal, ...[EXTERNAL_FILE, VERDICTS_FILE, 'reviews/findings.jsonl'].map(r.f.read)]) assert.equal(held.includes('PRINTED-BY-GIT'), false, held.slice(0, 600));
});

test('the objection shows each contested finding\'s answer, and the PM accepts the kept one by the line it prints', async t => {
  const r = await sealedExternal(t, { high: 'highs', calls: [second(['withdrawn', 'lowered', 'kept'])] });
  const objected = await r.object(objectionOf(ids(3)));
  assert.deepEqual(objected.second.answers, ['S-US-01-1 withdrawn: the reviewer withdrawn it', 'S-US-01-2 lowered: the reviewer lowered it', 'S-US-01-3 kept: the reviewer kept it']);
  assert.match(objected.next, /review --reviewer security --instance <instance-root> --accept S-US-01-3(?! --accept)/);
  assert.match(objected.next, /review --reviewer security --instance <instance-root>[.;]/, 'the form without it stands beside');
  assert.match(refusal(await r.judge(ids(1))).reason, /--accept S-US-01-1: .*nothing was recorded/);
  const judged = await r.judge(['S-US-01-3']);
  finalAs(judged, 'second-answer');
  assert.deepEqual(r.results(), [['S-US-01-1', 'withdrawn'], ['S-US-01-2', 'lowered'], ['S-US-01-3', 'accepted-by-author']]);
  assert.deepEqual(judged.tickets.map(item => [item.id, item.verdict]), [['US-01', 'rejected']]);
  assert.deepEqual(r.f.lines('reviews/escalations.jsonl'), []); assert.equal(existsSync(join(r.f.root, 'owner-todo.json')), false);
  const line = r.f.lines('reviews/findings.jsonl')[2];
  assert.equal(line.contested, 'kept'); assert.equal(line.rationale.reason, 'the reviewer kept it'); assert.equal(line.rationale.answerTranscript.file, r.paths.second.stream);
});

test('a new finding whose id is too long to print is counted beside the accept line, which keeps every other id exact', async t => {
  const n = '9'.repeat(2200), r = await sealedExternal(t, { high: 'highs', calls: [second(['withdrawn', 'withdrawn', 'kept'], { fresh: n })] }), objected = await r.object(objectionOf(ids(3)));
  assert.match(objected.next, /--accept S-US-01-3(?! --accept)/);
  assert.match(objected.next, /1 more finding .*id is too long to print.*rw-batch-external\.json/);
  assert.ok(objected.next.length < 1200, String(objected.next.length)); assert.ok(objected.second.answers.every(line => line.length < 400));
  const id = Object.values(r.state().calls).flatMap(call => call.result?.message?.findings ?? []).map(finding => finding.id).find(id => id.endsWith(n));
  finalAs(await r.judge(['S-US-01-3', id]), 'second-answer');
  assert.deepEqual(r.results().map(([, result]) => result), ['withdrawn', 'withdrawn', 'accepted-by-author', 'accepted-by-author']);
});

test('with nothing kept the objection offers no accept line for a contested finding', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  assert.doesNotMatch((await r.object(objectionOf(ids(1)))).next, /--accept S-/);
});

test('a finding whose continuation failed, or was never sent, waits for the PM, who accepts it', async t => {
  for (const [calls, lose, why] of [[[{ session: true, events: [], exit: 1 }], () => {}, /^not obtained: /],
    [[second(['withdrawn'])], r => { chmodSync(r.paths.snapshot, 0o755); writeFileSync(join(r.paths.snapshot, 'added.js'), '// added\n'); }, /^not obtained: .*snapshot/]]) {
    const r = await sealedExternal(t, { calls }); lose(r);
    const objected = await r.object(objectionOf(ids(1)));
    assert.match(objected.second.answers[0], /^S-US-01-1 unanswered: not obtained: /);
    assert.match(objected.next, /--accept S-US-01-1/);
    assert.equal(r.kept().reviews.security.state, 'objected'); assert.deepEqual(r.results(), []);
    const judged = await r.judge(ids(1));
    finalAs(judged, 'no-second-answer');
    assert.deepEqual(judged.tickets.map(item => item.verdict), ['rejected']);
    assert.deepEqual(r.results(), [['S-US-01-1', 'accepted-by-author']]);
    const [line] = r.f.lines('reviews/findings.jsonl');
    assert.equal(line.contested, 'unanswered'); assert.match(line.rationale.reason, why);
  }
});

test('an objection nothing was sent for stops resolve until it is judged, and abort finalizes it with the reason it kept', async t => {
  const r = await sealedExternal(t, { calls: [second(['withdrawn'])] });
  chmodSync(r.paths.snapshot, 0o755); writeFileSync(join(r.paths.snapshot, 'added.js'), '// added\n');
  await r.object(objectionOf(ids(1)));
  assert.match(refusal(r.f.resolve()).reason, /objection waiting for its second answer.*--accept <id>/);
  assert.equal(abortBatch(r.f.common).errors, undefined);
  const [line] = r.f.lines('reviews/findings.jsonl');
  assert.equal(line.result, 'escalated'); assert.match(line.rationale.reason, /^not obtained: .*snapshot/);
});
