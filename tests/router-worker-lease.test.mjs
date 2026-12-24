// Rollout gate G-02: one host owns a product at a time. The lease lives in the
// product's Git metadata, so it is shared by every team root and work tree and
// never appears in the candidate diff.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { acquireLease, readLease, releaseLease } from '../src/router-worker/lease.mjs';
import { digest } from '../src/loop/contracts.mjs';

const CLI = fileURLToPath(new URL('../scripts/lease-router-worker.mjs', import.meta.url));
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
const readFileSyncText = path => fs.readFileSync(path, 'utf8');
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'rw-lease-'))), team = join(base, 'demo.team'), other = join(base, 'other.team'), product = join(base, 'product');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(team); mkdirSync(other);
  write(product, 'src/app.js', 'export const x = 1;\n');
  git(product, 'init', '-q'); git(product, 'add', '-A'); git(product, 'commit', '-q', '-m', 'product');
  return { base, team, other, product };
}

test('a free product is acquired once; the lease is self-digested and leaves the work tree clean', t => {
  const f = fixture(t);
  assert.deepEqual(readLease({ productRoot: f.product }), { status: 'free' });
  const acquired = acquireLease({ teamRoot: f.team, productRoot: f.product });
  assert.equal(acquired.errors, undefined, JSON.stringify(acquired.errors));
  assert.equal(acquired.status, 'held'); assert.equal(acquired.lease.teamRoot, f.team); assert.equal(acquired.lease.productRoot, f.product);
  const { digest: recorded, ...body } = acquired.lease;
  assert.equal(recorded, digest(body));
  assert.equal(git(f.product, 'status', '--porcelain', '--ignored'), '', 'the lease is not a work-tree path');
  assert.deepEqual(readLease({ productRoot: f.product }), acquired);
});

test('a held product refuses a second host and a second session of the same team root', t => {
  const f = fixture(t), first = acquireLease({ teamRoot: f.team, productRoot: f.product });
  for (const team of [f.other, f.team]) {
    const second = acquireLease({ teamRoot: team, productRoot: f.product });
    assert.equal(second.errors?.[0].code, 'LEASE_HELD', JSON.stringify(second));
  }
  assert.deepEqual(readLease({ productRoot: f.product }), first, 'the refused attempts leave the lease untouched');
  assert.deepEqual(readdirSync(join(f.product, '.git')).filter(name => name.includes('rw-ownership')), ['rw-ownership-lease.json'], 'no temporary file is left behind');
});

test('a linked work tree shares the lease of its repository', t => {
  const f = fixture(t), second = join(f.base, 'second');
  git(f.product, 'worktree', 'add', '-q', second, '-b', 'other');
  const first = acquireLease({ teamRoot: f.team, productRoot: f.product });
  assert.equal(acquireLease({ teamRoot: f.other, productRoot: second }).errors?.[0].code, 'LEASE_HELD');
  assert.equal(readLease({ productRoot: second }).lease.digest, first.lease.digest);
});

test('release needs the digest of the lease that is held; afterwards the product is free again', t => {
  const f = fixture(t), held = acquireLease({ teamRoot: f.team, productRoot: f.product });
  assert.equal(releaseLease({ productRoot: f.product, lease: 'sha256:' + '0'.repeat(64) }).errors?.[0].code, 'LEASE_MISMATCH');
  assert.equal(readLease({ productRoot: f.product }).status, 'held');
  assert.deepEqual(releaseLease({ productRoot: f.product, lease: held.lease.digest }), { status: 'free', released: held.lease.digest });
  assert.equal(releaseLease({ productRoot: f.product, lease: held.lease.digest }).errors?.[0].code, 'LEASE_NOT_HELD');
  const again = acquireLease({ teamRoot: f.other, productRoot: f.product });
  assert.equal(again.status, 'held'); assert.notEqual(again.lease.digest, held.lease.digest, 'every lease is distinct');
});

