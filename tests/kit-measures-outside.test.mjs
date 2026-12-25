// The tokens of the lifecycle entries no batch owns, as kit-measures.mjs prints them (docs/kit-measures.md, "Outside batches").
// Synthetic records only: the ids, roles and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { archived, call, instanceWith, ticketCalls } from './fixtures/router-worker/archive.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/kit-measures.mjs', import.meta.url));
const run = (runId, openedAt, nextLifecycleNumber, tickets) => archived({ runId, openedAt, tickets, args: { nextLifecycleNumber }, calls: [...tickets.flatMap(id => ticketCalls(id, 100, 50)), call(null, 'guard', 10)] });
const RUNS = [run('rw-a', '2026-01-02T08:00:00.000Z', 10, ['T-1', 'T-2']), run('rw-b', '2026-01-03T08:00:00.000Z', 20, ['T-3', 'T-4'])];
const entry = (n, who, ...fields) => [`## [${String(n).padStart(3, '0')}] ${who} - 2026-01-02T09:00:00Z`, ...fields.map(field => `- ${field}`), ''].join('\n');
const closed = (n, who, tokens, ...more) => entry(n, who, 'Ticket: none', ...more, 'Status: completed', `Tokens: ${tokens}`, 'Outcome: done');
const BLOCK = ['### BATCH 2026-01-02 rw-a — run-n-rounds N=2, dispatched 2, halt: count-complete',
  '## [010] demo-builder T-1 — verifier PASS, ~500 tok worker / ~200 tok verifier, done',
  '## [011] guardian (chaos) — status: ok, verdict: clean, ~100 tok', ''].join('\n');
const HEAD = '# Agent Lifecycle Log\n\n```md\n## [NNN] {{ROLE_DISPLAY_NAME}} ({{ROLE_ID}}) - {{UTC_TIMESTAMP}}\n- Tokens: {{INTEGER}}\n```\n\nNext NNN to assign: **040**\n\n';

function measured(t, { log, archives = {}, runs = RUNS, files = {} }) {
  const root = instanceWith(runs);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents/archive'), { recursive: true });
  if (log !== undefined) writeFileSync(join(root, 'agents/lifecycle.md'), HEAD + log.join('\n'));
  for (const [name, text] of Object.entries({ ...Object.fromEntries(Object.entries(archives).map(([name, text]) => [`agents/archive/${name}`, text])), ...files })) writeFileSync(join(root, name), text);
  const print = (...args) => { const done = spawnSync(process.execPath, [SCRIPT, '--instance', root, ...args], { encoding: 'utf8' }); assert.equal(done.status, 0, done.stderr); return done.stdout; };
  return { outside: JSON.parse(print('--json')).outsideBatches, text: print() };
}

test('entries no batch owns are totalled, given per committed ticket and grouped by the role they record', t => {
  const { outside, text } = measured(t, { log: [closed(9, 'Planner (planner)', 9999), BLOCK, closed(12, 'Security (security)', 7000, 'Review: rw-a security attempt 1'),
    closed(13, 'Planner (planner)', 300), closed(14, 'Coach (demo-coach)', 200), closed(15, 'Security (security)', 60, 'Review: periodic-2026-01-02 security attempt 1'),
    closed(16, 'Planner (planner)', '100   # harness-measured'), closed(17, 'Audit of the plan', 40)] });
  assert.equal(outside.tokens, 700);
  assert.deepEqual(outside.groups, [{ role: 'planner', entries: 2, tokens: 400 }, { role: 'demo-coach', entries: 1, tokens: 200 }, { role: 'security', entries: 1, tokens: 60 }, { role: null, entries: 1, tokens: 40 }]);
  const { value, numerator, denominator, coverage } = outside.perCommittedTicket;
  assert.deepEqual({ value, numerator, denominator, coverage }, { value: 175, numerator: 700, denominator: 4, coverage: { known: 2, total: 2 } });
  assert.deepEqual(outside.entries, { counted: 5, open: 0, external: 0, unreadable: [] });
  assert.match(text, /Tokens outside batches per committed ticket\s+175\s+700 \/ 4/);
  assert.match(text, /planner: 400 tokens, 2 entries/);
  assert.match(text, /unlabelled: 40 tokens, 1 entries/);
});

