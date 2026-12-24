// The lifecycle entry of a reviewer call the external reviewer answered: the kit writes it whole, once, from its own records.
// Synthetic teams only: ids, names and figures are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest } from '../src/loop/contracts.mjs';
import { usageOf } from '../src/router-worker/external-call-shapes.mjs';
import { reviewEntryReport } from '../src/router-worker/review-entries.mjs';
import { lifecycleSlice } from '../src/pm-start/digest.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/lifecycle-entry.mjs', import.meta.url));
const LEDGER = '# Agent Lifecycle Log\n\nNext NNN to assign: **041**\n\nReview entries required from: 2026-12-01\n\n---\n\n<!-- Entries below. -->\n';
const CALL = 'rw-a security attempt 1';
const verdict = (over = {}) => { const body = JSON.parse(JSON.stringify({ schemaVersion: 1, stage: 'review-verdict', runId: 'rw-a', reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted', provisional: true, provider: 'codex',
  refusals: [], tickets: [{ id: 'T-1', verdict: 'passed' }, { id: 'T-2', verdict: 'rejected' }], judgedAt: '2026-12-20T10:05:00.000Z', ...over })); return { ...body, digest: digest(body) }; };
const USAGE = usageOf({ input_tokens: 5200, cached_input_tokens: 1200, output_tokens: 340 });

function team(t, { archived = false, entries = [verdict()], ledger = LEDGER } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'external-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put('agents/lifecycle.md', ledger);
  put(archived ? 'batches/rw-a/reviews.json' : 'rw-batch-reviews.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', entries, reviews: {} }));
  put(archived ? 'batches/rw-a/external.json' : 'rw-batch-external.json', JSON.stringify({ schemaVersion: 1, runId: 'rw-a', failure: null,
    calls: { 'security-1-first': { startedAt: '2026-12-20T10:00:00.000Z', result: { outcome: 'answered', usage: USAGE } } } }));
  const cli = (...argv) => spawnSync(process.execPath, [SCRIPT, argv[0], '--instance', root, ...argv.slice(1)], { encoding: 'utf8' });
  return { root, put, cli, external: (review = CALL) => cli('external', '--review', review), ledger: () => readFileSync(join(root, 'agents/lifecycle.md'), 'utf8') };
}
const HAND = `
## [040] Security (security) - 2026-12-20T09:59:00Z
- Ticket: none
- Method: none
- Review: ${CALL}
- Estimated tokens: 1
- Status: spawned
`;
const openByHand = (f, review = CALL) => f.cli('open', '--role', 'security', '--name', 'Security', '--brief', 'the batch', '--method', 'none', '--estimate', '1', '--sub-decisions', '1', '--review', review);
const linked = text => text.match(/^- Review: /gm)?.length ?? 0;

for (const archived of [false, true]) test(`external writes the entry of an answered call opened and closed, with its usage and no variance (${archived ? 'archived' : 'open'} batch)`, t => {
  const f = team(t, { archived }), run = f.external();
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).entry, '041');
  const text = f.ledger();
  assert.match(text, /Next NNN to assign: \*\*042\*\*/);
  assert.match(text, /^## \[041\] External reviewer \(security\) - 2026-12-20T10:00:00Z$/m);
  for (const line of ['- Method: none', `- Review: ${CALL}`, '- Status: completed', '- Completed: 2026-12-20T10:05:00Z', '- Tokens: none (external call)', '- Variance: none (external call)', '- Progress: yes'])
    assert.ok(text.includes(`\n${line}\n`), `${line} in\n${text}`);
  assert.match(text, /^- Outcome: .*1 passed, 1 rejected/m);
  assert.match(text, /^- Notes: .*codex-tokens: input 5200, cachedInput 1200, cacheWriteInput unavailable, output 340/m);
});

test('an entry the kit wrote satisfies the validator, and the start state shows its usage and no variance', t => {
  const f = team(t, { archived: true });
  assert.match(reviewEntryReport(f.root)[0], /^WARN 1 of 1 .*rw-a security attempt 1 \(codex\).*lifecycle-entry\.mjs external --instance/);
  assert.equal(f.external().status, 0);
  assert.match(reviewEntryReport(f.root)[0], /^PASS each of the 1 /);
  const [line] = lifecycleSlice(f.ledger()).entries;
  assert.doesNotMatch(line, /Variance|Tokens:/); assert.match(line, /codex-tokens: input 5200/);
});

test('external run again writes nothing', t => {
  const f = team(t);
  assert.equal(f.external().status, 0);
  const text = f.ledger(), again = f.external();
  assert.equal(again.status, 0, again.stderr); assert.equal(JSON.parse(again.stdout).entry, '041'); assert.equal(f.ledger(), text);
});

test('an entry the PM opened by hand is closed in place, and one already closed is left as it is', t => {
  const ledger = LEDGER.trimEnd() + '\n' + HAND, f = team(t, { ledger });
  assert.equal(f.external().status, 0);
  const text = f.ledger();
  assert.equal(linked(text), 1); assert.match(text, /assign: \*\*041\*\*/, 'no number is taken');
  assert.match(text, /- Estimated tokens: 1\n- Status: completed\n[\s\S]*- Variance: none \(external call\)\n/);
  const closed = team(t, { ledger: `${ledger.replace('Status: spawned', 'Status: completed')}- Tokens: 0\n- Variance: -100%\n` }), before = closed.ledger();
  assert.equal(closed.external().status, 0); assert.equal(closed.ledger(), before);
  const rotated = team(t); rotated.put('agents/archive/lifecycle-001_040.md', HAND.replace('spawned', 'completed'));
  assert.equal(rotated.external().status, 0); assert.equal(linked(rotated.ledger()), 0, 'a rotated entry is still the entry');
});

