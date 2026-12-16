// The kit's efficiency measures, read from the archived batches of a Router/Worker team (docs/kit-measures.md).
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { measuresOf, readArchive } from '../src/router-worker/measures.mjs';
import { archived, call, instanceWith, passed, read, seal, ticketCalls } from './fixtures/router-worker/archive.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/kit-measures.mjs', import.meta.url));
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

// A run settled from a meter that read cache reads, turns and first turns: 2 committed tickets, 5 calls.
const read_ = (entry, cacheReadTokens, turns, firstInput, firstCreate) => ({ ...entry, cacheReadTokens, turns, firstTurn: { input: firstInput, cacheCreate: firstCreate, cacheRead: 7, output: 9 } });
const RUN_R = archived({ runId: 'rw-r', tickets: ['T-5', 'T-6'], calls: [read_(call('T-5', 'exec', 200), 4000, 10, 10, 40), read_(call('T-5', 'check', 100), 1000, 4, 10, 20),
  read_(call('T-6', 'exec', 300), 6000, 20, 10, 50), read_(call('T-6', 'check', 100), 1000, 6, 10, 20), read_(call(null, 'guard', 100), 3000, 3, 10, 20)],
  findings: [{ code: 'CALL_ABANDONED', ticket: 'T-6', duty: 'exec', attempt: 1, agentId: 'a-stopped', tokens: 100, cacheReadTokens: 2000, turns: 5, firstTurn: { input: 10, cacheCreate: 40, cacheRead: 0, output: 1 } }] });

test('cache reads, the first-turn share and turns per call are known for runs whose settlement holds them, and counted over those runs only', () => {
  const { measures } = measuresOf([RUN_A, RUN_R]);
  assert.deepEqual(measures.cacheReadTokensPerCommittedTicket, { value: 8500, unit: 'cache-read tokens of the calls per committed ticket', numerator: 17000, denominator: 2, coverage: { known: 1, total: 2 } });
  assert.deepEqual(measures.firstTurnShare, { value: 0.28, unit: 'share of call tokens (input+cache_creation) spent on the first turn', numerator: 250, denominator: 900, coverage: { known: 1, total: 2 } });
  assert.deepEqual(measures.turnsPerCall.exec, { value: 17.5, unit: 'turns per call', numerator: 35, denominator: 2, coverage: { known: 1, total: 2 } });
  assert.deepEqual([measures.turnsPerCall.check.value, measures.turnsPerCall.guard.value], [5, 3]);
  assert.equal(measures.callTokensPerCommittedTicket.numerator, 310 + 900, 'the kit unit is the calls\' tokens alone, as before');
});

test('a settlement made before the kit kept cache reads and first turns leaves them unknown, with that reason', () => {
  const { measures } = measuresOf([RUN_A, RUN_B]);
  assert.match(measures.cacheReadTokensPerCommittedTicket.reason, /settlement.*cache reads/);
  assert.match(measures.firstTurnShare.reason, /settlement.*first turn/);
  assert.deepEqual(measures.cacheReadTokensPerCommittedTicket.coverage, { known: 0, total: 2 });
  assert.deepEqual(Object.keys(measures.turnsPerCall), ['check', 'exec', 'guard']);
  assert.deepEqual([measures.turnsPerCall.exec.value, measures.turnsPerCall.exec.coverage], [null, { known: 0, total: 2 }]);
  assert.match(measures.turnsPerCall.exec.reason, /settlement.*turns/);
});

test('a run with no call holds no reading, and runs that committed nothing say so', () => {
  const idle = archived({ runId: 'rw-i', tickets: ['T-7'], calls: [] });
  assert.deepEqual(measuresOf([idle]).measures.cacheReadTokensPerCommittedTicket.coverage, { known: 0, total: 1 });
  const held = archived({ runId: 'rw-j', tickets: [], calls: [read_(call(null, 'guard', 50), 900, 2, 10, 20)] });
  const { cacheReadTokensPerCommittedTicket: reads } = measuresOf([held]).measures;
  assert.deepEqual([reads.value, reads.coverage], [null, { known: 1, total: 1 }]);
  assert.match(reads.reason, /committed no ticket/);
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

test('the reader fails when the batches folder is there and cannot be listed: that is not an empty archive', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-measures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'batches'), 'not a folder');
  assert.throws(() => readArchive(root), { code: 'ENOTDIR' });
});

