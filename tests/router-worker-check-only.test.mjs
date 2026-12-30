// ADR 0010, amendment of 2026-12-09: a resumed ticket whose work already passed its check in an archived batch, on the
// same HEAD and with the same text, runs again with no exec call. before decides it from that batch's sealed records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { git, passing, afterBatch, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, runBatch, engineRun, batchOf, checker, refusal, codePassed, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';

const replan = { cause: 'The batch was held whole for a cause outside the ticket', feasible: 'The goal fits the paths as written', change: 'The saved work is checked again' };
const left = (f, ...run) => JSON.parse(spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'left', '--instance', f.root, ...run], { encoding: 'utf8' }).stdout);
const put = (f, path, text) => { mkdirSync(dirname(join(f.root, path)), { recursive: true }); writeFileSync(join(f.root, path), text); };
const TICKETS = { 'US-01': ['src/list/a.js'], 'US-03': ['src/authz.js'], 'US-02': ['src/app.js'] };
const WORK = { 'src/list/a.js': '// a\n', 'src/authz.js': 'export const token = "x";\n', 'src/app.js': 'export const x = 2;\n' };
// One batch: US-01 passes its code review, US-03 passes and still needs Security, US-02 does not pass. It is aborted and its work saved.
async function archived(t, extra = {}) {
  const f = live(t), { open, after } = await runBatch(f, Object.entries(TICKETS).map(([id, paths]) => ticket(id, paths, extra)), WORK, {}, checker(3));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status]), [['US-01', 'passed'], ['US-03', 'passed'], ['US-02', 'not-passed']]);
  codePassed(f); assert.equal(abortBatch(f.common).errors, undefined); const saved = left(f);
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

test('readFirst added or changed since the batch that passed the work does not refuse a check-only ticket: no exec call reads it', async t => {
  const added = await archived(t), opened = await added.before(added.again('US-01', { readFirst: ['src/app.js'] }));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  const had = await archived(t, { readFirst: ['src/app.js'] }), next = await had.before(had.again('US-01', { readFirst: ['src/list/a.js'] }));
  assert.equal(next.errors, undefined, JSON.stringify(next.errors));
});

test('a size given or changed since the batch that passed the work does not refuse a check-only ticket: the size is no part of its text', async t => {
  const { again, before } = await archived(t), opened = await before(again('US-01', { size: 'M' }));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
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
  await refused([again('US-03')], /US-03 cannot run check-only: batch .* was not archived by abort, or the record abort wrote was changed/, 'a changed hold record');
  // abort names a ticket it could not take out of the tree, with the review that did not pass it; left saves its work later.
  const { digest: _, ...note } = JSON.parse(sealed), judged = { ...note, held: [...note.held, { ticket: 'US-01', reason: 'rejected', state: 'in-tree', paths: TICKETS['US-01'] }] };
  put(f, abandoned, JSON.stringify({ ...judged, digest: digest(judged) }));
  await refused([again('US-01')], /US-01 cannot run check-only: its work was held on a review of batch /, 'a left patch of work a reviewer rejected');
  assert.deepEqual(left(f, '--run', open.runId).tickets.map(entry => [entry.ticket, entry.checkOnly]), [['US-01', undefined], ['US-03', true], ['US-02', undefined]], 'and left does not offer it');
  const verdict = { ...note, held: note.held.map(entry => ({ ...entry, reason: 'rejected' })) };
  put(f, abandoned, JSON.stringify({ ...verdict, digest: digest(verdict) }));
  await refused([again('US-03')], /US-03 cannot run check-only: its work was held on a review of batch .* \(rejected\)/, 'a patch abort held on a reviewer\'s verdict');
  put(f, abandoned, '{}');
  await refused([again('US-01')], new RegExp(`US-01 cannot run check-only: batch ${open.runId} was not archived by abort, or the record abort wrote was changed`), 'no record of what abort held');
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
  const review = codeReviewed(f), settled = settleBatch({ ...f.common, meter: withRow(meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [6000, 12000, 6000, 5000]), review), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.calls.map(call => [call.ticket, call.duty]), [['US-01', 'check'], ['US-04', 'exec'], ['US-04', 'check'], [null, 'guard']]);
  assert.deepEqual(settled.tickets.map(entry => [entry.ticket, entry.budgetGate]), [['US-01', 'clear'], ['US-04', 'clear']]); assert.equal(settled.status, 'clear', JSON.stringify(settled.findings));
  assert.ok(settled.tickets[0].spentTokens < settled.tickets[1].spentTokens, 'the check-only ticket spent its check call alone');
  const committed = f.commit();
  assert.equal(committed.errors, undefined, JSON.stringify(committed.errors)); assert.deepEqual(committed.commits.map(commit => commit.ticket), ['US-01', 'US-04']);
});

