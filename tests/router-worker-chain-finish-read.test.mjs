// `rw-batch.mjs resolve --read` finalizes the verdicts its caller read and no other, and `finish` always gives it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chainState } from '../src/router-worker/chain-state.mjs';
import { verdictsRead } from '../src/router-worker/review-resolve.mjs';
import { json, cli, answered, finish, finishLine, said, bounded, ready, linesIn, pasted, HIGH, AMBER } from './fixtures/router-worker/chain.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { closeBoundary } from '../src/router-worker/write-boundary.mjs';
import { until } from './support/codex-harness.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', RESOLUTION = 'rw-batch-resolution.json', REVIEWS = 'rw-batch-reviews.json';
const has = (f, file) => existsSync(join(f.root, file));
const rw = (f, ...words) => cli(f, [BATCH, ...words], { CLAUDE_CONFIG_DIR: f.base });
const resolveLine = (...more) => [BATCH, 'resolve', '--instance', '.', ...more];
const well = run => { assert.equal(run.status, 0, said(run)); return run; };
const judged = (f, change) => well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, change), '--instance', '.'));
// Security, briefed on T-1 and judged by commands of their own.
function late(f, change) {
  well(rw(f, 'review-brief', '--reviewer', 'security', '--ticket', 'T-1', '--instance', '.'));
  well(rw(f, 'review', '--reviewer', 'security', '--agent', answered(f, change, { reviewer: 'security' }), '--instance', '.'));
}
const readIn = (f, runId) => chainState(f.root, runId).verdictsRead;

