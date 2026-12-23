// ADR 0011, decision 1: a reviewer is added by its entry in the kit's review list. These tests run a copy of the kit whose
// list names a synthetic reviewer more than the shipped one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url)), LIST = 'config/router-worker/review.json';
const ADDED = 'quality', RULE = 'kit.quality.names';
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));

const kit = realpathSync(mkdtempSync(join(tmpdir(), 'rw-added-reviewer-')));
process.on('exit', () => rmSync(kit, { recursive: true, force: true }));
for (const path of execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(path => path && existsSync(join(ROOT, path)))) {
  mkdirSync(dirname(join(kit, path)), { recursive: true }); cpSync(join(ROOT, path), join(kit, path));
}
execFileSync('git', ['-C', kit, 'init', '-q']);
const list = readJSON(join(kit, LIST));
writeFileSync(join(kit, LIST), JSON.stringify({ ...list, reviewers: [...list.reviewers, ADDED],
  triggers: [...list.triggers, { id: 'kit.quality-path', reviewers: [ADDED], match: { glob: ['src/plain.js'] } }],
  rules: [...list.rules, { id: RULE, reviewer: ADDED, text: 'Names say what the code does.' }] }));
const from = path => import(pathToFileURL(join(kit, path)).href);

function staffAdded(f) {
  const wrapper = name => join(f.root, '.claude/agents', `tag-list-fixture-${name}.md`), roster = join(f.root, 'agents/roster.md');
  const renamed = text => text.replaceAll('security', ADDED);
  writeFileSync(wrapper(ADDED), renamed(readFileSync(wrapper('security'), 'utf8')));
  const text = readFileSync(roster, 'utf8'), row = text.split('\n').find(line => line.startsWith('| security |'));
  writeFileSync(roster, text.replace(row, `${row}\n${renamed(row)}`));
}

test('a reviewer added to the kit\'s list has its objection accepted on its own run, and its record archived and cleared', async t => {
  const { live, ticket, runBatch, edits, reportOf, failing, transcriptOf } = await from('tests/fixtures/router-worker/review.mjs');
  const { objectReview } = await from('src/router-worker/review-objection.mjs'), { abortBatch } = await from('src/router-worker/batch-abort.mjs');
  const f = live(t); staffAdded(f);
  const { open } = await runBatch(f, [ticket('T-01', ['src/plain.js'])], edits(['src/plain.js']));
  const made = f.brief(ADDED); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const judged = f.judge(ADDED, transcriptOf(f, made, { report: failing(reportOf(made), 'T-01', RULE) }));
  assert.equal(judged.outcome, 'accepted', JSON.stringify(judged));

  const objected = objectReview({ ...f.common, reviewer: ADDED, objection: { contested: [{ id: 'Q-T-01-1', reason: 'The run shows the name in use.', evidence: [{ run: `${ADDED}-1-1` }] }] } });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.match(objected.message, /verification run quality-1-1/);

  const working = join(f.root, `rw-batch-review-${ADDED}.json`), kept = readFileSync(working, 'utf8');
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(existsSync(working), false, 'the working record is cleared');
  assert.equal(readFileSync(join(f.root, 'batches', open.runId, `review-${ADDED}.json`), 'utf8'), kept);
});

test('the usage text of rw-batch.mjs names every reviewer of the kit\'s list', () => {
  const run = spawnSync('node', [join(kit, 'scripts/rw-batch.mjs')], { encoding: 'utf8' });
  assert.equal(run.status, 1); assert.match(run.stderr, /review-brief --reviewer <security\|architect\|code\|quality>/);
});

test('before names every reviewer that has to be staffed', async t => {
  const { live, ticket, batchOf } = await from('tests/fixtures/router-worker/review.mjs'), f = live(t);
  assert.match((await f.before(batchOf(ticket('T-01', ['src/plain.js'])))).errors?.[0]?.reason, /quality is not staffed.*every reviewer \(security, architect, code, quality\)/);
});

// One batch of the kit and 24 commits by hand: 25 commits, the kit's default interval, none of which triggers a reviewer but the code reviewer's of the first.
async function twentyFive(t) {
  const { live, ticket, batchOf, runBatch, edits, transcriptOf, codeReviewed } = await from('tests/fixtures/router-worker/review.mjs');
  const { git } = await from('tests/fixtures/router-worker/standing-team.mjs'), { markNotMetered } = await from('src/router-worker/batch-settle.mjs');
  const f = live(t); staffAdded(f);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `25`'));
  const { open } = await runBatch(f, [ticket('T-01', ['src/one.js'])], edits(['src/one.js']));
  codeReviewed(f); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  for (let i = 1; i <= 24; i++) git(f.product, 'commit', '-q', '--allow-empty', '-m', `by hand ${i}`);
  return { f, git, transcriptOf, next: () => f.before(batchOf(ticket('T-02', ['src/two.js']))) };
}