// Only a run whose agents are not its calls as they stand has a stopped agent set aside (router-worker-settle-abandoned.test.mjs).
test('a check call the meter reads as not finished, followed by the next ticket\'s check-only call, is a call of the run and settles as before', async t => {
  const { f, again } = await archived(t), [first] = Object.keys(TICKETS);
  const run = await engineRun(f, [ticket('TK-9', ['src/extra.js']), again(first)], { 'src/extra.js': '// extra\n' });
  assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined);
  const meter = withRow(meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [12000, 6000, 6000, 5000]), codeReviewed(f));
  meter.subagents.find(row => row.agentId === 'wf_1-check0').finished = false;
  const settled = settleBatch({ ...f.common, meter, rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.calls.map(call => [call.ticket, call.duty, call.agentId, call.finished]),
    [['TK-9', 'exec', 'wf_1-exec0', true], ['TK-9', 'check', 'wf_1-check0', false], [first, 'check', 'wf_1-check1', true], [null, 'guard', 'wf_1-guard', true]]);
  assert.deepEqual(settled.findings, []);
});

test('a check-only call refused by a usage limit is set aside, not taken for the finished check of the ticket before it', async t => {
  const { f, again } = await archived(t), [first] = Object.keys(TICKETS);
  const run = await engineRun(f, [ticket('TK-9', ['src/extra.js']), again(first)], { 'src/extra.js': '// extra\n' });
  assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined);
  const refused = [[2, 2, 0, 'refused'], [2, 3, 0, 'refused']], meter = withRow(meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [12000, 6000, 6000, 5000], { killed: refused }), codeReviewed(f));
  const settled = settleBatch({ ...f.common, meter, rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.calls.map(call => [call.ticket, call.duty, call.agentId]), [['TK-9', 'exec', 'wf_1-exec0'], ['TK-9', 'check', 'wf_1-check0'], [first, 'check', 'wf_1-check1'], [null, 'guard', 'wf_1-guard']]);
  assert.deepEqual(settled.findings.filter(finding => finding.code === 'CALL_ABANDONED').map(({ ticket: id, duty, agentId }) => [id, duty, agentId]), [[first, 'check', 'wf_1-killed0'], [null, 'guard', 'wf_1-killed1']]);
});

test('pins main\'s result: two unfinished checks and one that finished are not the checks of two tickets', async t => {
  const { f, again } = await archived(t), [first] = Object.keys(TICKETS);
  const run = await engineRun(f, [ticket('TK-9', ['src/extra.js']), again(first)], { 'src/extra.js': '// extra\n' });
  assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined);
  const code = codeReviewed(f), settled = killed => { const meter = withRow(meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [12000, 6000, 6000, 5000], { killed }), code);
    return settleBatch({ ...f.common, meter: { ...meter, subagents: meter.subagents.map(row => row.agentId === 'wf_1-check0' ? { ...row, finished: false } : row) }, rules: loadRetryRules(f.common) }); };
  for (const killed of [[[2, 1, 3000]], [[0, 0, 4000], [2, 1, 3000]]]) assert.match(refusal(settled(killed)).reason, /^The metered agents are not the calls of this run, in order$/, JSON.stringify(killed));
});

