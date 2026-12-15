// The kit's efficiency measures, read from the archived batches of a Router/Worker team (docs/kit-measures.md).
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest } from '../src/loop/contracts.mjs';
import { measuresOf, readArchive } from '../src/router-worker/measures.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/kit-measures.mjs', import.meta.url));
const seal = body => ({ ...body, digest: digest(body) });
const read = value => ({ state: 'read', value });
const call = (ticket, duty, tokens) => ({ ticket, duty, attempt: duty === 'guard' ? null : 1, agentId: `a-${ticket}-${duty}`, tokens, finished: true });
const passed = ticket => ({ ticket, attempts: 1, workerStatus: 'succeeded', verificationStatus: 'passed', workerTokens: 10, verifierTokens: 5, priorAttempts: [] });

// One archived run as the reader returns it. `results` and `afterTickets` default to every ticket passing on its first attempt.
function archived({ runId, tickets = ['T-1'], results, afterTickets, reviews = {}, settlement = 'metered', calls = [], reviewCalls = [],
  committed = tickets, committedTree = 'verified', exception, halt = 'count-complete', aborted = false, made = [], findings = [], guardian = 3 }) {
  const batch = seal({ schemaVersion: 1, stage: 'batch-open', runId, tickets: tickets.map(id => ({ id })) });
  const result = { runId, haltReason: halt, ...(guardian === null ? {} : { guardianTokens: guardian }), results: results ?? tickets.map(passed) };
  const after = seal({ schemaVersion: 1, stage: 'batch-closed', runId, batchDigest: batch.digest, returnDigest: digest(result), reviews,
    tickets: afterTickets ?? tickets.map(id => ({ id, status: 'passed', changedPaths: [`src/${id}.txt`] })) });
  const settled = settlement === 'metered' ? seal({ schemaVersion: 1, stage: 'batch-settled', runId, batchDigest: batch.digest, afterDigest: after.digest, calls, reviews: reviewCalls, findings })
    : settlement === 'not-metered' ? seal({ schemaVersion: 1, stage: 'batch-not-metered', runId, reason: 'transcripts gone' }) : null;
  const verification = { committedTree, ...(committedTree === 'verified' ? {} : { reason: 'no command was run', ...(exception ? { exception } : {}) }) };
  const commit = aborted ? null : seal({ schemaVersion: 1, stage: 'batch-committed', runId, batchDigest: batch.digest, afterDigest: after.digest, commits: committed.map(ticket => ({ ticket, sha: 'f'.repeat(40) })), verification });
  const abandoned = aborted ? seal({ schemaVersion: 1, stage: 'batch-archived-without-commit', runId, commitsMade: made.map(ticket => `${ticket} ${'f'.repeat(8)}`) }) : null;
  const missing = { state: 'missing' };
  return { runId, records: { batch: read(batch), after: read(after), result: read(result), settlement: settled ? read(settled) : missing,
    commit: commit ? read(commit) : missing, abandoned: abandoned ? read(abandoned) : missing } };
}
const ticketCalls = (ticket, exec, check) => [call(ticket, 'exec', exec), call(ticket, 'check', check)];
// Two metered business runs: 3 committed tickets, 8 calls, 730 call tokens and 200 review tokens.
const RUN_A = archived({ runId: 'rw-a', tickets: ['T-1', 'T-2'], calls: [...ticketCalls('T-1', 100, 50), ...ticketCalls('T-2', 100, 50), call(null, 'guard', 10)],
  reviewCalls: [{ reviewer: 'security', attempt: 1, spentTokens: 200 }],
  reviews: { security: { tickets: ['T-1'] } },
  afterTickets: [{ id: 'T-1', status: 'passed', review: { required: ['security'], because: [{ reviewer: 'security', trigger: 'kit.migration', path: 'db/m1.sql' }, { reviewer: 'security', trigger: 'kit.migration', path: 'db/m2.sql' }, { reviewer: 'security', declared: 'riskFlag:auth', path: 'db/m1.sql' }] } },
    { id: 'T-2', status: 'passed', review: { required: [], because: [] } }] });
