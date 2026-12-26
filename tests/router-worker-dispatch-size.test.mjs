// What one Router/Worker dispatch carries, in bytes by role, each against a ceiling kept a little above its measured size.
// Each figure is measured on its own: the args hold the briefs and the open record holds the args, so none is a sum of
// the others. exec and check are what a worker receives: its brief and, after a blank line, its duty's rules section, as the
// engine sends them. The engine's own text is not counted, since it is the workflow's and not the kit's: its one line on the
// acceptance items between the two (about 320 bytes) and its text around a retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, runBatch } from './fixtures/router-worker/review.mjs';

// Ceilings in bytes, by fixture and role, about 10% above the size measured when each was set. Raise one only with the reason the dispatch grew.
// 2026-12-02: exec and record grew with the setupCommands line of the exec brief and the per-ticket output estimate,
// methods and setup fields; the reviewer brief grew with the wrapper's reading list, inlined whole so it is read.
// exec and check hold the brief (its one line on the rules, +88) and the duty's rules section (11695 and 11726 bytes on these
// fixtures' files); each ceiling is the brief's own plus that section, so the brief has the room it had. args hold the three
// sections once (+37340) and record those and each file's digest and size (+38634).
// Each worker role file carries a Rules heading (+268 bytes per role file: +270 on exec and check, +810 on args and record).
// The record holds the reviewer call estimate of "before" (+300 on record; measured +96 bytes with no flagged reviewer, +330 with one).
// 2026-12-15: the record holds the readings sealed at open for the kit's signals (+150 on record; measured +66 bytes for the
// dispatch spend, and the adoptions reading adds 44). No worker receives them: exec, check and args are as they were.
// 2026-12-16: the record holds the plan checks sealed at open (+216 bytes with no finding); only the reviewed record passed its
// ceiling, raised by 240. No worker receives them: exec, check and args are as they were.
// 2026-12-16: the rules name grep among the refused commands and say what to do when Grep or Glob is missing (+128 bytes in the exec
// brief and in the check brief, measured). exec passed its ceiling by 12, raised by 20; args by 130 and record by 180; check is as it was.
// 2026-12-16: the briefs name the kit's search, two lines with the product root and the kit's path (+192 bytes in the exec brief and
// in the check brief, measured with the shorter refusal line), and the policy names the search script (args and record +428 in all).
// Each exec, check, args and record ceiling raised by that measured amount; reviewer is as it was.
// 2026-12-16: the briefs name the search's diff form, a third line and a few words in the refusal (+155 bytes in the exec brief
// and in the check brief, measured; args and record +330). Each exec, check, args and record ceiling raised by that amount.
// 2026-12-17: the record holds the external-reviewer setting frozen at open and its digest (+341 bytes, measured). Each record
// ceiling raised by that amount. No worker receives it: exec, check and args are as they were.
// 2026-12-18: the frozen setting records whether the platform has a reviewer profile (`"profiled": true`, +24 bytes on macOS,
// +25 with false elsewhere). Each record ceiling raised by 25. No worker receives it.
// 2026-12-23: a team is staffed with the code reviewer, so the args name one more wrapper of the team (+24 bytes, measured), and
// the record's frozen review list names the periodic reviewers (+92 on record with the wrapper's name, measured). Each args and
// record ceiling raised by that amount. No worker receives either: exec and check are as they were.
// 2026-12-23: the review of every batch is on, so the record freezes the code reviewer's trigger, its five rules and its
// estimate (+1590 bytes on record, measured as a total). Each record ceiling raised by that amount. No worker receives them:
// exec, check and args are as they were.
// 2026-12-23: the record freezes what kit.migration leaves out, its `not` with two Markdown globs (+83 bytes on record, measured on
// each fixture). Each record ceiling raised by that amount. No worker receives it: exec, check and args are as they were.
// 2026-12-23: the record freezes the words kit.sensitive-word leaves out, its `exceptWord` with 21 words (+569 bytes on record, measured
// on each fixture). Each record ceiling raised by that amount. No worker receives them: exec, check and args are as they were.
// 2026-12-23: the record carries the mark `hookLogsSearches` (+28 bytes on record, measured). Each record ceiling raised by that
// amount. No worker receives it: exec, check and args are as they were.
// 2026-12-25: before a branch's first batch the record holds the commit the team went live at and the commits since (+43 bytes on record,
// +97 with one such commit, measured). Each record ceiling raised by that amount. No worker receives it: exec, check and args are as they were.
// 2026-12-25: the briefs say what a worker does with a command that does not end, and the check brief how to report it (+156 bytes in the
// exec brief, +273 in the check brief, measured; args and record +429). Each exec, check, args and record ceiling raised by that amount.
// The record of a resumed ticket also holds the result of the plan check resumed-red (+94): no worker receives it.
// 2026-12-25: the record holds the typical figure of each reviewer call beside its bound (+26 bytes per flagged reviewer on record,
// measured: +52 on the reviewed one, which flags two). Each record ceiling raised by that amount. No worker receives it: exec, check
// and args are as they were.
// 2026-12-26: the exec brief asks the worker to check each acceptance clause before it returns, and neither brief nor record holds a
// method (+150 bytes in the exec brief, args +133, record +81, measured). Each exec, args and record ceiling raised by that amount; check is as it was.
const CEILINGS = {
  bare: { exec: 16883, check: 16560, args: 48534, record: 62445 },
  package: { exec: 17533, check: 17260, args: 49934, record: 64499 },
  resumed: { exec: 17133, check: 16560, args: 48834, record: 63393 },
  reviewed: { exec: 16883, check: 16560, args: 48534, record: 62711, reviewer: 42600 },
};
const ROLES = ['exec', 'check', 'args', 'record', 'reviewer'];
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
// The temporary folder's name differs by machine; it is counted as a fixed placeholder.
function measure(f, record, id, reviewerBrief) {
  const size = text => Buffer.byteLength(text.replaceAll(f.base, '<base>')), item = record.args.plan.find(entry => entry.ticket === id);
  const sent = (brief, duty) => size(`${brief}\n\n${record.args.workerRules[duty]}`);
  return { exec: sent(item.brief, 'exec'), check: sent(item.verifierBrief, 'check'), args: size(JSON.stringify(record.args)), record: size(JSON.stringify(record, null, 2)), ...(reviewerBrief ? { reviewer: size(reviewerBrief) } : {}) };
}
const overCeiling = (measured, ceiling) => Object.entries(measured).filter(([role, bytes]) => bytes > ceiling[role]).map(([role, bytes]) => `${role} ${bytes} > ${ceiling[role]}`);
const opened = async (f, batch) => { const record = await f.before(batch); assert.equal(record.errors, undefined, JSON.stringify(record.errors)); return record; };

