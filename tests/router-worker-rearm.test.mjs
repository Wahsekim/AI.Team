// The write boundary of a live Router/Worker team is rebuilt by team-mode.mjs boundary (mode-switch.md, "Rebuilding the write boundary").
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { proposeSwitch, switchMode } from '../src/router-worker/switch.mjs';
import { proposeRearm, rearmBoundary } from '../src/router-worker/rearm.mjs';
import { readBoundary, boundaryGap, reviewBoundary, openBoundary, decideCall, BOUNDARY_FILE } from '../src/router-worker/write-boundary.mjs';
import { acquireLease, releaseLease } from '../src/router-worker/lease.mjs';
import { fixture } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, refusal } from './fixtures/router-worker/review.mjs';

const common = f => ({ teamRoot: f.kit, instanceRoot: f.root });
const rearm = (f, extra = {}) => rearmBoundary({ ...common(f), atTerminal: true, confirm: proposeRearm(common(f)).digest, ...extra });
const boundary = f => join(f.root, BOUNDARY_FILE), ledger = f => f.read('pm-decisions.md');
const batch = () => batchOf(ticket('US-01', ['src/a.js']));

test('a team whose boundary file is gone cannot open a batch until the owner rebuilds it, and the refusal names the command', async t => {
  const f = live(t), kept = readFileSync(boundary(f), 'utf8'), settings = f.read('.claude/settings.json');
  assert.match(refusal(proposeRearm(common(f))).reason, /holds; there is nothing to rebuild/);
  rmSync(boundary(f));
  assert.match(refusal(await f.before(batch())).reason, /Rebuild it with: node kit\/scripts\/team-mode\.mjs boundary --instance/);
  const proposal = proposeRearm(common(f));
  assert.deepEqual([proposal.stage, proposal.found, proposal.productRoot], ['boundary-proposed', 'no write boundary is armed, or it was changed after arming', f.product]);
  assert.match(refusal(rearm(f, { confirm: 'sha256:' + '0'.repeat(64) })).reason, /does not confirm this proposal/);
  assert.match(refusal(rearm(f, { atTerminal: false })).reason, /only when the owner types the code/);
  assert.equal(readBoundary(f.root), null, 'a refused rebuild writes nothing');
  const done = rearm(f);
  assert.equal(done.stage, 'boundary-rebuilt', JSON.stringify(done.errors));
  assert.equal(readFileSync(boundary(f), 'utf8'), kept, 'the file the switch wrote');
  assert.equal(f.read('.claude/settings.json'), settings, 'the hooks as the switch registered them');
  assert.match(ledger(f), new RegExp(`WRITE BOUNDARY REBUILT: no write boundary is armed, or it was changed after arming; proposal ${proposal.digest} was confirmed by its code, typed at an interactive terminal\\.\\n$`));
  assert.equal((await f.before(batch())).errors, undefined, 'a batch opens again');
  assert.match(refusal(proposeRearm(common(f))).reason, /A batch is open; abort it first/);
});

test('a changed boundary file and an unregistered hook are each found, named in the proposal and repaired', t => {
  const f = live(t), settings = f.read('.claude/settings.json');
  writeFileSync(boundary(f), readFileSync(boundary(f), 'utf8').replace('"closed"', '"batch"'));
  assert.equal(proposeRearm(common(f)).found, 'no write boundary is armed, or it was changed after arming');
  assert.equal(rearm(f).stage, 'boundary-rebuilt');
  assert.equal(readBoundary(f.root).state, 'closed');
  const unhooked = JSON.parse(settings); unhooked.hooks.PreToolUse = [];
  writeFileSync(join(f.root, '.claude/settings.json'), JSON.stringify(unhooked));
  assert.equal(proposeRearm(common(f)).found, 'the write-boundary hook is not registered, or its file is missing');
  assert.equal(rearm(f).stage, 'boundary-rebuilt');
  assert.deepEqual(JSON.parse(f.read('.claude/settings.json')), JSON.parse(settings));
  writeFileSync(join(f.root, '.claude/settings.local.json'), JSON.stringify({ disableAllHooks: true }));
  rmSync(boundary(f));
  assert.match(refusal(rearm(f)).reason, /could not be rebuilt: \.claude\/settings\.local\.json disables all hooks/, 'a gap the rebuild cannot close is reported');
  assert.equal(readBoundary(f.root), null);
});