test('an unreadable lease is unknown: it is neither taken over nor released by the tool', t => {
  const f = fixture(t), held = acquireLease({ teamRoot: f.team, productRoot: f.product });
  writeFileSync(join(f.product, '.git/rw-ownership-lease.json'), JSON.stringify({ ...held.lease, teamRoot: f.other }));
  assert.equal(readLease({ productRoot: f.product }).status, 'unknown', 'a record that does not match its digest is not trusted');
  assert.equal(acquireLease({ teamRoot: f.team, productRoot: f.product }).errors?.[0].code, 'LEASE_HELD');
  assert.equal(releaseLease({ productRoot: f.product, lease: held.lease.digest }).errors?.[0].code, 'LEASE_MISMATCH');
});

test('releases are serialized: a release paused before its unlink cannot remove a later lease', t => {
  const f = fixture(t), held = acquireLease({ teamRoot: f.team, productRoot: f.product }), path = join(f.product, '.git/rw-ownership-lease.json');
  const unlink = fs.unlinkSync, during = {};
  fs.unlinkSync = function (target) {
    if (target === path && !during.entered) {
      during.entered = true;
      during.release = releaseLease({ productRoot: f.product, lease: held.lease.digest });
      during.acquire = acquireLease({ teamRoot: f.other, productRoot: f.product });
    }
    return unlink(target);
  };
  syncBuiltinESMExports();
  let outer;
  try { outer = releaseLease({ productRoot: f.product, lease: held.lease.digest }); } finally { fs.unlinkSync = unlink; syncBuiltinESMExports(); }
  assert.equal(during.release.errors?.[0].code, 'LEASE_BUSY', 'a second release waits outside while the first holds the release lock');
  assert.equal(during.acquire.errors?.[0].code, 'LEASE_HELD', 'no replacement lease exists before the unlink');
  assert.deepEqual(outer, { status: 'free', released: held.lease.digest });
  assert.deepEqual(readdirSync(join(f.product, '.git')).filter(name => name.includes('rw-ownership')), [], 'the release lock is removed');
});

test('an interrupted release leaves its lock: later releases are refused until the operator removes it', t => {
  const f = fixture(t), held = acquireLease({ teamRoot: f.team, productRoot: f.product }), lock = join(f.product, '.git/rw-ownership-lease.json.release-lock');
  writeFileSync(lock, 'left by a crashed release\n');
  assert.equal(releaseLease({ productRoot: f.product, lease: held.lease.digest }).errors?.[0].code, 'LEASE_BUSY');
  assert.deepEqual(readLease({ productRoot: f.product }), held, 'the lease and the foreign lock are untouched');
  assert.equal(readFileSyncText(lock), 'left by a crashed release\n');
  rmSync(lock);
  assert.equal(releaseLease({ productRoot: f.product, lease: held.lease.digest }).status, 'free');
});

test('only a repository root separate from the team root can be leased', t => {
  const f = fixture(t);
  assert.equal(acquireLease({ teamRoot: f.team, productRoot: join(f.product, 'src') }).errors?.[0].code, 'INVALID_LEASE');
  assert.equal(acquireLease({ teamRoot: f.team, productRoot: f.base }).errors?.[0].code, 'INVALID_LEASE');
  assert.equal(acquireLease({ teamRoot: f.product, productRoot: f.product }).errors?.[0].code, 'INVALID_LEASE');
  assert.equal(readLease({ productRoot: f.product }).status, 'free');
});

test('concurrent hosts: exactly one acquires', async t => {
  const f = fixture(t);
  const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise(done => {
    const child = spawn(process.execPath, [CLI, 'acquire', '--team-root', f.team, '--product-root', f.product], { stdio: 'ignore' });
    child.on('close', done);
  })));
  assert.equal(runs.filter(code => code === 0).length, 1, `exit codes ${runs}`);
  assert.equal(runs.filter(code => code === 2).length, 7);
  assert.equal(readLease({ productRoot: f.product }).status, 'held');
});

