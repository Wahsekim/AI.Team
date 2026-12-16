// The status of one batch in four parts (tickets, tree, metering, delivery), read from its sealed records, and rw-batch.mjs status.
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { batchStatus, statusLines } from '../src/router-worker/batch-status.mjs';
import { archived, instanceWith, read, seal } from './fixtures/router-worker/archive.mjs';
import { digest } from '../src/loop/contracts.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/rw-batch.mjs', import.meta.url));
const status = (...args) => spawnSync(process.execPath, [SCRIPT, 'status', ...args], { encoding: 'utf8' });
const CLEAN = archived({ runId: 'rw-clean', openedAt: '2026-07-01T09:00:00Z', tickets: ['T-1', 'T-2'] });
const UNVERIFIED = archived({ runId: 'rw-unverified', openedAt: '2026-07-02T09:00:00Z', tickets: ['T-1', 'T-2', 'T-3', 'T-4'], committedTree: 'not-verified' });
const withRecord = (run, key, record) => ({ ...run, records: { ...run.records, [key]: record } });

test('a clean run: every ticket committed, the tree verified, settled and metered, all tickets committed', () => {
  assert.deepEqual(batchStatus(CLEAN), {
    runId: 'rw-clean', open: false,
    tickets: { state: 'known', outcomes: [{ ticket: 'T-1', outcome: 'committed' }, { ticket: 'T-2', outcome: 'committed' }] },
    tree: { state: 'verified' },
    metering: { state: 'metered' },
    delivery: { state: 'committed', committed: 2, of: 2, step: null },
  });
});

test('a tree the kit did not verify says so, with the PM\'s exception when one was given', () => {
  assert.deepEqual(batchStatus(UNVERIFIED).tree, { state: 'not-verified', reason: 'no command was run' });
  const excused = archived({ runId: 'rw-excused', committedTree: 'not-verified', exception: 'checks run by CI' });
  assert.deepEqual(batchStatus(excused).tree, { state: 'not-verified', reason: 'no command was run', exception: 'checks run by CI' });
  assert.deepEqual(batchStatus(archived({ runId: 'rw-none', committed: [] })).tree, { state: 'nothing-committed' });
});

test('a run settled as not metered gives its reason; a run with no settlement is not settled yet', () => {
  assert.deepEqual(batchStatus(archived({ runId: 'rw-nm', settlement: 'not-metered' })).metering, { state: 'not-metered', reason: 'transcripts gone' });
  assert.deepEqual(batchStatus(archived({ runId: 'rw-ns', settlement: null })).metering, { state: 'not-settled' });
});

test('an aborted run names the commits it made, and no record says whether that tree was verified', () => {
  const aborted = batchStatus(archived({ runId: 'rw-ab', tickets: ['T-1', 'T-2', 'T-3'], aborted: true, made: ['T-1'], held: [{ ticket: 'T-3', reason: 'not-reviewed', state: 'patch' }] }));
  assert.deepEqual(aborted.delivery, { state: 'aborted', commitsMade: ['T-1 ffffffff'], step: null });
  assert.equal(aborted.tree.state, 'unknown');
  assert.match(aborted.tree.reason, /aborted/);
  assert.deepEqual(aborted.tickets.outcomes, [{ ticket: 'T-1', outcome: 'committed' }, { ticket: 'T-2', outcome: 'passed' }, { ticket: 'T-3', outcome: 'held', reason: 'not-reviewed' }]);
  assert.deepEqual(batchStatus(archived({ runId: 'rw-ab0', aborted: true })).tree, { state: 'nothing-committed' });
});

test('a held or failed ticket keeps the outcome its records give', () => {
  const run = archived({ runId: 'rw-held', tickets: ['T-1', 'T-2', 'T-3'], committed: ['T-1'], held: [{ ticket: 'T-2', reason: 'rejected', patch: 'reviews/held/rw-held/T-2.patch' }],
    afterTickets: [{ id: 'T-1', status: 'passed' }, { id: 'T-2', status: 'passed' }, { id: 'T-3', status: 'not-passed', workerStatus: 'failed', verificationStatus: 'none' }] });
  const got = batchStatus(run);
  assert.deepEqual(got.tickets.outcomes, [{ ticket: 'T-1', outcome: 'committed' }, { ticket: 'T-2', outcome: 'held', reason: 'rejected' },
    { ticket: 'T-3', outcome: 'not-passed', reason: 'worker failed, verification none' }]);
  assert.deepEqual(got.delivery, { state: 'committed', committed: 1, of: 3, step: null });
});

