// ADR 0010, decisions 4 to 7: a switch that dies at any of its writes is undone by recover.
// Its own file: the test runs a switch once per write and takes as long as the other switch tests together.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { recoverSwitch } from '../src/router-worker/switch.mjs'
import { readLease } from '../src/router-worker/lease.mjs';
import { fixture, wentBack } from './fixtures/router-worker/standing-team.mjs';

const refusal = result => result.errors?.[0];
const sansLedger = tree => tree.split('\n').filter(line => !line.endsWith('./pm-decisions.md')).join('\n');
const sansBackup = tree => tree.split('\n').filter(line => !line.includes('./holiday/.switch-backup-')).join('\n');
const passes = () => ({ ok: true, verdict: 'DEPLOYMENT-STRUCTURALLY-COMPLETE (injected)' });

// The process "dies" at its nth write under `roots`: that write and every later one fail, so nothing after it reaches the disk.
const WRITES = ['renameSync', 'writeFileSync', 'rmSync', 'mkdirSync', 'rmdirSync', 'appendFileSync', 'linkSync', 'unlinkSync', 'copyFileSync'];
function dieAt(n, roots, action) {
  const real = Object.fromEntries(WRITES.map(name => [name, fs[name]]));
  let seen = 0;
  for (const name of WRITES) fs[name] = (path, ...rest) => {
    if (roots.some(root => String(path).startsWith(root)) && ++seen >= n) throw Object.assign(Error('the process died'), { code: 'EDEAD' });
    return real[name](path, ...rest);
  };
  syncBuiltinESMExports();
  try { action(); } catch { /* the death itself */ } finally { Object.assign(fs, real); syncBuiltinESMExports(); }
  return seen;
}

test('a switch that dies at any write is undone by recover: the tree is as before, the lock is free, the next switch is possible', t => {
  const f = fixture(t, { specialist: true }), roots = [f.root + '/', f.product + '/'], keep = join(f.base, 'snapshot');
  // The team has settings of its own, so every rollback has a file to put back.
  writeFileSync(join(f.root, '.claude/settings.json'), JSON.stringify({ env: { KEEP: '1' }, permissions: { deny: ['Read(./kit/tests/**)'] } }, null, 4) + '\n');
  const entries = dir => readdirSync(dir).filter(name => name !== 'kit');
  const save = () => { rmSync(keep, { recursive: true, force: true }); mkdirSync(keep); for (const name of entries(f.root)) cpSync(join(f.root, name), join(keep, name), { recursive: true }); };
  const unlock = () => { for (const name of readdirSync(join(f.product, '.git'))) if (name.startsWith('rw-ownership-lease')) rmSync(join(f.product, '.git', name)); };
  const reset = () => { for (const name of entries(f.root)) rmSync(join(f.root, name), { recursive: true, force: true }); for (const name of entries(keep)) cpSync(join(keep, name), join(f.root, name), { recursive: true }); unlock(); };
  const recover = () => recoverSwitch({ teamRoot: f.kit, instanceRoot: f.root });
  // A death inside the lock's own release leaves the lock's guard file; its message names it, the operator removes it.
  const recoverAfterDeath = () => {
    const recovered = recover();
    if (!/release-lock/.test(refusal(recovered)?.reason ?? '')) return recovered;
    rmSync(join(f.product, '.git/rw-ownership-lease.json.release-lock')); return recover();
  };
  // Every write of the restore; a first switch drafts and stages a team for each attempt, so it is sampled.
  const cases = [['router-worker', { spec: f.spec }, (n, total) => n <= 3 || n > total - 6 || n % 12 === 0],
    ['router-worker', { spec: f.spec }, () => true, () => wentBack(f)]];
  for (const [to, request, sampled, prepare] of cases) {
    prepare?.(); save();
    const before = sansLedger(f.tree()), confirm = f.propose(to, request).digest, attempt = () => f.apply(to, request, confirm, { validate: passes });
    const total = dieAt(Infinity, roots, attempt), switched = sansLedger(f.tree());
    assert.ok(total > 20, `the switch to ${to} was made (${total} writes)`);
    for (let n = 1; n <= total; n++) {
      if (!sampled(n, total)) continue;
      reset(); dieAt(n, roots, attempt);
      const recovered = recoverAfterDeath();
      const where = `switch to ${to}, death at write ${n} of ${total}`;
      assert.ok(recovered.stage === 'switch-rolled-back' || /no interrupted switch/.test(refusal(recovered).reason), `${where}: ${JSON.stringify(recovered)}`);
      assert.equal(readLease({ productRoot: f.product }).status, 'free', where);
      // Once the journal is gone the switch is done; only the copy of the settings it kept aside may be left.
      if (!recovered.stage && sansBackup(sansLedger(f.tree())) === switched) continue;
      assert.equal(sansLedger(f.tree()), before, where);
      assert.equal(f.propose(to, request).digest, confirm, `${where}: the same switch can be proposed again`);
    }
    // A recover that dies itself, at each of its writes, is finished by the next recover.
    const late = total - 6, undo = (() => { reset(); dieAt(late, roots, attempt); return dieAt(Infinity, roots, recover); })();
    // Every second write of the recover: enough to land in each of its phases.
    for (let m = 1; m <= undo; m += 2) {
      reset(); dieAt(late, roots, attempt); dieAt(m, roots, recover);
      const again = recoverAfterDeath(), where = `switch to ${to}, death at write ${late}, recover dead at its write ${m} of ${undo}`;
      assert.ok(again.stage === 'switch-rolled-back' || /no interrupted switch/.test(refusal(again).reason), `${where}: ${JSON.stringify(again)}`);
      assert.equal(sansLedger(f.tree()), before, where); assert.equal(readLease({ productRoot: f.product }).status, 'free', where);
    }
    reset(); assert.equal(attempt().errors, undefined);
  }
  // A copy that lost a file is never read as "there was no file": recover stops instead of deleting the team's settings.
  const last = () => f.apply('router-worker', { spec: f.spec }, undefined, { validate: passes });
  reset(); const writes = dieAt(Infinity, roots, last); reset(); dieAt(writes - 6, roots, last);
  const backup = readdirSync(join(f.root, 'holiday')).find(name => name.startsWith('.switch-backup-'));
  assert.ok(backup, 'the death left the copy in place'); rmSync(join(f.root, 'holiday', backup, '0'));
  assert.match(refusal(recover()).reason, /settings\.json kept aside by the switch is missing/); assert.ok(existsSync(join(f.root, '.claude/settings.json')));
  // A journal that does not name its copy is not rolled back as if there were none.
  const journalPath = join(f.root, 'holiday/.switch-in-progress.json'), journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  for (const bad of [undefined, 7, '../../.claude', '.switch-backup-00']) {
    writeFileSync(journalPath, JSON.stringify({ ...journal, backup: bad })); const tree = f.tree();
    assert.match(refusal(recover()).reason, /copy of the settings/, String(bad)); assert.equal(f.tree(), tree);
  }
});