// A real process that takes the lease, for a command (commandPid) or across commands, then ends, or stays alive until the test ends.
const LEASE = new URL('../src/router-worker/lease.mjs', import.meta.url).href;
const takerScript = (options, stay) => `import { acquireLease } from ${JSON.stringify(LEASE)};
process.stdout.write(JSON.stringify(acquireLease(${JSON.stringify(options)})) + '\\n');${stay ? ' setInterval(() => {}, 1000);' : ''}`;
const ended = options => { const run = spawnSync(process.execPath, ['--input-type=module', '-e', takerScript(options, false)], { encoding: 'utf8' }); return { pid: run.pid, taken: JSON.parse(run.stdout) }; };
function living(t, options, script = takerScript(options, true)) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  return new Promise(done => { let out = ''; child.stdout.on('data', data => { out += data; if (out.endsWith('\n')) done({ child, taken: JSON.parse(out) }); }); });
}
const gone = child => new Promise(done => { child.once('exit', done); child.kill('SIGKILL'); });

test('a command\'s lease names its process; one whose process ended is taken over by the same team, and a live one, a batch\'s and another team\'s are refused, saying which', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true };
  const dead = ended(mine);
  assert.equal(dead.taken.lease.commandPid, dead.pid, 'a command\'s lease records the process that holds it');
  const taken = acquireLease(mine);
  assert.equal(taken.errors, undefined, JSON.stringify(taken.errors)); assert.equal(taken.lease.commandPid, process.pid); assert.notEqual(taken.lease.digest, dead.taken.lease.digest);
  assert.deepEqual(readLease({ productRoot: f.product }), taken);
  assert.equal(releaseLease({ productRoot: f.product, lease: taken.lease.digest }).status, 'free');

  const { child, taken: held } = await living(t, mine);
  const refused = acquireLease(mine);
  assert.equal(refused.errors?.[0].code, 'LEASE_HELD'); assert.match(refused.errors[0].reason, new RegExp(`command of this team that is still running \\(process ${child.pid}\\)`));
  assert.deepEqual(readLease({ productRoot: f.product }), held, 'a live command keeps its lease');
  await gone(child);
  const after = acquireLease({ teamRoot: f.team, productRoot: f.product });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors)); assert.equal(after.lease.commandPid, undefined, 'a lease held across commands, as a batch\'s, records no process');
  assert.equal(releaseLease({ productRoot: f.product, lease: after.lease.digest }).status, 'free');

  const batch = ended({ teamRoot: f.team, productRoot: f.product });
  const kept = acquireLease(mine);
  assert.equal(kept.errors?.[0].code, 'LEASE_HELD'); assert.match(kept.errors[0].reason, /held across commands by this team/);
  assert.deepEqual(readLease({ productRoot: f.product }), batch.taken, 'a batch\'s lease is never taken over');
  assert.equal(releaseLease({ productRoot: f.product, lease: batch.taken.lease.digest }).status, 'free');

  const foreign = ended({ ...mine, teamRoot: f.other });
  const theirs = acquireLease(mine);
  assert.equal(theirs.errors?.[0].code, 'LEASE_HELD'); assert.match(theirs.errors[0].reason, /another team root/);
  assert.deepEqual(readLease({ productRoot: f.product }), foreign.taken, 'another team\'s lease is never taken over');
  assert.deepEqual(readdirSync(join(f.product, '.git')).filter(name => name.includes('rw-ownership')), ['rw-ownership-lease.json'], 'no temporary or lock file is left behind');
});

