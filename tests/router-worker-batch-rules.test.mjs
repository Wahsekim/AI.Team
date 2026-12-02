// A live smoke's workers skipped the files their wrappers require: before freezes the workers' rules, once per batch, into the engine's arguments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { beforeBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { lackingRules, RULE_FILES, RULES_NOTE } from '../src/router-worker/worker-rules.mjs';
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

test('before freezes each duty\'s rules files once into the arguments, leaves the briefs to say they follow, and records each digest and size', async t => {
  const f = live(t), record = await f.before(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  const [plan] = record.args.plan;
  // The shared rules and the chaos role live in the kit; the role files, the contract and the instantiated verify discipline in the team.
  const kitOwned = ['meta', 'chaos'];
  for (const [name, path] of Object.entries(FILES)) {
    const at = kitOwned.includes(name) ? `kit/${path}` : path, bytes = readFileSync(join(f.root, at));
    assert.deepEqual(record.workerRules[name], { path: at, digest: bytesDigest(bytes), bytes: bytes.length }, name);
  }
  for (const [duty, section] of [['exec', record.args.workerRules.exec], ['check', record.args.workerRules.check], ['guard', record.args.guardRules]]) assert.deepEqual(lackingRules(section, duty, record.workerRules), [], duty);
  assert.ok(record.args.workerRules.exec.includes(readFileSync(join(f.root, FILES.exec), 'utf8')));
  for (const brief of [plan.brief, plan.verifierBrief]) { assert.ok(brief.split('\n').includes(RULES_NOTE)); assert.ok(!brief.includes('Rules file')); }
});

test('a role file in the team root wins over the kit\'s, and one only under kit/ is read there and named by that path', async t => {
  const f = live(t), kitCopy = join(f.kit, FILES.check);
  mkdirSync(join(f.kit, 'agents'), { recursive: true });
  writeFileSync(join(f.kit, FILES.exec), '# Kit exec rules\n\nKIT-EXEC-MARK\n');
  renameSync(join(f.root, FILES.check), kitCopy);
  const record = await f.before(batchOf(ticket('US-01', ['src/a.js'])));
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  assert.equal(record.workerRules.exec.path, FILES.exec); assert.doesNotMatch(record.args.workerRules.exec, /KIT-EXEC-MARK/);
  assert.equal(record.workerRules.check.path, `kit/${FILES.check}`);
  assert.deepEqual(lackingRules(record.args.workerRules.check, 'check', record.workerRules), []);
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

// A link or a folder in the team root would let the kit's copy stand in for the team's file unnoticed.
test('a rules path in the team root that is a link or a folder refuses before, though the kit holds the file, and opens nothing', async t => {
  const f = live(t), one = batchOf(ticket('US-01', ['src/a.js'])), path = join(f.root, FILES.meta);
  mkdirSync(join(f.root, 'agents/_shared'), { recursive: true });
  symlinkSync(join(f.kit, FILES.meta), path);
  const linked = (await f.before(one)).errors?.[0];
  assert.equal(linked?.code, 'WORKER_RULES_MISSING'); assert.match(linked.reason, /^agents\/_shared\/meta-rules\.md in the team root is a symbolic link; .*Replace it with the file itself/);
  rmSync(path); mkdirSync(path);
  const folder = (await f.before(one)).errors?.[0];
  assert.equal(folder?.code, 'WORKER_RULES_MISSING'); assert.match(folder.reason, /^agents\/_shared\/meta-rules\.md in the team root is not a regular file/);
  assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  rmSync(path, { recursive: true });
  assert.equal((await f.before(one)).errors, undefined, 'with the path gone, the kit\'s copy is read');
});
