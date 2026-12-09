// ADR 0010, amendment of 2026-12-09: a resumed ticket whose work already passed its check in an archived batch, on the
// same HEAD and with the same text, runs again with no exec call. before decides it from that batch's sealed records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { beforeBatch, abortBatch } from '../src/router-worker/batch.mjs';
import { markNotMetered, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { git, passing, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, runBatch, engineRun, batchOf, checker, refusal } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';

const replan = { cause: 'The batch was held whole for a cause outside the ticket', feasible: 'The goal fits the paths as written', change: 'The saved work is checked again' };
const left = f => JSON.parse(spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'left', '--instance', f.root], { encoding: 'utf8' }).stdout);
const put = (f, path, text) => { mkdirSync(dirname(join(f.root, path)), { recursive: true }); writeFileSync(join(f.root, path), text); };
const TICKETS = { 'US-01': ['src/list/a.js'], 'US-03': ['src/authz.js'], 'US-02': ['src/app.js'] };
const WORK = { 'src/list/a.js': '// a\n', 'src/authz.js': 'export const token = "x";\n', 'src/app.js': 'export const x = 2;\n' };
// One batch: US-01 passes, US-03 passes and is flagged for Security, US-02 does not pass. It is aborted and its work saved.
async function archived(t) {
  const f = live(t), { open, after } = await runBatch(f, Object.entries(TICKETS).map(([id, paths]) => ticket(id, paths)), WORK, {}, checker(3));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status]), [['US-01', 'passed'], ['US-03', 'passed'], ['US-02', 'not-passed']]);
  assert.equal(abortBatch(f.common).errors, undefined); const saved = left(f);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  const again = (id, extra = {}) => ticket(id, TICKETS[id], { resume: saved.tickets.find(entry => entry.ticket === id).resume, replan, checkOnly: true, ...extra });
  const before = (...tickets) => beforeBatch({ runner: passing, ...f.common, batch: batchOf(...tickets) });
  return { f, open, after, saved, again, before };
}

test('before opens a check-only ticket from a patch left saved and from one abort held with no reviewer\'s verdict, and seals where it passed', async t => {
  const { f, open, after, saved, again, before } = await archived(t);
  assert.deepEqual(saved.tickets.map(entry => [entry.ticket, entry.by, entry.checkOnly]), [['US-01', 'left', true], ['US-03', 'abort', true], ['US-02', 'after', undefined]], 'left says which tickets may be checked alone');
  assert.match(saved.next, /"checkOnly": true/);
  const next = await before(again('US-01'), again('US-03'));
  assert.equal(next.errors, undefined, JSON.stringify(next.errors));
  const from = { runId: open.runId, batchDigest: open.digest, afterDigest: after.digest };
  assert.deepEqual(next.tickets.map(entry => entry.checkOnly), [from, from]);
  assert.deepEqual(next.args.plan.map(item => item.checkOnly), [true, true]);
  assert.deepEqual(changed(f), ['src/authz.js', 'src/list/a.js'], 'the passed work is back in the tree');
  for (const id of ['US-01', 'US-03']) assert.match(f.ledger(), new RegExp(`BATCH ${next.runId} CHECKS ${id} ONLY: its work passed its check in batch ${open.runId} on this HEAD, with this text; no exec call\\.`));
});

