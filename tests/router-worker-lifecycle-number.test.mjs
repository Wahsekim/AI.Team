// The first lifecycle number of a batch: "before" takes it from the ledger's counter (batch-reference.md, "The batch").
// Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { ticket, live, batchOf, refusal } from './fixtures/router-worker/review.mjs';

const LEDGER = 'agents/lifecycle.md';
const rewrite = (f, change) => writeFileSync(join(f.root, LEDGER), change(readFileSync(join(f.root, LEDGER), 'utf8')));
const setCounter = (f, n) => rewrite(f, text => text.replace(/(Next NNN to assign[^\d]*)\d+/, `$1${String(n).padStart(3, '0')}`));
const plan = (extra = {}) => ({ ...batchOf(ticket('T-01', ['src/list/a.js'])), ...extra });

test('a batch that gives no lifecycle number starts at the number the ledger holds when "before" runs', async t => {
  const f = live(t);
  setCounter(f, 47);
  const open = await f.before(plan());
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.equal(open.args.nextLifecycleNumber, 47);
  assert.match(open.args.runId, /-L47-/);
  assert.equal(abortBatch(f.common).errors, undefined);
  // Entries written between two plans move the counter: the plan drafted earlier needs no edit.
  setCounter(f, 52);
  assert.equal((await f.before(plan())).args.nextLifecycleNumber, 52);
});

test('a batch that gives the number the ledger holds is taken as before, and one that gives another is refused before anything starts', async t => {
  const f = live(t);
  setCounter(f, 47);
  const stale = await f.before(plan({ nextLifecycleNumber: 41 }));
  assert.match(refusal(stale).reason, /nextLifecycleNumber 41/);
  assert.match(refusal(stale).reason, /next entry is 47/);
  assert.match(refusal(stale).reason, /leave the field out/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  const open = await f.before(plan({ nextLifecycleNumber: 47 }));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.equal(open.args.nextLifecycleNumber, 47);
});

test('a ledger with no counter line takes the number the batch gives, and refuses a batch that gives none', async t => {
  const f = live(t);
  rewrite(f, text => text.replace(/^.*Next NNN to assign.*$/m, ''));
  const none = await f.before(plan());
  assert.match(refusal(none).reason, /no "Next NNN to assign" line/);
  assert.match(refusal(none).reason, /nextLifecycleNumber/);
  const open = await f.before(plan({ nextLifecycleNumber: 3 }));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.equal(open.args.nextLifecycleNumber, 3);
});

test('an emptied counter takes no number from the line below it, and two counter lines are refused', async t => {
  const f = live(t);
  for (const below of ['\nMethod required from: [001]\n', '\r\n## [046] an entry\r\n']) {
    rewrite(f, text => text.replace(/Next NNN to assign[^\n]*\n/, `Next NNN to assign:${below}`));
    assert.match(refusal(await f.before(plan())).reason, /has no "Next NNN to assign" line: give "nextLifecycleNumber"/);
    assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
    rewrite(f, text => text.replace(`Next NNN to assign:${below}`, 'Next NNN to assign: **047**\n'));
  }
  rewrite(f, text => `${text}\nNext NNN to assign: **009**\n`);
  assert.match(refusal(await f.before(plan())).reason, /has 2 "Next NNN to assign" lines/);
  assert.match(refusal(await f.before(plan({ nextLifecycleNumber: 47 }))).reason, /has 2 "Next NNN to assign" lines/);
});