test('a missing or damaged record makes its part unknown, with the reason, and the other parts still read', () => {
  const noSettlement = batchStatus(withRecord(CLEAN, 'settlement', { state: 'unreadable' }));
  assert.deepEqual(noSettlement.metering, { state: 'unknown', reason: 'settlement.json cannot be read' });
  assert.deepEqual([noSettlement.tree, noSettlement.delivery], [{ state: 'verified' }, { state: 'committed', committed: 2, of: 2, step: null }]);
  const tampered = withRecord(CLEAN, 'commit', read({ ...CLEAN.records.commit.value, commits: [] }));
  const got = batchStatus(tampered);
  assert.deepEqual(got.tree, { state: 'unknown', reason: 'commit.json is damaged: not intact or not bound to this batch' });
  assert.deepEqual(got.delivery, got.tree);
  assert.deepEqual(got.tickets.outcomes, [{ ticket: 'T-1', outcome: 'passed' }, { ticket: 'T-2', outcome: 'passed' }], 'without a trusted commit no ticket counts as committed');
  assert.equal(got.metering.state, 'metered');
  const gone = batchStatus(withRecord(CLEAN, 'commit', { state: 'missing' }));
  assert.deepEqual(gone.delivery, { state: 'unknown', reason: 'commit.json and abandoned.json are both missing' });
  assert.deepEqual(batchStatus(withRecord(CLEAN, 'after', { state: 'missing' })).tickets, { state: 'unknown', reason: 'after.json is missing' });
});

test('status prints the four parts of the latest run, or of the run named, and --json gives the data', t => {
  const root = instanceWith([UNVERIFIED, CLEAN]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const latest = status('--instance', root);
  assert.equal(latest.status, 0, latest.stderr);
  assert.equal(latest.stdout, `${statusLines(batchStatus(UNVERIFIED)).join('\n')}\n`, 'the latest by its opening, not by its name');
  assert.deepEqual(latest.stdout.trim().split('\n'), ['run rw-unverified', 'tickets: committed T-1, T-2, T-3, T-4', 'tree: not verified (no command was run), no exception',
    'metering: settled and metered', 'delivery: committed 4 of 4 tickets; no delivery step recorded']);
  const named = status('--instance', root, '--run', 'rw-clean', '--json');
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(JSON.parse(named.stdout), batchStatus(CLEAN));
});

test('status reads the batch still open in the instance root as the latest run', t => {
  const open = archived({ runId: 'rw-open', openedAt: '2026-07-03T09:00:00Z', settlement: null, tickets: ['T-5'] });
  const root = instanceWith([CLEAN]); t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'rw-batch.json'), JSON.stringify(open.records.batch.value));
  const unclosed = JSON.parse(status('--instance', root, '--json').stdout);
  assert.deepEqual(unclosed, { runId: 'rw-open', open: true, tickets: { state: 'unknown', reason: 'rw-batch-after.json is missing' },
    tree: { state: 'open' }, metering: { state: 'not-settled' }, delivery: { state: 'open' } });
  writeFileSync(join(root, 'rw-batch-after.json'), JSON.stringify(open.records.after.value));
  const closed = status('--instance', root, '--run', 'rw-open');
  assert.equal(closed.status, 0, closed.stderr);
  assert.deepEqual(closed.stdout.trim().split('\n'), ['run rw-open (open)', 'tickets: passed T-5', 'tree: not committed yet', 'metering: not settled yet', 'delivery: still open']);
});

test('status refuses a run id that does not exist, and wrong arguments, as usage errors', t => {
  const root = instanceWith([CLEAN]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const unknown = status('--instance', root, '--run', 'rw-nope');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /rw-nope/);
  for (const args of [[], ['--instance'], ['--instance', root, '--run'], ['--instance', root, '--extra']]) assert.equal(status(...args).status, 1, args.join(' '));
});

