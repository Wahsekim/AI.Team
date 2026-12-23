// The PM's attestation of a run, written by rw-batch.mjs attest from the batch's own records (reference/settle-and-commit.md,
// "The PM's attestation of the run"). Synthetic teams only: ids, names and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ticket, live, runBatch, batchOf, codeReviewed } from './fixtures/router-worker/review.mjs';

const attest = (f, ...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'attest', ...argv], { encoding: 'utf8' });
const judgment = ['--observer', 'Pia (PM, attended)', '--coverage', 'attended', '--q4', 'owner asked for a status at 14:30, answered'];
const closed = async t => { const f = live(t); const run = await runBatch(f, [ticket('T-01', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' }); return { f, ...run }; };

test('attest writes the run id and interval from the closed batch, and the reconciler accepts the file', async t => {
  const { f, open, after } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  const run = attest(f, file, '--instance', f.root, ...judgment, '--notes', 'one owner channel, watched throughout');
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(written, { runId: open.runId, observer: 'Pia (PM, attended)', intervalStartUtc: open.openedAt, intervalEndUtc: after.closedAt,
    coverage: 'attended', q3Events: [], q4Events: ['owner asked for a status at 14:30, answered'], notes: 'one owner channel, watched throughout' });
  const reconciled = spawnSync(process.execPath, [join(f.kit, 'scripts/reconcile-run.mjs'), join(f.root, 'rw-batch-return.json'), f.root, '--monitoring', file], { encoding: 'utf8' });
  assert.equal(reconciled.status, 0, reconciled.stderr + reconciled.stdout);
  assert.match(f.read('agents/lifecycle.md'), new RegExp(`^- Monitoring attestation ${open.runId}: observer=Pia \\(PM, attended\\); interval=${open.openedAt}/${after.closedAt}; coverage=attended; q3Events=0; q4Events=1`, 'm'));
});

test('attest --run takes an archived batch', async t => {
  const { f, open, after } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  const run = attest(f, file, '--instance', f.root, '--run', open.runId, '--observer', 'Pia (PM, headless)', '--coverage', 'partial', '--notes', 'no owner channel existed');
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([written.runId, written.intervalStartUtc, written.intervalEndUtc, written.coverage], [open.runId, open.openedAt, after.closedAt, 'partial']);
});

test('an unknown flag is refused with the flags attest takes, and nothing is written', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  const run = attest(f, file, '--instance', f.root, '--watcher', 'Pia', '--coverage', 'attended');
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--watcher/); assert.match(run.stderr, /--observer/); assert.match(run.stderr, /--coverage/);
  assert.equal(existsSync(file), false);
});

test('a coverage the reconciler does not know is refused with the ones it takes, and nothing is written', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  const run = attest(f, file, '--instance', f.root, '--observer', 'Pia', '--coverage', 'watched');
  assert.equal(run.status, 2);
  assert.match(run.stderr, /attended.*partial.*unknown/);
  assert.equal(existsSync(file), false);
});

const reconcile = (f, file) => spawnSync(process.execPath, [join(f.kit, 'scripts/reconcile-run.mjs'), join(f.root, 'rw-batch-return.json'), f.root, '--monitoring', file], { encoding: 'utf8' });

test('a ticket id with a # in the notes reaches the ledger as written, and a replay finds it there', async t => {
  const { f, open } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  const run = attest(f, file, '--instance', f.root, ...judgment, '--notes', 'the owner asked about TRK#12');
  assert.equal(run.status, 0, run.stderr);
  const reconciled = reconcile(f, file);
  assert.equal(reconciled.status, 0, reconciled.stderr + reconciled.stdout);
  assert.match(f.read('agents/lifecycle.md'), new RegExp(`^- Monitoring attestation ${open.runId}: .*; notes: the owner asked about TRK#12$`, 'm'));
  const replay = reconcile(f, file);
  assert.equal(replay.status, 0, replay.stderr); assert.match(replay.stdout, /ALREADY-RECONCILED/);
});

test('a # outside the notes is refused before anything is written, and the refusal names the notes', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  for (const judged of [[...judgment, '--q4', 'asked about TRK#12'], [...judgment, '--q3', 'TRK#12 stopped'], ['--observer', 'Pia #2', '--coverage', 'attended']]) {
    const run = attest(f, file, '--instance', f.root, ...judged);
    assert.equal(run.status, 2, run.stdout);
    assert.match(run.stderr, /'#' is not allowed in the observer or an event.*in the notes.*run attest again/);
    assert.equal(existsSync(file), false);
  }
});

