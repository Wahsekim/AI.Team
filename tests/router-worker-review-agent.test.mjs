// review, periodic, outside and scan find the reviewer's transcript from its agent id (--agent), as --transcript names it
// (reference/review-verdict.md, "review --reviewer R --transcript T"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, copyFileSync, realpathSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { ticket, live, runBatch, edits, reportOf, transcriptOf } from './fixtures/router-worker/review.mjs';
import { sealedReview, contest, answerOf, continueWith } from './fixtures/router-worker/dialogue.mjs';

const idOf = path => basename(path).replace(/^agent-/, '').replace(/\.jsonl$/, '');
const cli = (f, command, ...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), command, ...argv], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } });
async function inReview(t) {
  const f = live(t);
  await runBatch(f, [ticket('T-01', ['src/authz.js'])], edits(['src/authz.js']));
  const made = f.brief('security'), path = transcriptOf(f, made), report = join(f.base, 'REPORT.json');
  writeFileSync(report, JSON.stringify(reportOf(made)));
  return { f, made, path, report };
}

test('review --agent judges the transcript of that agent, the one --transcript would name', async t => {
  const { f, path, report } = await inReview(t);
  const run = cli(f, 'review', '--reviewer', 'security', '--agent', idOf(path), '--instance', f.root, report);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const verdict = JSON.parse(run.stdout);
  assert.equal(verdict.outcome, 'accepted');
  assert.equal(realpathSync(verdict.transcript.file), realpathSync(path));
  assert.equal(verdict.transcript.digest, bytesDigest(readFileSync(path)));
});

test('--agent and --transcript together, or neither, is a usage error', async t => {
  const { f, path, report } = await inReview(t);
  assert.equal(cli(f, 'review', '--reviewer', 'security', '--agent', idOf(path), '--transcript', path, '--instance', f.root, report).status, 1);
  assert.equal(cli(f, 'outside', '--reviewer', 'security', '--instance', f.root, report).status, 1);
});

test('an agent id with no transcript, or with two, is refused with the place searched, and nothing is judged', async t => {
  const { f, path, report } = await inReview(t);
  const none = cli(f, 'periodic', '--reviewer', 'security', '--agent', 'a0missing', '--instance', f.root, report);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /agent-a0missing\.jsonl/); assert.match(none.stderr, /projects/);
  const other = join(f.projectsRoot, '-fixture-team', 'session-2', 'subagents');
  mkdirSync(other, { recursive: true }); copyFileSync(path, join(other, basename(path)));
  const two = cli(f, 'review', '--reviewer', 'security', '--agent', idOf(path), '--instance', f.root, report);
  assert.equal(two.status, 2);
  assert.match(two.stderr, /session-1/); assert.match(two.stderr, /session-2/);
  const after = cli(f, 'review', '--reviewer', 'security', '--transcript', path, '--instance', f.root, report);
  assert.equal(after.status, 0, 'the refusals recorded nothing: the review is still to be judged');
});

test('the second answer of an objected review is judged from the agent id too', async t => {
  const s = await sealedReview(t);
  const objected = s.object({ contested: [contest('S-US-01-1')] });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  continueWith(s.transcript, objected.message, answerOf(objected, [{ id: 'S-US-01-1', answer: 'withdrawn', reason: 'the reviewer withdrew it' }]));
  const run = cli(s.f, 'review', '--reviewer', 'security', '--agent', idOf(s.transcript), '--instance', s.f.root);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const judged = JSON.parse(run.stdout);
  assert.equal(judged.finalizes, 'second-answer');
  assert.deepEqual(judged.tickets.map(item => [item.id, item.verdict]), [['US-01', 'passed'], ['US-02', 'passed']]);
});
