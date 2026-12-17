// Every reviewer call the kit recorded has its own lifecycle entry, tied to it by a `- Review:` line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { reviewEntryReport } from '../src/router-worker/review-entries.mjs';

const sealed = body => ({ ...body, digest: digest(body) });
const verdict = (runId, reviewer, attempt, day, outcome = 'accepted') => sealed({ schemaVersion: 1, stage: 'review-verdict', runId, reviewer, attempt, briefAttempt: attempt, outcome, judgedAt: `2026-12-${day}T10:00:00.000Z` });
const periodic = (id, reviewer, attempt, day, briefAttempt = attempt) => sealed({ schemaVersion: 1, stage: 'periodic-review', id, reviewer, attempt, briefAttempt, outcome: briefAttempt === null ? 'nothing-to-review' : 'accepted', at: `2026-12-${day}T11:00:00.000Z` });
const entry = (n, link) => `## [${String(n).padStart(3, '0')}] Security reviewer (proj-security) - 2026-12-16T10:00:00Z\n- Ticket: US-01\n- Estimated tokens: 40000\n- Tokens: 38211\n${link ? `- Review: ${link}\n` : ''}- Outcome: accepted\n\n`;
function team(t, { from = '2026-12-10', entries = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-entries-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put('agents/lifecycle.md', `# Lifecycle\n\n${from ? `Review entries required from: ${from}\n\n` : ''}${entries}Next NNN to assign: 010\n`);
  const batch = (runId, verdicts) => put(`batches/${runId}/reviews.json`, JSON.stringify({ schemaVersion: 1, runId, entries: verdicts }));
  const lines = (file, list) => put(file, list.map(line => JSON.stringify(line)).join('\n') + '\n');
  return { root, put, batch, lines };
}

test('a team with no reviewer call recorded gets no line', t => {
  assert.deepEqual(reviewEntryReport(team(t).root), []);
});

test('a reviewer call with no lifecycle entry is a WARN naming the run, the reviewer, the attempt and the date', t => {
  const f = team(t, { entries: entry(1, 'rw-a security attempt 1') });
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16, 'refused'), verdict('rw-a', 'security', 2, 16), verdict('rw-a', 'architect', 1, 16)]);
  f.lines('reviews/periodic.jsonl', [periodic('periodic-x', 'architect', 1, 17), periodic('periodic-x', 'security', 1, 17, null)]);
  const [line, ...rest] = reviewEntryReport(f.root);
  assert.deepEqual(rest, []);
  assert.match(line, /^WARN 3 of 4 reviewer call\(s\) from 2026-12-10 on have no lifecycle entry: rw-a security attempt 2 \(2026-12-16\), rw-a architect attempt 1 \(2026-12-16\), periodic-x architect attempt 1 \(2026-12-17\); add one entry for each, with the line "- Review: <run or period id> <reviewer> attempt <n>", its estimate, the Agent-tool tokens \(or measure-spawn\.mjs harness_eq\) and its outcome/);
  assert.doesNotMatch(line, /periodic-x security/, 'a line with no brief is no call');
});

test('every call matched, in the active log or a rotated archive, is a PASS', t => {
  const f = team(t, { entries: entry(4, 'rw-a architect attempt 1') });
  f.put('agents/archive/lifecycle-001_003.md', entry(1, 'rw-a security attempt 1'));
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16), verdict('rw-a', 'architect', 1, 16)]);
  assert.deepEqual(reviewEntryReport(f.root), ['PASS each of the 2 reviewer call(s) from 2026-12-10 on has its lifecycle entry']);
});

test('calls judged before the marker date are not checked', t => {
  const f = team(t, { from: '2026-12-16' });
  f.batch('rw-old', [verdict('rw-old', 'security', 1, 15)]);
  assert.deepEqual(reviewEntryReport(f.root), ['PASS each of the 0 reviewer call(s) from 2026-12-16 on has its lifecycle entry (1 recorded before)']);
});

test('without the marker line nothing is matched, and the WARN says which line to add', t => {
  const f = team(t, { from: null });
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16)]);
  assert.deepEqual(reviewEntryReport(f.root), ["WARN agents/lifecycle.md has no 'Review entries required from: <YYYY-MM-DD>' line, so the 1 reviewer call(s) the kit recorded are not matched to lifecycle entries: add the line with today's date (agents/lifecycle.template.md)"]);
});

