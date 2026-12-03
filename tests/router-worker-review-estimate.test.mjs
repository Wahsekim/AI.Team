// A batch whose flagged tickets would make a reviewer call reach its authorization does not open: the PM moves tickets
// to a later batch. The estimate is a fixed part plus a part per flagged ticket, from the team's settled reviews when it has any.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf } from './fixtures/router-worker/review.mjs';

// Each ticket changes a path the kit's sensitive-word trigger flags for Security, and no other reviewer.
const flagged = (n, from = 1) => Array.from({ length: n }, (_, i) => ticket(`US-${String(from + i).padStart(2, '0')}`, [`src/auth${from + i}.js`]));
const security = record => record.reviewEstimate.reviewers.find(entry => entry.reviewer === 'security');

test('with no settled review, 8 tickets flagged for Security reach 300000 by the default estimate and the batch does not open', async t => {
  const f = live(t), stopped = refusal(await f.before(batchOf(...flagged(8))));
  assert.equal(stopped?.code, 'REVIEW_OVER_AUTHORIZATION');
  assert.match(stopped.reason, /security.*8 flagged ticket\(s\) \(US-01, US-02, US-03, US-04, US-05, US-06, US-07, US-08\).*estimated at 300000 tokens.*authorization per reviewer call of 300000/);
  assert.match(stopped.reason, /kit default.*Move flagged tickets to a later batch: at most 7 of them fit/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false, 'nothing was opened');
});

test('6 flagged tickets, at 240000 or 80% of the authorization, open with a warning; 2 open without one', async t => {
  const f = live(t), warned = await f.before(batchOf(...flagged(6)));
  assert.equal(warned.errors, undefined, JSON.stringify(warned.errors));
  assert.deepEqual(security(warned), { reviewer: 'security', tickets: ['US-01', 'US-02', 'US-03', 'US-04', 'US-05', 'US-06'], estimate: 240000, fixed: 60000, perTicket: 30000, basis: 'default', observations: 0 });
  assert.equal(warned.reviewEstimate.authorization, 300000);
  assert.equal(warned.reviewEstimate.warnings.length, 1);
  assert.match(warned.reviewEstimate.warnings[0], /security.*6 flagged ticket\(s\).*240000 tokens.*, 80% or more of the authorization per reviewer call of 300000/);
  assert.equal(abortBatch(f.common).errors, undefined);
  const quiet = await f.before(batchOf(...flagged(2)));
  assert.equal(quiet.errors, undefined, JSON.stringify(quiet.errors));
  assert.equal(security(quiet).estimate, 120000); assert.deepEqual(quiet.reviewEstimate.warnings, []);
});

test('a single flagged ticket is never refused for its estimate: it cannot be split by moving tickets', async t => {
  const f = live(t);
  const opened = await f.before({ ...batchOf(...flagged(1)), tickets: flagged(1) });
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.equal(security(opened).tickets.length, 1);
});

test('the estimate follows the team\'s settled reviews: a Security call of 150000 tokens on one ticket refuses 6 flagged tickets', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/list/view.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security'), transcript = transcriptOf(f, made);
  assert.equal(f.judge('security', transcript).outcome, 'accepted');
  assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  const base = meterOf({ ...f, open, guardianBrief }, [12000, 6000, 12000, 6000, 5000]);
  const meter = { ...base, subagents: [...base.subagents, { agentId: 'a-review', workflowRunId: null, agentType: made.record.wrapper, file: transcript, harnessEq: 150000, finished: true }] };
  const settled = settleBatch({ ...f.common, meter, rules: loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root }), runId: open.runId });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  // One observation: 1 ticket for 150000. The part per ticket stays the default; the fixed part rises to 120000.
  const stopped = refusal(await f.before(batchOf(...flagged(6, 3))));
  assert.equal(stopped?.code, 'REVIEW_OVER_AUTHORIZATION');
  assert.match(stopped.reason, /security.*6 flagged ticket\(s\).*estimated at 300000 tokens.*1 settled reviewer call\(s\) of this team.*at most 5 of them fit/);
  const opened = await f.before(batchOf(...flagged(5, 3)));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.deepEqual(security(opened), { reviewer: 'security', tickets: ['US-03', 'US-04', 'US-05', 'US-06', 'US-07'], estimate: 270000, fixed: 120000, perTicket: 30000, basis: 'history', observations: 1 });
});
