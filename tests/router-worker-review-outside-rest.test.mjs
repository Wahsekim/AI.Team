// The call that records every reviewer with nothing to review, when a record of the review is damaged or a write of it fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { outsideBrief, judgeOutside, recordOutsideNoAnswer } from '../src/router-worker/review-periodic.mjs';
import { outsideRest } from '../src/router-worker/review-outside-rest.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live as liveTeam, runBatch, edits, transcriptOf, codeReviewed, setStart } from './fixtures/router-worker/review.mjs';

// No recorded start: a commit made before the first batch stays one that only --commit brings.
const live = t => setStart(liveTeam(t), undefined);
const byHand = (f, path) => { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), 'ok\n'); git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`); return git(f.product, 'rev-parse', 'HEAD').trim(); };
const archivedOne = async f => { const { open } = await runBatch(f, [ticket('T-01', ['src/list/a.js'])], edits(['src/list/a.js'])); codeReviewed(f); assert.equal(f.commit().errors, undefined); assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined); };
const next = f => f.before(batchOf(ticket('T-99', ['src/next.js'])));
const made = result => { assert.equal(result.errors, undefined, JSON.stringify(result.errors)); return result; };
const briefed = (f, reviewer, ...commits) => made(outsideBrief({ ...f.common, reviewer, commits }));
const outcomesOf = f => existsSync(join(f.root, 'reviews/outside.jsonl')) ? f.lines('reviews/outside.jsonl').map(line => [line.reviewer, line.outcome]) : [];
const BRIEF = 'rw-outside-review-code.json';

const DAMAGES = {
  'cut short': (path, text) => writeFileSync(path, text.slice(0, 100)),
  'holding no record': path => writeFileSync(path, 'null\n'),
  'unreadable': path => { rmSync(path); mkdirSync(path); },
  'missing while its brief remains': path => rmSync(path),
  'without the attempt its brief shows': (path, text) => writeFileSync(path, JSON.stringify({ ...JSON.parse(text), entries: [] })),
  'of another review while its brief remains': (path, text) => writeFileSync(path, JSON.stringify({ ...JSON.parse(text), id: 'outside-2000-01-01T00-00-00-000Z' })),
};
for (const [name, damage] of Object.entries(DAMAGES)) test(`a brief record ${name} is refused by name and records no outcome`, async t => {
  const f = live(t), sha = byHand(f, 'docs/early.md'); await archivedOne(f); briefed(f, 'code', sha);
  const path = join(f.root, BRIEF); damage(path, readFileSync(path, 'utf8'));
  const common = { ...f.common, projectsRoot: f.projectsRoot };
  for (const [call, result] of [['one call', outsideRest(f.common)], ['plain brief', outsideBrief({ ...f.common, reviewer: 'code' })], ['no answer', recordOutsideNoAnswer({ ...common, reviewer: 'code', reason: 'no report' })], ['before', await next(f)]]) {
    assert.ok(refusal(result)?.reason.includes(BRIEF), `${call}: ${JSON.stringify(result)}`);
  }
  assert.deepEqual(outcomesOf(f), []);
  rmSync(path, { recursive: true, force: true }); made(abortBatch(f.common));
  assert.deepEqual(briefed(f, 'code', sha).record.counted, [sha], 'the way out that the refusal names');
});

test('the command given for a reviewer reads exactly the commits listed for it after the last outcome was recorded', async t => {
  const f = live(t), sha = byHand(f, 'auth/early.js'); await archivedOne(f); briefed(f, 'code', sha);
  const rest = made(outsideRest(f.common)), security = rest.toBrief.find(entry => entry.reviewer === 'security');
  assert.deepEqual(rest.recorded, [{ reviewer: 'architect', outcome: 'not-triggered' }]);
  assert.deepEqual(security, { reviewer: 'security', commits: [sha], command: 'rw-batch.mjs outside-brief --reviewer security --instance <instance-root>' });
  assert.deepEqual(briefed(f, 'security').record.counted, [sha]);
});

function ledgerBlocked(f, call) {
  const path = join(f.root, 'pm-decisions.md'); chmodSync(path, 0o444);
  try { return call(); } finally { chmodSync(path, 0o644); }
}
const ledgerLines = (f, reviewer) => f.read('pm-decisions.md').split('\n').filter(line => line.includes('OUTSIDE REVIEW') && line.includes(` ${reviewer} NOT TRIGGERED`)).length;

for (const [name, before] of [['the first of two', []], ['the last', ['security']]]) test(`a ledger write that fails for ${name} says what was recorded, and a rerun writes the line once`, async t => {
  const f = live(t); await archivedOne(f); byHand(f, 'docs/notes.md');
  const code = briefed(f, 'code'), [failed] = ['security', 'architect'].filter(reviewer => !before.includes(reviewer));
  assert.equal(made(judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'code', transcript: transcriptOf(f, code) })).outcome, 'accepted');
  for (const reviewer of before) made(outsideBrief({ ...f.common, reviewer }));
  const { reason } = refusal(ledgerBlocked(f, () => outsideRest(f.common)));
  assert.match(reason, new RegExp(`${failed}.*not-triggered.*recorded in reviews/outside\\.jsonl.*pm-decisions\\.md`)); assert.doesNotMatch(reason, /Nothing was recorded/);
  assert.equal(outcomesOf(f).filter(([reviewer]) => reviewer === failed).length, 1); assert.equal(ledgerLines(f, failed), 0);
  assert.match(made(outsideRest(f.common)).next, /is over/);
  assert.deepEqual(['security', 'architect'].map(reviewer => [ledgerLines(f, reviewer), outcomesOf(f).filter(([name]) => name === reviewer).length]), [[1, 1], [1, 1]]);
  made(await next(f));
});

test('a reviewer briefed on a commit named by hand is not recorded with nothing to review, before its brief is judged or after a refused answer', async t => {
  const f = live(t); byHand(f, 'docs/early.md'); const sha = git(f.product, 'rev-parse', 'HEAD').trim(); await archivedOne(f);
  briefed(f, 'code', sha);
  assert.match(refusal(outsideBrief({ ...f.common, reviewer: 'code' }))?.reason ?? 'not refused', /judge it first with/);
  recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'code', reason: 'the dispatch left no transcript' });
  assert.match(refusal(outsideBrief({ ...f.common, reviewer: 'code' }))?.reason ?? 'not refused', new RegExp(`--commit ${sha}`));
  assert.deepEqual(outcomesOf(f).filter(([, outcome]) => /nothing|not-triggered/.test(outcome)), []);
  assert.deepEqual(briefed(f, 'code', sha).record.counted, [sha]);
});

test('a retry with another commit does not drop the one the refused brief held', async t => {
  const f = live(t); byHand(f, 'docs/early.md'); const sha = git(f.product, 'rev-parse', 'HEAD').trim(); await archivedOne(f);
  briefed(f, 'code', sha);
  recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'code', reason: 'the dispatch left no transcript' });
  byHand(f, 'docs/later.md'); const later = git(f.product, 'rev-parse', 'HEAD').trim();
  assert.match(refusal(outsideBrief({ ...f.common, reviewer: 'code' }))?.reason ?? 'not refused', new RegExp(`--commit ${sha}`));
  assert.deepEqual([...briefed(f, 'code', sha).record.counted].sort(), [sha, later].sort());
});

for (const [name, path, outcome] of [['alone', 'docs/early.md', null], ['beside a reviewer that is not triggered', 'docs/early.md', 'not-triggered'], ['beside an accepted reviewer', 'migrations/early.sql', 'accepted']]) test(`a commit named by hand that left the branch is asked for by the commit that replaced it, ${name}`, async t => {
  const f = live(t), common = { ...f.common, reviewer: 'code' }; byHand(f, path); const sha = git(f.product, 'rev-parse', 'HEAD').trim();
  if (outcome === 'not-triggered') await archivedOne(f); // before the first batch every commit goes to each reviewer
  briefed(f, 'code', sha);
  if (outcome) {
    const other = briefed(f, 'security', sha);
    assert.equal(outcome === 'accepted' ? judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'security', transcript: transcriptOf(f, other) }).outcome : other.outcome, outcome);
  }
  const lose = () => recordOutsideNoAnswer({ ...common, projectsRoot: f.projectsRoot, reason: 'the dispatch left no transcript' }); lose();
  git(f.product, 'reset', '-q', '--hard', sha); writeFileSync(join(f.product, path), 'changed\n'); git(f.product, 'commit', '-q', '-a', '--amend', '-m', 'amended'); const now = git(f.product, 'rev-parse', 'HEAD').trim();
  const none = () => assert.deepEqual(outcomesOf(f).filter(([reviewer, outcome]) => reviewer === 'code' && /nothing|not-triggered/.test(outcome)), []);
  assert.match(refusal(outsideBrief(common))?.reason ?? 'not refused', new RegExp(`${sha}.*no longer on the branch.*--commit <sha>`)); none();
  assert.ok(briefed(f, 'code', now.toUpperCase()).record.counted.includes(now)); lose();
  assert.ok(briefed(f, 'code', now).record.counted.includes(now), 'the lost commit is asked for once'); none();
});

for (const outcome of ['accepted', 'not-triggered']) test(`a second retry asks for the replacement too, after another reviewer was recorded as ${outcome}`, async t => {
  const path = outcome === 'accepted' ? 'migrations/early.sql' : 'docs/early.md', f = live(t), common = { ...f.common, reviewer: 'code' };
  byHand(f, path); const sha = git(f.product, 'rev-parse', 'HEAD').trim(); await archivedOne(f);
  const lose = () => recordOutsideNoAnswer({ ...common, projectsRoot: f.projectsRoot, reason: 'the dispatch left no transcript' });
  briefed(f, 'code', sha);
  const other = briefed(f, 'security', sha);
  assert.equal(outcome === 'accepted' ? judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'security', transcript: transcriptOf(f, other) }).outcome : other.outcome, outcome);
  lose(); briefed(f, 'code'); // waits to be judged; the amend changes the file it pins
  git(f.product, 'reset', '-q', '--hard', sha); writeFileSync(join(f.product, path), 'changed\n'); git(f.product, 'commit', '-q', '-a', '--amend', '-m', 'amended'); const now = git(f.product, 'rev-parse', 'HEAD').trim();
  const asked = () => assert.match(refusal(outsideBrief(common))?.reason ?? 'not refused', new RegExp(`${sha}.*no longer on the branch.*--commit <sha>`));
  asked(); git(f.product, 'reflog', 'expire', '--expire=now', '--all'); git(f.product, 'gc', '-q', '--prune=now'); asked();
  const { counted } = briefed(f, 'code', now).record; assert.deepEqual([counted.includes(now), counted.includes(sha)], [true, false]);
  assert.match(refusal(outsideBrief({ ...f.common, reviewer: 'architect' }))?.reason ?? 'not refused', /no longer on the branch/, 'a first brief is held to it as well');
});

const amended = (f, sha, path) => { git(f.product, 'reset', '-q', '--hard', sha); writeFileSync(join(f.product, path), 'changed\n'); git(f.product, 'commit', '-q', '-a', '--amend', '-m', 'amended'); return git(f.product, 'rev-parse', 'HEAD').trim(); };
const noReport = f => made(recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'code', reason: 'the dispatch left no transcript' }));

test('a commit lost with the end of the newest batch is asked for, though it came after that end', async t => {
  const f = live(t); await archivedOne(f); const sha = byHand(f, 'docs/notes.md'); briefed(f, 'code'); noReport(f);
  git(f.product, 'reset', '-q', '--hard', `${sha}~2`); byHand(f, 'docs/notes.md');
  assert.match(refusal(outsideBrief({ ...f.common, reviewer: 'code' }))?.reason ?? 'not refused', new RegExp(`${sha}.*no longer on the branch.*--commit <sha>`));
});

test('the one call takes no commit the review already holds for the replacement of one lost since an earlier review', async t => {
  const f = live(t), path = 'docs/early.md', judge = brief => assert.equal(judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer: brief.record.reviewer, transcript: transcriptOf(f, brief) }).outcome, 'accepted');
  byHand(f, path); const sha = git(f.product, 'rev-parse', 'HEAD').trim();
  briefed(f, 'code', sha); noReport(f); briefed(f, 'code', sha); noReport(f); for (const reviewer of ['security', 'architect']) judge(briefed(f, reviewer, sha));
  const now = amended(f, sha, path); byHand(f, 'docs/other.md'); const other = git(f.product, 'rev-parse', 'HEAD').trim();
  briefed(f, 'security', now, other);
  const reason = refusal(outsideRest(f.common))?.reason ?? 'not refused';
  assert.match(reason, new RegExp(`${sha}.*no longer on the branch`));
  assert.ok(briefed(f, 'code', now, other).record.counted.includes(now));
});

test('a later review does not ask again for a commit whose replacement was judged', async t => {
  const f = live(t), path = 'docs/early.md', judge = brief => judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer: brief.record.reviewer, transcript: transcriptOf(f, brief) }).outcome;
  byHand(f, path); const sha = git(f.product, 'rev-parse', 'HEAD').trim(); assert.equal(judge(briefed(f, 'security', sha)), 'accepted');
  const now = amended(f, sha, path);
  assert.equal(judge(briefed(f, 'code', now)), 'accepted'); assert.equal(judge(briefed(f, 'architect', now)), 'accepted');
  byHand(f, 'docs/next.md'); const later = git(f.product, 'rev-parse', 'HEAD').trim();
  assert.deepEqual(briefed(f, 'security', later).record.reviewer, 'security'); made(outsideBrief({ ...f.common, reviewer: 'code' }));
});

// Runs the outside-brief line the kit printed.
const typed = (f, line) => { const words = line.split(' '); return outsideBrief({ ...f.common, reviewer: words[words.indexOf('--reviewer') + 1], commits: words.flatMap((word, i) => words[i - 1] === '--commit' ? [word] : []) }); };

test('a printed command names the replacement the call was given, though the kit finds that commit itself', async t => {
  const f = live(t), path = 'migrations/early.sql'; byHand(f, path); const sha = git(f.product, 'rev-parse', 'HEAD').trim(); await archivedOne(f);
  const lost = reviewer => made(recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer, reason: 'no report' }));
  for (const reviewer of ['security', 'security', 'code', 'code', 'architect', 'architect']) { briefed(f, reviewer, sha); lost(reviewer); }
  const now = amended(f, sha, path); briefed(f, 'code', now);
  const { toBrief } = made(outsideRest({ ...f.common, commits: [now] })); assert.ok(toBrief.length > 0);
  for (const { command, commits, withoutThem } of toBrief) { assert.equal(withoutThem, undefined); assert.deepEqual(made(typed(f, command)).record.counted.filter(sha => commits.includes(sha)), commits); }
});

test('a printed command names again each commit of the refused brief that the kit does not find', async t => {
  const f = live(t), notes = byHand(f, 'docs/early.md'); await archivedOne(f);
  const sql = byHand(f, 'migrations/later.sql');
  briefed(f, 'security', notes); made(recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer: 'security', reason: 'no report' }));
  const entry = made(outsideRest(f.common)).toBrief.find(item => item.reviewer === 'security');
  assert.deepEqual(entry.commits, [sql]); assert.ok(made(typed(f, entry.command)).record.counted.includes(notes));
});

test('a printed command names a replacement this reviewer has judged before', async t => {
  const f = live(t), all = ['security', 'architect', 'code'];
  const kept = byHand(f, 'migrations/kept.sql'); for (const reviewer of all) assert.equal(judgeOutside({ ...f.common, projectsRoot: f.projectsRoot, reviewer, transcript: transcriptOf(f, briefed(f, reviewer, kept)) }).outcome, 'accepted');
  const sha = byHand(f, 'migrations/early.sql');
  for (const reviewer of [...all, ...all]) { briefed(f, reviewer, sha); made(recordOutsideNoAnswer({ ...f.common, projectsRoot: f.projectsRoot, reviewer, reason: 'no report' })); }
  await archivedOne(f); // the kit finds what comes after it, or everything once its end is gone
  git(f.product, 'reset', '-q', '--hard', kept); const next = byHand(f, 'migrations/next.sql');
  briefed(f, 'code', kept, next);
  const { toBrief } = made(outsideRest({ ...f.common, commits: [kept] })); assert.deepEqual(toBrief.map(entry => entry.reviewer).sort(), ['architect', 'security']);
  for (const { command } of toBrief) assert.ok(made(typed(f, command)).record.counted.includes(next));
});
