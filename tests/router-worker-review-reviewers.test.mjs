// ADR 0011, decision 1: a reviewer is added by its entry in the kit's review list. These tests run a copy of the kit whose
// list names a synthetic third reviewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url)), LIST = 'config/router-worker/review.json';
const THIRD = 'quality', RULE = 'kit.quality.names';
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));

const kit = realpathSync(mkdtempSync(join(tmpdir(), 'rw-third-reviewer-')));
process.on('exit', () => rmSync(kit, { recursive: true, force: true }));
for (const path of execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(path => path && existsSync(join(ROOT, path)))) {
  mkdirSync(dirname(join(kit, path)), { recursive: true }); cpSync(join(ROOT, path), join(kit, path));
}
execFileSync('git', ['-C', kit, 'init', '-q']);
const list = readJSON(join(kit, LIST));
writeFileSync(join(kit, LIST), JSON.stringify({ ...list, reviewers: [...list.reviewers, THIRD],
  triggers: [...list.triggers, { id: 'kit.quality-path', reviewers: [THIRD], match: { glob: ['src/plain.js'] } }],
  rules: [...list.rules, { id: RULE, reviewer: THIRD, text: 'Names say what the code does.' }] }));
const from = path => import(pathToFileURL(join(kit, path)).href);

function staffThird(f) {
  const wrapper = name => join(f.root, '.claude/agents', `tag-list-fixture-${name}.md`), roster = join(f.root, 'agents/roster.md');
  const renamed = text => text.replaceAll('security', THIRD);
  writeFileSync(wrapper(THIRD), renamed(readFileSync(wrapper('security'), 'utf8')));
  const text = readFileSync(roster, 'utf8'), row = text.split('\n').find(line => line.startsWith('| security |'));
  writeFileSync(roster, text.replace(row, `${row}\n${renamed(row)}`));
}

test('a third reviewer in the kit\'s list has its objection accepted on its own run, and its record archived and cleared', async t => {
  const { live, ticket, runBatch, edits, reportOf, failing, transcriptOf } = await from('tests/fixtures/router-worker/review.mjs');
  const { objectReview } = await from('src/router-worker/review-objection.mjs'), { abortBatch } = await from('src/router-worker/batch.mjs');
  const f = live(t); staffThird(f);
  const { open } = await runBatch(f, [ticket('T-01', ['src/plain.js'])], edits(['src/plain.js']));
  const made = f.brief(THIRD); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const judged = f.judge(THIRD, transcriptOf(f, made, { report: failing(reportOf(made), 'T-01', RULE) }));
  assert.equal(judged.outcome, 'accepted', JSON.stringify(judged));

  const objected = objectReview({ ...f.common, reviewer: THIRD, objection: { contested: [{ id: 'Q-T-01-1', reason: 'The run shows the name in use.', evidence: [{ run: `${THIRD}-1-1` }] }] } });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  assert.match(objected.message, /verification run quality-1-1/);

  const working = join(f.root, `rw-batch-review-${THIRD}.json`), kept = readFileSync(working, 'utf8');
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(existsSync(working), false, 'the working record is cleared');
  assert.equal(readFileSync(join(f.root, 'batches', open.runId, `review-${THIRD}.json`), 'utf8'), kept);
});

test('the usage text of rw-batch.mjs names every reviewer of the kit\'s list', () => {
  const run = spawnSync('node', [join(kit, 'scripts/rw-batch.mjs')], { encoding: 'utf8' });
  assert.equal(run.status, 1); assert.match(run.stderr, /review-brief --reviewer <security\|architect\|quality>/);
});

test('before names every reviewer that has to be staffed', async t => {
  const { live, ticket, batchOf } = await from('tests/fixtures/router-worker/review.mjs'), f = live(t);
  assert.match((await f.before(batchOf(ticket('T-01', ['src/plain.js'])))).errors?.[0]?.reason, /quality is not staffed.*every reviewer \(security, architect, quality\)/);
});
