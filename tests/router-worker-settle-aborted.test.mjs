// A batch given up after `after` passed is settled with its meter: abort cancels the reviews not yet judged, and settle asks
// for no verdict of them. A verdict that was given is still asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { ARCHIVE } from '../src/rotate/caps.mjs';
import { DECISIONS_ARCHIVE, datedName } from '../src/rotate/names.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, live, runBatch, edits, transcriptOf, codePassed, withRow } from './fixtures/router-worker/review.mjs';

const ENGINE = [12000, 6000, 12000, 6000, 5000], PATHS = ['src/authz.js', 'src/list/view.js'];
const MISSING = 'The batch was reviewed, and its verdicts (rw-batch-reviews.json) are missing; it cannot be settled';

// Two passed tickets in review: Security is asked for the first, the code reviewer for both.
async function inReview(t) {
  const f = live(t), { open, after, guardianBrief } = await runBatch(f, PATHS.map((path, i) => ticket(`T-0${i + 1}`, [path])), edits(PATHS));
  assert.deepEqual([after.status, Object.keys(after.reviews).sort()], ['review', ['code', 'security']]);
  const run = (...argv) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv], { encoding: 'utf8' });
    return { status, record: JSON.parse(stdout || stderr) };
  };
  const engine = () => meterOf({ ...f, open, guardianBrief }, ENGINE), archive = name => join(f.root, 'batches', open.runId, name);
  const settle = (meter = engine()) => {
    const file = join(f.base, 'METER.json'); writeFileSync(file, JSON.stringify(meter));
    return run('settle', file, '--instance', f.root, '--run', open.runId);
  };
  return { f, open, run, settle, archive, engine };
}
const giveUp = ({ f, run }) => { for (const step of ['abort', 'left']) { const { status, record } = run(step, '--instance', f.root); assert.equal(status, 0, JSON.stringify(record)); } };
const refusedAsMissing = ({ status, record }) => { assert.equal(status, 2, JSON.stringify(record)); assert.deepEqual([record.errors[0].code, record.errors[0].reason], ['BATCH_REFUSED', MISSING]); };
const settledWhole = ({ record }) => { assert.equal(record.errors, undefined, JSON.stringify(record.errors)); assert.deepEqual([record.stage, record.run.ticketTokens, record.run.guardianTokens], ['batch-settled', 36040, 5010]); };

test('a batch aborted after it passed and before any reviewer was dispatched is settled with its meter', async t => {
  const b = await inReview(t), head = git(b.f.product, 'rev-parse', 'HEAD');
  giveUp(b);
  const abandoned = readFileSync(b.archive('abandoned.json'), 'utf8'), settled = b.settle();
  settledWhole(settled);
  assert.deepEqual([settled.status, settled.record.status, settled.record.reviews, settled.record.reviewCost, settled.record.findings], [0, 'clear', [], 0, []]);
  assert.equal(settled.record.upkeep.hardening.committedTicketsSinceReset, 0, 'no ticket of it counts as committed');
  assert.match(b.f.ledger(), new RegExp(`BATCH ${b.open.runId} SETTLED \\(clear\\): 36040 token\\(s\\) on 2 ticket\\(s\\).*; no review;`));
  assert.equal(readFileSync(b.archive('abandoned.json'), 'utf8'), abandoned);
  assert.deepEqual([existsSync(b.archive('reviews.json')), existsSync(b.archive('commit.json')), git(b.f.product, 'rev-parse', 'HEAD')], [false, false, head]);
});

test('a batch aborted after a reviewer was briefed and before its verdict is settled with its meter', async t => {
  const b = await inReview(t), brief = b.f.brief('security');
  assert.equal(brief.errors, undefined, JSON.stringify(brief.errors));
  giveUp(b);
  assert.ok(existsSync(b.archive('review-security.json')));
  const settled = b.settle();
  settledWhole(settled); assert.deepEqual(settled.record.reviews, []);
});