test('an intact boundary that is not closed is never rebuilt: a review in progress keeps its reviewers under the boundary', t => {
  const f = live(t), reviewers = { security: 'rw-security', architect: 'rw-architect' };
  const write = { tool_name: 'Write', agent_type: 'rw-security', cwd: f.product, tool_input: { file_path: join(f.product, 'src/x.js') } };
  const judged = () => decideCall({ input: write, boundary: readBoundary(f.root), projectDir: f.root }).decision;
  for (const periodic of [true, false]) {
    if (!periodic) openBoundary({ teamRoot: f.root, productRoot: f.product, writePaths: ['src/a.js'] });
    reviewBoundary({ teamRoot: f.root, runId: periodic ? 'periodic-1' : 'rw-1', reviewers, periodic });
    const kept = readFileSync(boundary(f), 'utf8'), lines = ledger(f);
    assert.equal(judged(), 'deny');
    assert.match(refusal(proposeRearm(common(f))).reason, /a review is in progress under it; finish the review first.*An intact boundary is not rebuilt/);
    assert.match(refusal(rearmBoundary({ ...common(f), atTerminal: true, confirm: 'sha256:' + '0'.repeat(64) })).reason, /An intact boundary is not rebuilt/);
    assert.deepEqual([readFileSync(boundary(f), 'utf8'), ledger(f), judged()], [kept, lines, 'deny'], 'the boundary, the ledger and the verdict on a reviewer write are as they were');
    rmSync(boundary(f)); assert.equal(rearm(f).stage, 'boundary-rebuilt');
  }
  openBoundary({ teamRoot: f.root, productRoot: f.product, writePaths: ['src/a.js'] });
  assert.match(refusal(proposeRearm(common(f))).reason, /open; clear it with: rw-batch\.mjs abort.*An intact boundary is not rebuilt/);
});

test('the rebuild is refused while the product lock is held or a switch is interrupted', t => {
  const f = live(t); rmSync(boundary(f));
  const lock = acquireLease({ teamRoot: f.root, productRoot: f.product, command: true });
  assert.match(refusal(proposeRearm(common(f))).reason, /holds the lock on the product repository/);
  releaseLease({ productRoot: f.product, lease: lock.lease.digest });
  mkdirSync(join(f.root, 'holiday'), { recursive: true }); writeFileSync(join(f.root, 'holiday/.switch-in-progress.json'), '{}');
  assert.match(refusal(proposeRearm(common(f))).reason, /switch recover/);
  assert.equal(readBoundary(f.root), null);
});

test('a team installed directly, with no specialist team to switch to, rebuilds its boundary', t => {
  const f = fixture(t, { roles: null, blank: true, mode: 'router-worker' }), install = { to: 'router-worker', request: { spec: f.spec }, ...f.common, firstInstall: true };
  assert.match(refusal(proposeRearm(common(f))).reason, /not live in Router\/Worker mode/);
  assert.equal(switchMode({ ...install, atTerminal: true, confirm: proposeSwitch(install).digest }).errors, undefined);
  assert.notEqual(proposeSwitch({ to: 'specialist', request: {}, ...f.common }).errors, undefined, 'the two switches are not open to this team');
  rmSync(boundary(f));
  assert.equal(rearm(f).stage, 'boundary-rebuilt');
  const profile = JSON.parse(f.read('profiles/team-mode.json'));
  assert.equal(readBoundary(f.root).state, 'closed');
  assert.equal(boundaryGap({ teamRoot: f.root, productRoot: profile.spec.project.productRoot, wrappers: Object.fromEntries(Object.entries(readBoundary(f.root).wrappers).map(([name, entry]) => [entry.duty, name])) }), null);
});

test('CLI: without a terminal the command prints the proposal and changes nothing', t => {
  const f = live(t); rmSync(boundary(f));
  const run = (...args) => spawnSync(process.execPath, [join(f.kit, 'scripts/team-mode.mjs'), 'boundary', ...args], { encoding: 'utf8' });
  const proposed = run('--instance', f.root);
  assert.equal(proposed.status, 2); assert.match(proposed.stdout, /"stage": "boundary-proposed"/); assert.match(proposed.stderr, /Nothing was changed/);
  assert.equal(readBoundary(f.root), null);
  assert.equal(run().status, 1, 'usage');
});