// Four business runs in the order they opened: one not metered before any metered run, then three metered runs of 400, 600 and 1000
// call tokens. The second holds the latest good dispatch reading; the third's reading has a problem.
const day = n => new Date(Date.UTC(2030, 0, 1) + n * 3600e3).toISOString();
const dispatches = (coach, auditor) => ({ dispatches: { coach, auditor } });
const UPKEEP = [
  archived({ runId: 'rw-u0', openedAt: day(0), settlement: 'not-metered', args: { nextLifecycleNumber: 5 }, readings: dispatches([{ entry: 4, tokens: 9000 }], []) }),
  archived({ runId: 'rw-u1', openedAt: day(1), args: { nextLifecycleNumber: 10 }, calls: ticketCalls('T-1', 300, 100) }),
  archived({ runId: 'rw-u2', openedAt: day(2), args: { nextLifecycleNumber: 12 }, calls: ticketCalls('T-1', 400, 200),
    readings: dispatches([{ entry: 4, tokens: 9000 }, { entry: 8, tokens: 700 }, { entry: 10, tokens: 300 }], [{ entry: 11, tokens: 200 }]) }),
  archived({ runId: 'rw-u3', openedAt: day(3), args: { nextLifecycleNumber: 14 }, calls: ticketCalls('T-1', 700, 300), readings: { dispatches: { problem: 'agents/lifecycle.md cannot be read (EACCES)' } } }),
];

test('the upkeep share is the Coach and Auditor tokens of the period over those and the delivery tokens of its metered runs', () => {
  assert.deepEqual(measuresOf(UPKEEP).measures.upkeepShare, { value: 0.33, unit: 'share of tokens spent on Coach and Auditor dispatches', numerator: 500, denominator: 1500,
    coverage: { known: 2, total: 4 }, period: { from: 'rw-u1', to: 'rw-u2', firstEntry: 10 } });
  assert.deepEqual(measuresOf([...UPKEEP].reverse()).measures.upkeepShare.period, { from: 'rw-u1', to: 'rw-u2', firstEntry: 10 }, 'the order the runs opened in, not the archive\'s');
});

test('the upkeep share is unknown without a good dispatch reading, a metered run, or the first lifecycle entry of the period', () => {
  const reason = runs => { const share = measuresOf(runs).measures.upkeepShare; assert.equal(share.value, null); return share.reason; };
  assert.match(reason([RUN_A, RUN_B]), /no business run holds a good dispatch reading/);
  assert.match(reason([UPKEEP[3]]), /no business run holds a good dispatch reading/, 'a reading with a problem is not one');
  assert.match(reason([UPKEEP[0], UPKEEP[3]]), /no metered business run up to rw-u0/, 'a metered run after the latest reading is not in the period');
  assert.match(reason([archived({ runId: 'rw-v1', openedAt: day(1), calls: ticketCalls('T-1', 300, 100) }), UPKEEP[2]]), /rw-v1, the first metered business run, records no first lifecycle entry/);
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
  assert.match(table.stdout, /Upkeep share of tokens\s+unknown: no business run holds a good dispatch reading/);
  assert.equal(run('--instance', join(root, 'absent')).status, 2);
  const unlistable = mkdtempSync(join(tmpdir(), 'kit-measures-'));
  t.after(() => rmSync(unlistable, { recursive: true, force: true }));
  writeFileSync(join(unlistable, 'batches'), 'not a folder');
  const refused = run('--instance', unlistable);
  assert.deepEqual([refused.status, refused.stdout], [2, '']);
  assert.match(refused.stderr, /^kit-measures: the archive cannot be read: ENOTDIR/);
  assert.equal(run('--instance').status, 1);
  assert.equal(run('--instance', root, '--csv').status, 1);
});

// Two kit commits and a run whose batch records none, archived out of the order they opened.
const KIT_A = 'a'.repeat(40), KIT_B = 'b'.repeat(40);
const KITS = [
  archived({ runId: 'rw-k2', openedAt: day(2), kit: { commit: KIT_B }, calls: ticketCalls('T-1', 300, 100) }),
  archived({ runId: 'rw-k0', openedAt: day(0), kit: { commit: KIT_A }, calls: ticketCalls('T-1', 100, 50) }),
  archived({ runId: 'rw-k1', openedAt: day(1), calls: ticketCalls('T-1', 200, 50) }),
  archived({ runId: 'rw-k3', openedAt: day(3), kit: { commit: KIT_A }, calls: ticketCalls('T-1', 100, 100) }),
];

