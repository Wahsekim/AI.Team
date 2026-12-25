// Attended work's lifecycle entries, opened and closed by number with scripts/lifecycle-entry.mjs (agents/lifecycle.template.md,
// "Counter and header rules"). Synthetic teams only: ids, names and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ticket, live, batchOf } from './fixtures/router-worker/review.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/lifecycle-entry.mjs', import.meta.url));
const LEDGER = `# Agent Lifecycle Log

## Counter

Next NNN to assign: **041**

Method required from: [001]

---

<!-- Entries below. -->

## [040] Developer (developer) - 2026-12-01T09:00:00Z
- Ticket: T-07
- Brief: add the list filter
- Estimated tokens: 30000
- Status: completed
- Tokens: 28000
- Variance: -7%
`;
function team(t, ledger = LEDGER) {
  const root = mkdtempSync(join(tmpdir(), 'lifecycle-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents'));
  writeFileSync(join(root, 'agents/lifecycle.md'), ledger);
  return root;
}
const cli = (...argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
const ledgerOf = root => readFileSync(join(root, 'agents/lifecycle.md'), 'utf8');
const entryOf = (text, n) => { const lines = text.split('\n'), at = lines.findIndex(line => line.startsWith(`## [${n}] `)); const end = lines.findIndex((line, i) => i > at && !line.startsWith('- ') && !line.startsWith('    ')); return lines.slice(at, end === -1 ? undefined : end).join('\n'); };
const open = (root, ...extra) => cli('open', '--instance', root, '--role', 'security', '--name', 'Security', '--brief', 'review the session change', '--method', 'none', '--sub-decisions', '2', ...(extra.includes('--estimate') ? [] : ['--estimate', '40000']), ...extra);
const close = (root, n, ...extra) => cli('close', '--instance', root, '--entry', n, '--status', 'completed', '--tokens', '50000', '--outcome', 'no finding', '--progress', 'yes', ...extra);

test('open appends the entry with the number the counter holds and advances the counter', t => {
  const root = team(t), run = open(root, '--ticket', 'T-08', '--review', 'outside-3 security attempt 1');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).entry, '041');
  const text = ledgerOf(root);
  assert.match(text, /Next NNN to assign: \*\*042\*\*/);
  const entry = entryOf(text, '041');
  assert.match(entry, /^## \[041\] Security \(security\) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m);
  for (const line of ['- Ticket: T-08', '- Method: none', '- Review: outside-3 security attempt 1', '- Estimated tokens: 40000', '- Sub-decision count: 2', '- Status: spawned']) assert.ok(entry.includes(line), `${line} in\n${entry}`);
  assert.ok(text.startsWith(LEDGER.replace('**041**', '**042**')), 'the entries before it are unchanged');
});