test('the delivery part ends with the last step of the delivery record, and says when that record was changed', t => {
  const root = instanceWith([UNVERIFIED]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'batches/rw-unverified/delivery.jsonl'), last = () => status('--instance', root).stdout.trim().split('\n').at(-1);
  const step = (state, recordedAt) => { const body = { schemaVersion: 1, stage: 'batch-delivery', runId: 'rw-unverified', state, ref: 'origin/work', commits: 4, evidence: {}, recordedAt }; return `${JSON.stringify({ ...body, digest: digest(body) })}\n`; };
  appendFileSync(log, step('pushed', '2026-07-02T10:00:00Z')); appendFileSync(log, step('pipeline-passed', '2026-07-02T11:00:00Z'));
  assert.equal(last(), 'delivery: committed 4 of 4 tickets; pipeline-passed on origin/work at 2026-07-02T11:00:00Z');
  assert.deepEqual(JSON.parse(status('--instance', root, '--json').stdout).delivery, { state: 'committed', committed: 4, of: 4, step: { state: 'pipeline-passed', ref: 'origin/work', recordedAt: '2026-07-02T11:00:00Z' } });
  appendFileSync(log, `${JSON.stringify({ stage: 'batch-delivery', runId: 'rw-unverified', state: 'merged', digest: 'x' })}\n`);
  assert.equal(last(), 'delivery: committed 4 of 4 tickets; unknown (delivery.jsonl was changed: a line is not intact or not of this batch)');
});

test('a sealed record that does not have the shape the kit writes gives its parts as unknown, and no text of it reaches the terminal raw', () => {
  const reshaped = (key, change) => { const { digest: _, ...body } = CLEAN.records[key].value; return withRecord(CLEAN, key, read(seal({ ...body, ...change }))); };
  const shape = /does not have the shape the kit writes/;
  for (const run of [reshaped('after', { tickets: {} }), reshaped('commit', { held: {} })]) assert.match(batchStatus(run).tickets.reason, shape);
  const noCommits = batchStatus(reshaped('commit', { commits: null }));
  assert.match(noCommits.tree.reason, shape); assert.match(noCommits.delivery.reason, shape); assert.equal(noCommits.metering.state, 'metered');
  const aborted = archived({ runId: 'rw-ab', tickets: ['T-1'], aborted: true, made: ['T-1'] }), { digest: _, ...body } = aborted.records.abandoned.value;
  assert.match(batchStatus(withRecord(aborted, 'abandoned', read(seal({ ...body, commitsMade: null })))).delivery.reason, shape);
  for (const [key, change] of [['after', { tickets: [null] }], ['after', { tickets: [7] }], ['commit', { held: [null] }], ['commit', { commits: [null] }], ['commit', { commits: [7] }]]) {
    const got = batchStatus(reshaped(key, change));
    assert.match(got.tickets.reason, shape, JSON.stringify(change)); assert.match(got.delivery.reason, shape, JSON.stringify(change));
    assert.equal(got.metering.state, key === 'commit' ? 'metered' : 'unknown', 'a settlement bound to the after record it was sealed with is not kept once that record is another');
  }
  const odd = batchStatus(reshaped('batch', { tickets: { length: '\u001b[31mred' } }));
  assert.ok(!statusLines(odd).join('\n').includes('\u001b'), statusLines(odd).join(' | '));
});

test('a batch already archived is not read as open from the records its close left in the root, and the latest run is the one opened last', t => {
  const late = archived({ runId: 'rw-a', openedAt: '2026-07-09T09:00:00Z', tickets: ['T-9'] });
  const root = instanceWith([CLEAN, late]); t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(status('--instance', root).stdout.split('\n')[0], 'run rw-a', 'opened last, though its name sorts first');
  writeFileSync(join(root, 'rw-batch.json'), JSON.stringify(late.records.batch.value));
  assert.equal(status('--instance', root).stdout.split('\n')[0], 'run rw-a', 'archived: the root copy does not make it open');
  const { digest: _, ...body } = late.records.batch.value, timeless = withRecord(late, 'batch', read(seal({ ...body, openedAt: 7 })));
  const mixed = instanceWith([CLEAN, timeless]); t.after(() => rmSync(mixed, { recursive: true, force: true }));
  const healthy = status('--instance', mixed, '--run', 'rw-clean');
  assert.equal(healthy.status, 0, healthy.stderr); assert.equal(healthy.stdout.split('\n')[0], 'run rw-clean', 'another batch with an opening time that is no text does not stop the command');
  assert.equal(status('--instance', mixed).status, 0);
  for (const args of [['--instance', '--run'], ['--instance', root, '--run', '--run'], ['--instance', root, '--run', '--json']]) {
    const run = status(...args); assert.equal(run.status, 1, args.join(' ')); assert.match(run.stderr, /^usage:/, args.join(' '));
  }
});

