// ADR 0012 decisions 17 to 21: what a batch brief gives an external review besides its prompt, with nothing review-brief
// prints or writes changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { REVIEW_FILE, pathDiffs, protocolOf, wrapperReading, fenced, cutContext } from '../src/router-worker/review-brief.mjs';
import { briefFileOf } from '../src/router-worker/review-judge.mjs';
import { openBatch } from '../src/router-worker/batch-close.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { makeSnapshot, readSnapshot, removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { externalPayload } from '../src/router-worker/external-payload.mjs';
import { payloadInput } from '../src/router-worker/external-inputs.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, reportOf, failing, transcriptOf } from './fixtures/router-worker/review.mjs';
import { SECRET, BOUNDARIES } from './fixtures/router-worker/dialogue.mjs';

const PATH = 'src/list/a.js', PLAIN = 'src/list/b.js', SENSITIVE = { riskFlags: ['payments'] };
const replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
const EARLIER = '## Your earlier findings on the work these tickets resume';
function temp(t, name) { const dir = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }

const sealFailing = (f, reviewer, rule, tickets) => {
  const made = f.brief(reviewer, tickets);
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.equal(f.judge(reviewer, transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', rule) })).outcome, 'accepted');
};
function close(f, runId) {
  assert.equal(f.resolve().errors, undefined);
  assert.equal(f.commit().errors, undefined);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
}
// Batch 1 holds US-01 by each of `roles`; batch 2 runs US-02, which resumes that work, and US-03, a plain ticket on `plainBody`.
async function resumedBatch(t, { roles = ['security'], plainBody = '// b\n' } = {}) {
  const f = live(t);
  const { open: one } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: '// first\n' });
  for (const role of roles) role === 'security' ? sealFailing(f, role, SECRET) : sealFailing(f, role, BOUNDARIES, ['US-01']);
  close(f, one.runId);
  const held = `reviews/held/${one.runId}/US-01.patch`;
  const { open: two } = await runBatch(f, [ticket('US-02', [PATH], { resume: held, replan }), ticket('US-03', [PLAIN], SENSITIVE)], { [PATH]: '// first\n// again\n', [PLAIN]: plainBody });
  return { f, runs: [one.runId, two.runId], held };
}
function snapshotOf(t, productRoot, teamRoot) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-snap-'))), dir = join(parent, 'review');
  t.after(() => { removeSnapshot(dir); rmSync(parent, { recursive: true, force: true }); });
  return makeSnapshot({ productRoot, teamRoot, dir });
}
const inputOf = (t, f, made) => payloadInput(made, { instance: f.root, snapshot: snapshotOf(t, f.product, f.root), setting: DEFAULT_SETTING, scratch: temp(t, 'rw-ext-scratch-') });

// What review-brief printed and wrote, with what differs between two runs of the same fixture (folders, run ids, head, times, the
// digests over them, and the sizes the prompt gives) and what the kit's own documents and rules supply named instead.
function normalized(f, runs, { prompt, brief, review }) {
  const { batch } = openBatch(f.kit, f.root), record = JSON.parse(review).entries.at(-1);
  const named = (text, part, name) => { assert.ok(text.includes(part), `the brief holds ${name} as the kit read it`); return text.replaceAll(part, `<${name}>`); };
  let text = named(named(brief, protocolOf(f.root).trim(), 'protocol'), wrapperReading(f.root, record.wrapper), 'reading');
  for (const rule of batch.review.rules.filter(item => item.reviewer === 'security')) text = named(text, `${rule.id}: ${rule.text}`, `rule ${rule.id}`);
  const common = value => [[realpathSync(f.base), '<base>'], [f.base, '<base>'], [batch.productHead, '<head>'], ...runs.map((run, i) => [run, `<run ${i + 1}>`]), [record.digest, '<record digest>'], [record.briefDigest, '<brief digest>'],
    ...record.verification.map((run, i) => [run.outputDigest, `<output digest ${i + 1}>`])].reduce((out, [from, to]) => out.replaceAll(from, to), value);
  return { prompt: common(prompt).replace(/\(\d+ lines, about \d+ tokens\)/, '(<lines>, <tokens>)').replace(/each Read with limit \d+, at offsets [\d, ]+/, 'each Read with <ranges>'),
    brief: common(text), review: common(review).replace(record.madeAt, '<made at>') };
}
// The normalized output of review-brief as the kit made it before external inputs were added.
const BEFORE = 'sha256:079a639e51776b69250a52346cda1c33ca892026e5b3ac6ff73dc5f9e43e7e5b';

test('review-brief prints and records byte for byte what it did before this change', async t => {
  const big = Array.from({ length: 2000 }, (_, i) => `// line ${i + 1} of a large synthetic module\n`).join('');
  const { f, runs } = await resumedBatch(t, { plainBody: big });
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'review-brief', '--reviewer', 'security', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.equal(cli.stderr, '');
  const review = readFileSync(join(f.root, REVIEW_FILE('security')), 'utf8'), record = JSON.parse(review).entries.at(-1);
  const brief = readFileSync(briefFileOf(f.root, runs[1], 'security', record.attempt), 'utf8');
  assert.ok(brief.includes(EARLIER) && brief.includes('over the cap of'), 'the brief quotes earlier findings and splits its diff by path');
  const out = normalized(f, runs, { prompt: cli.stdout, brief, review });
  assert.equal(digest(out), BEFORE);
});