test('settlement journals the check the engine rejected as a fail, though the checker said pass', async t => {
  const { f, again } = await archived(t), ungrounded = { pass: true, staticPass: true, e2ePass: true, summary: 'ok', commandsRun: [], failures: [] };
  const run = await engineRun(f, [again('US-01')], {}, {}, { verifier: () => ungrounded });
  assert.deepEqual(run.result.results.map(r => [r.ticket, r.workerStatus, r.verificationStatus]), [['US-01', 'check_only', 'failed']]);
  assert.deepEqual(afterBatch({ ...f.common, result: run.result }).tickets.map(entry => [entry.id, entry.status]), [['US-01', 'not-passed']]);
  const settled = settleBatch({ ...f.common, meter: meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [6000, 5000]), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  const closes = settled.ticketRecords[0].journal.events.filter(event => event.type === 'close').map(event => [event.assignmentId, event.outcome, event.outcomeKey]);
  assert.deepEqual(closes, [['US-01.check.1', 'fail', 'check-1-fail']]);
});

test('settlement journals an unproven check as blocked with its own outcome key, so no repair is authorized by it', async t => {
  const { f, again } = await archived(t), unproven = { pass: false, staticPass: true, e2ePass: true, summary: 'could not prove it', failures: [],
    commandsRun: [{ command: 'pwd', exitCode: 0 }], clauses: [{ clause: 1, verdict: 'unproven', evidence: 'no test reaches it' }] };
  const run = await engineRun(f, [again('US-01')], {}, {}, { verifier: () => unproven });
  assert.deepEqual(run.result.results.map(r => [r.ticket, r.verificationStatus]), [['US-01', 'unproven']]);
  assert.equal(afterBatch({ ...f.common, result: run.result }).errors, undefined);
  const settled = settleBatch({ ...f.common, meter: meterOf({ ...f, open: run.open, guardianBrief: run.guardianBrief }, [6000, 5000]), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  const closes = settled.ticketRecords[0].journal.events.filter(event => event.type === 'close').map(event => [event.assignmentId, event.outcome, event.outcomeKey]);
  assert.deepEqual(closes, [['US-01.check.1', 'blocked', 'check-1-unproven']]);
});

test('left offers check-only only on the product HEAD the earlier check judged, and leaves the patch content to before', async t => {
  const { f, open, saved } = await archived(t), offered = () => left(f, '--run', open.runId).tickets.map(entry => [entry.ticket, entry.checkOnly]);
  // left does not apply a patch to give a hint: a changed patch is still offered, and before refuses it (the test above).
  const patch = saved.tickets[0].resume, bytes = f.read(patch);
  put(f, patch, bytes.replace('+// a', '+// b'));
  assert.deepEqual(offered(), [['US-01', true], ['US-03', true], ['US-02', undefined]]);
  put(f, patch, bytes);
  writeFileSync(join(f.product, 'README.md'), 'moved\n'); git(f.product, 'add', 'README.md'); git(f.product, 'commit', '-q', '-m', 'docs: move the head');
  assert.deepEqual(offered(), [['US-01', undefined], ['US-03', undefined], ['US-02', undefined]], 'on another HEAD the earlier pass judged another tree');
});

test('work that failed its check since is not checked alone again from the older batch that passed it', async t => {
  const { f, open, saved, again, before } = await archived(t);
  const second = await engineRun(f, [again('US-01')], {}, {}, checker(1)), closed = afterBatch({ ...f.common, result: second.result });
  assert.deepEqual(closed.tickets.map(entry => [entry.id, entry.status]), [['US-01', 'not-passed']]);
  assert.equal(abortBatch(f.common).errors, undefined); left(f);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: second.open.runId }).errors, undefined);
  const older = again('US-01', { replan: { ...replan, change: 'The older saved work is checked again' } });
  assert.equal(older.resume, saved.tickets[0].resume);
  assert.match(refusal(await before(older))?.reason, new RegExp(`US-01 cannot run check-only: it ran again since batch ${open.runId}, in batch ${second.open.runId} \\(not-passed\\)\\. Leave checkOnly out`));
  assert.equal(left(f, '--run', open.runId).tickets.find(entry => entry.ticket === 'US-01').checkOnly, undefined, 'and left no longer offers it');
});

test('two tickets that share a file are checked alone together or not at all', async t => {
  const f = live(t), owner = (extra = {}) => ticket('US-01', ['src/a.js', 'src/shared.js'], extra), follower = (extra = {}) => ticket('US-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['US-01'], ...extra });
  const { open } = await runBatch(f, [owner(), follower()], { 'src/a.js': '// a\n', 'src/shared.js': '// shared\n', 'src/b.js': '// b\n' });
  codePassed(f); assert.equal(abortBatch(f.common).errors, undefined); const saved = left(f);
  assert.deepEqual(saved.tickets.map(entry => [entry.ticket, entry.checkOnly]), [['US-01', true], ['US-02', true]]);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  const resume = id => ({ resume: saved.tickets.find(entry => entry.ticket === id).resume, replan }), before = (...tickets) => beforeBatch({ runner: passing, ...f.common, batch: batchOf(...tickets) });
  for (const [first, second] of [[{ checkOnly: true }, {}], [{}, { checkOnly: true }]])
    assert.match(refusal(await before(owner({ ...resume('US-01'), ...first }), follower({ ...resume('US-02'), ...second })))?.reason, /Tickets US-01 and US-02 share src\/shared\.js: they run check-only together or not at all/);
  assert.deepEqual(changed(f), []);
  const both = await before(owner({ ...resume('US-01'), checkOnly: true }), follower({ ...resume('US-02'), checkOnly: true }));
  assert.equal(both.errors, undefined, JSON.stringify(both.errors));
  assert.deepEqual(both.args.plan.map(item => item.checkOnly), [true, true]); assert.deepEqual(changed(f), ['src/a.js', 'src/b.js', 'src/shared.js']);
});

test('left does not offer check-only to a ticket whose shared file is all its owner changed: the owner left no work to resume', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/shared.js']), ticket('US-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['US-01'] })], { 'src/shared.js': '// shared\n', 'src/b.js': '// b\n' });
  codePassed(f); assert.equal(abortBatch(f.common).errors, undefined); const saved = left(f);
  assert.deepEqual(saved.tickets.map(entry => [entry.ticket, entry.checkOnly]), [['US-02', undefined]]); assert.doesNotMatch(saved.next, /checkOnly/);
});