test('open and close refuse the entry of a call the external reviewer answered, and name the command that writes it', t => {
  const f = team(t, { ledger: LEDGER.trimEnd() + '\n' + HAND }), text = f.ledger();
  for (const run of [openByHand(f), f.cli('close', '--entry', '040', '--status', 'completed', '--tokens', '0', '--outcome', 'done', '--progress', 'yes')]) {
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /lifecycle-entry\.mjs external --instance <instance-root> --review/);
  }
  assert.equal(f.ledger(), text);
  assert.equal(openByHand(f, 'rw-a architect attempt 1').status, 0, 'an internal call is opened by hand as before');
});

test('a call with no external answer on record is refused and nothing is written', t => {
  const f = team(t, { entries: [verdict({ provider: undefined })] }), text = f.ledger();
  for (const review of [CALL, 'rw-b security attempt 1', '../x security attempt 1', 'nonsense']) {
    const run = f.external(review);
    assert.equal(run.status, 2, review); assert.match(run.stderr, /no external answer/i);
  }
  assert.equal(f.ledger(), text);
});

test('a report of the external reviewer that was refused is an entry that failed, and usage that is not on record is unavailable', t => {
  const f = team(t, { entries: [verdict({ outcome: 'refused', provisional: undefined, tickets: [], refusals: [{ code: 'REVIEW_ITEM_MISSING', detail: 'no item' }] })] });
  rmSync(join(f.root, 'rw-batch-external.json'));
  assert.equal(f.external().status, 0);
  const text = f.ledger();
  assert.match(text, /^- Status: failed$/m); assert.match(text, /^- Outcome: .*REVIEW_ITEM_MISSING/m); assert.match(text, /^- Progress: no$/m); assert.match(text, /codex-tokens: input unavailable/);
});

test('external refuses while an earlier kit\'s lock is there or an open batch holds the number, and leaves no lock behind', t => {
  const f = team(t), text = f.ledger(), lock = join(f.root, '.reconcile-lock');
  mkdirSync(lock);
  const locked = f.external();
  assert.equal(locked.status, 2); assert.match(locked.stderr, /reconcile-lock/); assert.equal(f.ledger(), text);
  rmSync(lock, { recursive: true });
  f.put('rw-batch.json', JSON.stringify({ runId: 'rw-a', args: { nextLifecycleNumber: 41 } }));
  const held = f.external();
  assert.equal(held.status, 2); assert.match(held.stderr, /reconcile-run\.mjs/); assert.equal(f.ledger(), text);
  f.put('agents/lifecycle.md', text.replace('**041**', '**044**'));
  assert.equal(f.external().status, 0); assert.ok(!existsSync(join(f.root, '.lifecycle.lock')));
});

const spawned = number => HAND.replace('[040]', `[${number}]`), closedBlock = (text, number) => text.slice(text.indexOf(`## [${number}]`)).split('\n\n')[0];
test('external closes every open entry of the call: the last with the answer, an older one as superseded by it', t => {
  const f = team(t, { ledger: LEDGER.replace('**041**', '**042**').trimEnd() + '\n' + spawned('040') + spawned('041') }), run = f.external();
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { entry: '041', review: CALL, state: 'closed', superseded: ['040'] });
  const text = f.ledger();
  assert.match(closedBlock(text, '040'), /- Status: aborted\n[\s\S]*- Variance: none \(external call\)\n- Outcome: superseded by entry \[041\]\n- Progress: no/);
  assert.match(closedBlock(text, '041'), /- Status: completed\n[\s\S]*- Outcome: external first answer accepted/);
  assert.match(text, /assign: \*\*042\*\*/);
  const again = f.external();
  assert.equal(JSON.parse(again.stdout).entry, '041'); assert.equal(f.ledger(), text);
});

test('external closes an open duplicate of an entry that is closed, and leaves the closed one as it is', t => {
  const done = spawned('040').replace('spawned', 'completed') + '- Tokens: 0\n', f = team(t, { ledger: LEDGER.replace('**041**', '**042**').trimEnd() + '\n' + done + spawned('041') });
  const run = f.external();
  assert.equal(run.status, 0, run.stderr); assert.deepEqual(JSON.parse(run.stdout), { entry: '040', review: CALL, state: 'already closed', superseded: ['041'] });
  assert.ok(f.ledger().includes(done)); assert.match(closedBlock(f.ledger(), '041'), /- Status: aborted\n[\s\S]*superseded by entry \[040\]/);
});

for (const [archived, file] of [[false, 'rw-batch-external.json'], [true, 'batches/rw-a/external.json']]) test(`a damaged ${file} is refused by name, and the entry is not written`, t => {
  const f = team(t, { archived, ledger: LEDGER.trimEnd() + '\n' + HAND }), text = f.ledger();
  for (const damaged of ['{broken', '{"schemaVersion":1,"runId":"rw-a"}']) {
    f.put(file, damaged);
    const run = f.external();
    assert.equal(run.status, 2, run.stdout); assert.ok(run.stderr.includes(`${file} is not`), run.stderr); assert.equal(f.ledger(), text);
  }
});
