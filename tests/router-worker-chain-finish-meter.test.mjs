// What `rw-batch.mjs finish` commits, measures and settles once the reviews are resolved, and what it tells the PM about it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { ticket, edits, engineRun } from './fixtures/router-worker/review.mjs';
import { refusalEntry } from './fixtures/router-worker/meter.mjs';
import { TWO, STRAY, json, cli, close, keep, returned, engineMetered, answered, running, finish, sessionOf, pastIn, pastsIn, said, ready, linesIn, pasted, HIGH } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs';
const has = (f, file) => existsSync(join(f.root, file));

test('an unfinished agent stops before settle, one with no answer at all too, and only the ids it named are passed', async t => {
  const { f, runId } = await ready(t); running(f, 'one');
  const settled = () => has(f, `batches/${runId}/settlement.json`), run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)/); assert.match(run.stdout, /"agent":"one"/); assert.equal(settled(), false);
  running(f, 'two'); rmSync(join(sessionOf(f), 'subagents/agent-one.jsonl')); rmSync(join(sessionOf(f), 'subagents/agent-one.meta.json'));
  const other = finish(f, runId, ...pastsIn(run)); assert.equal(other.status, 2); assert.match(other.stdout, /measure:[0-9a-f]{8}, given to --past, names another stop.*passed nothing/); assert.match(other.stdout, /"agent":"two"/); assert.equal(settled(), false);
  writeFileSync(join(sessionOf(f), 'subagents/agent-two.meta.json'), JSON.stringify({ agentType: 'helper', finished: true })); writeFileSync(join(sessionOf(f), 'subagents/agent-two.jsonl'), '');
  const silent = finish(f, runId); assert.match(silent.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"two"/); assert.equal(settled(), false);
  const passed = finish(f, runId, ...pastsIn(silent)); assert.equal(settled(), true); assert.match(passed.stdout, /its stop \(unfinished\) was passed/);
});

test('an unfinished agent a usage limit refused still stops finish with the same digest, and the stop says that it did no work', async t => {
  const { f, runId } = await ready(t), review = ['--review', `code=${answered(f)}`], NO_WORK = 'refused by a usage limit, no work done'; running(f, 'one'); running(f, 'two');
  const plain = finish(f, runId, ...review); assert.equal(plain.status, 2, said(plain)); assert.ok(!plain.stdout.includes(NO_WORK));
  writeFileSync(join(sessionOf(f), 'subagents/agent-one.jsonl'), `${JSON.stringify(refusalEntry('one'))}\n`);
  const run = finish(f, runId); assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)/);
  const lineOf = agent => run.stdout.split('\n').find(line => line.includes(`"agent":"${agent}"`));
  assert.ok(lineOf('one').includes(NO_WORK), run.stdout); assert.ok(!lineOf('two').includes(NO_WORK), run.stdout);
  assert.equal(has(f, `batches/${runId}/settlement.json`), false); assert.deepEqual(pastsIn(run), pastsIn(plain));
  finish(f, runId, ...pastsIn(run)); assert.equal(has(f, `batches/${runId}/settlement.json`), true);
});

const LEFT_OUT = / +(\d+) unfinished agent\(s\) of other workflows of the session left out/;
const guardOf = (f, workflow = 'wf_1') => join(sessionOf(f), 'subagents/workflows', workflow, 'agent-wf_1-guard');

test('an unfinished agent of another workflow does not stop finish, and the summary says that one was left out', async t => {
  const { f, runId } = await ready(t); running(f, 'foreign', 'wf_2');
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 0, said(run)); assert.match(run.stdout, /measure +done now/); assert.match(run.stdout, /settle +done now/);
  assert.equal(LEFT_OUT.exec(run.stdout)?.[1], '1', run.stdout); assert.doesNotMatch(run.stdout, /\(unfinished\) was passed|agent foreign finished=false/);
});

test('an unfinished agent of the batch, in its workflow or in none, stops finish with the same digest beside one of another workflow', async t => {
  const { f, runId } = await ready(t), review = ['--review', `code=${answered(f)}`]; running(f, 'own', 'wf_1');
  const alone = finish(f, runId, ...review); assert.equal(alone.status, 2, said(alone)); assert.match(alone.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"own"/); assert.doesNotMatch(alone.stdout, LEFT_OUT);
  running(f, 'foreign', 'wf_2');
  const beside = finish(f, runId); assert.equal(beside.status, 2, said(beside)); assert.deepEqual(pastsIn(beside), pastsIn(alone)); assert.doesNotMatch(beside.stdout, /"agent":"foreign"/); assert.equal(LEFT_OUT.exec(beside.stdout)?.[1], '1', beside.stdout);
  running(f, 'direct');
  const direct = finish(f, runId, ...pastsIn(alone)); assert.equal(direct.status, 2, said(direct)); assert.match(direct.stdout, /"agent":"direct"/); assert.match(direct.stdout, /"agent":"own"/); assert.doesNotMatch(direct.stdout, /"agent":"foreign"/);
});

