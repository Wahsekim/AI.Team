// A ticket id may keep the tracker's own form, '#' included, so the kit's ledger lines and the PM's name a ticket alike.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { live, ticket, batchOf, runBatch, edits, checker, refusal, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';

test('a ticket id in the tracker form TRK#12 runs, commits, is set aside, settles and resumes under that one form', async t => {
  const f = live(t);
  const { open, after, guardianBrief } = await runBatch(f, [ticket('TRK#12', ['src/app.js']), ticket('TRK#13', ['src/b.js'])], edits(['src/app.js', 'src/b.js']), {}, checker(2));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status]), [['TRK#12', 'passed'], ['TRK#13', 'not-passed']]);
  const patch = `left/${open.runId}/TRK#13.patch`;
  assert.deepEqual(after.setAside.map(entry => [entry.ticket, entry.patch]), [['TRK#13', patch]]); assert.ok(existsSync(join(f.root, patch)));
  const review = codeReviewed(f), settled = settleBatch({ ...f.common, meter: withRow(meterOf({ ...f, open, guardianBrief }, [100, 100, 100, 100, 100]), review), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors)); assert.deepEqual(settled.tickets.map(entry => entry.ticket), ['TRK#12', 'TRK#13']);
  assert.equal(f.commit().errors, undefined);
  assert.equal(git(f.product, 'log', '-1', '--format=%s').trim(), 'TRK#12: Ticket TRK#12');
  assert.doesNotMatch(f.ledger(), /TRK-1[23]/, 'no dashed form of the id reaches the ledger');
  const next = await f.before(batchOf(ticket('TRK#14', ['src/b.js'], { resume: patch, continues: 'TRK#13', replan: { cause: 'its check failed', feasible: 'the check is fixed', change: 'resumes the saved patch' } })));
  assert.equal(next.errors, undefined, JSON.stringify(next.errors)); assert.equal(git(f.product, 'status', '--porcelain', 'src/b.js').trim(), '?? src/b.js', 'the patch set aside under TRK#13 is applied');
});

test('a ticket #12 is committed under its id even when the user\'s git config strips lines that start with #', async t => {
  const f = live(t);
  git(f.product, 'config', 'commit.cleanup', 'strip');
  await runBatch(f, [ticket('#12', ['src/app.js'])], edits(['src/app.js']));
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  assert.equal(git(f.product, 'log', '-1', '--format=%s').trim(), '#12: Ticket #12');
});

test('a GitHub-form id #12 opens a batch; an id still refuses a space, a slash, a leading dash or dot, and more than 40 characters', async t => {
  const f = live(t);
  assert.equal((await f.before(batchOf(ticket('#12', ['src/app.js'])))).errors, undefined);
  assert.equal(abortBatch(f.common).errors, undefined);
  for (const id of ['TRK 12', 'TRK/12', '-12', '.12', 'T'.repeat(41)])
    assert.match(refusal(await f.before(batchOf(ticket(id, ['src/app.js'])))).reason,
      /the id must be 1 to 40 letters, digits, dots, dashes, underscores or '#'/, id);
});
