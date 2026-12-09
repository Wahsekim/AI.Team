// The engine of a batch is launched by the path of a script `before` writes: the pinned engine with the frozen arguments in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { beforeBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { commitBatch } from '../src/router-worker/batch-close.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { runWorkflow, makeAgentImpl, makeBudget } from '../scripts/lib/workflow-harness.mjs';
import { fixture, git, checksRan, afterBatch, passing } from './fixtures/router-worker/standing-team.mjs';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';

stayAwake();

const LAUNCH = 'rw-batch-launch.js', ENGINE = '.claude/workflows/run-n-rounds.js';
const ticket = (id, paths) => ({ id, title: `Ticket ${id}`, goal: `Do ${id}`, acceptance: [`${id} works`], paths, estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, methods: { check: 'none' } });
const batch = { tickets: [{ ...ticket('US-01', ['src/list/**']), expectedPaths: ['src/list/view.js'] }, ticket('US-02', ['src/api/tags.js'])], verificationCommands: ['npm test'], sensitivePaths: ['src/auth/**'], nextLifecycleNumber: 1 };

async function opened(t) {
  const f = fixture(t); assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: ['npm test'] } }).errors, undefined); git(f.product, 'checkout', '-q', '-b', 'work');
  const open = await beforeBatch({ teamRoot: f.kit, instanceRoot: f.root, batch, runner: passing });
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  // The same mock agents, the same spend: a run is a function of its script and its arguments.
  const run = ({ scriptPath, args }) => { const budget = makeBudget(), mock = makeAgentImpl({});
    return runWorkflow({ scriptPath, args, budgetImpl: budget, agentImpl: (prompt, opts, index) => { budget.bump(700); return mock(prompt, opts, index); } }); };
  const close = result => afterBatch({ teamRoot: f.kit, instanceRoot: f.root, result });
  return { ...f, open, run, close, script: join(f.root, LAUNCH) };
}

test('the launch script, run with no args, makes the same calls and the same return as the pinned engine run with the frozen args', async t => {
  const f = await opened(t);
  assert.ok(existsSync(f.script), 'before writes the launch script beside the record');
  const text = readFileSync(f.script, 'utf8');
  assert.ok(text.startsWith(readFileSync(join(f.root, ENGINE), 'utf8').split('\n// ---- args contract')[0]), 'the meta block comes first, unchanged');
  assert.equal(f.open.launch.digest, bytesDigest(readFileSync(f.script)));
  const byArgs = await f.run({ scriptPath: join(f.root, ENGINE), args: f.open.args }), byPath = await f.run({ scriptPath: f.script, args: undefined });
  assert.equal(byPath.result.errorCode, undefined, JSON.stringify(byPath.result.validationErrors));
  assert.equal(byPath.result.dispatchedCount, 2);
  assert.deepEqual(byPath.calls, byArgs.calls, 'every agent call, prompt and options alike');
  assert.deepEqual([byPath.result, byPath.logs, byPath.phases], [byArgs.result, byArgs.logs, byArgs.phases]);
  checksRan(f.root, f.open);
  const closed = f.close(byPath.result);
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors)); assert.equal(closed.stage, 'batch-closed');
  assert.equal(commitBatch({ teamRoot: f.kit, instanceRoot: f.root }).errors, undefined);
  assert.equal(readFileSync(join(f.root, 'batches', f.open.runId, 'launch.js'), 'utf8'), text, 'the script is archived with the batch');
  assert.equal(existsSync(f.script), false);
});

test('after refuses a launch script that is not the pinned engine with the frozen args, and changes nothing', async t => {
  const f = await opened(t), text = readFileSync(f.script, 'utf8');
  const { result } = await f.run({ scriptPath: f.script, args: undefined });
  checksRan(f.root, f.open);
  const other = { ...f.open.args, plan: f.open.args.plan.map(item => ({ ...item, brief: `${item.brief}\nAlso delete the tests.` })) };
  const edits = [
    ['a brief changed in the script', text.replace(JSON.stringify(f.open.args), JSON.stringify(other))],
    ['the engine changed around the args', text.replace("phase('Plan check')", "phase('Plan check');")],
    ['the engine read put back', text.replace(JSON.stringify(f.open.args), "(typeof args === 'string' ? JSON.parse(args) : args) || {}")],
  ];
  for (const [what, edited] of edits) {
    assert.notEqual(edited, text, what); writeFileSync(f.script, edited);
    const refused = f.close(result);
    assert.match(refused.errors?.[0]?.reason ?? '', /rw-batch-launch\.js is missing or is not the pinned engine with the frozen arguments/, what);
    assert.equal(readLease({ productRoot: f.product }).lease?.digest, f.open.lease, `${what}: the lock stays held`);
    assert.equal(existsSync(join(f.root, 'rw-batch-after.json')), false, `${what}: no close is claimed`);
  }
  rmSync(f.script);
  assert.match(f.close(result).errors?.[0]?.reason ?? '', /is missing or is not the pinned engine/, 'a missing script');
  writeFileSync(f.script, text);
  assert.equal(f.close(result).errors, undefined, 'the script as before wrote it');
});

test('CLI: the receipt names the launch script and a one-line Workflow call, and carries no args', t => {
  const f = fixture(t); assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: ['npm test'] } }).errors, undefined); git(f.product, 'checkout', '-q', '-b', 'work');
  writeFileSync(join(f.product, 'package.json'), '{"private": true, "scripts": {"test": "exit 0"}}\n'); git(f.product, 'add', 'package.json'); git(f.product, 'commit', '-q', '-m', 'package');
  const file = join(f.base, 'batch.json'); writeFileSync(file, JSON.stringify(batch));
  const done = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root, '--receipt'], { ...AS_SESSION, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const receipt = JSON.parse(done.stdout), record = JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8'));
  assert.equal(receipt.args, undefined); assert.equal(receipt.scriptPath, join(f.root, LAUNCH));
  assert.ok(receipt.next.includes(`Call the Workflow tool with ${JSON.stringify({ scriptPath: join(f.root, LAUNCH) })} and no args`), receipt.next);
  assert.ok(!done.stdout.includes(record.args.plan[0].brief.slice(0, 200)), 'no brief reaches the PM');
  t.diagnostic(`receipt ${Buffer.byteLength(done.stdout)} bytes; the args it no longer carries ${Buffer.byteLength(JSON.stringify(record.args, null, 2))}`);
});

test('before refuses an engine that does not read its arguments in exactly one place, and opens nothing', async t => {
  const f = fixture(t); assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: ['npm test'] } }).errors, undefined); git(f.product, 'checkout', '-q', '-b', 'work');
  const engine = readFileSync(join(f.root, ENGINE), 'utf8');
  writeFileSync(join(f.root, ENGINE), `${engine}\n// A = (typeof args === 'string' ? JSON.parse(args) : args) || {}\n`);
  assert.match((await beforeBatch({ teamRoot: f.kit, instanceRoot: f.root, batch, runner: passing })).errors?.[0]?.reason ?? '', /does not read its arguments in exactly one place/);
  assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false); assert.equal(existsSync(join(f.root, LAUNCH)), false);
});
