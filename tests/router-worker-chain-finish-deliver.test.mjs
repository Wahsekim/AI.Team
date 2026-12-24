// `rw-batch.mjs finish` once the PM has pushed, seen the pipeline or merged: it records what the PM names, and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { cli, answered, finish, finishLine, pastsIn, said, bounded, ready, linesIn, pasted, HIGH } from './fixtures/router-worker/chain.mjs';

const PUSHED = ['--pushed', 'origin/work'], PASSED = ['--pipeline', 'passed'], FAILED = ['--pipeline', 'failed'];
const fileOf = (f, runId) => join(f.root, `batches/${runId}/delivery.jsonl`);
const records = (f, runId) => existsSync(fileOf(f, runId)) ? readFileSync(fileOf(f, runId), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const states = (f, runId) => records(f, runId).map(record => record.state);
const push = (f, to = 'work') => git(f.product, 'push', '-q', 'origin', `work:${to}`);
const fixed = f => { git(f.product, 'commit', '-q', '--allow-empty', '-m', 'fix the pipeline'); push(f); };
const digest8 = record => record.digest.replace('sha256:', '').slice(0, 8);
const deliver = (f, runId, state, ...more) => cli(f, ['kit/scripts/rw-batch.mjs', 'deliver', '--instance', '.', '--run', runId, '--state', state, ...more]);
// Two of the same finish started together.
const together = (f, runId, words) => Promise.all([0, 1].map(() => new Promise(done => {
  spawn(process.execPath, finishLine(f, runId, ...words), { cwd: f.root, stdio: 'ignore', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } }).on('close', done);
})));
// A `git` first in PATH that notes each lookup of a remote branch by `finish` itself, not by the commands it runs, fails it while `broken` exists, and runs `moves` right after it.
function watched(f) {
  const bin = join(f.base, 'bin'), log = join(f.base, 'lookups'), broken = join(f.base, 'broken'), moves = join(f.base, 'moves'); mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in *rev-parse*refs/remotes/*) case "$(ps -o args= -p $PPID)" in *" finish "*) echo "$*" >> "${log}"; [ ! -e "${broken}" ] || exit 128
  if [ -e "${moves}" ]; then PATH="\${PATH#*:}"; git "$@"; found=$?; . "${moves}"; exit $found; fi;; esac;; esac
PATH="\${PATH#*:}" exec git "$@"
`, { mode: 0o755 });
  const run = (runId, ...more) => { rmSync(log, { force: true }); return cli(f, finishLine(f, runId, ...more), { CLAUDE_CONFIG_DIR: f.base, PATH: `${bin}${delimiter}${process.env.PATH}` }); };
  return { run, lookups: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0, fail: on => on ? writeFileSync(broken, '') : rmSync(broken), then: (...words) => writeFileSync(moves, `git -C "${f.product}" ${words.join(' ')}\n`) };
}
const ended = (run, status, words) => { assert.equal(run.status, status, said(run)); assert.match(bounded(run), words); return run; };

// A batch at its prompts, its product with a remote: a bare repository standing for the forge, main its default branch.
async function remoted(t, options) {
  const batch = await ready(t, options), { f } = batch;
  git(f.base, 'init', '-q', '--bare', join(f.base, 'forge.git')); git(f.product, 'remote', 'add', 'origin', join(f.base, 'forge.git'));
  push(f, 'main'); git(f.product, 'remote', 'set-head', 'origin', 'main');
  return batch;
}
async function settled(t) {
  const batch = await remoted(t), run = finish(batch.f, batch.runId, '--review', `code=${answered(batch.f)}`);
  ended(run, 0, /DONE, up to your push/); assert.deepEqual(states(batch.f, batch.runId), []);
  return { ...batch, run: (...more) => finish(batch.f, batch.runId, ...more), states: () => states(batch.f, batch.runId) };
}

test('each delivery step is recorded once, one run at a time or all in one, and each end names the next', async t => {
  const { f, runId, run, states } = await settled(t);
  const early = ended(run(...PUSHED), 2, /FAILED at pushed \(exit 2\)/); assert.match(early.stderr, /not a remote-tracking branch/); assert.match(early.stdout, /finish .*--pushed origin\/work$/m); assert.deepEqual(states(), []);
  push(f);
  const pushed = ended(run(...PUSHED), 0, /pushed +done now: pushed \(origin\/work\), verified/); assert.deepEqual(states(), ['pushed']);
  assert.equal(linesIn(pushed, '--pipeline "<passed|failed>"').length, 1);
  const tree = f.tree(), again = ended(run(...PUSHED), 0, /pushed +done earlier: pushed \(origin\/work\)/); assert.match(again.stdout, /started no command/); assert.equal(f.tree(), tree);
  assert.match(ended(run(), 0, /pushed is on record/).stdout, /--pipeline "<passed\|failed>"/);
  const passed = ended(run(...PASSED), 0, /pipeline +done now: pipeline-passed, your statement/); assert.deepEqual(states(), ['pushed', 'pipeline-passed']); assert.match(passed.stdout, /merge.*if the merge policy allows/);
  const unmerged = ended(run('--merged'), 2, /FAILED at merged \(exit 2\)/); assert.match(unmerged.stderr, /git fetch, then record it/); assert.match(unmerged.stdout, /finish .*--merged$/m); assert.equal(states().length, 2);
  push(f, 'main');
  const merged = ended(pasted(f, linesIn(passed, '--merged')[0]), 0, /merged +done now: merged, verified/); assert.deepEqual(states(), ['pushed', 'pipeline-passed', 'merged']); assert.deepEqual(linesIn(merged, ' finish '), []);
  const bare = () => records(f, runId).map(({ recordedAt, digest, ...record }) => record), one = bare(); rmSync(fileOf(f, runId));
  const all = [...PUSHED, ...PASSED, '--merged']; ended(run(...all), 0, /merged +done now/); assert.deepEqual(bare(), one);
  const last = f.tree(); assert.match(ended(run(...all), 0, /merged is on record/).stdout, /started no command/); assert.equal(f.tree(), last);
});

test('a failed pipeline is recorded and stops until a new push or a pass follows, and no --past passes it', async t => {
  const { f, runId, run, states } = await settled(t); push(f);
  const line = [...PUSHED, ...FAILED], stop = ended(run(...line, '--merged'), 2, /STOPPED at pipeline \(pipeline-failed\)/); assert.deepEqual(states(), ['pushed', 'pipeline-failed']);
  assert.deepEqual(pastsIn(stop), []); assert.equal(linesIn(stop, '--state abandoned').length, 1);
  assert.match(linesIn(stop, ' finish ')[0], /--pushed "<remote>\/<branch>"$/); assert.doesNotMatch(stop.stdout, /finish .*(--pipeline failed|--merged)/);
  for (const more of [line, PUSHED, FAILED, ['--merged'], []]) { ended(run(...more), 2, /STOPPED at pipeline \(pipeline-failed\)/); assert.equal(states().length, 2, `nothing new for ${more.join(' ')}`); }
  const digest = records(f, runId).at(-1).digest.replace('sha256:', '').slice(0, 8);
  for (const past of [digest, '00000000']) { const passed = run('--past', `pipeline:${past}`, ...PASSED); assert.deepEqual([passed.status, passed.stdout], [2, '']); assert.match(passed.stderr, /names no stop/); }
  fixed(f);
  ended(run(...PUSHED), 0, /pushed +done now/); assert.deepEqual(states().slice(2), ['pushed']);
  ended(run(...PASSED), 0, /pipeline +done now/); assert.deepEqual(states().slice(3), ['pipeline-passed']);
  const against = ended(run(...FAILED), 1, /FAILED at pipeline/); assert.match(against.stderr, /pipeline-passed is on record[\s\S]*deliver/); assert.equal(states().length, 4);
});

test('the pipeline run again on the same push is recorded as passed, and a second push that fails as a second failure', async t => {
  const { f, run, states } = await settled(t); push(f); ended(run(...PUSHED, ...FAILED), 2, /pipeline-failed/);
  fixed(f); ended(run(...PUSHED, ...FAILED), 2, /pipeline-failed/); assert.deepEqual(states(), ['pushed', 'pipeline-failed', 'pushed', 'pipeline-failed']);
  ended(run(...PUSHED, ...PASSED), 0, /pipeline +done now: pipeline-passed/); assert.deepEqual(states().slice(4), ['pipeline-passed']);
});

test('a delivery argument records nothing while a HIGH is open or a ticket is held, and the line that goes on keeps it', async t => {
  const { f, runId } = await remoted(t), all = [...PUSHED, ...PASSED, '--merged', 'origin/work'];
  const open = ended(finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`, ...all), 2, /STOPPED at review-code \(high-finding\)/); assert.deepEqual(states(f, runId), []);
  const held = ended(pasted(f, linesIn(open, ' finish ')[0]), 2, /STOPPED at resolve \(held\)/); assert.deepEqual(states(f, runId), []);
  for (const run of [open, held]) assert.match(linesIn(run, ' finish ')[0], /--pushed origin\/work --pipeline passed --merged origin\/work$/);
});

test('a pipeline result before any push is not recorded, and the summary says why', async t => {
  const { run, states } = await settled(t);
  for (const words of [PASSED, FAILED]) { const early = ended(run(...words), 0, /pipeline +not recorded: no push is on record/); assert.match(early.stdout, /up to your push/); assert.deepEqual(states(), []); }
});

test('a merge the kit cannot match is recorded as the statement of the PM, with its note', async t => {
  const { f, runId, run } = await settled(t), words = ['--merged', 'MR 12', '--note', 'squashed with another batch'];
  ended(run(...words), 0, /merged +done now: merged \(MR 12\), your statement/);
  const [record] = records(f, runId); assert.deepEqual([record.state, record.ref, record.note, record.evidence.verified], ['merged', 'MR 12', 'squashed with another batch', false]);
});

test('a delivery argument of a wrong form is a usage error, and nothing runs', async t => {
  const { f, runId } = await remoted(t), tree = f.tree(), line = [...finishLine(f, runId), '--review', `code=${answered(f)}`];
  const wrong = [['--pushed'], ['--pushed', 'work'], ['--pushed', '--merged'], ['--pushed', 'origin/'], [...PUSHED, ...PUSHED], ['--pipeline'], ['--pipeline', 'maybe'], [...PASSED, ...FAILED], ['--merged', ''], ['--merged', '--merged'],
    ['--merged', 'a\nb'], ['--note', 'x'], [...PUSHED, '--note', 'x'], ['--merged', '--note'], ['--merged', '--note', 'x'.repeat(201)]];
  for (const more of wrong) { const run = cli(f, [...line, ...more], { CLAUDE_CONFIG_DIR: f.base }); assert.deepEqual([run.status, run.stdout], [1, ''], more.join(' ')); assert.match(run.stderr, /^usage:/); }
  assert.equal(f.tree(), tree);
});

test('a delivery record that was changed is refused by deliver, and nothing is added', async t => {
  const { f, runId, run } = await settled(t); push(f); writeFileSync(fileOf(f, runId), '{"state":"pushed"}\n');
  assert.match(ended(run(...PUSHED), 2, /FAILED at pushed/).stderr, /was changed/); assert.equal(records(f, runId).length, 1);
});

test('after a failed pipeline only another commit is a new push, whatever name it is given by', async t => {
  const { f, run, states } = await settled(t); push(f); ended(run(...PUSHED, ...FAILED), 2, /pipeline-failed/);
  const failed = ['pushed', 'pipeline-failed'], unmoved = (...words) => { ended(run(...words), 2, /STOPPED at pipeline \(pipeline-failed\)/); assert.deepEqual(states(), failed, words.join(' ')); };
  git(f.product, 'remote', 'set-head', 'origin', 'work'); unmoved('--pushed', 'origin/HEAD', '--merged');
  fixed(f); git(f.product, 'push', '-q', '--force', 'origin', 'work~1:work'); unmoved(...PUSHED);
  push(f); ended(run('--pushed', 'origin/HEAD'), 0, /pushed +done now: pushed \(origin\/HEAD\), verified/); assert.deepEqual(states(), [...failed, 'pushed']);
});

test('a branch Git cannot resolve is no new push, and only a --pushed after a failure is looked up', async t => {
  const { f, runId, run, states } = await settled(t), git = watched(f); push(f); ended(run(...PUSHED, ...FAILED), 2, /pipeline-failed/);
  git.fail(true); const refused = ended(git.run(runId, ...PUSHED, '--merged'), 2, /FAILED at pushed \(exit 2\)/);
  assert.match(refused.stderr, /origin\/work cannot be resolved[\s\S]*git fetch/); assert.deepEqual(states(), ['pushed', 'pipeline-failed']);
  git.fail(false); ended(git.run(runId, ...PUSHED), 2, /STOPPED at pipeline/); assert.equal(git.lookups(), 1);
  ended(git.run(runId), 2, /STOPPED at pipeline/); assert.equal(git.lookups(), 0);
});

test('a branch that is back at the failed commit when deliver reads it is no new push', async t => {
  const { f, runId, run, states } = await settled(t), shim = watched(f), failed = ['pushed', 'pipeline-failed']; push(f); ended(run(...PUSHED, ...FAILED), 2, /pipeline-failed/);
  const { tip } = records(f, runId)[0].evidence, log = readFileSync(fileOf(f, runId)), refused = (name, ...moves) => {
    shim.then(...moves); const back = ended(shim.run(runId, '--pushed', name, '--merged'), 2, /FAILED at pushed \(exit 2\)/);
    assert.match(back.stderr, /the commit whose pipeline failed[\s\S]*git fetch[\s\S]*finish again/); assert.equal(shim.lookups(), 1); assert.deepEqual(readFileSync(fileOf(f, runId)), log, name); };
  fixed(f); refused('origin/work', 'update-ref', 'refs/remotes/origin/work', tip);
  git(f.product, 'fetch', '-q', 'origin'); git(f.product, 'push', '-q', 'origin', `${tip}:refs/heads/old`); git(f.product, 'remote', 'set-head', 'origin', 'work');
  refused('origin/HEAD', 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/old');
  const last = digest8(records(f, runId).at(-1)), direct = deliver(f, runId, 'pushed', '--ref', 'origin/HEAD', '--after', last); assert.equal(direct.status, 2, said(direct)); assert.deepEqual(states(), failed);
  const byHand = deliver(f, runId, 'pushed', '--ref', 'origin/HEAD'); assert.equal(byHand.status, 0, said(byHand)); assert.deepEqual(states(), [...failed, 'pushed']);
});

test('two of the same finish at once append one record', async t => {
  const { f, runId, run, states } = await settled(t); push(f); ended(run(...PUSHED), 0, /done now/); const before = readFileSync(fileOf(f, runId));
  for (let round = 0; round < 3; round++) { writeFileSync(fileOf(f, runId), before); assert.ok((await together(f, runId, PASSED)).includes(0)); assert.deepEqual(states(), ['pushed', 'pipeline-passed']); }
  writeFileSync(fileOf(f, runId), before); ended(run(...FAILED), 2, /pipeline-failed/); fixed(f); const failed = readFileSync(fileOf(f, runId));
  for (let round = 0; round < 3; round++) { writeFileSync(fileOf(f, runId), failed); assert.ok((await together(f, runId, PUSHED)).includes(0)); assert.deepEqual(states(), ['pushed', 'pipeline-failed', 'pushed']); }
  assert.equal(existsSync(`${fileOf(f, runId)}.lock`), false);
});

test('deliver --after appends only behind the record it names', async t => {
  const { f, runId, states } = await settled(t); push(f); push(f, 'main');
  const refused = (words, state, ...more) => { const before = states(), run = deliver(f, runId, state, ...more); assert.equal(run.status, 2, said(run)); assert.match(run.stderr, words); assert.deepEqual(states(), before); };
  const taken = (state, ...more) => { const run = deliver(f, runId, state, ...more); assert.equal(run.status, 0, said(run)); };
  refused(/changed meanwhile[\s\S]*same finish again/, 'pushed', '--ref', 'origin/work', '--after', '00000000');
  taken('pushed', '--ref', 'origin/work', '--after', 'none'); const seen = digest8(records(f, runId).at(-1));
  taken('pipeline-failed', '--after', seen);
  for (const stale of [seen, 'none']) refused(/changed meanwhile[\s\S]*same finish again/, 'merged', '--after', stale);
  refused(/--after is/, 'merged', '--after', 'latest');
  taken('merged', '--after', digest8(records(f, runId).at(-1))); refused(/changed meanwhile/, 'merged', '--after', seen); refused(/already has its final/, 'merged');
});

test('a malformed branch is a usage error, and a merge request that holds a slash is not one', async t => {
  const { f, runId } = await remoted(t), tree = f.tree(), line = [...finishLine(f, runId), '--review', `code=${answered(f)}`], names = ['origin/topic..bad', 'origin//work', 'origin/work/', '-origin/work'];
  for (const more of names.flatMap(name => [['--pushed', name], ['--merged', name], ['--merged', name, '--note', 'x']])) {
    const run = cli(f, [...line, ...more], { CLAUDE_CONFIG_DIR: f.base }); assert.deepEqual([run.status, run.stdout], [1, ''], more.join(' ')); assert.match(run.stderr, /^usage:/); }
  assert.equal(f.tree(), tree);
  ended(cli(f, [...line, '--merged', 'https://forge.example/team/app/12', '--note', 'squashed'], { CLAUDE_CONFIG_DIR: f.base }), 0, /merged +done now/);
});

test('with the remotes of the product unreadable, a --merged that may be a malformed branch is refused with that reason', async t => {
  const { f, run, states } = await settled(t), profile = join(f.root, 'profiles/team-mode.json'), mode = JSON.parse(readFileSync(profile, 'utf8')), folder = join(f.base, 'no-repository'); mkdirSync(folder);
  mode.spec.project.productRoot = folder; writeFileSync(profile, JSON.stringify(mode)); const tree = f.tree();
  const refused = run('--merged', 'origin/topic..bad', '--note', 'x'); assert.deepEqual([refused.status, refused.stdout], [2, ''], said(refused));
  assert.match(refused.stderr, /remotes of the product could not be read[\s\S]*Nothing was run/); assert.deepEqual(states(), []); assert.equal(f.tree(), tree);
  ended(run('--merged', 'MR 12', '--note', 'x'), 0, /merged +done now/); assert.deepEqual(states(), ['merged']);
});

test('a failure given after a recorded pass prints lines that work as typed, none with --merged', async t => {
  const { f, run, states } = await settled(t); push(f); ended(run(...PUSHED, ...PASSED), 0, /done now/);
  const against = ended(run(...FAILED, '--merged'), 1, /FAILED at pipeline/); assert.deepEqual(states(), ['pushed', 'pipeline-passed']); assert.doesNotMatch(against.stdout, /--merged/);
  const [record] = linesIn(against, ' deliver '), [on] = linesIn(against, ' finish '); ended(pasted(f, on), 0, /pipeline-passed is on record/);
  const taken = pasted(f, record); assert.equal(taken.status, 0, said(taken)); assert.deepEqual(states(), ['pushed', 'pipeline-passed', 'pipeline-failed']);
  ended(pasted(f, on), 2, /STOPPED at pipeline \(pipeline-failed\)/);
});
