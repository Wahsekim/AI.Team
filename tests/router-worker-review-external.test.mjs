// ADR 0012 decisions 8 to 10 and 22: the external reviewer's second answer. An objection to a review whose first answer came
// from the external reviewer continues the same thread once, with the kit's checked message; `review` with no transcript
// judges the settled call. A continuation that fails, or is never launched, escalates every contested finding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { objectExternal, judgeExternalSecond } from '../src/router-worker/review-external.mjs';
import { EXTERNAL_FILE, reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { briefsOf, verdictsOf } from '../src/router-worker/review-judge.mjs';
import { VERDICTS_FILE } from '../src/router-worker/batch.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, refusal } from './fixtures/router-worker/review.mjs';
import { sealedReview, contest } from './fixtures/router-worker/dialogue.mjs';
import { setup, turn, until, THREAD, OTHER } from './support/codex-harness.mjs';
import { FRESH } from './support/second-answer.mjs';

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
async function sealedExternal(t, { high = 'high', calls = [], batch = twoTickets } = {}) {
  const f = live(t);
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const ran = await batch(f);
  const s = setup(t, [first(high), ...calls]), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles: ['security', 'architect'], timeoutSeconds: 60, released: true };
  const testOnly = { setting, base, identify: candidate => candidate.equals(bytes) };
  const routed = await routeBrief({ ...f.common, reviewer: 'security', testOnly });
  assert.equal(routed.verdict?.provider, 'codex', JSON.stringify(routed.errors ?? routed.fallback));
  const paths = reviewPaths({ instance: f.root, runId: ran.open.runId, reviewer: 'security', attempt: 1 });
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
  finalAs(objected.verdict, 'no-second-answer');
  unresolved(r, objected.verdict, ids(1), /^not obtained: .*outside the snapshot/);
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

test('an invalid second answer escalates every contested finding as invalid', async t => {
  const r = await sealedExternal(t, { calls: [second([])] });
  assert.equal((await r.object(objectionOf(ids(1)))).second.outcome, 'unaccepted');
  unresolved(r, await r.judge(), ids(1), /^invalid: /);
});

// A kit process of its own running the objection to the Security review. With `nth`, it is killed at the nth rename onto
// rw-batch-external.json, `before` or `after` it.
function objecting(t, r, { when, nth } = {}) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { objectExternal } from ${JSON.stringify(EXTERNAL)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync; let n = 0;
    if (input.nth) {
      fs.renameSync = (from, to) => { const hit = String(to).endsWith('/${EXTERNAL_FILE}') && ++n === input.nth;
        if (hit && input.when === 'before') process.kill(process.pid, 'SIGKILL'); rename(from, to); if (hit && input.when === 'after') process.kill(process.pid, 'SIGKILL'); };
      syncBuiltinESMExports();
    }
    await objectExternal({ ...input.options, testOnly: { setting: input.setting, base: input.base, identify: candidate => candidate.equals(bytes) } });`;
  const options = { ...r.f.common, reviewer: 'security', objection: objectionOf(ids(1)) };
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, when, nth, setting: r.setting, base: r.base, options })], { stdio: 'ignore' });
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

test('a new HIGH in the second answer is accepted only with --accept', async t => {
  const fresh = `S-US-01-${FRESH}`;
  const r = await sealedExternal(t, { calls: [second(['withdrawn'], { fresh: true })] });
  await r.object(objectionOf(ids(1)));
  assert.match(refusal(await r.judge(['S-US-01-1'])).reason, /--accept S-US-01-1: not a HIGH finding first raised in a valid second answer; nothing was recorded/);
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
  unresolved(r, objected.verdict, ids(1), /^not obtained: .*snapshot/);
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