test('the measures are given apart by kit commit, in the order each commit first opened, each over its own runs alone', () => {
  const { byKit, runs } = measuresOf(KITS);
  assert.deepEqual(byKit.map(({ commit, runs: n, firstRun, lastRun }) => ({ commit, runs: n, firstRun, lastRun })),
    [{ commit: KIT_A, runs: 2, firstRun: 'rw-k0', lastRun: 'rw-k3' }, { commit: null, runs: 1, firstRun: 'rw-k1', lastRun: 'rw-k1' }, { commit: KIT_B, runs: 1, firstRun: 'rw-k2', lastRun: 'rw-k2' }]);
  const apart = ({ upkeepShare, ...rest }) => rest;
  assert.deepEqual(apart(byKit[0].measures), apart(measuresOf([KITS[1], KITS[3]]).measures));
  assert.deepEqual(byKit[1].measures, measuresOf([KITS[2]]).measures);
  assert.deepEqual(byKit[2].measures, measuresOf([KITS[0]]).measures);
  assert.equal(byKit[0].measures.deliveryTokensPerCommittedTicket.value, 175);
  assert.equal(byKit.reduce((total, entry) => total + entry.runs, 0), runs.business);
  assert.deepEqual(measuresOf([]).byKit, []);
});

test('the upkeep share of a kit commit is unknown when runs of another kit lie inside its period', () => {
  const first = archived({ runId: 'rw-i0', openedAt: day(0), kit: { commit: KIT_A }, args: { nextLifecycleNumber: 10 }, calls: ticketCalls('T-1', 300, 100) });
  const other = archived({ runId: 'rw-i1', openedAt: day(1), kit: { commit: KIT_B }, args: { nextLifecycleNumber: 12 }, calls: ticketCalls('T-1', 400, 200), readings: dispatches([{ entry: 10, tokens: 300 }], [{ entry: 11, tokens: 200 }]) });
  const again = archived({ runId: 'rw-i2', openedAt: day(2), kit: { commit: KIT_A }, args: { nextLifecycleNumber: 14 }, calls: ticketCalls('T-1', 100, 100),
    readings: dispatches([{ entry: 10, tokens: 300 }, { entry: 13, tokens: 5000 }], [{ entry: 11, tokens: 200 }]) });
  const mixed = measuresOf([first, other, again]), [a, b] = mixed.byKit;
  assert.equal(a.measures.upkeepShare.value, null, 'the Coach dispatch of entry 13 ran under the other kit');
  assert.match(a.measures.upkeepShare.reason, /another kit commit/);
  assert.deepEqual(a.measures.upkeepShare.coverage, { known: 0, total: 2 });
  assert.deepEqual(b.measures.upkeepShare, measuresOf([other]).measures.upkeepShare);
  assert.equal(typeof mixed.measures.upkeepShare.value, 'number', 'the whole-archive share is computed as before');
  const apartRuns = measuresOf([first, again, archived({ runId: 'rw-i3', openedAt: day(3), kit: { commit: KIT_B }, args: { nextLifecycleNumber: 16 }, calls: ticketCalls('T-1', 400, 200) })]);
  assert.deepEqual(apartRuns.byKit[0].measures.upkeepShare, measuresOf([first, again]).measures.upkeepShare, 'runs of one kit in a row keep their share');
  assert.equal(typeof apartRuns.byKit[0].measures.upkeepShare.value, 'number');
});

test('a kit commit that is not a string of hex characters is unrecorded', () => {
  const odd = [null, 42, { sha: KIT_A }, 'unknown', 'g'.repeat(40)].map((commit, n) => archived({ runId: `rw-o${n}`, openedAt: day(n), kit: { commit } }));
  const { byKit } = measuresOf([...odd, archived({ runId: 'rw-o9', openedAt: day(9), kit: 'abc' })]);
  assert.deepEqual(byKit.map(entry => [entry.commit, entry.runs]), [[null, 6]]);
});

test('the command prints one line per kit commit after the measures and before the scans, and --json carries them in full', t => {
  const root = instanceWith([...KITS, archived({ runId: 'rw-k4', openedAt: day(4), kit: { commit: 42 } })]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const table = run('--instance', root);
  assert.equal(table.status, 0, table.stderr);
  const lines = table.stdout.trimEnd().split('\n'), at = lines.indexOf('By kit commit');
  assert.ok(at > 0, 'the section is printed');
  assert.match(lines[at + 4], /^Deepening scans recorded/);
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    '  aaaaaaaaaaaa  runs 2 (rw-k0 to rw-k3)  delivery tokens per ticket 175  upkeep share unknown  reviewed tickets 0  first pass 1',
    '  unrecorded    runs 2 (rw-k1 to rw-k4)  delivery tokens per ticket 125  upkeep share unknown  reviewed tickets 0  first pass 1',
    '  bbbbbbbbbbbb  runs 1 (rw-k2 to rw-k2)  delivery tokens per ticket 400  upkeep share unknown  reviewed tickets 0  first pass 1']);
  const record = JSON.parse(run('--instance', root, '--json').stdout);
  assert.deepEqual(record.byKit.map(entry => entry.commit), [KIT_A, null, KIT_B]);
  assert.equal(record.byKit[0].measures.firstPassRate.value, 1);
});