test('two commands that find one dead command\'s lease: exactly one takes it over', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, dead = ended(mine);
  const takers = await Promise.all(Array.from({ length: 8 }, () => living(t, mine)));
  const won = takers.filter(({ taken }) => taken.status === 'held');
  assert.equal(won.length, 1, JSON.stringify(takers.map(({ taken }) => taken.errors?.[0] ?? taken.status)));
  assert.equal(readLease({ productRoot: f.product }).lease.commandPid, won[0].child.pid);
  assert.notEqual(readLease({ productRoot: f.product }).lease.digest, dead.taken.lease.digest);
  for (const { taken } of takers.filter(entry => entry !== won[0])) assert.match(taken.errors[0].reason, /still running|taking over or releasing/);
});

const releasing = (options, ms) => `import { acquireLease, releaseLease } from ${JSON.stringify(LEASE)};
const taken = acquireLease(${JSON.stringify(options)}); process.stdout.write(JSON.stringify(taken) + '\\n');
setTimeout(() => releaseLease({ productRoot: ${JSON.stringify(options.productRoot)}, lease: taken.lease.digest }), ${ms}); setTimeout(() => {}, 60000);`;
const timed = act => { const start = Date.now(), result = act(); return { result, ms: Date.now() - start }; };

test('a command that may wait takes the lease once the running command that holds it releases it', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true };
  await living(t, mine, releasing(mine, 1200));
  const { result, ms } = timed(() => acquireLease({ ...mine, waitMs: 20000 }));
  assert.equal(result.errors, undefined, JSON.stringify(result.errors)); assert.equal(result.lease.commandPid, process.pid);
  assert.ok(ms < 15000, `taken after ${ms} ms`);
});

test('a command that waited to its bound is refused, naming the holder and how long it waited', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, { child, taken: held } = await living(t, mine);
  const { result, ms } = timed(() => acquireLease({ ...mine, waitMs: 1000 }));
  assert.equal(result.errors?.[0].code, 'LEASE_HELD');
  assert.match(result.errors[0].reason, new RegExp(`still running \\(process ${child.pid}\\); this command waited 1 s for it$`));
  assert.ok(ms >= 1000, `refused after ${ms} ms`);
  assert.deepEqual(readLease({ productRoot: f.product }), held);
});

test('a command that may wait is refused at once by a batch, by another team\'s command and by its own process, and takes a dead command\'s lease at once', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, refusedAtOnce = said => {
    const { result, ms } = timed(() => acquireLease({ ...mine, waitMs: 30000 }));
    assert.match(result.errors?.[0].reason ?? '', said); assert.doesNotMatch(result.errors[0].reason, /waited/); assert.ok(ms < 10000, `refused after ${ms} ms`);
  };
  const free = lease => assert.equal(releaseLease({ productRoot: f.product, lease: lease.digest }).status, 'free');
  const batch = ended({ teamRoot: f.team, productRoot: f.product });
  refusedAtOnce(/held across commands by this team/); free(batch.taken.lease);
  const foreign = await living(t, { ...mine, teamRoot: f.other });
  refusedAtOnce(/another team root/); free(foreign.taken.lease);
  const own = acquireLease(mine);
  refusedAtOnce(/still running/); free(own.lease);
  ended(mine);
  const { result, ms } = timed(() => acquireLease({ ...mine, waitMs: 30000 }));
  assert.equal(result.status, 'held', JSON.stringify(result.errors)); assert.ok(ms < 10000, `taken after ${ms} ms`);
});

test('the wait is measured by the clock, the Git commands that look for the lease included', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, slow = join(f.base, 'slow'), path = process.env.PATH;
  await living(t, mine);
  fs.mkdirSync(slow); writeFileSync(join(slow, 'git'), `#!/bin/sh\nsleep 0.4\nPATH=${JSON.stringify(path)} exec git "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${slow}:${path}`; t.after(() => { process.env.PATH = path; });
  const { result, ms } = timed(() => acquireLease({ ...mine, waitMs: 2000 })), said = Number(/this command waited (\d+) s for it$/.exec(result.errors?.[0].reason)?.[1]);
  assert.ok(said >= 2 && Math.abs(ms / 1000 - said) <= 1, `said ${said} s after ${ms} ms`);
});