const RUN_B = archived({ runId: 'rw-b', tickets: ['T-3'], calls: [...ticketCalls('T-3', 300, 100), call(null, 'guard', 20)] });

test('delivery tokens per committed ticket are the call and review tokens of metered business runs over their committed tickets', () => {
  const { measures, runs } = measuresOf([RUN_A, RUN_B]);
  assert.deepEqual(runs, { archived: 2, business: 2, smoke: 0, unclassified: 0, damaged: {} });
  assert.deepEqual(measures.deliveryTokensPerCommittedTicket, { value: 310, unit: 'tokens (input+cache_creation) per committed ticket', numerator: 930, denominator: 3, coverage: { known: 2, total: 2 } });
  assert.deepEqual(measures.callTokensPerCommittedTicket, { value: 243.33, unit: 'tokens (input+cache_creation) per committed ticket', numerator: 730, denominator: 3, coverage: { known: 2, total: 2 } });
  assert.equal(measures.reviewTokensPerCommittedTicket.numerator, 200);
  assert.deepEqual(measures.callsPerCommittedTicket, { value: 2.67, unit: 'calls per committed ticket', numerator: 8, denominator: 3, coverage: { known: 2, total: 2 } });
  assert.equal(measures.outputTokensPerCommittedTicket.numerator, 3 * 15 + 2 * 3, 'engine output tokens: worker, verifier and Guardian deltas');
  assert.deepEqual(measures.tokensPerCall.exec, { value: 166.67, unit: 'tokens (input+cache_creation) per call', numerator: 500, denominator: 3, coverage: { known: 2, total: 2 } });
  assert.equal(measures.tokensPerCall.guard.value, 15);
});

test('what the archive does not hold is unknown with a reason, never 0', () => {
  const { measures } = measuresOf([RUN_A]);
  for (const name of ['cacheReadTokensPerCommittedTicket', 'firstTurnShare']) {
    assert.equal(measures[name].value, null, name);
    assert.match(measures[name].reason, /^\S.{20,}$/, `${name} names why it is unknown`);
  }
});

test('a run settled as not metered is left out of the token figures and counted on its own', () => {
  const unmetered = archived({ runId: 'rw-c', tickets: ['T-4'], settlement: 'not-metered' });
  const { measures } = measuresOf([RUN_A, RUN_B, unmetered]);
  assert.equal(measures.deliveryTokensPerCommittedTicket.value, 310);
  assert.deepEqual(measures.deliveryTokensPerCommittedTicket.coverage, { known: 2, total: 3 });
  assert.deepEqual(measures.notMeteredRuns, { value: 1, unit: 'runs', numerator: 1, denominator: 3, coverage: { known: 3, total: 3 } });
});

test('a run that committed a tree the kit did not verify is counted, apart by whether the PM gave an exception reason', () => {
  const withReason = archived({ runId: 'rw-d', committedTree: 'not-verified', exception: 'ran the suite on the commits: green' });
  const without = archived({ runId: 'rw-e', committedTree: 'not-verified' });
  const nothingCommitted = archived({ runId: 'rw-f', committedTree: 'not-verified', committed: [] });
  const { measures } = measuresOf([RUN_B, withReason, without, nothingCommitted]);
  assert.equal(measures.unverifiedCommitRuns.withException.value, 1);
  assert.equal(measures.unverifiedCommitRuns.withoutException.value, 1);
  assert.equal(measures.unverifiedCommitRuns.withoutException.denominator, 4, 'a run that committed nothing committed no tree');
});

test('a smoke batch is kept out of the business measures and counted on its own line', () => {
  const smoke = archived({ runId: 'rw-s', tickets: ['SMOKE-1'], calls: [...ticketCalls('SMOKE-1', 40, 20), call(null, 'guard', 5)] });
  const { measures, runs, smoke: line } = measuresOf([RUN_A, RUN_B, smoke]);
  assert.equal(runs.business, 2);
  assert.equal(runs.smoke, 1);
  assert.equal(measures.deliveryTokensPerCommittedTicket.numerator, 930);
  assert.deepEqual(line, { runs: 1, metered: 1, calls: 3, callTokens: 65, reviewTokens: 0, committedTickets: 1 });
});

