// A batch does not open on a Mac that nothing keeps awake for its whole run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sleepHolds, canSleep } from '../src/router-worker/host-awake.mjs';
import { BATCH_FILE } from '../src/router-worker/batch.mjs';
import { fixture, git } from './fixtures/router-worker/standing-team.mjs';

const HEAD = 'Assertion status system-wide:\n   PreventUserIdleSystemSleep     1\n   PreventSystemSleep             0\nListed by owning process:\n';
const caffeinate = (details, kind = 'PreventUserIdleSystemSleep', timeout = '') => `   pid 2001(caffeinate): [0x0008434200018c8a] 00:00:05 ${kind} named: "caffeinate command-line tool"  \n\tDetails: ${details}\n\tLocalized=THE CAFFEINATE TOOL IS PREVENTING SLEEP.\n${timeout}`;
const DISPLAY = '   pid 377(powerd): [0x0008411a00018b76] 01:41:57 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  \n';
const APP = '   pid 4321(Claude): [0x000858a4000199b1] 00:01:31 NoIdleSleepAssertion named: "Electron"  \n';
const TIMED = caffeinate('caffeinate asserting for 300 secs', undefined, '\tTimeout will fire in 87 secs Action=TimeoutActionRelease\n');
const FOREVER = caffeinate('caffeinate asserting forever'), SESSION = caffeinate('caffeinate asserting on behalf of Process ID 700\n\tCreated for PID: 700. ');
const WRAPPED = caffeinate('caffeinate asserting on behalf of \'claude\' (pid 700)');
// A header this reader cannot take apart, with a timer of its own under it.
const ODD = '   pid 3000(Foo (Helper)): [0x0008434200098c8d] 00:00:09 UserIsActive\n\tTimeout will fire in 12 secs Action=TimeoutActionRelease\n';
const on = (...parts) => canSleep({ platform: 'darwin', read: () => ({ status: 0, stdout: HEAD + parts.join('') }), above: () => new Set([800, 700]) });

test('each assertion is read with its owner, its kind and what caffeinate says it lasts for', () => {
  assert.deepEqual(sleepHolds(HEAD + DISPLAY + TIMED + SESSION + ODD), [
    { owner: 'powerd', kind: 'PreventUserIdleSystemSleep', details: null },
    { owner: 'caffeinate', kind: 'PreventUserIdleSystemSleep', details: 'caffeinate asserting for 300 secs' },
    { owner: 'caffeinate', kind: 'PreventUserIdleSystemSleep', details: 'caffeinate asserting on behalf of Process ID 700' },
    { owner: 'Foo (Helper)', kind: 'UserIsActive', details: null },
  ]);
});

test('a caffeinate that lasts for ever, or as long as the session this command runs under, keeps the Mac awake for a batch', () => {
  for (const [parts, why] of [[[FOREVER], 'for ever'], [[SESSION], 'waiting on the session'], [[WRAPPED], 'started around the session'], [[TIMED, SESSION, ODD, DISPLAY], 'whatever is listed around it']])
    assert.equal(on(...parts), null, why);
});

test('nothing else does: the display, the desktop app, a timer, a process of another session, a hold that needs mains power', () => {
  const elsewhere = caffeinate('caffeinate asserting on behalf of Process ID 4242'), utility = caffeinate('caffeinate asserting on behalf of \'sleep\' (pid 4243)');
  for (const [parts, why] of [[[], 'nothing held'], [[DISPLAY], 'the display being on'], [[APP], 'the desktop app at work'], [[TIMED], 'a caffeinate that ends on a timer'],
    [[elsewhere], 'a caffeinate that waits on another process'], [[utility], 'a caffeinate around another command'], [[caffeinate('caffeinate asserting forever', 'PreventSystemSleep')], 'caffeinate -s, which holds on mains power only'],
    [[caffeinate('caffeinate asserting forever', 'PreventUserIdleDisplaySleep')], 'a hold on the display alone'], [[DISPLAY, APP, TIMED, elsewhere], 'all of them together']])
    assert.match(on(...parts), /Nothing keeps this Mac awake[^]*caffeinate -i -w \$PPID/, why);
});

test('a host that is not a Mac is not checked, and a Mac whose assertions cannot be read is refused', () => {
  assert.equal(canSleep({ platform: 'linux', read: () => { throw new Error('not read'); } }), null);
  assert.match(canSleep({ platform: 'darwin', read: () => ({ status: 1, stdout: '' }) }), /cannot be read/);
  assert.match(canSleep({ platform: 'darwin', read: () => ({ status: null, stdout: '', error: new Error('ENOENT') }) }), /cannot be read/);
  assert.match(canSleep({ platform: 'darwin', read: () => ({ status: 0, stdout: HEAD + FOREVER }), above: () => null }), /processes \(ps\) cannot be read/);
});

// What a PM told to keep the Mac awake may try first: such a hold ends when before returns.
test('a caffeinate wrapped around the command, or waiting on the shell that runs it, is refused on this Mac', { skip: process.platform !== 'darwin' || canSleep() === null }, () => {
  const probe = 'import(process.argv[1]).then(m => console.log(JSON.stringify(m.canSleep())))', module = new URL('../src/router-worker/host-awake.mjs', import.meta.url).href;
  const shell = script => JSON.parse(spawnSync('/bin/sh', ['-c', script, 'sh', process.execPath, probe, module], { encoding: 'utf8', detached: true }).stdout);
  // The probe runs once pmset lists the hold, so neither case is decided by how fast caffeinate starts.
  const waitingOn = pid => `caffeinate -i -w ${pid} & n=0; until /usr/bin/pmset -g assertions | grep -q "on behalf of Process ID ${pid}$"; do n=$((n+1)); [ $n -gt 200 ] && exit 9; sleep 0.05; done; "$1" -e "$2" "$3"; kill $!`;
  assert.match(shell('caffeinate -i "$1" -e "$2" "$3"'), /Nothing keeps this Mac awake/, 'wrapped around the command');
  assert.match(shell(waitingOn('$$')), /Nothing keeps this Mac awake/, 'waiting on the shell of the call');
  assert.equal(shell(waitingOn('$PPID')), null, 'waiting on the process above the call, as the refusal says');
});

// The other files that run the CLI hold a caffeinate for their own process (tests/support/awake.mjs); this one holds none.
test('CLI: before refuses on this Mac while nothing keeps it awake, and opens nothing', { skip: process.platform !== 'darwin' || canSleep() === null }, t => {
  const f = fixture(t); assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: ['npm test'] } }).errors, undefined); git(f.product, 'checkout', '-q', '-b', 'work');
  const file = join(f.base, 'batch.json'); writeFileSync(file, '{}');
  const done = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root], { encoding: 'utf8' });
  assert.equal(done.status, 2, done.stdout + done.stderr);
  assert.match(JSON.parse(done.stderr).errors[0].reason, /Nothing keeps this Mac awake/); assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
});