test('close fills the close fields of that entry only, with the variance from its estimate, while another entry is open', t => {
  const root = team(t);
  assert.equal(open(root).status, 0); assert.equal(open(root, '--estimate', '10000').status, 0);
  const before = entryOf(ledgerOf(root), '042');
  const run = close(root, '041', '--handoff', 'developer needs the token read from the environment for T-08', '--pm-overhead', '3000');
  assert.equal(run.status, 0, run.stderr);
  const text = ledgerOf(root), entry = entryOf(text, '041');
  for (const line of ['- Status: completed', '- Tokens: 50000', '- Variance: +25%', '- PM overhead: ~3000 tok (est)', '- Outcome: no finding', '- Progress: yes', '- Handoffs:', '    - developer needs the token read from the environment for T-08']) assert.ok(entry.includes(line), `${line} in\n${entry}`);
  assert.match(entry, /^- Completed: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m);
  assert.equal(entry.match(/^- Status:/gm).length, 1, 'one Status line');
  assert.equal(entryOf(text, '042'), before, 'the other open entry is unchanged');
  assert.equal((text.match(/^## \[041\]/gm) ?? []).length, 1, 'one header per entry, ever');
  assert.match(text, /Next NNN to assign: \*\*043\*\*/, 'closing takes no number');
});

test('close without a handoff writes none, and a negative variance with its sign', t => {
  const root = team(t);
  assert.equal(open(root).status, 0);
  assert.equal(cli('close', '--instance', root, '--entry', '41', '--status', 'failed', '--tokens', '30000', '--outcome', 'stopped without a report', '--progress', 'no').status, 0);
  const entry = entryOf(ledgerOf(root), '041');
  for (const line of ['- Status: failed', '- Variance: -25%', '- Handoffs: none', '- Progress: no']) assert.ok(entry.includes(line), `${line} in\n${entry}`);
});

test('close refuses an entry that does not exist and one already closed, and changes nothing', t => {
  const root = team(t), text = ledgerOf(root);
  const missing = close(root, '077');
  assert.equal(missing.status, 2); assert.match(missing.stderr, /077/);
  const done = close(root, '040');
  assert.equal(done.status, 2); assert.match(done.stderr, /closed/);
  assert.equal(ledgerOf(root), text);
});

test('open refuses an estimate that is not a whole number above zero, saying what to give, and writes nothing', t => {
  const root = team(t), text = ledgerOf(root);
  for (const estimate of ['0', '000', '-5', '1.5', 'many', '1000000000000000000000']) {
    const run = open(root, '--estimate', estimate, '--review', 'outside-3 security attempt 1');
    assert.equal(run.status, 2, `${estimate}: ${run.stdout}`);
    assert.match(run.stderr, /--estimate is a whole number above zero.*the reviewer's typical figure under reviewEstimate.*or its estimate when the record holds no typical figure/);
    assert.equal(ledgerOf(root), text);
  }
  assert.equal(open(root, '--estimate', '1').status, 0);
});

test('an unknown value is refused with the ones allowed, and nothing is written', t => {
  const root = team(t), text = ledgerOf(root);
  const flag = open(root, '--watcher', 'PM');
  assert.equal(flag.status, 1); assert.match(flag.stderr, /--watcher/); assert.match(flag.stderr, /--estimate/);
  assert.equal(open(root).status, 0);
  const after = ledgerOf(root);
  const status = cli('close', '--instance', root, '--entry', '041', '--status', 'done', '--tokens', '1', '--outcome', 'x', '--progress', 'yes');
  assert.equal(status.status, 2); assert.match(status.stderr, /completed.*failed.*aborted/);
  const progress = cli('close', '--instance', root, '--entry', '041', '--status', 'completed', '--tokens', '1', '--outcome', 'x', '--progress', 'maybe');
  assert.equal(progress.status, 2); assert.match(progress.stderr, /yes.*no/);
  assert.equal(ledgerOf(root), after);
  assert.ok(after.startsWith(text.replace('**041**', '**042**')));
});

test('open refuses a ledger whose counter is missing or doubled, or names an entry that exists', t => {
  for (const ledger of [LEDGER.replace(/Next NNN.*\n/, ''), LEDGER.replace('Method required', 'Next NNN to assign: **041**\n\nMethod required'), LEDGER.replace('**041**', '**040**')]) {
    const root = team(t, ledger), run = open(root);
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /Next NNN to assign|040/);
    assert.equal(ledgerOf(root), ledger);
  }
});

test('open refuses while an open batch holds the number the counter gives', async t => {
  const f = live(t);
  assert.equal((await f.before(batchOf(ticket('T-01', ['src/list/a.js'])))).errors, undefined);
  const text = f.read('agents/lifecycle.md'), run = open(f.root);
  assert.equal(run.status, 2); assert.match(run.stderr, /batch/);
  assert.equal(f.read('agents/lifecycle.md'), text);
});

test('open refuses a value the ledger would read as a second counter line, and writes nothing', t => {
  const root = team(t), text = ledgerOf(root);
  for (const [name, brief] of [['Security', 'fix Next NNN to assign 7 drift'], ['Next NNN to assign', 'review the session change'], ['Security', 'repair the Next NNN to assign drift']]) {
    const run = cli('open', '--instance', root, '--role', 'security', '--name', name, '--brief', brief, '--method', 'none', '--sub-decisions', '2', '--estimate', '40000');
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /counter/);
    assert.equal(ledgerOf(root), text);
  }
});

test('close refuses a value the ledger would read as a second counter line, and writes nothing', t => {
  const root = team(t);
  assert.equal(open(root).status, 0);
  const text = ledgerOf(root);
  for (const extra of [['--outcome', 'set Next NNN to assign 9'], ['--handoff', 'pm needs Next NNN to assign 12 for T-08'], ['--notes', 'Next NNN to assign: 50'], ['--handoff', 'pm needs Next NNN to assign fixed']]) {
    const args = ['close', '--instance', root, '--entry', '041', '--status', 'completed', '--tokens', '50000', '--progress', 'yes', ...(extra[0] === '--outcome' ? extra : ['--outcome', 'no finding', ...extra])];
    const run = cli(...args);
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /counter/);
    assert.equal(ledgerOf(root), text);
  }
});

test('open and close refuse while the lock folder of an earlier kit is there, and write nothing', t => {
  const root = team(t);
  assert.equal(open(root).status, 0);
  mkdirSync(join(root, '.reconcile-lock'));
  const text = ledgerOf(root);
  for (const run of [open(root), close(root, '041')]) {
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /reconcile-lock/);
  }
  assert.equal(ledgerOf(root), text);
});

