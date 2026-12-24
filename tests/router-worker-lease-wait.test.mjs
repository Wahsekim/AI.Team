// Two commands of one team at once: the second waits a bounded time for the product lease the first one holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLease } from '../src/router-worker/lease.mjs';
import { reviewBrief } from '../src/router-worker/review-brief.mjs';
import { BATCH_FILE, RESOLUTION_FILE, REVIEW_FILE, VERDICTS_FILE } from '../src/router-worker/batch-files.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, live, runBatch, edits, transcriptOf, reportOf, failing, codePassed } from './fixtures/router-worker/review.mjs';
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

const ran = (exit = 0) => ({ commands }) => commands.map(command => ({ command, exit, timedOut: false, outputDigest: 'sha256:run', tail: '' }));
const textAt = path => existsSync(path) ? readFileSync(path, 'utf8') : null;
const put = (path, text) => { if (text === null) rmSync(path, { force: true }); else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); } };
// What `act` writes to `files` of the team, taken back here and returned as the code by which a lease holder writes it.
function meanwhile(f, files, act) {
  const paths = files.map(file => join(f.root, file)), before = paths.map(textAt), result = act(), after = paths.map(textAt);
  paths.forEach((path, i) => put(path, before[i]));
  return { result, code: `const fs = await import('node:fs'), { dirname } = await import('node:path'); for (const [path, text] of ${JSON.stringify(paths.map((path, i) => [path, after[i]]))}) { fs.mkdirSync(dirname(path), { recursive: true }); fs.writeFileSync(path, text); }` };
}
const reviewer = (name, runId, attempt = 1) => [REVIEW_FILE(name), `reviews/briefs/${runId}/${name}-${attempt}.md`];

test('commit makes no Git commit when what it checked before the wait changed during it', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/list/b.js'];
  await runBatch(f, [ticket('T-1', [paths[0]]), ticket('T-2', [paths[1]])], edits(paths));
  const brief = f.brief('security'), report = failing(reportOf(brief), 'T-1', 'kit.sec.secret-in-code');
  assert.equal(f.judge('security', transcriptOf(f, brief, { report })).outcome, 'accepted'); codePassed(f);
  const resolved = f.resolve(), start = git(f.product, 'rev-parse', 'HEAD').trim(), file = name => join(f.root, name);
  assert.deepEqual([resolved.removed?.map(entry => entry.ticket), resolved.commits?.map(commit => commit.ticket)], [['T-1'], ['T-2']], JSON.stringify(refusal(resolved)));
  const verdicts = JSON.parse(readFileSync(file(VERDICTS_FILE), 'utf8')), writes = (path, text) => `(await import('node:fs')).writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text)});`;
  const changes = {
    'the resolution is gone': [file(RESOLUTION_FILE), `(await import('node:fs')).rmSync(${JSON.stringify(file(RESOLUTION_FILE))});`, /resolve it first/],
    'a verdict is gone': [file(VERDICTS_FILE), writes(file(VERDICTS_FILE), JSON.stringify({ ...verdicts, entries: verdicts.entries.slice(0, -1) })), /provisional: resolve it first/],
    'the held patch is another': [file(resolved.removed[0].patch), writes(file(resolved.removed[0].patch), 'another patch\n'), /The patch of T-1 is missing or was changed/],
    'the open batch is another': [file(BATCH_FILE), writes(file(BATCH_FILE), JSON.stringify({ ...JSON.parse(readFileSync(file(BATCH_FILE), 'utf8')), runId: 'rw-other' })), /was changed after the batch opened/],
  };
  for (const [name, [path, code, why]] of Object.entries(changes)) {
    const kept = readFileSync(path, 'utf8'), ended = await leaseHolder(t, f, code), committed = f.commit();
    assert.match(refusal(committed)?.reason ?? `committed ${JSON.stringify(committed.commits)}`, why, name); await ended();
    assert.equal(git(f.product, 'rev-parse', 'HEAD').trim(), start, name);
    writeFileSync(path, kept);
  }
  const ended = await leaseHolder(t, f, `(await import('node:child_process')).execFileSync('git', ['-C', ${JSON.stringify(f.product)}, 'commit', '-q', '--allow-empty', '-m', 'by hand']);`);
  assert.match(refusal(f.commit())?.reason ?? '', /someone committed, or moved the branch/); await ended();
  assert.equal(git(f.product, 'rev-list', '--count', `${start}..HEAD`).trim(), '1', 'only the commit made by hand');
  git(f.product, 'reset', '-q', '--soft', start);
  assert.deepEqual(f.commit().commits?.map(commit => commit.ticket), ['T-2'], 'with everything as it was, commit goes on');
});

