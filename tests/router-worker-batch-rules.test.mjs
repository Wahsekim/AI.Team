// A live smoke's workers skipped the files their wrappers require: before freezes the workers' rules into their briefs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { beforeBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { holdsRule } from '../src/router-worker/compile.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { readBoundary } from '../src/router-worker/write-boundary.mjs';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { fixture, git, passing } from './fixtures/router-worker/standing-team.mjs';

const ticket = (id, paths) => ({ id, title: `Ticket ${id}`, goal: `Do ${id}`, acceptance: [`${id} works`], paths, estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, methods: { check: 'none' } });
const batchOf = (...tickets) => ({ tickets, verificationCommands: ['npm test'], sensitivePaths: ['src/auth/**'], nextLifecycleNumber: 1 });
function live(t) {
  const f = fixture(t); assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: ['npm test'] } }).errors, undefined); git(f.product, 'checkout', '-q', '-b', 'work');
  const before = batch => beforeBatch({ teamRoot: f.kit, instanceRoot: f.root, batch, runner: passing });
  return { ...f, before };
}
const FILES = { exec: 'agents/worker-exec.md', check: 'agents/worker-check.md', guard: 'agents/worker-guard.md', contract: 'agents/router-worker-contract.md' };

test('before freezes each worker\'s role file and the contract whole into its brief, the guard\'s into the Guardian\'s rules, and records each digest and size', async t => {
  const f = live(t), record = await f.before(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  const [plan] = record.args.plan;
  for (const [name, path] of Object.entries(FILES)) {
    const bytes = readFileSync(join(f.root, path));
    assert.deepEqual(record.workerRules[name], { path, digest: bytesDigest(bytes), bytes: bytes.length }, name);
  }
  const holds = (text, name) => holdsRule(text, record.workerRules[name]);
  assert.deepEqual(Object.keys(FILES).map(name => holds(plan.brief, name)), [true, false, false, true], 'exec: its role file and the contract');
  assert.deepEqual(Object.keys(FILES).map(name => holds(plan.verifierBrief, name)), [false, true, false, true], 'check: its role file and the contract');
  assert.deepEqual(Object.keys(FILES).map(name => holds(record.args.guardRules, name)), [false, false, true, false], 'the Guardian: its role file');
  assert.ok(plan.brief.includes(readFileSync(join(f.root, FILES.exec), 'utf8')));
  assert.match(plan.brief, /These are your rules\. The reading list in your wrapper is reference/);
});

test('a role file in the team root wins over the kit\'s, and one only under kit/ is read there and named by that path', async t => {
  const f = live(t), kitCopy = join(f.kit, FILES.check);
  mkdirSync(join(f.kit, 'agents'), { recursive: true });
  writeFileSync(join(f.kit, FILES.exec), '# Kit exec rules\n\nKIT-EXEC-MARK\n');
  renameSync(join(f.root, FILES.check), kitCopy);
  const record = await f.before(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  assert.equal(record.workerRules.exec.path, FILES.exec); assert.doesNotMatch(record.args.plan[0].brief, /KIT-EXEC-MARK/);
  assert.equal(record.workerRules.check.path, `kit/${FILES.check}`);
  assert.ok(holdsRule(record.args.plan[0].verifierBrief, record.workerRules.check));
});

test('a missing, empty or oversized rules file refuses before, naming the path, and opens nothing', async t => {
  const f = live(t), untouched = () => { assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
    assert.ok(Object.values(readBoundary(f.root).wrappers).every(entry => entry.writePaths.length === 0), 'the boundary is closed'); };
  const one = batchOf(ticket('US-01', ['src/a.js']));
  for (const [name, path] of Object.entries(FILES)) {
    const kept = readFileSync(join(f.root, path));
    rmSync(join(f.root, path));
    const refused = (await f.before(one)).errors?.[0];
    assert.equal(refused?.code, 'WORKER_RULES_MISSING', name);
    assert.ok(refused.reason.startsWith(`${path} is found neither in the team root nor under kit/`), refused.reason); untouched();
    writeFileSync(join(f.root, path), kept);
  }
  const kept = readFileSync(join(f.root, FILES.guard));
  for (const text of ['  \n', 'x'.repeat(8193)]) {
    writeFileSync(join(f.root, FILES.guard), text);
    const refused = (await f.before(one)).errors?.[0];
    assert.equal(refused?.code, 'WORKER_RULES_MISSING'); assert.match(refused.reason, /^agents\/worker-guard\.md is empty, not UTF-8 text, or longer than 8192 bytes/); untouched();
  }
  writeFileSync(join(f.root, FILES.guard), kept);
  assert.equal((await f.before(one)).errors, undefined);
});
