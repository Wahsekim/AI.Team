// An earlier kit had each ticket name a kit method: this kit ignores the field in a draft and reads the records that hold it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { collect } from '../src/dashboard/collect.mjs';
import { render } from '../src/dashboard/render.mjs';
import { afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, refusal, engineRun, edits, codePassed, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';

stayAwake();
const METHODS = { check: { id: 'method-a', duty: 'check' } }, NOTICE = /"methods".*no longer used.*leave it out/;
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const resealed = (path, change) => { const { digest: _, ...body } = change(read(path)), record = { ...body, digest: digest(body) }; writeFileSync(path, JSON.stringify(record, null, 2) + '\n'); return record; };
const withMethods = record => ({ ...record, tickets: record.tickets.map(entry => ({ ...entry, methods: METHODS })) });
const cli = (f, ...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv, '--instance', f.root], { ...AS_SESSION, encoding: 'utf8' });

test('before and plan-check ignore methods on a ticket, whatever it holds, and say once that it can be left out', async t => {
  const f = live(t), file = join(f.base, 'draft.json');
  writeFileSync(file, JSON.stringify(batchOf(ticket('T-1', ['src/a.js'], { methods: { check: 'none' } }), ticket('T-2', ['src/b.js'], { methods: 'invented' }))));
  const planned = cli(f, 'plan-check', file);
  assert.equal(planned.status, 0, planned.stderr); assert.match(JSON.parse(planned.stdout).notice, NOTICE);
  const opened = cli(f, 'before', file, '--receipt');
  assert.equal(opened.status, 0, opened.stdout + opened.stderr); assert.match(JSON.parse(opened.stdout).notice, NOTICE);
  assert.equal(opened.stdout.split('no longer used').length, 2, 'said once');
  const record = f.read(BATCH_FILE);
  assert.doesNotMatch(record, /methods|no longer used/, 'neither the record nor a brief holds it');
  assert.equal(abortBatch(f.common).errors, undefined);
  const plain = await f.before(batchOf(ticket('T-1', ['src/a.js'])));
  assert.equal(plain.errors, undefined, JSON.stringify(plain.errors)); assert.equal(plain.notice, undefined);
});

test('any other unknown field of a ticket is still refused, and the refusal still says that methods was ignored', async t => {
  const refused = await live(t).before(batchOf(ticket('T-1', ['src/a.js'], { methods: { check: 'none' }, method: 'none' })));
  assert.match(refusal(refused).reason, /T-1 carries a field the batch does not know/);
  assert.match(refused.notice, NOTICE);
  const failed = await live(t).before(batchOf(ticket('T-1', ['src/a.js'], { methods: 'invented' })), { manifest: () => { throw Error('boom'); } });
  assert.match(refusal(failed).reason, /could not be prepared: boom/);
  assert.match(failed.notice, NOTICE);
});

test('a batch an earlier kit opened with methods is closed, committed and settled by this kit', async t => {
  const f = live(t), run = await engineRun(f, [ticket('T-1', ['src/a.js'])], edits(['src/a.js']));
  const open = resealed(join(f.root, BATCH_FILE), withMethods);
  const after = afterBatch({ ...f.common, result: run.result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors)); assert.equal(after.tickets[0].status, 'passed');
  const review = codeReviewed(f), committed = f.commit();
  assert.equal(committed.errors, undefined, JSON.stringify(committed.errors)); assert.deepEqual(committed.commits.map(commit => commit.ticket), ['T-1']);
  const settled = settleBatch({ ...f.common, runId: open.runId, meter: withRow(meterOf({ ...f, open, guardianBrief: run.guardianBrief }, [12000, 6000, 5000]), review), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors)); assert.equal(settled.status, 'clear', JSON.stringify(settled.findings));
  assert.equal(settled.methods, undefined); assert.doesNotMatch(f.ledger(), /methods/);
  assert.match(render(collect(f.root, { now: new Date(), timezone: 'UTC' })), /data-methods>check: <code>method-a<\/code>/, 'the dashboard shows what was recorded');
});

test('work that passed in a batch an earlier kit opened with methods is checked again alone', async t => {
  const f = live(t), run = await engineRun(f, [ticket('T-1', ['src/a.js'])], edits(['src/a.js']));
  const { runId } = resealed(join(f.root, BATCH_FILE), withMethods);
  assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined);
  codePassed(f); assert.equal(abortBatch(f.common).errors, undefined);
  const [saved] = JSON.parse(cli(f, 'left').stdout).tickets;
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
  const next = await f.before(batchOf(ticket('T-1', ['src/a.js'], { resume: saved.resume, checkOnly: true, replan: { cause: 'The batch was aborted', feasible: 'The goal fits the paths', change: 'The saved work is checked again' } })));
  assert.equal(next.errors, undefined, JSON.stringify(next.errors)); assert.equal(next.tickets[0].checkOnly.runId, runId);
});
