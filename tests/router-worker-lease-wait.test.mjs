// Two commands of one team at once: the second waits a bounded time for the product lease the first one holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readLease } from '../src/router-worker/lease.mjs';
import { refusal, ticket, live, runBatch, edits, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';
import { leaseHolder } from './fixtures/router-worker/lease-holder.mjs';

async function flagged(t) {
  const f = live(t), paths = ['src/authz.js'];
  await runBatch(f, [ticket('US-01', paths)], edits(paths));
  return f;
}

test('review waits for the command that holds the product lease, and that command can still take the verdict lock', async t => {
  const f = await flagged(t), transcript = transcriptOf(f, f.brief('security')), ended = await leaseHolder(t, f);
  const judged = f.judge('security', transcript);
  assert.equal(judged.outcome, 'accepted', JSON.stringify(refusal(judged)));
  await ended();
  assert.equal(readLease({ productRoot: f.product }).status, 'free');
});

test('resolve and commit wait for the command that holds the product lease', async t => {
  const f = await flagged(t);
  assert.equal(f.judge('security', transcriptOf(f, f.brief('security'))).outcome, 'accepted'); codePassed(f);
  let ended = await leaseHolder(t, f);
  assert.equal(refusal(f.resolve()), undefined); await ended();
  ended = await leaseHolder(t, f);
  const committed = f.commit();
  assert.deepEqual(committed.commits?.map(commit => commit.ticket), ['US-01'], JSON.stringify(refusal(committed))); await ended();
});