test('a delivery record that cannot be read, or holds a line no digest can be taken of, is unknown and never "none recorded"', t => {
  const root = instanceWith([CLEAN]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'batches/rw-clean/delivery.jsonl'), last = () => { const run = status('--instance', root); assert.equal(run.status, 0, run.stderr); return run.stdout.trim().split('\n').at(-1); };
  mkdirSync(log);
  assert.match(last(), /^delivery: committed 2 of 2 tickets; unknown \(delivery\.jsonl cannot be read/);
  rmSync(log, { recursive: true }); writeFileSync(log, '{"n":1e999}\n');
  assert.match(last(), /^delivery: committed 2 of 2 tickets; unknown \(delivery\.jsonl/);
});

test('a sealed record no kit could have written stops only its own batch: status says so in one line, and another batch still reads', t => {
  const { digest: _, ...body } = CLEAN.records.batch.value, alien = { ...archived({ runId: 'rw-alien', openedAt: '2026-07-08T09:00:00Z' }) };
  const { digest: __, ...after } = alien.records.after.value;
  const broken = withRecord(alien, 'after', read(seal({ ...after, tickets: [{ id: 'T-1', status: 'not-passed', workerStatus: { toString: 0 } }] })));
  const root = instanceWith([CLEAN, withRecord(broken, 'batch', read(seal({ ...body, runId: 'rw-alien', tickets: [{ id: { toString: 0 } }] })))]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const healthy = status('--instance', root, '--run', 'rw-clean');
  assert.equal(healthy.status, 0, healthy.stderr); assert.equal(healthy.stdout.split('\n')[0], 'run rw-clean');
  assert.equal(status('--instance', root).stdout.split('\n')[0], 'run rw-clean', 'a batch whose opening cannot be read is never the latest, so it does not stop the default');
  const run = status('--instance', root, '--run', 'rw-alien');
  assert.equal(run.status, 1); assert.equal(run.stdout, '');
  assert.match(run.stderr, /^A sealed record of batch rw-alien does not have the shape the kit writes, so its status cannot be read\n$/, run.stderr);
});

test('a delivery line whose state is none the kit records is unknown, never read as that state', t => {
  const root = instanceWith([CLEAN]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const body = { schemaVersion: 1, stage: 'batch-delivery', runId: 'rw-clean', state: ['merged'], commits: 2, evidence: {}, recordedAt: '2026-07-02T11:00:00Z' };
  writeFileSync(join(root, 'batches/rw-clean/delivery.jsonl'), `${JSON.stringify({ ...body, digest: digest(body) })}\n`);
  assert.match(status('--instance', root).stdout.trim().split('\n').at(-1), /^delivery: committed 2 of 2 tickets; unknown \(delivery\.jsonl/);
});

test('--json reaches a slow reader whole, and a root that cannot be read is said to be that', t => {
  const big = archived({ runId: 'rw-big', openedAt: '2026-07-05T09:00:00Z', tickets: Array.from({ length: 2000 }, (_, i) => `T-${String(i).padStart(38, '0')}`) });
  const root = instanceWith([big]); t.after(() => rmSync(root, { recursive: true, force: true }));
  const slow = spawnSync('sh', ['-c', '"$0" "$1" status --instance "$2" --json | (sleep 1; cat)', process.execPath, SCRIPT, root], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(slow.status, 0, slow.stderr);
  assert.deepEqual(JSON.parse(slow.stdout), batchStatus(big));
  const cut = spawnSync('sh', ['-c', '"$0" "$1" status --instance "$2" --json 2>"$2/err" | head -1; cat "$2/err"', process.execPath, SCRIPT, root], { encoding: 'utf8' });
  assert.equal(cut.stdout, '{\n', 'a reader that leaves early gets no stack trace');
  const far = status('--instance', join(root, 'x'.repeat(5000)));
  assert.equal(far.status, 1); assert.match(far.stderr, /^The batches of this instance cannot be read: ENAMETOOLONG\n$/, far.stderr);
});