test('before refuses a check-only ticket whose conditions do not hold, names the one that fails, and leaves the tree as it was', async t => {
  const { f, open, saved, again, before } = await archived(t), tree = changed(f);
  const refused = async (tickets, pattern, why) => { const reason = refusal(await before(...tickets))?.reason ?? ''; assert.match(reason, pattern, why); assert.deepEqual(changed(f), tree, why); };
  await refused([ticket('US-01', TICKETS['US-01'], { checkOnly: true })], /US-01: checkOnly needs the resume it checks again/, 'no resume');
  await refused([again('US-01', { checkOnly: false })], /US-01: checkOnly is given as true or left out/, 'not true');
  await refused([again('US-01', { deletes: ['src/list/a.js'] })], /checkOnly is not for a ticket with moves, deletes or setupCommands/, 'the exec worker runs a deletion');
  await refused([again('US-02')], new RegExp(`US-02 cannot run check-only: batch ${open.runId} does not give it as passed\\. Leave checkOnly out`), 'the ticket did not pass');
  await refused([again('US-01', { acceptance: ['another acceptance'] })], /US-01 cannot run check-only: its acceptance changed since batch/, 'the text changed');
  await refused([again('US-01', { verificationCommands: ['pwd'] })], /US-01 cannot run check-only: its verificationCommands changed since batch/, 'its own commands');
  assert.match(refusal(await beforeBatch({ runner: passing, ...f.common, batch: { ...batchOf(again('US-01')), verificationCommands: ['pwd'] } }))?.reason, /the verification commands changed since batch/, 'the batch\'s commands');
  // A patch of another name is not one the kit saved for the ticket.
  const copy = 'handoff/US-01.patch'; put(f, copy, f.read(saved.tickets[0].resume));
  await refused([again('US-01', { resume: copy })], /its resume is not the patch the kit saved for it/, 'a patch from elsewhere');
  // The records of the archive are the ones the kit sealed, or nothing is taken from them.
  const abandoned = `batches/${open.runId}/abandoned.json`, sealed = f.read(abandoned);
  put(f, abandoned, sealed.replace('"not-reviewed"', '"rejected"'));
  await refused([again('US-03')], /its patch was held on a review of batch .*, or the record of that hold is not the one abort wrote/, 'a changed hold record');
  put(f, abandoned, sealed);
  // A patch changed since it was saved no longer gives the content that passed.
  const patch = saved.tickets[0].resume, bytes = f.read(patch);
  put(f, patch, bytes.replace('+// a', '+// b'));
  await refused([again('US-01')], /US-01 cannot run check-only: its patch does not give the content that passed its check in batch/, 'a changed patch');
  put(f, patch, bytes);
  // Last, since it moves the product: on another HEAD the earlier pass judged another tree.
  writeFileSync(join(f.product, 'README.md'), 'moved\n'); git(f.product, 'add', 'README.md'); git(f.product, 'commit', '-q', '-m', 'docs: move the head');
  assert.match(refusal(await before(again('US-01')))?.reason, /US-01 cannot run check-only: the product HEAD moved since batch/);
});

test('a check-only ticket runs its checker alone, and is closed, settled as one check call and committed like any other', async t => {
  const { f, again } = await archived(t);
  const run = await engineRun(f, [again('US-01'), ticket('US-04', ['src/extra.js'])], { 'src/extra.js': '// extra\n' });
  assert.deepEqual(run.result.results.map(r => [r.ticket, r.workerStatus, r.attempts, r.done]), [['US-01', 'check_only', 1, true], ['US-04', 'succeeded', 1, true]]);
  const after = afterBatch({ ...f.common, result: run.result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.changedPaths]), [['US-01', 'passed', ['src/list/a.js']], ['US-04', 'passed', ['src/extra.js']]]);
  assert.deepEqual(after.findings.map(finding => finding.code).filter(code => code !== 'GUARDIAN_ATTENTION'), [], 'resumed work no worker touched is not an unexplained write');
  const settled = settleBatch({ ...f.common, meter: meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [6000, 12000, 6000, 5000]), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.calls.map(call => [call.ticket, call.duty]), [['US-01', 'check'], ['US-04', 'exec'], ['US-04', 'check'], [null, 'guard']]);
  assert.deepEqual(settled.tickets.map(entry => [entry.ticket, entry.budgetGate]), [['US-01', 'clear'], ['US-04', 'clear']]); assert.equal(settled.status, 'clear', JSON.stringify(settled.findings));
  assert.ok(settled.tickets[0].spentTokens < settled.tickets[1].spentTokens, 'the check-only ticket spent its check call alone');
  const committed = f.commit();
  assert.equal(committed.errors, undefined, JSON.stringify(committed.errors)); assert.deepEqual(committed.commits.map(commit => commit.ticket), ['US-01', 'US-04']);
});