test('a missing, unreadable or changed record is counted in coverage and in the damaged records, not thrown', () => {
  const unreadable = archived({ runId: 'rw-g', calls: [call('T-1', 'exec', 1)] });
  unreadable.records.settlement = { state: 'unreadable' };
  const changed = archived({ runId: 'rw-h', calls: [call('T-1', 'exec', 1)] });
  changed.records.commit.value = { ...changed.records.commit.value, commits: [] };
  const noBatch = archived({ runId: 'rw-i' });
  noBatch.records.batch = { state: 'missing' };
  const { measures, runs } = measuresOf([RUN_A, unreadable, changed, noBatch]);
  assert.deepEqual(runs, { archived: 4, business: 3, smoke: 0, unclassified: 1, damaged: { 'settlement.json': 1, 'commit.json': 1 } });
  assert.deepEqual(measures.deliveryTokensPerCommittedTicket.coverage, { known: 1, total: 3 });
  assert.equal(measures.deliveryTokensPerCommittedTicket.value, 255);
});

test('an empty archive gives every measure as unknown over nothing', () => {
  const { measures, runs, smoke } = measuresOf([]);
  assert.deepEqual(runs, { archived: 0, business: 0, smoke: 0, unclassified: 0, damaged: {} });
  assert.equal(smoke.runs, 0);
  assert.deepEqual(measures.deliveryTokensPerCommittedTicket, { value: null, unit: 'tokens (input+cache_creation) per committed ticket', numerator: 0, denominator: 0, coverage: { known: 0, total: 0 }, reason: 'no metered business run with a known commit' });
  assert.equal(measures.firstPassRate.value, null);
  assert.equal(measures.reviewRunShare.value, null);
});

test('the review rate counts runs with a triggered review, committed tickets under one, and each cause once per ticket', () => {
  const { measures } = measuresOf([RUN_A, RUN_B]);
  assert.deepEqual(measures.reviewRunShare, { value: 0.5, unit: 'share of runs', numerator: 1, denominator: 2, coverage: { known: 2, total: 2 } });
  assert.deepEqual(measures.reviewedTicketShare, { value: 0.33, unit: 'share of committed tickets', numerator: 1, denominator: 3, coverage: { known: 2, total: 2 } });
  assert.deepEqual(measures.reviewCauses.value, { 'kit.migration': 1, 'declared riskFlag:auth': 1 });
});

