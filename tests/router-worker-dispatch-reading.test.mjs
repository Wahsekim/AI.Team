// The dispatch reading a batch seals when it opens (docs/kit-signals.md, "The dispatch reading"): the completed Coach and
// Auditor dispatches of the team's lifecycle log and its rotated archives. Synthetic teams only: names, entries and figures are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchReading } from '../src/router-worker/dispatch-reading.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { live, ticket, batchOf } from './fixtures/router-worker/review.mjs';

const temporary = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dispatch-reading-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const entry = (n, name, role, { status = 'completed', tokens } = {}) =>
  `## [${String(n).padStart(3, '0')}] ${name} (${role}) - 2030-01-01T00:00:00Z\n- Ticket: none\n- Status: ${status}\n${tokens === undefined ? '' : `- Tokens: ${tokens}\n`}- Outcome: done\n\n`;
const engineBlock = (from, role) => `### BATCH 2030-01-02 rw-sample-001 — run-n-rounds N=2, dispatched 2, halt: count-complete\n`
  + `## [${String(from).padStart(3, '0')}] ${role} — verifier PASS, ~900 tok worker / ~300 tok verifier\n## [${String(from + 1).padStart(3, '0')}] guardian — clean, ~50 tok\n\n`;
// After a rotation the active log keeps one line per rotated entry; the whole entry is in the archive.
const LOG = ['# Agent Lifecycle Log\n\n', '## [004] Coach (coach) - 2029-12-30T00:00:00Z, rotated\n\n',
  entry(7, 'Coach', 'coach', { tokens: 1200 }),
  entry(8, 'Backend', 'backend', { tokens: 9000 }),
  entry(9, 'Auditor', 'sample-auditor', { tokens: 2500 }),
  engineBlock(10, 'coach'),
  entry(12, 'Coach', 'sample-coach', { status: 'running' }),
  entry(13, 'Coach', 'coach'),
  entry(14, 'Coach', 'coach', { tokens: 'about 900' }),
  entry(15, 'Coach', 'coach', { status: 'failed', tokens: 700 }),
  entry(16, 'Coach trainee', 'coachy', { tokens: 400 }),
  entry(17, 'Auditor', 'auditor', { tokens: 0 }),
  entry(18, 'Coach (light)', 'sample-coach', { tokens: 1500 }),
  entry(19, 'Auditor', 'auditor', { status: 'completed (stopped at its turn limit, then reported)', tokens: '2700 (from the harness)' }),
  entry(20, 'Coach', 'coach', { tokens: '1,300' }),
  entry(21, 'Coach', 'coach', { status: 'completed-late', tokens: 600 }),
  entry(0, 'Coach', 'coach', { tokens: 450 }),
  entry(22, 'Coach', 'coach', { tokens: 500 }).replace('[022]', `[${'9'.repeat(400)}]`),
  '## Counter\n\nNext NNN to assign: **019**\n'].join('');
const ARCHIVED = ['# Agent Lifecycle Log, rotated\n\n', entry(2, 'Auditor', 'auditor', { tokens: 3100 }), entry(4, 'Coach', 'coach', { tokens: 800 }), entry(7, 'Coach', 'coach', { tokens: 99 })].join('');

function team(t, { log = LOG, archived = ARCHIVED } = {}) {
  const root = temporary(t);
  mkdirSync(join(root, 'agents/archive'), { recursive: true });
  if (log !== null) writeFileSync(join(root, 'agents/lifecycle.md'), log);
  if (archived !== null) writeFileSync(join(root, 'agents/archive/lifecycle-2029-12.md'), archived);
  return root;
}

test('the reading keeps the completed Coach and Auditor dispatches with their tokens, from the log and its archives, in entry order', t => {
  assert.deepEqual(dispatchReading(team(t)), {
    coach: [{ entry: 4, tokens: 800 }, { entry: 7, tokens: 1200 }, { entry: 18, tokens: 1500 }],
    auditor: [{ entry: 2, tokens: 3100 }, { entry: 9, tokens: 2500 }, { entry: 19, tokens: 2700 }],
  });
});

test('a log with no rotated archive, and one with no such dispatch, are readings', t => {
  assert.deepEqual(dispatchReading(team(t, { archived: null })), { coach: [{ entry: 7, tokens: 1200 }, { entry: 18, tokens: 1500 }], auditor: [{ entry: 9, tokens: 2500 }, { entry: 19, tokens: 2700 }] });
  assert.deepEqual(dispatchReading(team(t, { log: '# Agent Lifecycle Log\n', archived: null })), { coach: [], auditor: [] });
});

test('a missing or unreadable lifecycle log is a problem of one line', t => {
  const missing = dispatchReading(team(t, { log: null }));
  assert.deepEqual(Object.keys(missing), ['problem']);
  assert.match(missing.problem, /agents\/lifecycle\.md/);
  const root = team(t, { log: null });
  mkdirSync(join(root, 'agents/lifecycle.md'));
  assert.match(dispatchReading(root).problem, /agents\/lifecycle\.md/);
  assert.doesNotMatch(dispatchReading(root).problem, /\n/);
});

test('a rotated archive that cannot be read is a problem, not a shorter history', t => {
  const root = team(t);
  mkdirSync(join(root, 'agents/archive/lifecycle-2029-11.md'));
  assert.match(dispatchReading(root).problem, /lifecycle-2029-11\.md/);
});

test('a batch that opens seals its dispatch reading next to its context reading', async t => {
  const f = live(t);
  const log = readFileSync(join(f.root, 'agents/lifecycle.md'), 'utf8');
  writeFileSync(join(f.root, 'agents/lifecycle.md'), `${log}\n${entry(1, 'Coach', 'sample-coach', { tokens: 1100 })}${entry(2, 'Coach', 'coach', { status: 'running' })}${entry(3, 'Auditor', 'auditor')}${engineBlock(4, 'coach')}`);
  const open = await f.before(batchOf(ticket('TK-1', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const sealed = JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).readings;
  assert.deepEqual(sealed.dispatches, { coach: [{ entry: 1, tokens: 1100 }], auditor: [] });
  assert.ok(sealed.context, 'the context reading is still sealed');
});

test('a batch opens with a problem reading when the lifecycle log cannot be read', async t => {
  const f = live(t);
  chmodSync(join(f.root, 'agents/lifecycle.md'), 0o000);
  t.after(() => chmodSync(join(f.root, 'agents/lifecycle.md'), 0o644));
  // No counter can be read either, so the batch gives its first lifecycle number; without one it is refused.
  assert.match((await f.before(batchOf(ticket('TK-1', ['src/a.js'])))).errors[0].reason, /give "nextLifecycleNumber"/);
  const open = await f.before({ ...batchOf(ticket('TK-1', ['src/a.js'])), nextLifecycleNumber: 1 });
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const sealed = JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).readings.dispatches;
  assert.deepEqual(Object.keys(sealed), ['problem']);
  assert.match(sealed.problem, /agents\/lifecycle\.md/);
});