test('a refused attest leaves an earlier valid attestation as it was, and the reconciler still accepts it', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  assert.equal(attest(f, file, '--instance', f.root, ...judgment).status, 0);
  const earlier = readFileSync(file, 'utf8');
  assert.equal(attest(f, file, '--instance', f.root, ...judgment, '--q4', 'asked about TRK#12').status, 2);
  assert.equal(readFileSync(file, 'utf8'), earlier);
  const reconciled = reconcile(f, file);
  assert.equal(reconciled.status, 0, reconciled.stderr + reconciled.stdout);
});

test('every refusal of attest leaves an earlier valid attestation byte for byte', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json'), record = join(f.root, 'rw-batch-after.json');
  assert.equal(attest(f, file, '--instance', f.root, ...judgment).status, 0);
  const earlier = readFileSync(file, 'utf8');
  const refusedWith = (status, ...argv) => { const run = attest(f, file, '--instance', f.root, ...argv); assert.equal(run.status, status, run.stdout + run.stderr); assert.equal(readFileSync(file, 'utf8'), earlier, argv.join(' ')); };
  refusedWith(1, ...judgment, '--watcher', 'Pia'); refusedWith(1, '--observer', 'Pia');
  for (const argv of [['--observer', ' ', '--coverage', 'attended'], ['--observer', 'Pia', '--coverage', 'watched'], [...judgment, '--q3', ''], [...judgment, '--notes', 'two\nlines'], [...judgment, '--notes', 'n'.repeat(501)],
    [...judgment, '--notes', 'Next NNN to assign 9'], [...judgment, '--run', '../x'], [...judgment, '--run', 'run-unknown-01']]) refusedWith(2, ...argv);
  writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), closedAt: '2026-01-01T00:00:00Z' }));
  refusedWith(2, ...judgment);
});

test('a refused attest over the attestation of another run says that file is unchanged', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  assert.equal(attest(f, file, '--instance', f.root, ...judgment).status, 0);
  const other = JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), runId: 'run-earlier-01' });
  writeFileSync(file, other);
  const before = reconcile(f, file);
  const run = attest(f, file, '--instance', f.root, ...judgment, '--q4', 'asked about TRK#12');
  assert.equal(run.status, 2); assert.match(run.stderr, /ATTESTATION\.json is unchanged/);
  assert.equal(readFileSync(file, 'utf8'), other);
  const after = reconcile(f, file);
  assert.deepEqual([after.status, after.stderr], [before.status, before.stderr]);
});

test('a batch that after has not closed has no interval to attest: refused, nothing written', async t => {
  const f = live(t), file = join(f.base, 'ATTESTATION.json');
  assert.equal((await f.before(batchOf(ticket('T-01', ['src/list/a.js'])))).errors, undefined);
  const run = attest(f, file, '--instance', f.root, ...judgment);
  assert.equal(run.status, 2);
  assert.match(run.stderr, /after/);
  assert.equal(existsSync(file), false);
});

test('a value the ledger would read as a second counter line is refused, and nothing is written', async t => {
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  for (const judged of [[...judgment, '--notes', 'moved Next NNN to assign 9'], ['--observer', 'Next NNN to assign 9', '--coverage', 'attended'], [...judgment, '--q3', 'Next NNN to assign 9 was read'], [...judgment, '--notes', 'Next NNN to assign drift']]) {
    const run = attest(f, file, '--instance', f.root, ...judged);
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /counter/);
    assert.equal(existsSync(file), false);
  }
});

test('attest --run refuses a record whose own run id is another', async t => {
  const { f, open } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  codeReviewed(f);
  assert.equal(f.commit().errors, undefined);
  cpSync(join(f.root, 'batches', open.runId), join(f.root, 'batches', 'run-copied-01'), { recursive: true });
  const run = attest(f, file, '--instance', f.root, '--run', 'run-copied-01', ...judgment);
  assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /run-copied-01/);
  assert.equal(existsSync(file), false);
});

test('a changed after or batch record, or a run id that is a path, is refused, and nothing is written', async t => {
  for (const [record, field] of [['rw-batch-after.json', 'closedAt'], ['rw-batch.json', 'openedAt']]) {
    const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json'), path = join(f.root, record);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), [field]: '2026-01-01T00:00:00Z' }));
    const run = attest(f, file, '--instance', f.root, ...judgment);
    assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /changed/);
    assert.equal(existsSync(file), false);
  }
  const { f } = await closed(t), file = join(f.base, 'ATTESTATION.json');
  const run = attest(f, file, '--instance', f.root, '--run', '../x', ...judgment);
  assert.equal(run.status, 2, run.stdout); assert.match(run.stderr, /not a run id/);
  assert.equal(existsSync(file), false);
});