test('an unfinished agent of the batch\'s wrappers in another workflow stops finish, beside a helper of a third that is left out', async t => {
  const { f, runId, engine } = await ready(t); running(f, 'resumed', 'wf_2', engine.open.args.plan[0].agentType); running(f, 'foreign', 'wf_3');
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"resumed"/);
  assert.doesNotMatch(run.stdout, /"agent":"foreign"/); assert.equal(LEFT_OUT.exec(run.stdout)?.[1], '1', run.stdout);
});

test('unfinished agents of an engine workflow that ran before the batch was opened are left out, one that gave no answer too', async t => {
  const { f, runId, engine } = await ready(t), { agentType, verifierAgentType } = engine.open.args.plan[0], before = new Date(Date.parse(engine.open.openedAt) - 1000).toISOString();
  running(f, 'earlier', 'wf_2', agentType, before); running(f, 'silent', 'wf_2', verifierAgentType); writeFileSync(join(sessionOf(f), 'subagents/workflows/wf_2/agent-silent.jsonl'), '');
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 0, said(run)); assert.equal(LEFT_OUT.exec(run.stdout)?.[1], '2', run.stdout);
});

test('unfinished agents of an engine workflow stop finish when one of its agents started since the batch was opened', async t => {
  const { f, runId, engine } = await ready(t), { agentType } = engine.open.args.plan[0], opened = Date.parse(engine.open.openedAt);
  running(f, 'earlier', 'wf_2', agentType, new Date(opened - 1000).toISOString()); running(f, 'later', 'wf_2', agentType, new Date(opened + 1000).toISOString());
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"earlier"[\s\S]*"agent":"later"/); assert.doesNotMatch(run.stdout, LEFT_OUT);
});

test('an unfinished agent of the workflow that names the run stops finish, whatever its start times say', async t => {
  const { f, runId } = await ready(t), folder = join(sessionOf(f), 'subagents/workflows/wf_1');
  for (const name of readdirSync(folder).filter(entry => /^agent-.*\.jsonl$/.test(entry))) writeFileSync(join(folder, name), readFileSync(join(folder, name), 'utf8').trim().split('\n').map(line => `${JSON.stringify({ ...JSON.parse(line), timestamp: '2020-01-01T00:00:00.000Z' })}\n`).join(''));
  running(f, 'own', 'wf_1');
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"own"/); assert.doesNotMatch(run.stdout, LEFT_OUT);
});

test('an unfinished agent of no known type in another workflow stops finish', async t => {
  const { f, runId } = await ready(t); running(f, 'untyped', 'wf_2', null);
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"untyped"/); assert.doesNotMatch(run.stdout, LEFT_OUT);
});

test('with two workflows that name the run, or none, an unfinished agent of any workflow stops finish', async t => {
  const { f, runId } = await ready(t); running(f, 'foreign', 'wf_2');
  for (const end of ['.jsonl', '.meta.json']) copyFileSync(guardOf(f) + end, guardOf(f, 'wf_2') + end);
  const stops = run => { assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)[\s\S]*"agent":"foreign"/); assert.doesNotMatch(run.stdout, LEFT_OUT); };
  stops(finish(f, runId, '--review', `code=${answered(f)}`));
  for (const workflow of ['wf_1', 'wf_2']) { const file = `${guardOf(f, workflow)}.jsonl`; writeFileSync(file, readFileSync(file, 'utf8').replaceAll('Loop config: runId=', 'Loop config: run=')); }
  stops(finish(f, runId));
});

test('a settlement in review, or one that proposes a limit, stops after settle until it is passed', async t => {
  for (const [why, first] of [['review', 200000], ['limit', 160000]]) {
    const { f, runId, engine } = await returned(t); engineMetered(engine, { first }); assert.equal(close(f).status, 0);
    const run = finish(f, runId, '--review', `code=${answered(f)}`), file = `batches/${runId}/settlement.json`;
    assert.equal(run.status, 2, said(run)); assert.match(run.stdout, new RegExp(`STOPPED at settle \\(${why}\\)[\\s\\S]*authorizationPerTicket`)); assert.ok(run.stdout.includes(file)); const text = f.read(file);
    assert.equal(finish(f, runId).status, 2); const done = finish(f, runId, ...pastsIn(run)); assert.equal(done.status, 0, said(done)); assert.match(done.stdout, new RegExp(`its stop \\(${why}\\) was passed`)); assert.equal(f.read(file), text);
    assert.equal(recordDelivery({ ...f.common, runId, state: 'abandoned', note: 'fixture' }).errors, undefined); assert.equal(finish(f, runId).status, 2, 'a delivery does not answer the settlement');
  }
});