// The command `args`, its `resolve` process held while `between` runs: at its start, once it made the verdicts final and gave up their lock, right before it takes the lease it keeps to its end, or (`recording`) right before it takes the verdict lock.
async function held(f, args, at, between, command = 'resolve') {
  const reached = join(f.base, 'reached'), go = join(f.base, 'go'), hook = join(f.base, 'hold.mjs');
  writeFileSync(hook, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { writeFileSync } = fs; let leases = 0; const hold = () => { fs.writeFileSync(${JSON.stringify(reached)}, ''); while (!fs.existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); };
if (process.argv[2] === ${JSON.stringify(command)}) {
  if (${JSON.stringify(at)} === 'start') hold();
  if (${JSON.stringify(at)} === 'final') for (const name of ['rmSync', 'rmdirSync']) { const remove = fs[name]; fs[name] = (path, options) => { remove(path, options); if (String(path).endsWith('${REVIEWS}.lock') && !fs.existsSync(${JSON.stringify(reached)})) hold(); }; }
  if (${JSON.stringify(at)} === 'writing') fs.writeFileSync = (path, ...more) => { if (!fs.existsSync(${JSON.stringify(reached)}) && /(?:lease|security)[^/]*\\.tmp$/.test(String(path))) hold(); return writeFileSync(path, ...more); };
  if (${JSON.stringify(at)} === 'journal') { const { mkdirSync } = fs; fs.mkdirSync = (path, ...more) => { if (String(path).endsWith('${RESOLUTION}.lock') && !fs.existsSync(${JSON.stringify(reached)})) hold(); return mkdirSync(path, ...more); }; }
  if (${JSON.stringify(at)} === 'recording') { const { mkdirSync } = fs; fs.mkdirSync = (path, ...more) => { if (String(path).endsWith('${REVIEWS}.lock') && !fs.existsSync(${JSON.stringify(reached)})) hold(); return mkdirSync(path, ...more); }; }
  if (${JSON.stringify(at)} === 'lease') fs.writeFileSync = (path, ...more) => { if (/lease[^/]*\\.tmp$/.test(String(path)) && ++leases === 1) hold(); return writeFileSync(path, ...more); };
  syncBuiltinESMExports();
}
`);
  const child = spawn(process.execPath, args, { cwd: f.root, timeout: 150000, env: { ...process.env, CLAUDE_CONFIG_DIR: f.base, NODE_OPTIONS: `--import=${pathToFileURL(hook)}` } }), closed = once(child, 'close');
  let stdout = '', stderr = ''; child.stdout.on('data', text => { stdout += text; }); child.stderr.on('data', text => { stderr += text; });
  try { await until(assert, () => existsSync(reached), 'resolve reached the hold', 60000); between(); } finally { writeFileSync(go, ''); await closed; }
  const [status] = await closed; return { status, stdout, stderr };
}
function unresolved(f, run) {
  assert.equal(run.status, 2, said(run)); assert.match(run.stderr, /by security meanwhile[\s\S]*same finish again/);
  assert.equal(has(f, RESOLUTION), false); assert.equal(has(f, 'reviews/held'), false); assert.equal(json(f, REVIEWS).reviews.security.state, 'provisional');
}
function contested(f) {
  const file = join(f.base, 'OBJECTION.json'), [finding] = json(f, REVIEWS).entries.at(-1).tickets.flatMap(item => item.findings);
  writeFileSync(file, JSON.stringify({ contested: [{ id: finding.id, reason: 'The value is a placeholder.', evidence: [{ path: finding.file, lines: [1, 1] }] }] }));
  well(rw(f, 'review', '--object', file, '--reviewer', 'security', '--instance', '.'));
}

test('a HIGH recorded after the last read of finish and before resolve is not finalized, and can still be contested', async t => {
  const { f, runId } = await ready(t), run = await held(f, finishLine(f, runId, '--review', `code=${answered(f)}`), 'start', () => late(f, HIGH('T-1')));
  unresolved(f, run); assert.match(bounded(run), /FAILED at resolve \(exit 2\)/); assert.equal(json(f, REVIEWS).reviews.code.state, 'provisional', 'nothing was written');
  const again = pasted(f, linesIn(run, ' finish ')[0]); assert.equal(again.status, 2); assert.match(again.stdout, /STOPPED at review-security \(high-finding\)/);
  contested(f);
});

test('an AMBER recorded after the last read of finish and before resolve is not committed, and asks for --past', async t => {
  const { f, runId } = await ready(t), run = await held(f, finishLine(f, runId, '--review', `code=${answered(f)}`), 'start', () => late(f, AMBER));
  unresolved(f, run); assert.equal(has(f, `batches/${runId}`), false);
  const again = pasted(f, linesIn(run, ' finish ')[0]); assert.equal(again.status, 2); assert.match(again.stdout, /STOPPED at review-security \(amber\)/); assert.equal(has(f, RESOLUTION), false);
  assert.match(pasted(f, linesIn(again, ' finish ')[0]).stdout, /DONE/);
});

test('a verdict recorded right before resolve takes the lease does not resolve the batch either, and nothing is made final', async t => {
  const { f, runId } = await ready(t); judged(f);
  const run = await held(f, resolveLine('--read', readIn(f, runId)), 'lease', () => late(f, HIGH('T-1')));
  unresolved(f, run); assert.equal(json(f, REVIEWS).reviews.code.state, 'provisional');
  const again = finish(f, runId); assert.equal(again.status, 2); assert.match(again.stdout, /STOPPED at review-security \(high-finding\)/); contested(f);
});

test('once resolve made the verdicts final it still holds the lease a verdict needs, and a brief made then keeps the review open', async t => {
  const { f, runId } = await ready(t); judged(f);
  const run = await held(f, resolveLine('--read', readIn(f, runId)), 'final', () => {
    assert.equal(readLease({ productRoot: f.product }).status, 'held');
    well(rw(f, 'review-brief', '--reviewer', 'security', '--ticket', 'T-1', '--instance', '.'));
  });
  assert.equal(run.status, 2, said(run)); assert.match(run.stderr, /security has no verdict/); assert.equal(has(f, RESOLUTION), false); assert.equal(json(f, REVIEWS).reviews.code.state, 'final');
  well(rw(f, 'review', '--reviewer', 'security', '--agent', answered(f, HIGH('T-1'), { reviewer: 'security' }), '--instance', '.'));
  const again = finish(f, runId); assert.equal(again.status, 2); assert.match(again.stdout, /STOPPED at review-security \(high-finding\)/); contested(f);
});

test('a reviewer briefed on more tickets after the last check of resolve keeps the review open', async t => {
  for (const at of ['lease', 'journal']) {
    const { f, runId } = await ready(t); judged(f);
    const run = await held(f, resolveLine('--read', readIn(f, runId)), at, () => well(rw(f, 'review-brief', '--reviewer', 'security', '--ticket', 'T-1', '--instance', '.')));
    assert.equal(run.status, 2, said(run)); assert.match(run.stderr, /security has no verdict/); assert.equal(has(f, RESOLUTION), false);
    well(rw(f, 'review', '--reviewer', 'security', '--agent', answered(f, undefined, { reviewer: 'security' }), '--instance', '.'));
    const again = finish(f, runId); assert.equal(again.status, 0, said(again)); assert.match(again.stdout, /DONE/);
  }
});

test('a brief under way when the batch is resolved records nothing', async t => {
  const { f } = await ready(t); judged(f);
  const brief = await held(f, [BATCH, 'review-brief', '--reviewer', 'security', '--ticket', 'T-1', '--instance', '.'], 'recording', () => well(rw(f, ...resolveLine().slice(1))), 'review-brief');
  assert.equal(brief.status, 2, said(brief)); assert.match(brief.stderr, /resolved, or is being resolved/); assert.equal(has(f, 'rw-batch-review-security.json'), false);
  well(rw(f, 'commit', '--instance', '.'));
});

test('a review under way when the review state is closed records nothing', async t => {
  const { f } = await ready(t), args = [BATCH, 'review', '--reviewer', 'code', '--agent', answered(f), '--instance', '.'];
  const review = await held(f, args, 'writing', () => closeBoundary({ teamRoot: f.root }), 'review');
  assert.equal(review.status, 2, said(review)); assert.match(review.stderr, /No batch is in review/); assert.equal(has(f, REVIEWS), false);
});

test('resolve finalizes an unchanged set with --read, and any set without it', async t => {
  const same = await ready(t); judged(same.f); const read = readIn(same.f, same.runId);
  const wrong = rw(same.f, ...resolveLine('--read', '00000000').slice(1)); assert.equal(wrong.status, 2); assert.equal(has(same.f, RESOLUTION), false);
  assert.match(rw(same.f, ...resolveLine('--read', 'all').slice(1)).stderr, /--read is the first 8 characters/); assert.equal(rw(same.f, ...resolveLine('--read').slice(1)).status, 1);
  const done = well(rw(same.f, ...resolveLine('--read', read).slice(1))); assert.equal(JSON.parse(done.stdout).commits.length, 2); assert.equal(readIn(same.f, same.runId), read, 'what resolve made final is what was read');
  assert.deepEqual(JSON.parse(well(rw(same.f, ...resolveLine('--read', read).slice(1))).stdout), JSON.parse(done.stdout));

  const { f } = await ready(t); judged(f); late(f, HIGH('T-1'));
  const run = rw(f, ...resolveLine().slice(1)); assert.equal(run.status, 2, said(run)); assert.deepEqual(json(f, RESOLUTION).removed.map(entry => entry.ticket), ['T-1']);
});

test('the value of a set of verdicts changes with an attempt, a verdict or a reviewer, and with no order', () => {
  const code = { reviewer: 'code', attempt: 1, digest: 'sha256:a' }, security = { reviewer: 'security', attempt: 1, digest: 'sha256:b' }, value = verdictsRead([code, security]);
  assert.match(value, /^[0-9a-f]{8}$/); assert.equal(verdictsRead([security, code]), value);
  for (const other of [[code], [code, security, { ...security, attempt: 2 }], [code, { ...security, digest: 'sha256:c' }], []]) assert.notEqual(verdictsRead(other), value);
  assert.equal(verdictsRead([code, security, { ...code, digest: 'sha256:d', finalizes: 'resolve' }]), value);
  assert.notEqual(verdictsRead([code, security, { ...code, digest: 'sha256:d', finalizes: 'second-answer' }]), value);
});