test('a reviewer the periodic list does not name is never due: before waits for Security and Architect only', async t => {
  const { f, next, transcriptOf } = await twentyFive(t), { periodicBrief, judgePeriodic } = await from('src/router-worker/review-periodic.mjs');
  const refused = (await next()).errors?.[0];
  assert.equal(refused?.code, 'PERIODIC_REVIEW_DUE');
  assert.match(refused.reason, /: security \(25 committed tickets since its last\), architect \(25 committed tickets since its last\)\. No batch but a smoke opens/);
  for (const reviewer of ['security', 'architect']) {
    const judged = judgePeriodic({ ...f.common, reviewer, transcript: transcriptOf(f, periodicBrief({ ...f.common, reviewer })), projectsRoot: f.projectsRoot });
    assert.equal(judged.outcome, 'accepted', JSON.stringify(judged));
  }
  assert.equal(f.state(), 'closed', 'the periodic review waits for no other reviewer');
  assert.equal((await next()).errors, undefined);
});

test('periodic-brief for a reviewer the periodic list does not name is refused and says why', async t => {
  const { f } = await twentyFive(t), { periodicBrief } = await from('src/router-worker/review-periodic.mjs');
  assert.match(periodicBrief({ ...f.common, reviewer: ADDED }).errors?.[0]?.reason, /^quality takes no periodic review: the kit's review list \(kit\/config\/router-worker\/review\.json\) names security and architect under periodic$/);
  assert.equal(f.state(), 'closed');
});

test('an outside commit that does not trigger a reviewer outside the periodic list is not said to stay in its periodic review', async t => {
  const { f, git } = await twentyFive(t), { outsideBrief } = await from('src/router-worker/review-periodic.mjs');
  writeFileSync(join(f.product, 'notes.md'), 'by hand\n'); git(f.product, 'add', 'notes.md'); git(f.product, 'commit', '-q', '-m', 'notes');
  const said = outsideBrief({ ...f.common, reviewer: ADDED });
  assert.equal(said.outcome, 'not-triggered', JSON.stringify(said));
  for (const text of [said.next, f.ledger().split('\n').find(line => line.includes('NOT TRIGGERED'))]) {
    assert.match(text, /quality takes no periodic review/); assert.doesNotMatch(text, /stay in/);
  }
});

test('a batch frozen before the periodic list and the code reviewer existed closes and commits, and the next one logs the code reviewer added and no periodic reviewer lost', async t => {
  const { live, ticket, batchOf, runBatch, edits, withoutCode } = await from('tests/fixtures/router-worker/review.mjs');
  const { markNotMetered } = await from('src/router-worker/batch-settle.mjs'), { digest } = await from('src/loop/contracts.mjs');
  const shipped = readFileSync(join(ROOT, LIST), 'utf8'), added = readFileSync(join(kit, LIST), 'utf8');
  writeFileSync(join(kit, LIST), shipped); t.after(() => writeFileSync(join(kit, LIST), added));
  const f = live(t), seal = ({ digest: _, ...body }) => ({ ...body, digest: digest(body) }), file = join(f.root, 'rw-batch.json');
  writeFileSync(join(f.kit, LIST), shipped); const bare = withoutCode(f);
  const old = { ...f, before: async batch => {
    const open = await bare.before(batch); assert.equal(open.errors, undefined, JSON.stringify(open.errors));
    const { periodic, ...review } = readJSON(file).review;
    assert.deepEqual(periodic, ['security', 'architect'], 'the batch freezes the list');
    writeFileSync(file, JSON.stringify(seal({ ...readJSON(file), review: seal(review) }), null, 2) + '\n');
    return open;
  } };
  const { open } = await runBatch(old, [ticket('T-01', ['src/one.js'])], edits(['src/one.js']));
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  writeFileSync(join(f.kit, LIST), shipped);
  const before = f.ledger();
  assert.equal((await f.before(batchOf(ticket('T-02', ['src/two.js'])))).errors, undefined);
  const logged = f.ledger().slice(before.length);
  assert.match(logged, /REVIEW TRIGGERS ADDED: [^\n]*kit\.every-change code/); assert.doesNotMatch(logged, /REMOVED OR NARROWED|periodic/);
});
