// A batch does not open on a Mac that nothing keeps awake for its whole run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sleepHolds, canSleep } from '../src/router-worker/host-awake.mjs';

const HEAD = 'Assertion status system-wide:\n   PreventUserIdleSystemSleep     1\n   PreventSystemSleep             0\nListed by owning process:\n';
const DISPLAY = '   pid 377(powerd): [0x0008411a00018b76] 01:41:57 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  \n';
const APP = '   pid 4321(Claude): [0x000858a4000199b1] 00:01:31 NoIdleSleepAssertion named: "Electron"  \n';
const TIMED = '   pid 1788(caffeinate): [0x0008582b000199a7] 00:03:33 PreventUserIdleSystemSleep named: "caffeinate command-line tool"  \n\tDetails: caffeinate asserting for 300 secs\n\tLocalized=THE CAFFEINATE TOOL IS PREVENTING SLEEP.\n\tTimeout will fire in 87 secs Action=TimeoutActionRelease\n';
const HELD = '   pid 2001(caffeinate): [0x0008434200018c8a] 00:00:05 PreventUserIdleSystemSleep named: "caffeinate command-line tool"  \n\tLocalized=THE CAFFEINATE TOOL IS PREVENTING SLEEP.\n';
const DISPLAY_ONLY = '   pid 2002(caffeinate): [0x0008434200058c8b] 00:00:05 PreventUserIdleDisplaySleep named: "caffeinate command-line tool"  \n';
const on = (...parts) => canSleep({ platform: 'darwin', read: () => ({ status: 0, stdout: HEAD + parts.join('') }) });

test('each assertion is read with its owner, its kind and whether it ends on a timer', () => {
  assert.deepEqual(sleepHolds(HEAD + DISPLAY + TIMED + HELD), [
    { owner: 'powerd', kind: 'PreventUserIdleSystemSleep', timed: false },
    { owner: 'caffeinate', kind: 'PreventUserIdleSystemSleep', timed: true },
    { owner: 'caffeinate', kind: 'PreventUserIdleSystemSleep', timed: false },
  ]);
});

test('only an untimed caffeinate that holds system sleep keeps the Mac awake for a batch', () => {
  assert.equal(on(DISPLAY, HELD), null);
  assert.equal(on(TIMED, HELD, DISPLAY), null, 'whatever else is listed around it');
  for (const [parts, why] of [[[], 'nothing held'], [[DISPLAY], 'the display being on'], [[APP], 'the desktop app at work'], [[TIMED], 'a caffeinate that ends on a timer'], [[DISPLAY_ONLY], 'a hold on the display alone'], [[DISPLAY, APP, TIMED], 'all three together']])
    assert.match(on(...parts), /Nothing keeps this Mac awake[^]*caffeinate -i -w \$PPID/, why);
});

test('a host that is not a Mac is not checked, and a Mac whose assertions cannot be read is refused', () => {
  assert.equal(canSleep({ platform: 'linux', read: () => { throw new Error('not read'); } }), null);
  assert.match(canSleep({ platform: 'darwin', read: () => ({ status: 1, stdout: '' }) }), /cannot be read/);
  assert.match(canSleep({ platform: 'darwin', read: () => ({ status: null, stdout: '', error: new Error('ENOENT') }) }), /cannot be read/);
});