test('the first-pass rate counts tickets whose first worker attempt passed, and names what the others recorded', () => {
  const results = [passed('T-1'), { ...passed('T-2'), workerStatus: 'blocked', verificationStatus: 'failed' }, { ...passed('T-3'), attempts: 2 },
    { ...passed('T-4'), workerStatus: 'check_only' }, { ...passed('T-5'), attempts: 0, workerStatus: 'skipped' }, passed('T-6')];
  const afterTickets = [['T-1', 'passed'], ['T-2', 'not-passed'], ['T-3', 'passed'], ['T-4', 'passed'], ['T-5', 'not-run'], ['T-6', 'not-passed']].map(([id, status]) => ({ id, status }));
  const run = archived({ runId: 'rw-j', tickets: ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6'], results, afterTickets, committed: ['T-1', 'T-3', 'T-4'], halt: 'failure-policy halt at iter 2: WORKER BLOCKED -> recovery' });
  const { measures } = measuresOf([run, RUN_B]);
  assert.deepEqual(measures.firstPassRate, { value: 0.4, unit: 'share of tickets a worker ran', numerator: 2, denominator: 5, coverage: { known: 2, total: 2 }, excluded: { 'check-only': 1, 'not-run': 1 } });
  assert.deepEqual(measures.notFirstPassReasons.value, { 'blocked/failed': 1, 'passed on attempt 2': 1, 'after: not-passed': 1 });
  assert.deepEqual(measures.stoppedRuns, { value: 1, unit: 'runs', numerator: 1, denominator: 2, coverage: { known: 2, total: 2 } });
  assert.deepEqual(measures.stopCauses.value, { 'failure-policy': 1 });
});

test('a run archived without commit is counted as aborted', () => {
  const { measures } = measuresOf([RUN_B, archived({ runId: 'rw-k', aborted: true, calls: [call('T-1', 'exec', 7)] })]);
  assert.equal(measures.abortedRuns.value, 1);
  assert.equal(measures.deliveryTokensPerCommittedTicket.numerator, 427, 'a run aborted before any commit: its tokens count against the committed tickets of the others');
  assert.equal(measures.deliveryTokensPerCommittedTicket.denominator, 1);
});

test('a run aborted after the kit made some of its commits counts those tickets as committed', () => {
  const partial = archived({ runId: 'rw-l', tickets: ['T-1', 'T-2', 'T-3'], aborted: true, made: ['T-1'], calls: [call('T-1', 'exec', 7)] });
  const { measures } = measuresOf([RUN_B, partial]);
  assert.equal(measures.deliveryTokensPerCommittedTicket.denominator, 2);
  assert.equal(measures.reviewedTicketShare.denominator, 2);
  assert.equal(measures.unverifiedCommitRuns.withoutException.denominator, 1, 'no commit record says whether the tree it committed was verified');
});

test('the tokens of a call a resumed run started again count with the call that replaced it', () => {
  const resumed = archived({ runId: 'rw-m', calls: ticketCalls('T-1', 100, 50), findings: [{ code: 'CALL_ABANDONED', ticket: 'T-1', duty: 'exec', attempt: 1, agentId: 'a-old', tokens: 40 }, { code: 'OTHER', tokens: 9 }] });
  const { measures } = measuresOf([resumed]);
  assert.equal(measures.callTokensPerCommittedTicket.numerator, 190);
  assert.equal(measures.callsPerCommittedTicket.numerator, 2);
  assert.deepEqual([measures.tokensPerCall.exec.numerator, measures.tokensPerCall.exec.denominator], [140, 1]);
});

test('a record sealed for another batch, another run or another close is damaged, however intact its own digest', () => {
  const resealed = (run, key, change) => { const { digest: _, ...body } = run.records[key].value; return { ...run, records: { ...run.records, [key]: read(seal({ ...body, ...change })) } }; };
  const base = id => archived({ runId: id, calls: [call('T-1', 'exec', 1)] });
  const otherReturn = base('rw-q');
  const cases = [
    [resealed(base('rw-n'), 'commit', { batchDigest: 'another batch' }), 'commit.json'],
    [resealed(base('rw-o'), 'settlement', { runId: 'rw-elsewhere' }), 'settlement.json'],
    [resealed(base('rw-p'), 'commit', { afterDigest: 'an earlier close' }), 'commit.json'],
    [resealed(base('rw-r'), 'settlement', { afterDigest: 'an earlier close' }), 'settlement.json'],
    [{ ...otherReturn, records: { ...otherReturn.records, result: read({ ...otherReturn.records.result.value, guardianTokens: 4 }) } }, 'return.json'],
  ];
  for (const [run, file] of cases) assert.deepEqual(measuresOf([run]).runs.damaged, { [file]: 1 }, `${run.runId} ${file}`);
});

test('an engine return is not called damaged when the record that seals it is the damaged one', () => {
  const run = archived({ runId: 'rw-s' });
  run.records.after = read({ ...run.records.after.value, tickets: [] });
  assert.deepEqual(measuresOf([run]).runs.damaged, { 'after.json': 1 });
});

test('a run with a reviewer call the settlement could not meter is left out of the token figures', () => {
  const run = reviewCalls => archived({ runId: 'rw-t', calls: [call('T-1', 'exec', 10)], reviewCalls });
  assert.deepEqual(measuresOf([run([{ reviewer: 'security', attempt: 1, spentTokens: null }])]).measures.deliveryTokensPerCommittedTicket.coverage, { known: 0, total: 1 });
  const counted = measuresOf([run([{ reviewer: 'security', attempt: 1, spentTokens: 30 }, { reviewer: 'architect', attempt: 1, spentTokens: null, countedWith: 'security' }])]).measures;
  assert.equal(counted.reviewTokensPerCommittedTicket.numerator, 30);
});

test('a run whose commit names a ticket after does not hold is left out of the reviewed share', () => {
  const stray = archived({ runId: 'rw-u', committed: ['T-9'] });
  assert.deepEqual(measuresOf([RUN_A, stray]).measures.reviewedTicketShare, { value: 0.5, unit: 'share of committed tickets', numerator: 1, denominator: 2, coverage: { known: 1, total: 2 } });
});

test('a halt the engine names is counted under its kind, and any other reason as unrecognized', () => {
  const halts = ['invalid-args', 'token-burnout Q5: loop-spent 9', 'some new reason'].map((halt, index) => archived({ runId: `rw-v${index}`, halt }));
  assert.deepEqual(measuresOf(halts).measures.stopCauses.value, { 'invalid-args': 1, 'token-burnout': 1, unrecognized: 1 });
});

test('output tokens count every earlier attempt, and are unknown for a run whose return lacks a figure', () => {
  const retried = archived({ runId: 'rw-w', results: [{ ...passed('T-1'), attempts: 2, priorAttempts: [{ workerTokens: 20, verifierTokens: 2 }] }] });
  assert.equal(measuresOf([retried]).measures.outputTokensPerCommittedTicket.numerator, 15 + 22 + 3);
  assert.equal(measuresOf([archived({ runId: 'rw-x', guardian: null })]).measures.outputTokensPerCommittedTicket.coverage.known, 0);
});

function instanceWith(runs) {
  const root = mkdtempSync(join(tmpdir(), 'kit-measures-'));
  const files = { batch: 'batch.json', after: 'after.json', result: 'return.json', settlement: 'settlement.json', commit: 'commit.json', abandoned: 'abandoned.json' };
  for (const { runId, records } of runs) {
    mkdirSync(join(root, 'batches', runId), { recursive: true });
    for (const [key, record] of Object.entries(records)) if (record.state === 'read') writeFileSync(join(root, 'batches', runId, files[key]), JSON.stringify(record.value));
  }
  return root;
}

test('the reader loads every archived run and marks a file that does not parse as unreadable', t => {
  const root = instanceWith([RUN_A, RUN_B]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'batches', 'rw-b', 'settlement.json'), '{ not json');
  writeFileSync(join(root, 'batches', '.DS_Store'), '');
  const runs = readArchive(root);
  assert.deepEqual(runs.map(run => run.runId), ['rw-a', 'rw-b']);
  assert.equal(runs[1].records.settlement.state, 'unreadable');
  assert.equal(runs[1].records.abandoned.state, 'missing');
  assert.deepEqual(measuresOf(runs).runs.damaged, { 'settlement.json': 1 });
});

test('the reader gives an empty archive for an instance with no batches folder', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-measures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(readArchive(root), []);
});

test('the command prints a table by default, the measures with --json, and refuses a missing instance or a bad argument', t => {
  const root = instanceWith([RUN_A, RUN_B]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const json = run('--instance', root, '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).measures.deliveryTokensPerCommittedTicket.value, 310);
  const table = run('--instance', root);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Delivery tokens per committed ticket\s+310\s+930 \/ 3\s+runs 2 of 2/);
  assert.match(table.stdout, /First-turn share\s+unknown: /);
  assert.equal(run('--instance', join(root, 'absent')).status, 2);
  assert.equal(run('--instance').status, 1);
  assert.equal(run('--instance', root, '--csv').status, 1);
});
