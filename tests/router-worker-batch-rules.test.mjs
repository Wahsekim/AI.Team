// A live smoke's workers skipped the files their wrappers require: before freezes the workers' rules into their briefs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { beforeBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { holdsRule, RULE_FILES, DUTY_RULES } from '../src/router-worker/compile.mjs';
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
const FILES = RULE_FILES;

test('before freezes each worker\'s role file and the contract whole into its brief, the guard\'s into the Guardian\'s rules, and records each digest and size', async t => {
  const f = live(t), record = await f.before(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  const [plan] = record.args.plan;
  // The shared rules and the chaos role live in the kit; the role files, the contract and the instantiated verify discipline in the team.
  const kitOwned = ['meta', 'chaos'];
  for (const [name, path] of Object.entries(FILES)) {
    const at = kitOwned.includes(name) ? `kit/${path}` : path, bytes = readFileSync(join(f.root, at));
    assert.deepEqual(record.workerRules[name], { path: at, digest: bytesDigest(bytes), bytes: bytes.length }, name);
  }
  const held = text => Object.keys(FILES).filter(name => holdsRule(text, record.workerRules[name]));
  assert.deepEqual(held(plan.brief), ['exec', 'contract', 'meta', 'verify']);
  assert.deepEqual(held(plan.verifierBrief), ['check', 'contract', 'meta', 'verify']);
  assert.deepEqual(held(record.args.guardRules), ['guard', 'chaos']);
  assert.deepEqual({ exec: held(plan.brief), check: held(plan.verifierBrief), guard: held(record.args.guardRules) }, DUTY_RULES);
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

test('a missing role file, contract, verify discipline or chaos role, or an empty or oversized rules file, refuses before, naming the path, and opens nothing', async t => {
  const f = live(t), untouched = () => { assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
    assert.ok(Object.values(readBoundary(f.root).wrappers).every(entry => entry.writePaths.length === 0), 'the boundary is closed'); };
  const one = batchOf(ticket('US-01', ['src/a.js']));
  // The team's own files; agents/_shared/verify-discipline.md has only its seed under kit/, which is not a stand-in.
  assert.ok(existsSync(join(f.kit, 'agents/_shared/verify-discipline.template.md')) && !existsSync(join(f.kit, FILES.verify)));
  for (const name of ['exec', 'check', 'guard', 'contract', 'verify']) {
    const path = FILES[name], kept = readFileSync(join(f.root, path));
    rmSync(join(f.root, path));
    const refused = (await f.before(one)).errors?.[0];
    assert.equal(refused?.code, 'WORKER_RULES_MISSING', name);
    assert.ok(refused.reason.startsWith(`${path} is found neither in the team root nor under kit/`), refused.reason); untouched();
    writeFileSync(join(f.root, path), kept);
  }
  // The chaos role is the kit's: gone from the kit too, it refuses by its path.
  const chaos = readFileSync(join(f.kit, FILES.chaos)); rmSync(join(f.kit, FILES.chaos));
  const noChaos = (await f.before(one)).errors?.[0];
  assert.equal(noChaos?.code, 'WORKER_RULES_MISSING'); assert.ok(noChaos.reason.startsWith('agents/chaos.md is found neither in the team root nor under kit/'), noChaos.reason); untouched();
  writeFileSync(join(f.kit, FILES.chaos), chaos);
  const kept = readFileSync(join(f.root, FILES.guard));
  for (const text of ['  \n', 'x'.repeat(16385)]) {
    writeFileSync(join(f.root, FILES.guard), text);
    const refused = (await f.before(one)).errors?.[0];
    assert.equal(refused?.code, 'WORKER_RULES_MISSING'); assert.match(refused.reason, /^agents\/worker-guard\.md is empty, not UTF-8 text, or longer than 16384 bytes/); untouched();
  }
  writeFileSync(join(f.root, FILES.guard), kept);
  assert.equal((await f.before(one)).errors, undefined);
});