test('a holder that ends while a command looks at its lease is not waited for', async t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, kill = process.kill.bind(process), slept = t.mock.method(Atomics, 'wait');
  for (const looks of [1, 2]) {
    const { child, taken } = await living(t, mine); let seen = 0;
    const killed = t.mock.method(process, 'kill', (pid, signal) => { if (pid === child.pid && signal === 0 && ++seen > looks) throw Object.assign(Error('gone'), { code: 'ESRCH' }); return kill(pid, signal); });
    const next = acquireLease({ ...mine, waitMs: 20000 }); killed.mock.restore();
    assert.equal(next.status, 'held', JSON.stringify(next.errors)); assert.notEqual(next.lease.digest, taken.lease.digest);
    assert.equal(slept.mock.callCount(), 0, `gone after ${looks} look(s)`);
    assert.equal(releaseLease({ productRoot: f.product, lease: next.lease.digest }).status, 'free');
  }
});

test('a release that meets the end of another one still frees the lease', async t => {
  const f = fixture(t), lock = join(f.product, '.git/rw-ownership-lease.json.release-lock');
  const child = spawn(process.execPath, ['-e', `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(lock)}, ''); process.stdout.write('locked'); setTimeout(() => fs.unlinkSync(${JSON.stringify(lock)}), 300);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(done => child.stdout.once('data', done));
  const held = acquireLease({ teamRoot: f.team, productRoot: f.product, command: true });
  assert.equal(held.status, 'held', 'the lease is free for the next command while the release takes its lock away');
  assert.deepEqual(releaseLease({ productRoot: f.product, lease: held.lease.digest }), { status: 'free', released: held.lease.digest });
  assert.equal(readLease({ productRoot: f.product }).status, 'free');
});

test('a lease removed between the existence check and the read is free: the command that meets the gap takes the product', t => {
  const f = fixture(t), mine = { teamRoot: f.team, productRoot: f.product, command: true }, path = join(f.product, '.git/rw-ownership-lease.json');
  // The read that follows the existence check finds the file gone, as when another command takes a dead lease over.
  const gap = act => {
    const read = fs.readFileSync; let met = 0;
    fs.readFileSync = (file, ...rest) => { if (file === path && met++ === 0) rmSync(path); return read(file, ...rest); };
    syncBuiltinESMExports();
    try { return [act(), met]; } finally { fs.readFileSync = read; syncBuiltinESMExports(); }
  };
  ended(mine);
  assert.deepEqual(gap(() => readLease({ productRoot: f.product })), [{ status: 'free' }, 1]);
  ended(mine);
  const [taken, reads] = gap(() => acquireLease(mine));
  assert.equal(taken.status, 'held', JSON.stringify(taken.errors)); assert.ok(reads >= 1, 'the gap was met');
  assert.equal(readLease({ productRoot: f.product }).lease.digest, taken.lease.digest);
});

test('CLI: acquire, status and release with exit 0 held/free-as-asked, 2 refused, 1 usage', t => {
  const f = fixture(t), run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const free = run('status', '--product-root', f.product);
  assert.equal(free.status, 0, free.stderr); assert.equal(JSON.parse(free.stdout).status, 'free');
  const acquired = run('acquire', '--team-root', f.team, '--product-root', f.product);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease.digest;
  assert.equal(run('acquire', '--team-root', f.other, '--product-root', f.product).status, 2);
  assert.equal(JSON.parse(run('status', '--product-root', f.product).stdout).lease.digest, lease);
  assert.equal(run('release', '--product-root', f.product, '--lease', 'sha256:' + '1'.repeat(64)).status, 2);
  assert.equal(run('release', '--product-root', f.product, '--lease', lease).status, 0);
  assert.equal(run('acquire', '--product-root', f.product).status, 1, 'acquire needs a team root');
  assert.equal(run('seize', '--product-root', f.product).status, 1);
});
