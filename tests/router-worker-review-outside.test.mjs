// ADR 0011, amendment of 2026-12-01: commits made on the product outside the kit's batches are briefed and judged like a
// periodic review, on the PM's demand, and count toward the periodic interval.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { outsideBrief, judgeOutside, recordOutsideNoAnswer, periodicBrief, periodicDue } from '../src/router-worker/review-periodic.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, reportOf, failing, changed } from './fixtures/router-worker/review.mjs';

function team(t, interval = 25) {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, `At counter = \`${interval}\``));
  return { ...f,
    outsideBrief: (reviewer, commits) => outsideBrief({ ...f.common, reviewer, ...(commits ? { commits } : {}) }),
    outside: (reviewer, transcript, extra = {}) => judgeOutside({ ...f.common, reviewer, transcript, projectsRoot: f.projectsRoot, ...extra }),
    silent: (reviewer, reason) => recordOutsideNoAnswer({ ...f.common, reviewer, reason, projectsRoot: f.projectsRoot }),
    outsideLines: () => f.lines('reviews/outside.jsonl') };
}
// A commit made by hand on the product's branch, as the PM makes one outside a batch.
function byHand(f, path, text = `// ${path} by hand\n`) {
  mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), text);
  git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`);
  return git(f.product, 'rev-parse', 'HEAD').trim();
}
async function committed(f, tickets) {
  const { open } = await runBatch(f, tickets, edits(tickets.flatMap(entry => entry.paths)));
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  return done;
}
const next = f => f.before(batchOf(ticket('US-99', ['src/next.js'])));

test('a commit made outside the kit after a batch is briefed with no flag, judged by both reviewers, and the review closes', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const sha = byHand(f, 'src/hand.js');
  const security = f.outsideBrief('security');
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.tickets.map(item => [item.id, item.shas, item.runs, item.flaggedFiles]), [[`commit-${sha.slice(0, 12)}`, [sha], [], ['src/hand.js']]]);
  assert.match(security.brief, /^# Outside review brief: security, review outside-\S+, attempt 1$/m);
  assert.match(security.brief, /## Commits made outside the kit/);
  assert.match(security.brief, /add src\/hand\.js by hand/, 'the commit subject is its title');
  assert.ok(security.brief.includes(join(f.product, 'src/hand.js')) && !security.brief.includes(join(f.product, 'src/one.js')), 'only the outside commit is in scope');
  assert.equal(f.state(), 'review');
  assert.match(refusal(await next(f)).reason, /An outside review \(outside-\S+\) is not over.*rw-batch\.mjs outside-brief/);
  assert.match(refusal(periodicBrief({ ...f.common, reviewer: 'security' })).reason, /An outside review .* is not over/);
  const judged = f.outside('security', transcriptOf(f, security));
  assert.deepEqual([judged.outcome, judged.passed, judged.next], ['accepted', [sha], 'Still to review: architect; brief with: rw-batch.mjs outside-brief --reviewer <reviewer> --instance <instance-root>']);
  assert.equal(f.outside('architect', transcriptOf(f, f.outsideBrief('architect'))).outcome, 'accepted');
  assert.equal(f.state(), 'closed', 'each reviewer has an outcome: the review state closes');
  assert.deepEqual(f.outsideLines().map(line => [line.stage, line.reviewer, line.outcome, line.counted]), [['outside-review', 'security', 'accepted', [sha]], ['outside-review', 'architect', 'accepted', [sha]]]);
  assert.match(f.ledger(), /OUTSIDE REVIEW outside-\S+ security ACCEPTED \(attempt 1\): 1 commit\(s\) made outside the kit reviewed, no finding; nothing is held/);
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left for security to review/, 'a judged commit is not briefed again');
  assert.equal((await next(f)).errors, undefined);
});

test('a commit made before the first batch is named with --commit; a kit commit, a stranger or a non-id is refused', async t => {
  const f = team(t);
  const early = byHand(f, 'src/skeleton.js');
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left.*--commit <sha>/, 'no batch record names a commit before the first batch');
  assert.match(refusal(f.outsideBrief('security', ['not-a-sha'])).reason, /not-a-sha is not a commit id/);
  assert.match(refusal(f.outsideBrief('security', ['abcdef1234'])).reason, /abcdef1234 names no commit of the product repository/);
  const security = f.outsideBrief('security', [early.slice(0, 10)]);
  assert.deepEqual(security.record.counted, [early]);
  assert.equal(f.outside('security', transcriptOf(f, security)).outcome, 'accepted');
  // The other reviewer is briefed by the command, and finds the commit an accepted outside review counted without naming it.
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'outside-brief', '--reviewer', 'architect', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^# Outside review brief: architect, review outside-\S+, attempt 1$/m);
  const record = JSON.parse(f.read('rw-outside-review-architect.json')).entries.at(-1), architect = { record, brief: f.read(`reviews/briefs/${record.id}/architect-1.md`) };
  assert.deepEqual(record.counted, [early]);
  assert.equal(f.outside('architect', transcriptOf(f, architect)).outcome, 'accepted');
  const kit = (await committed(f, [ticket('US-01', ['src/one.js'])])).commits[0].sha;
  assert.match(refusal(f.outsideBrief('security', [kit])).reason, /was committed by the kit in a batch/);
});

test('an empty commit made outside the kit is counted with nothing to read; a named merge commit is refused', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const base = git(f.product, 'rev-parse', 'HEAD').trim();
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'empty by hand');
  const empty = git(f.product, 'rev-parse', 'HEAD').trim(), nothing = f.outsideBrief('security');
  assert.deepEqual([nothing.outcome, nothing.counted], ['nothing-to-review', [empty]], JSON.stringify(nothing.errors));
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left for security/);
  git(f.product, 'checkout', '-q', '-b', 'side', base); const side = byHand(f, 'src/side.js');
  git(f.product, 'checkout', '-q', 'work'); git(f.product, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  const merge = git(f.product, 'rev-parse', 'HEAD').trim();
  assert.match(refusal(f.outsideBrief('architect', [merge])).reason, /is a merge commit, which changes no file of its own; name the commits it merges/);
  assert.deepEqual(f.outsideBrief('architect', [side]).record.tickets.map(item => item.shas), [[side]]);
});

test('commits made outside the kit count toward the periodic review; one a reviewer passed is out of its periodic scope', async t => {
  const f = team(t, 2);
  const kit = (await committed(f, [ticket('US-01', ['src/one.js'])])).commits[0].sha;
  const sha = byHand(f, 'src/hand.js');
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security', 'architect'], kit: f.kit }).due, [{ reviewer: 'security', pending: 2 }, { reviewer: 'architect', pending: 2 }]);
  assert.equal(refusal(await next(f)).code, 'PERIODIC_REVIEW_DUE');
  const outside = f.outsideBrief('security');
  assert.equal(f.outside('security', transcriptOf(f, outside)).outcome, 'accepted');
  assert.equal(f.outside('architect', transcriptOf(f, f.outsideBrief('architect'))).outcome, 'accepted');
  const security = periodicBrief({ ...f.common, reviewer: 'security' });
  assert.equal(security.errors, undefined, JSON.stringify(security.errors));
  assert.deepEqual(security.record.counted, [kit, sha], 'both commits are counted');
  assert.deepEqual(security.record.tickets.map(item => item.id), ['US-01'], 'the commit security passed in its outside review is out of its scope');
});

test('a failed rule in an outside review is a finding for the PM; no commit is touched; not obtained twice is recorded', async t => {
  const f = team(t);
  await committed(f, [ticket('US-01', ['src/one.js'])]);
  const sha = byHand(f, 'src/hand.js'), head = git(f.product, 'rev-parse', 'HEAD').trim(), made = f.outsideBrief('security'), id = `commit-${sha.slice(0, 12)}`;
  const judged = f.outside('security', transcriptOf(f, made, { report: failing(reportOf(made), id, made.record.ruleIds[0]) }));
  assert.equal(judged.outcome, 'accepted');
  assert.deepEqual([judged.findings.map(item => [item.ticket, item.verdict, item.shas]), judged.passed], [[[id, 'RED', [sha]]], []]);
  assert.equal(git(f.product, 'rev-parse', 'HEAD').trim(), head); assert.deepEqual(changed(f), []);
  const architect = f.outsideBrief('architect');
  assert.equal(f.outside('architect', transcriptOf(f, architect, { reads: [] })).outcome, 'refused');
  assert.equal(f.outsideBrief('architect').record.attempt, 2);
  const second = f.silent('architect', 'the dispatch left no transcript');
  assert.deepEqual([second.outcome, second.next], ['not-obtained', 'The outside review by architect was not obtained: report it to the owner. The outside review is over; the next batch may open']);
  assert.equal(f.state(), 'closed');
});