test('an entry that cannot be read is counted and named with why, and the others are still totalled', t => {
  const { outside, text } = measured(t, { log: [closed(12, 'Planner (planner)', 300), closed(13, 'Planner (planner)', '~4k'), entry(14, 'Planner (planner)', 'Status: failed'),
    '## [015] a line with no fields\n', closed('1x', 'Planner (planner)', 5), closed(16, 'Planner (planner)', 1), closed(16, 'Coach (coach)', 2), closed(17, 'Planner (planner)', 3).replace('[017]', '[17')] });
  assert.equal(outside.tokens, 303, 'a header without its closing bracket still names its number');
  assert.deepEqual(outside.entries.unreadable.map(item => item.entry).sort(), ['013', '014', '015', '016', '01x']);
  assert.match(outside.entries.unreadable.find(item => item.entry === '013').reason, /~4k/);
  assert.match(text, /5 cannot be read: .*\[013\]/);
});

test('an entry still open and a call the external reviewer answered hold no kit tokens, and each is counted apart', t => {
  const { outside } = measured(t, { log: [closed(12, 'External reviewer (security)', 'none (external call)', 'Review: outside-2026-01-02 security attempt 1'), entry(13, 'Planner (planner)', 'Status: spawned')] });
  assert.deepEqual([outside.tokens, outside.entries], [0, { counted: 0, open: 1, external: 1, unreadable: [] }]);
});

test('a rotated log is read with its archives, and the one line a rotation leaves of an entry is not a second entry', t => {
  const { outside } = measured(t, { archives: { 'lifecycle-010_012.md': `${BLOCK}\n${closed(12, 'Planner (planner)', 300)}` },
    log: ['## [010] demo-builder, done\n## [012] Planner (planner) - done\n\n<!-- older entries are in the archive -->\n', closed(13, 'Planner (planner)', 50)] });
  assert.deepEqual([outside.tokens, outside.entries.counted, outside.entries.unreadable], [350, 2, []]);
});

test('a reviewer call of the batch still open belongs to that batch', t => {
  const { outside } = measured(t, { log: [closed(21, 'Security (security)', 500, 'Review: rw-c security attempt 1')], files: { 'rw-batch.json': JSON.stringify({ runId: 'rw-c' }) } });
  assert.equal(outside.tokens, 0);
});

test('the measure starts at the first entry that names its review, and reports the earlier entries apart', t => {
  const { outside, text } = measured(t, { log: [BLOCK, closed(12, 'Security (security)', 7000), closed(13, 'Planner (planner)', 300), closed(14, 'Planner (planner)', '~4k'),
    closed(21, 'Security (security)', 500, 'Review: rw-b security attempt 1'), closed(22, 'Planner (planner)', 80)] });
  assert.equal(outside.tokens, 80);
  assert.deepEqual(outside.groups, [{ role: 'planner', entries: 1, tokens: 80 }]);
  assert.deepEqual(outside.entries, { counted: 1, open: 0, external: 0, unreadable: [] });
  assert.deepEqual([outside.beforeReviewEntries.tokens, outside.beforeReviewEntries.entries.counted, outside.beforeReviewEntries.entries.unreadable.map(item => item.entry)], [7300, 2, ['014']]);
  assert.equal(outside.period.firstEntry, 21);
  assert.match(text, /measured from entry \[021\]/);
  assert.match(text, /before review entries named their run: 7,?300 tokens in 2 entries, not counted; 1 more cannot be read/);
});

test('the committed tickets are those of the runs from the start of the measured stretch on', t => {
  const runs = [...RUNS, run('rw-c', '2026-01-04T08:00:00.000Z', 30, ['T-5'])];
  const ratioFrom = (n, review) => { const { perCommittedTicket: m, period } = measured(t, { runs, log: [closed(n, 'Security (security)', 500, `Review: ${review} security attempt 1`), closed(35, 'Planner (planner)', 90)] }).outside;
    return [m.numerator, m.denominator, m.coverage, period.from]; };
  assert.deepEqual(ratioFrom(21, 'rw-b'), [90, 3, { known: 2, total: 2 }, 'rw-b'], 'the run the first entry names is in the stretch');
  assert.deepEqual(ratioFrom(29, 'periodic-2026-01-03'), [590, 1, { known: 1, total: 1 }, 'rw-c'], 'a review between batches comes after the run before it');
  assert.deepEqual(ratioFrom(34, 'rw-open'), [590, 0, { known: 0, total: 0 }, null], 'no run closed since');
});

test('a review entry older than the first business run leaves the whole window measured', t => {
  const { outside, text } = measured(t, { log: [closed(8, 'Security (security)', 500, 'Review: rw-smoke security attempt 1'), closed(12, 'Planner (planner)', 300)] });
  assert.deepEqual([outside.tokens, outside.perCommittedTicket.denominator, outside.period.firstEntry, outside.beforeReviewEntries], [300, 4, 10, null]);
  assert.match(text, /measured from entry \[010\]/);
});