const FIXTURES = {
  bare: async t => { const f = live(t); return measure(f, await opened(f, batchOf(ticket('T-1', ['src/list/a.js']))), 'T-1'); },
  package: async t => {
    const f = live(t);
    write(f.product, 'quarry/README.md', '# quarry\n'); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'packages');
    write(f.root, 'profiles/stack/quarry.md', '# quarry\nIndent with tabs. Every exported function has a test beside it.\n');
    write(f.root, 'profiles/packages.json', JSON.stringify({ schemaVersion: 1, packages: [{ name: 'quarry', dir: 'quarry', conventions: 'profiles/stack/quarry.md', interfaces: ['quarry/api/**'] }] }));
    return measure(f, await opened(f, batchOf(ticket('T-1', ['quarry/src/**'], { package: 'quarry', expectedPaths: ['quarry/src/a.js'] }))), 'T-1');
  },
  resumed: async t => {
    const f = live(t);
    write(f.product, 'src/list/a.js', 'a\n'); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'seed');
    write(f.product, 'src/list/a.js', 'a\nresumed\n'); write(f.product, 'src/list/new.js', 'new\n'); git(f.product, 'add', '-A', '-N');
    write(f.root, 'handoff/T-1/left.patch', git(f.product, 'diff', '--binary', 'HEAD')); git(f.product, 'reset', '-q', '--hard'); git(f.product, 'clean', '-q', '-fd');
    return measure(f, await opened(f, batchOf(ticket('T-1', ['src/list/**'], { expectedPaths: ['src/list/a.js'], resume: 'handoff/T-1/left.patch' }))), 'T-1');
  },
  reviewed: async t => {
    const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/authz.js'])], { 'src/authz.js': 'export const can = () => true;\n' });
    const made = f.brief('security');
    assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    return measure(f, open, 'T-1', made.brief);
  },
};

test('each role of a dispatch stays under its ceiling, on a bare ticket, a packaged one, a resumed one and one flagged for review', async t => {
  const measured = {};
  for (const [name, build] of Object.entries(FIXTURES)) measured[name] = await build(t);
  t.diagnostic(`bytes by role: ${['fixture', ...ROLES].join(' | ')}`);
  for (const [name, row] of Object.entries(measured)) t.diagnostic(`${[name, ...ROLES.map(role => row[role] === undefined ? '-' : `${row[role]}/${CEILINGS[name][role]}`)].join(' | ')}`);
  assert.deepEqual(Object.fromEntries(Object.entries(measured).map(([name, row]) => [name, overCeiling(row, CEILINGS[name])])), { bare: [], package: [], resumed: [], reviewed: [] });
});

test('a ticket written far longer than the bare one is reported over the bare ceilings', async t => {
  const f = live(t), acceptance = Array.from({ length: 30 }, (_, i) => `Criterion ${i}: ${'the list keeps its order when a tag is renamed, removed or added again. '.repeat(2)}`);
  const over = overCeiling(measure(f, await opened(f, batchOf(ticket('T-1', ['src/list/a.js'], { acceptance }))), 'T-1'), CEILINGS.bare);
  t.diagnostic(`over: ${over.join(', ')}`);
  assert.deepEqual(over.map(entry => entry.split(' ')[0]), ['exec', 'check', 'args', 'record']);
});