test('a review record that was changed, or a line left incomplete, is a WARN naming the file', t => {
  const f = team(t);
  f.batch('rw-a', [{ ...verdict('rw-a', 'security', 1, 16), outcome: 'refused' }]);
  f.lines('reviews/outside.jsonl', [sealed({ schemaVersion: 1, stage: 'outside-review', id: 'outside-y', reviewer: 'security', attempt: 1, briefAttempt: 1, outcome: 'accepted', at: '2026-12-16T09:00:00.000Z' })]);
  appendFileSync(join(f.root, 'reviews/outside.jsonl'), '{"broken"\n');
  const report = reviewEntryReport(f.root);
  assert.ok(report.some(line => /^WARN batches\/rw-a\/reviews\.json was changed: its reviewer calls were not matched$/.test(line)), report.join('\n'));
  assert.ok(report.some(line => /^WARN The last line of reviews\/outside\.jsonl is incomplete/.test(line)), report.join('\n'));
});

test('one entry stands for one call: two Review lines under one entry, or one entry for two calls of the same name, leave a call without its entry', t => {
  const both = entry(1, 'rw-a security attempt 1').replace('- Outcome', '- Review: rw-a security attempt 2\n- Outcome');
  const f = team(t, { entries: `Example, not an entry:\n- Review: rw-a architect attempt 1\n\n${both}` });
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16, 'refused'), verdict('rw-a', 'security', 2, 16), verdict('rw-a', 'architect', 1, 16)]);
  const [line] = reviewEntryReport(f.root);
  assert.match(line, /^WARN 2 of 3 reviewer call\(s\)/);
  assert.match(line, /rw-a security attempt 2 /); assert.match(line, /rw-a architect attempt 1 /);
  const g = team(t, { entries: entry(1, 'rw-b security attempt 1') });
  g.batch('rw-b', [verdict('rw-b', 'security', 1, 16), verdict('rw-b', 'security', 1, 17)]);
  assert.match(reviewEntryReport(g.root)[0], /^WARN 1 of 2 reviewer call\(s\).*rw-b security attempt 1 \(2026-12-17\)/);
});

test('a Review line reads with any spacing and a trailing comment, an attempt is a whole number, and a file among the batch folders is passed over', t => {
  const f = team(t, { entries: entry(1, 'rw-a  security   attempt  1   # as the template writes it') + entry(2, 'rw-a architect attempt 1.5') });
  f.put('batches/README.md', '# batches\n');
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16), verdict('rw-a', 'architect', 1, 16)]);
  assert.match(reviewEntryReport(f.root)[0], /^WARN 1 of 2 reviewer call\(s\).*rw-a architect attempt 1 /);
});

test('a review record that is empty or cannot be read, and a marker that is no date, are each a WARN', t => {
  const f = team(t, { entries: entry(1, 'rw-a security attempt 1') });
  f.batch('rw-a', [verdict('rw-a', 'security', 1, 16)]);
  f.put('batches/rw-b/reviews.json', '');
  mkdirSync(join(f.root, 'reviews/outside.jsonl'), { recursive: true });
  const lines = reviewEntryReport(f.root);
  assert.ok(lines.some(line => /^WARN batches\/rw-b\/reviews\.json/.test(line)), lines.join('\n'));
  assert.ok(lines.some(line => /^WARN reviews\/outside\.jsonl cannot be read/.test(line)), lines.join('\n'));
  const g = team(t, { from: '2026-99-99', entries: entry(1, 'rw-a security attempt 1') });
  g.batch('rw-a', [verdict('rw-a', 'security', 1, 16)]);
  assert.match(reviewEntryReport(g.root)[0], /^WARN agents\/lifecycle\.md: 'Review entries required from: 2026-99-99' is not a date/);
});

test('an accepted review and its finalization entry are one reviewer call (ADR 0012, decision 5)', t => {
  const f = team(t, { entries: entry(1, 'rw-a security attempt 1') });
  const as = extra => { const { digest: _, ...body } = verdict('rw-a', 'security', 1, 16); return sealed({ ...body, ...extra }); };
  f.batch('rw-a', [as({ provisional: true }), as({ finalizes: 'resolve' })]);
  assert.deepEqual(reviewEntryReport(f.root), ['PASS each of the 1 reviewer call(s) from 2026-12-10 on has its lifecycle entry']);
});