test('the per-path diffs joined equal the brief\'s diff under the cap', async t => {
  const f = live(t), paths = [PATH, 'src/list/new.js'];
  await runBatch(f, [ticket('US-01', paths, SENSITIVE)], { [PATH]: '// first\n', 'src/list/new.js': 'export const added = 1;\n' });
  const { brief, made } = f.brief('security'), head = made.batch.productHead;
  const diffs = pathDiffs(f.product, head, paths);
  assert.deepEqual(diffs.map(item => item.path), paths);
  assert.ok(diffs.every(item => item.diff.includes(`+++ b/${item.path}`)), 'each path\'s diff names that path');
  const section = brief.slice(brief.indexOf(`## Diff from ${head}\n\n`) + `## Diff from ${head}\n\n`.length, brief.indexOf('\n\n## Rules to check'));
  assert.equal(section, fenced(diffs.map(item => cutContext(item.diff)).join(''), 'diff'));
});

test('a resumed ticket\'s payload input holds its held patch whole and only this reviewer\'s earlier findings', async t => {
  const { f, held } = await resumedBatch(t, { roles: ['security', 'architect'] });
  const { brief, made } = f.brief('security'), input = inputOf(t, f, made);
  assert.equal(input.tickets.find(item => item.id === 'US-02').resume.patch, readFileSync(join(f.root, held), 'utf8'));
  assert.equal(input.tickets.find(item => item.id === 'US-03').resume, undefined);
  assert.ok(input.earlierFindings.length && input.earlierFindings.every(item => item.reviewer === 'security'), 'every earlier finding is the reviewer\'s');
  assert.deepEqual(input.earlierFindings.map(item => item.id), ['S-US-01-1']);
  const quoted = brief.slice(brief.indexOf(EARLIER), brief.indexOf('\n## Diff from')).split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(input.earlierFindings.map(({ reviewer, ...rest }) => rest), quoted, 'the same findings the internal brief quotes');
});

test('a snapshot read back has makeSnapshot\'s digest, and a changed file changes it', t => {
  const product = temp(t, 'rw-ext-prod-'), team = temp(t, 'rw-ext-team-');
  for (const [path, body] of Object.entries({ 'src/store.js': 'export const list = [];\n', 'src/deep/util.js': 'export const one = 1;\n', 'README.md': '# Product\n' })) {
    mkdirSync(dirname(join(product, path)), { recursive: true }); writeFileSync(join(product, path), body);
  }
  symlinkSync('store.js', join(product, 'src/alias.js'));
  execFileSync('git', ['-C', product, 'init', '-q']);
  const made = snapshotOf(t, product, team), read = readSnapshot({ dir: made.dir, productRoot: product, teamRoot: team });
  assert.deepEqual(read, made);
  assert.ok(made.files.some(item => item.link === 'src/store.js'), 'the link is in the snapshot');
  const file = join(made.dir, 'src/deep/util.js');
  chmodSync(dirname(file), 0o755); chmodSync(file, 0o644); writeFileSync(file, 'export const one = 2;\n');
  const changed = readSnapshot({ dir: made.dir, productRoot: product, teamRoot: team });
  assert.notEqual(changed.digest, made.digest);
  assert.notEqual(changed.files.find(item => item.path === 'src/deep/util.js').digest, made.files.find(item => item.path === 'src/deep/util.js').digest);
});

test('payloadInput\'s result is accepted by externalPayload for a batch with one plain ticket and one resumed ticket', async t => {
  const { f, held } = await resumedBatch(t);
  const { made } = f.brief('security'), input = inputOf(t, f, made);
  // The fixture's pwd prints the product root itself (no trailing slash), which the payload refuses as an exposure.
  assert.deepEqual(externalPayload(input).reasons?.map(reason => reason.code), ['EXPOSURE']);
  const result = externalPayload({ ...input, verification: input.verification.filter(run => run.command !== 'pwd') });
  assert.equal(result.route, 'external', JSON.stringify(result.reasons));
  const text = result.buffer.toString('utf8');
  for (const part of ['### US-02: Ticket US-02', '### US-03: Ticket US-03', 'held/US-02.patch', 'S-US-01-1', `+++ b/${PLAIN}`, 'verified-by-kit', '"readBeyondPrompt"', made.briefDigest])
    assert.ok(text.includes(part), part);
  assert.ok(!text.includes(f.root) && !text.includes(f.product), 'no folder of the machine is in the prompt');
  assert.ok(result.manifest.required.some(entry => entry.source === 'held-patch' && entry.path === 'held/US-02.patch'), 'the held patch is required evidence');
  assert.ok(existsSync(join(f.root, held)));
});
