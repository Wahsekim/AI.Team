// `rw-batch.mjs finish` once the PM has pushed, seen the pipeline or merged: it records what the PM names, and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { cli, answered, finish, finishLine, pastsIn, said, bounded, ready, linesIn, pasted, HIGH } from './fixtures/router-worker/chain.mjs';

const PUSHED = ['--pushed', 'origin/work'], PASSED = ['--pipeline', 'passed'], FAILED = ['--pipeline', 'failed'];
const fileOf = (f, runId) => join(f.root, `batches/${runId}/delivery.jsonl`);
const records = (f, runId) => existsSync(fileOf(f, runId)) ? readFileSync(fileOf(f, runId), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const states = (f, runId) => records(f, runId).map(record => record.state);
const push = (f, to = 'work') => git(f.product, 'push', '-q', 'origin', `work:${to}`);
const fixed = f => { git(f.product, 'commit', '-q', '--allow-empty', '-m', 'fix the pipeline'); push(f); };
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