test('resolve writes no resolution when a verdict came while it waited, and a second resolve finishes', async t => {
  const f = await flagged(t), brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief)).outcome, 'accepted'); codePassed(f);
  const late = meanwhile(f, [VERDICTS_FILE, ...reviewer('architect', brief.record.runId)], () => f.judge('architect', transcriptOf(f, f.brief('architect', ['US-01']))));
  assert.equal(late.result.outcome, 'accepted', JSON.stringify(refusal(late.result)));
  const ended = await leaseHolder(t, f, late.code), refused = f.resolve(); await ended();
  assert.match(refusal(refused)?.reason ?? 'not refused', /changed while this resolve waited.*run resolve again/i);
  assert.equal(existsSync(join(f.root, RESOLUTION_FILE)), false); assert.equal(f.state(), 'review');
  const states = () => Object.values(JSON.parse(f.read(VERDICTS_FILE)).reviews).map(review => review.state);
  assert.deepEqual(states(), ['provisional', 'provisional', 'provisional'], 'the PM can still object to each');
  assert.equal(refusal(f.resolve()), undefined); assert.deepEqual(states(), ['final', 'final', 'final']);
  assert.deepEqual(f.commit().commits?.map(commit => commit.ticket), ['US-01']);
});

test('resolve writes no resolution when a brief whose verification failed came while it waited, and finishes once that review is over', async t => {
  const f = await flagged(t), brief = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, brief)).outcome, 'accepted'); codePassed(f);
  const late = meanwhile(f, reviewer('architect', brief.record.runId), () => reviewBrief({ ...f.common, reviewer: 'architect', tickets: ['US-01'], run: ran(1) }));
  assert.ok(late.result.notice, JSON.stringify(refusal(late.result)));
  const ended = await leaseHolder(t, f, late.code), refused = f.resolve(); await ended();
  assert.match(refusal(refused)?.reason ?? 'not refused', /architect has no verdict/);
  assert.equal(existsSync(join(f.root, RESOLUTION_FILE)), false); assert.equal(JSON.parse(f.read(VERDICTS_FILE)).reviews.security.state, 'provisional');
  assert.match(refusal(f.resolve())?.reason ?? 'not refused', /architect has no verdict/);
  assert.equal(f.judge('architect', transcriptOf(f, f.brief('architect'))).outcome, 'accepted');
  assert.equal(refusal(f.resolve()), undefined);
  assert.deepEqual(f.commit().commits?.map(commit => commit.ticket), ['US-01']);
});

test('review --no-answer records nothing against a brief that replaced its own while it waited', async t => {
  const f = await flagged(t), brief = f.brief('security'), runId = brief.record.runId;
  const late = meanwhile(f, [VERDICTS_FILE, ...reviewer('security', runId, 2)], () => { assert.equal(f.noAnswer('security', 'the dispatch left no transcript').outcome, 'refused'); return f.brief('security'); });
  assert.equal(late.result.record?.attempt, 2, JSON.stringify(refusal(late.result)));
  const ended = await leaseHolder(t, f, late.code), refused = f.noAnswer('security', 'the dispatch left no transcript'); await ended();
  assert.match(refusal(refused)?.reason ?? 'not refused', /changed while this command waited/);
  assert.equal(JSON.parse(f.read(VERDICTS_FILE)).entries.length, 1, 'only the first attempt is counted');
  assert.equal(f.judge('security', transcriptOf(f, late.result)).outcome, 'accepted', 'the new brief is judged');
});

const briefsIn = (f, name) => JSON.parse(f.read(REVIEW_FILE(name))).entries;
test('a brief made while another brief for the same reviewer runs its commands is not written over', async t => {
  const f = await flagged(t);
  let first = null;
  const second = reviewBrief({ ...f.common, reviewer: 'security', run: input => { first = reviewBrief({ ...f.common, reviewer: 'security', tickets: ['US-01'], run: ran() }); return ran()(input); } });
  assert.equal(refusal(first), undefined);
  assert.match(refusal(second)?.reason ?? 'not refused', /changed while this brief was made.*No brief was made/);
  assert.deepEqual(briefsIn(f, 'security').map(entry => entry.digest), [first.record.digest]);
  assert.equal(readFileSync(first.file, 'utf8'), first.brief);
  assert.equal(f.judge('security', transcriptOf(f, first)).outcome, 'accepted', 'the brief that was made is judged');
});

test('a second brief is not made when the first one is judged while it runs its commands', async t => {
  const f = await flagged(t), first = reviewBrief({ ...f.common, reviewer: 'security', run: ran(1) });
  let judged = null;
  const again = () => reviewBrief({ ...f.common, reviewer: 'security', run: input => { judged ??= f.judge('security', transcriptOf(f, first, { report: null })); return ran()(input); } });
  assert.match(refusal(again())?.reason ?? 'not refused', /changed while this brief was made.*No brief was made/);
  assert.equal(judged.outcome, 'refused'); assert.equal(briefsIn(f, 'security').length, 1);
  const retried = again();
  assert.equal(retried.record?.attempt, 2, JSON.stringify(refusal(retried))); assert.match(retried.record.retryReason, /REVIEW_NO_REPORT/);
});

test('two briefs for two reviewers at once are both made, each with its own number', async t => {
  const f = await flagged(t);
  let other = null;
  const made = reviewBrief({ ...f.common, reviewer: 'security', run: input => { other = reviewBrief({ ...f.common, reviewer: 'architect', tickets: ['US-01'], run: ran() }); return ran()(input); } });
  assert.deepEqual([refusal(made), refusal(other)], [undefined, undefined]);
  assert.deepEqual([other.record.seq, made.record.seq], [1, 2]);
});