test('commit refuses a tree the kit did not verify, and the way on gives the reason flag only then', async t => {
  const { f, runId, engine } = await returned(t, { files: STRAY }); engineMetered(engine); assert.equal(close(f, '--past', pastIn(close(f))).status, 0);
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /FAILED at commit \(exit 2\)[\s\S]*finish .*--not-verified "<reason>"/); assert.match(run.stderr, /did not verify the tree/);
  const refused = finish(f, runId, '--not-verified', ' npm test ran '); assert.match(refused.stdout, /FAILED at commit/); assert.doesNotMatch(said(refused), /npm test/);
  const done = finish(f, runId, '--not-verified', 'npm test on the planned commits passed'); assert.doesNotMatch(said(done), /npm test/); assert.match(done.stdout, /committed tree not-verified; left in the work tree: 1 path/); assert.match(done.stdout, /left --instance \. --run/);
  const clean = await ready(t), [none] = linesIn(finish(clean.f, clean.runId), '--no-answer'); const lost = pasted(clean.f, none.replace('<reason>', 'the agent died')); assert.equal(lost.stderr, ''); assert.equal(JSON.parse(lost.stdout).attempt, 1); assert.equal(close(clean.f).status, 0);
  const needless = finish(clean.f, clean.runId, '--review', `code=${answered(clean.f)}`, '--not-verified', 'not needed');
  assert.match(needless.stdout, /FAILED at commit[\s\S]*command: .* commit .*--not-verified "<reason>"/); assert.doesNotMatch(needless.stdout, /finish .*--not-verified/); assert.doesNotMatch(said(needless), /not needed/); assert.match(clean.f.read(/full output: (\S+)\.err/.exec(needless.stdout)[1] + '.command'), /--not-verified 'not needed'/); assert.equal(finish(clean.f, clean.runId).status, 0);
});

test('a reason given before resolve held a ticket is not in the line that goes on: commit asks for a new one', async t => {
  const { f, runId, engine } = await returned(t, { files: STRAY }), reason = ['--not-verified', 'npm test on T-1 and T-2 together passed']; engineMetered(engine); assert.equal(close(f, '--past', pastIn(close(f))).status, 0);
  const high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`, ...reason); assert.match(high.stdout, /high-finding/); assert.doesNotMatch(said(high), /--not-verified|together/);
  const held = finish(f, runId, ...pastsIn(high), ...reason); assert.equal(held.status, 2); assert.match(held.stdout, /STOPPED at resolve \(held\)/); assert.doesNotMatch(said(held), /--not-verified|together/);
  const run = pasted(f, linesIn(held, ' finish ')[0]); assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /FAILED at commit/); assert.equal(has(f, `batches/${runId}`), false);
  const [asks] = linesIn(run, ' finish '); assert.match(asks, /--not-verified "<reason>"$/);
  assert.match(pasted(f, asks.replace('<reason>', 'npm test with T-1 alone passed')).stdout, /commit +done now: T-1 [0-9a-f]{8} on/); assert.equal(json(f, `batches/${runId}/commit.json`).verification.exception, 'npm test with T-1 alone passed');
});

test('a warning of commit is in the first line and under what is yours, and a rule not checked is named with its ticket', async t => {
  let rule; const { f, runId } = await ready(t), agent = answered(f, report => ({ ...report, rules: report.rules.map(row => rule || row.ticket !== 'T-1' ? row : (rule = row.rule, { ...row, result: 'not-checked' })) }));
  for (const args of [['review', '--reviewer', 'code', '--agent', agent], ['resolve']]) { const done = cli(f, [BATCH, ...args, '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base }); assert.equal(done.status, 0, said(done)); }
  chmodSync(join(f.root, 'pm-decisions.md'), 0o444); const run = finish(f, runId); chmodSync(join(f.root, 'pm-decisions.md'), 0o644);
  assert.equal(run.status, 0, said(run)); assert.match(run.stdout, /^finish \S+: DONE with a warning of commit/); assert.match(run.stdout, /yours now:[\s\S]*add the COMMITTED line by hand/);
  assert.ok(run.stdout.includes(`not checked T-1 (${rule})`), run.stdout);
});

test('a ticket escalated to the owner is named where resolve holds it and at the end, with what it blocks', async t => {
  const { f, runId } = await ready(t), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`), held = finish(f, runId, ...pastsIn(high)); assert.doesNotMatch(held.stdout, /escalated/);
  finish(f, runId, ...pastsIn(held)); assert.equal(recordDelivery({ ...f.common, runId, state: 'abandoned', note: 'fixture' }).errors, undefined);
  const replan = { cause: 'the review rejected it', feasible: 'yes, it is small', change: 'the value is read from the environment' };
  const ran = await engineRun(f, [ticket('T-3', ['src/list/c.js']), { ...TWO[1], replan }], edits(['src/list/c.js', 'src/list/b.js']), { runId: 'run-second' }); keep(f, ran); assert.equal(close(f).status, 0);
  const again = finish(f, 'run-second', '--review', `code=${answered(f, HIGH('T-2'))}`), stop = finish(f, 'run-second', ...pastsIn(again)), named = /escalated to the owner: T-2 \(second-rejection\).*every ticket related.*blocked/;
  assert.match(stop.stdout, /STOPPED at resolve \(held\)/); assert.match(stop.stdout, named);
  engineMetered({ ...f, open: ran.open, guardianBrief: ran.guardianBrief });
  const done = finish(f, 'run-second', ...pastsIn(stop)); assert.match(done.stdout, /settle +done now/, said(done)); assert.match(done.stdout, named);
});