test('a log with no review entry that names its run is measured whole', t => {
  const { outside, text } = measured(t, { log: [closed(12, 'Security (security)', 7000), closed(13, 'Planner (planner)', 300)] });
  assert.deepEqual([outside.tokens, outside.perCommittedTicket.denominator, outside.beforeReviewEntries], [7300, 4, null]);
  assert.match(text, /measured from entry \[010\]/);
  assert.doesNotMatch(text, /before review entries/);
});

test('two conflicting entries under one number do not set the start, whichever comes first and wherever they lie', t => {
  const runs = [...RUNS, run('rw-c', '2026-01-04T08:00:00.000Z', 30, ['T-5'])], rest = closed(35, 'Planner (planner)', 90);
  const [one, other] = ['rw-b', 'rw-c'].map(id => closed(21, 'Security (security)', 500, `Review: ${id} security attempt 1`));
  const inputs = [{ log: [one, other, rest] }, { log: [other, one, rest] }, { log: [one, rest], archives: { 'lifecycle-021_021.md': other } }, { log: [other, rest], archives: { 'lifecycle-021_021.md': one } }];
  const [first, ...others] = inputs.map(input => measured(t, { runs, ...input }).outside);
  assert.deepEqual([first.tokens, first.perCommittedTicket.denominator, first.period.firstEntry, first.entries.unreadable.map(item => item.entry)], [90, 5, 10, ['021']]);
  for (const outside of others) assert.deepEqual(outside, first);
});

test('the last engine entry of a batch stays the batch\'s with the attestation line under it', t => {
  const attested = `${BLOCK.trimEnd()}\n- Monitoring attestation rw-a: observer=Pia\n`;
  const { outside } = measured(t, { log: [attested, closed(12, 'Planner (planner)', 300)] });
  assert.deepEqual([outside.tokens, outside.entries.unreadable], [300, []]);
  const clash = measured(t, { log: [attested, closed(11, 'Planner (planner)', 300)] }).outside;
  assert.deepEqual([clash.tokens, clash.entries.unreadable.map(item => item.entry)], [0, ['011']], 'another entry under its number is still a conflict');
});

test('a reviewer call belongs to the run a BATCH header of the log names when the open batch record cannot be read', t => {
  const { outside } = measured(t, { log: [BLOCK.replace('rw-a', 'rw-c').replaceAll('[01', '[02'), closed(22, 'Security (security)', 500, 'Review: rw-c security attempt 1')], files: { 'rw-batch.json': '{' } });
  assert.deepEqual([outside.tokens, outside.entries.counted], [0, 0]);
});

test('an entry whose number is not written in digits is named once', t => {
  const { outside } = measured(t, { log: [closed('1e1', 'Planner (planner)', 5), closed(21, 'Security (security)', 500, 'Review: rw-b security attempt 1')] });
  assert.deepEqual([outside.entries.unreadable.map(item => item.entry), outside.beforeReviewEntries.entries.unreadable], [['1e1'], []]);
});

test('role names are cleaned and cut, and the text shows the ten largest groups and one line for the rest', t => {
  const { outside, text } = measured(t, { log: [closed(12, `Planner (\u001b[2J${'x'.repeat(300)})`, 1000), ...Array.from({ length: 11 }, (_, i) => closed(13 + i, `Role (role-${i + 1})`, i + 1))] });
  assert.equal(outside.groups.length, 12, 'the record keeps every group');
  assert.match(outside.groups[0].role, /^\?\[2Jx+$/);
  assert.ok(outside.groups[0].role.length <= 60, `${outside.groups[0].role.length}`);
  assert.match(text, /  role-3: 3 tokens, 1 entries\n  2 more groups: 3 tokens, 2 entries\n/);
  assert.doesNotMatch(text, /role-[12]:|\u001b/);
});

test('a log with batch entries only gives zero', t => {
  const { outside, text } = measured(t, { log: [BLOCK] });
  assert.deepEqual([outside.tokens, outside.perCommittedTicket.value, outside.groups], [0, 0, []]);
  assert.match(text, /Tokens outside batches per committed ticket\s+0 /);
});

test('without a log, a business run or the first entry of the window the figure is unknown with its reason, never zero', t => {
  const log = [closed(12, 'Planner (planner)', 300)];
  for (const [input, reason] of [[{}, /lifecycle\.md cannot be read/], [{ log, runs: [] }, /no business run/],
    [{ log, runs: [archived({ runId: 'rw-a', openedAt: '2026-01-02T08:00:00.000Z' })] }, /rw-a.*no first lifecycle entry/]]) {
    const { outside, text } = measured(t, input);
    assert.deepEqual([outside.tokens, outside.perCommittedTicket.value], [null, null]);
    assert.match(outside.perCommittedTicket.reason, reason);
    assert.match(text, /Tokens outside batches per committed ticket\s+unknown: /);
  }
});