test('a value with a line break is refused, and nothing is written', t => {
  const root = team(t), text = ledgerOf(root);
  const run = open(root, '--ticket', 'T-08\n## [099] forged');
  assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /one line/);
  assert.equal(ledgerOf(root), text);
});

test('open refuses a method that is not an id or none, as validate-team reads it, and writes nothing', t => {
  const root = team(t), text = ledgerOf(root);
  const opened = method => cli('open', '--instance', root, '--role', 'security', '--name', 'Security', '--brief', 'review the session change', '--method', method, '--estimate', '40000', '--sub-decisions', '2');
  for (const method of ['two words', '-x', '(why)']) {
    const run = opened(method);
    assert.notEqual(run.status, 0, method); assert.match(run.stderr, /--method is a method id or none/);
  }
  assert.equal(ledgerOf(root), text);
  assert.equal(opened('none (no method fits)').status, 0);
  assert.equal(opened('grill-me').status, 0);
});

test('a value over 200 characters is refused with the length it has, at open and at close', t => {
  const root = team(t), long = 'x'.repeat(231);
  assert.equal(open(root).status, 0);
  const closed = cli('close', '--instance', root, '--entry', '041', '--status', 'completed', '--tokens', '50000', '--outcome', long, '--progress', 'yes');
  assert.equal(closed.status, 2); assert.match(closed.stderr, /outcome must be one line of at most 200 characters, without control characters \(231 given\)/);
  const opened = cli('open', '--instance', root, '--role', 'security', '--name', 'Security', '--brief', long, '--method', 'none', '--sub-decisions', '2', '--estimate', '4000');
  assert.equal(opened.status, 2); assert.match(opened.stderr, /brief must be one line of at most 200 characters, without control characters \(231 given\)/);
  assert.doesNotMatch(close(root, '041', '--notes', 'two\nlines').stderr, /given/, 'a text refused for another reason is given no length');
});

test('--no-adoption with no value is a usage error that says what it takes', t => {
  const run = close(team(t), '041', '--no-adoption');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^--no-adoption needs a value: "<reason>", one line of at most 200 characters that says why nothing was adopted$/m);
  assert.match(run.stderr, /\| --no-adoption "<reason>"\]/, 'the usage line shows the form too');
});