test('a batch aborted after one of its two reviewers gave a verdict is settled with that call, and refused once the verdict is gone', async t => {
  const b = await inReview(t), row = codePassed(b.f);
  giveUp(b);
  const kept = readFileSync(b.archive('reviews.json'));
  rmSync(b.archive('reviews.json')); refusedAsMissing(b.settle());
  writeFileSync(b.archive('reviews.json'), '{'); refusedAsMissing(b.settle());
  writeFileSync(b.archive('reviews.json'), kept);
  const settled = b.settle(withRow(b.engine(), row));
  settledWhole(settled);
  assert.deepEqual([settled.record.reviews.map(entry => [entry.reviewer, entry.spentTokens]), settled.record.reviewCost], [[['code', 40000]], 40000]);
});

test('a verdict that the ledger no longer names is still asked for when abort weighed it', async t => {
  const b = await inReview(t); codePassed(b.f);
  giveUp(b);
  rmSync(b.archive('reviews.json'));
  const ledger = join(b.f.root, 'pm-decisions.md');
  writeFileSync(ledger, b.f.ledger().split('\n').filter(line => !line.includes(`REVIEW ${b.open.runId} `)).join('\n'));
  refusedAsMissing(b.settle());
});

test('a verdict whose ledger line a rotation moved to an archive is still asked for', async t => {
  const b = await inReview(t); codePassed(b.f);
  giveUp(b);
  rmSync(b.archive('reviews.json'));
  const path = b.archive('abandoned.json'), { digest: _, held: __, ...earlier } = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...earlier, digest: digest(earlier) }));
  const ledger = join(b.f.root, 'pm-decisions.md'), judged = line => line.includes(` REVIEW ${b.open.runId} `), lines = b.f.ledger().split('\n');
  assert.ok(lines.some(judged));
  const moved = lines.filter(judged).map(line => `${line}\n`), archive = join(b.f.root, ARCHIVE, datedName(DECISIONS_ARCHIVE, moved, /^(\d{4}-\d{2}-\d{2}) /));
  mkdirSync(join(b.f.root, ARCHIVE), { recursive: true });
  writeFileSync(archive, moved.join(''));
  writeFileSync(ledger, lines.filter(line => !judged(line)).join('\n'));
  refusedAsMissing(b.settle());
});

test('an abort whose ledger cannot be read is refused as a batch without its verdicts', async t => {
  const b = await inReview(t); giveUp(b);
  const ledger = join(b.f.root, 'pm-decisions.md'), kept = readFileSync(ledger);
  rmSync(ledger); mkdirSync(ledger);
  refusedAsMissing(b.settle());
  rmSync(ledger, { recursive: true }); writeFileSync(ledger, kept);
  settledWhole(b.settle());
});

test('a batch that was not aborted and lacks its verdicts is refused as before', async t => {
  const b = await inReview(t), row = codePassed(b.f), made = b.f.brief('security');
  assert.equal(b.f.judge('security', transcriptOf(b.f, made)).outcome, 'accepted');
  assert.equal(b.f.resolve().errors, undefined);
  const committed = b.f.commit(); assert.equal(committed.errors, undefined, JSON.stringify(committed.errors));
  rmSync(b.archive('reviews.json'));
  refusedAsMissing(b.settle(withRow(b.engine(), row)));
});

test('a changed record of the abort is no abort', async t => {
  const b = await inReview(t); giveUp(b);
  const path = b.archive('abandoned.json'), note = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...note, held: [] }));
  refusedAsMissing(b.settle());
  const { digest: _, held: __, ...earlier } = note;
  writeFileSync(path, JSON.stringify({ ...earlier, digest: digest(earlier) }));
  settledWhole(b.settle());
});

test('a batch already marked not metered stays so: its meter is refused as already settled', async t => {
  const b = await inReview(t); giveUp(b);
  const marked = b.run('settle', '--not-metered', 'the verdicts are missing', '--instance', b.f.root, '--run', b.open.runId);
  assert.equal(marked.record.stage, 'batch-not-metered', JSON.stringify(marked.record));
  const mark = readFileSync(b.archive('settlement.json'), 'utf8'), { status, record } = b.settle();
  assert.deepEqual([status, record.errors[0].reason], [2, 'This batch was already settled']);
  assert.equal(readFileSync(b.archive('settlement.json'), 'utf8'), mark);
});
