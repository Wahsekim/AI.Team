// ADR 0012 decisions 17 to 21: what a batch brief gives an external review besides its prompt, with nothing review-brief
// prints or writes changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { REVIEW_FILE, reviewBrief, protocolOf, wrapperReading, fenced, cutContext, DIFF_CAP } from '../src/router-worker/review-brief.mjs';
import { briefFileOf } from '../src/router-worker/review-judge.mjs';
import { openBatch } from '../src/router-worker/batch-record.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { makeSnapshot, readSnapshot, removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { externalPayload } from '../src/router-worker/external-payload.mjs';
import { payloadInput } from '../src/router-worker/external-inputs.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, reportOf, failing, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';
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
  codePassed(f);
  assert.equal(f.resolve().errors, undefined);
  assert.equal(f.commit().errors, undefined);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
}
// Batch 1 holds US-01 by each of `roles`; batch 2 runs US-02, which resumes that work, and US-03, a plain ticket on `plainBody`.
async function resumedBatch(t, { roles = ['security'], plainBody = '// b\n', heldBody = '// first\n', resumedBody = '// first\n// again\n' } = {}) {
  const f = live(t);
  const { open: one } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: heldBody });
  for (const role of roles) role === 'security' ? sealFailing(f, role, SECRET) : sealFailing(f, role, BOUNDARIES, ['US-01']);
  close(f, one.runId);
  const held = `reviews/held/${one.runId}/US-01.patch`;
  const { open: two } = await runBatch(f, [ticket('US-02', [PATH], { resume: held, replan }), ticket('US-03', [PLAIN], SENSITIVE)], { [PATH]: resumedBody, [PLAIN]: plainBody });
  return { f, runs: [one.runId, two.runId], held };
}
function snapshotOf(t, productRoot, teamRoot) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-snap-'))), dir = join(parent, 'review');
  t.after(() => { removeSnapshot(dir); rmSync(parent, { recursive: true, force: true }); });
  return makeSnapshot({ productRoot, teamRoot, dir });
}
// The brief as an external review asks for it: each briefed path's own diff, made with the brief's.
const briefOf = (f, reviewer = 'security') => reviewBrief({ ...f.common, reviewer, pathDiffs: true });
const inputOf = (t, f, made) => payloadInput(made, { instance: f.root, snapshot: snapshotOf(t, f.product, f.root), setting: DEFAULT_SETTING });

// What normalized() names instead, checked first: the record's seal and the brief digest recomputed, and the prompt's size and
// Read ranges covering the brief's lines from the first, each range starting where the one before ends.
function sealedAndCovered({ prompt, brief, record }) {
  const { digest: sealed, ...body } = record, tail = `\nbriefDigest: ${record.briefDigest}\n`;
  assert.equal(sealed, digest(body), 'the review record is sealed over what it holds');
  assert.ok(brief.endsWith(tail) && digest(brief.slice(0, -tail.length)) === record.briefDigest, 'the brief digest is the digest of the brief above its line');
  const lines = brief.split('\n').length - 1, size = /\((\d+) lines, about (\d+) tokens\)/.exec(prompt);
  assert.deepEqual([Number(size?.[1]), Number(size?.[2])], [lines, Math.ceil(Buffer.byteLength(brief) / 4)], 'the prompt states the brief\'s lines and size');
  const ranges = /each Read with limit (\d+), at offsets ([\d, ]+?)(?: and so on to (\d+))?\. /.exec(prompt);
  assert.ok(ranges, 'the prompt gives Read ranges');
  const limit = Number(ranges[1]), listed = ranges[2].split(', ').map(Number), last = ranges[3] === undefined ? listed.at(-1) : Number(ranges[3]);
  assert.ok(limit > 0 && listed.every((offset, i) => offset === 1 + i * limit), `offsets ${listed.join(', ')} step by ${limit} from line 1`);
  assert.ok((last - 1) % limit === 0 && last <= lines && lines < last + limit, `the last range, from ${last}, ends the ${lines}-line brief`);
}
// What review-brief printed and wrote, with what differs between two runs of the same fixture (folders, run ids, head, times, the
// digests over them, and the sizes the prompt gives) and what the kit's own documents and rules supply named instead.
function normalized(f, runs, { prompt, brief, review }) {
  const { batch } = openBatch(f.kit, f.root), record = JSON.parse(review).entries.at(-1);
  sealedAndCovered({ prompt, brief, record });
  const named = (text, part, name) => { assert.ok(text.includes(part), `the brief holds ${name} as the kit read it`); return text.replaceAll(part, `<${name}>`); };
  let text = named(named(brief, protocolOf(f.root).trim(), 'protocol'), wrapperReading(f.root, record.wrapper), 'reading');
  for (const rule of batch.review.rules.filter(item => item.reviewer === 'security')) text = named(text, `${rule.id}: ${rule.text}`, `rule ${rule.id}`);
  const common = value => [[realpathSync(f.base), '<base>'], [f.base, '<base>'], [batch.productHead, '<head>'], ...runs.map((run, i) => [run, `<run ${i + 1}>`]), [record.digest, '<record digest>'], [record.briefDigest, '<brief digest>'],
    ...record.verification.map((run, i) => [run.outputDigest, `<output digest ${i + 1}>`])].reduce((out, [from, to]) => out.replaceAll(from, to), value);
  return { prompt: common(prompt).replace(/\(\d+ lines, about \d+ tokens\)/, '(<lines>, <tokens>)').replace(/each Read with limit \d+, at offsets [\d, ]+/, 'each Read with <ranges>'),
    brief: common(text), review: common(review).replace(record.madeAt, '<made at>') };
}
// The normalized output of review-brief as the kit made it before external inputs were added, with two changes since. 2026-12-26: the
// report shape gives a LOW finding as an object (+187 bytes) and the record holds `lowNamesRule` (+28); without both it is 079a639e.
// 2026-12-26: the report shape says that one defect failing several rules is one finding (+100 bytes); without that text it is e76b2f30.
const BEFORE = 'sha256:926e00cf8eb6fa100ce179cec255fad4b482ac96b8e2dffa0ee15374a6afb216';

test('review-brief prints and records byte for byte what it did before this change', async t => {
  const big = Array.from({ length: 2000 }, (_, i) => `// line ${i + 1} of a large synthetic module\n`).join('');
  const { f, runs } = await resumedBatch(t, { plainBody: big }), findingsFile = join(f.root, 'reviews/findings.jsonl');
  // As a kit that kept no closure wrote the line.
  writeFileSync(findingsFile, f.lines('reviews/findings.jsonl').map(({ closure, ...line }) => JSON.stringify(line) + '\n').join(''));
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
  const { brief, made } = briefOf(f), head = made.batch.productHead, diffs = made.diffs;
  assert.deepEqual(diffs.map(item => item.path), paths);
  assert.ok(diffs.every(item => item.diff.includes(`+++ b/${item.path}`)), 'each path\'s diff names that path');
  const section = brief.slice(brief.indexOf(`## Diff from ${head}\n\n`) + `## Diff from ${head}\n\n`.length, brief.indexOf('\n\n## Rules to check'));
  assert.equal(section, fenced(diffs.map(item => cutContext(item.diff)).join(''), 'diff'));
});

const BIG = Array.from({ length: 2000 }, (_, i) => `// line ${i + 1} of a large synthetic module\n`).join('');
const HELD_MARK = 'HELD-ONLY-MARK-5Z';

test('over the diff cap, a resumed ticket\'s payload input holds its held patch whole and only this reviewer\'s earlier findings', async t => {
  const { f, held } = await resumedBatch(t, { roles: ['security', 'architect'], plainBody: BIG });
  const { brief, made } = briefOf(f), input = inputOf(t, f, made);
  assert.equal(input.tickets.find(item => item.id === 'US-02').resume.patch, readFileSync(join(f.root, held), 'utf8'));
  assert.equal(input.tickets.find(item => item.id === 'US-03').resume, undefined);
  assert.ok(input.earlierFindings.length && input.earlierFindings.every(item => item.reviewer === 'security'), 'every earlier finding is the reviewer\'s');
  assert.deepEqual(input.earlierFindings.map(item => item.id), ['S-US-01-1']);
  const quoted = brief.slice(brief.indexOf(EARLIER), brief.indexOf('\n## Diff from')).split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(input.earlierFindings.map(({ reviewer, ...rest }) => rest), quoted, 'the same findings the internal brief quotes');
  assert.ok(quoted.every(item => item.closure), 'with what closes each');
  const { brief: worker } = openBatch(f.kit, f.root).batch.args.plan[0], sent = externalPayload(input);
  assert.equal(sent.route, 'external', JSON.stringify(sent.reasons));
  assert.ok(worker.includes('A-US-01-1') && worker.includes('S-US-01-1'), 'the worker gets the findings of both roles');
  for (const text of [brief, sent.buffer.toString('utf8')]) assert.ok(text.includes('S-US-01-1') && !text.includes('A-US-01-1'), 'a reviewer\'s input holds no other role\'s finding');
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

test('a snapshot link whose raw target is not the one makeSnapshot writes, or a special file in its folder, is refused', t => {
  const product = temp(t, 'rw-ext-prod-'), team = temp(t, 'rw-ext-team-');
  mkdirSync(join(product, 'src')); writeFileSync(join(product, 'src/store.js'), 'export const list = [];\n'); symlinkSync('store.js', join(product, 'src/alias.js'));
  execFileSync('git', ['-C', product, 'init', '-q']);
  const made = snapshotOf(t, product, team), read = () => readSnapshot({ dir: made.dir, productRoot: product, teamRoot: team }), alias = join(made.dir, 'src/alias.js');
  chmodSync(dirname(alias), 0o755);
  rmSync(alias); symlinkSync('missing/../store.js', alias);
  assert.throws(read, /link/);
  rmSync(alias); symlinkSync('store.js', alias);
  assert.deepEqual(read(), made, 'the link makeSnapshot wrote reads back as made');
  execFileSync('mkfifo', [join(made.dir, 'src/pipe')]);
  assert.throws(read, /special file/);
});

const heldEntries = result => result.manifest.required.filter(entry => entry.source === 'held-patch').map(entry => entry.path);

test('under the diff cap, payloadInput\'s result is accepted by externalPayload and holds no held patch, which the brief does not name', async t => {
  const { f, held } = await resumedBatch(t, { heldBody: `// ${HELD_MARK}\n`, resumedBody: '// again\n' });
  assert.ok(readFileSync(join(f.root, held), 'utf8').includes(HELD_MARK), 'the held patch holds the marker the resumed work removed');
  const { brief, made } = briefOf(f), input = inputOf(t, f, made);
  assert.ok(!brief.includes(held), 'the internal brief does not name the held patch under the cap');
  // The fixture's pwd prints the product root itself, which the payload shows as `.`.
  const result = externalPayload(input);
  assert.equal(result.route, 'external', JSON.stringify(result.reasons));
  const text = result.buffer.toString('utf8');
  for (const part of ['### US-02: Ticket US-02', '### US-03: Ticket US-03', 'S-US-01-1', `+++ b/${PLAIN}`, 'verified-by-kit', '"readBeyondPrompt"', made.briefDigest])
    assert.ok(text.includes(part), part);
  assert.ok(!text.includes(HELD_MARK) && !text.includes('held/US-02.patch'), 'the held patch is not in the prompt');
  assert.ok(!text.includes(f.root) && !text.includes(f.product), 'no folder of the machine is in the prompt');
  assert.deepEqual(heldEntries(result), [], 'no held patch is required evidence');
  assert.ok(existsSync(join(f.root, held)));
});

test('over the diff cap, the held patch the brief names is in the payload and its manifest', async t => {
  const { f, held } = await resumedBatch(t, { heldBody: `// ${HELD_MARK}\n`, resumedBody: '// again\n', plainBody: BIG });
  const { brief, made } = briefOf(f);
  assert.ok(brief.includes(held), 'the internal brief names the held patch over the cap');
  const result = externalPayload(inputOf(t, f, made));
  assert.equal(result.route, 'external', JSON.stringify(result.reasons));
  assert.ok(result.buffer.toString('utf8').includes(HELD_MARK), 'the held patch is in the prompt');
  assert.deepEqual(heldEntries(result), ['held/US-02.patch']);
});

test('two resumed tickets whose diffs cross the cap only together each send their held patch', async t => {
  const f = live(t), second = 'src/list/c.js', half = name => Array.from({ length: 1000 }, (_, i) => `// ${name} line ${i + 1} of resumed work\n`).join('');
  const { open: one } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-04', [second], SENSITIVE)], { [PATH]: '// HELD-MARK-A\n', [second]: '// HELD-MARK-B\n' });
  const first = f.brief('security');
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  const report = failing(failing(reportOf(first), 'US-01', SECRET), 'US-04', SECRET);
  assert.equal(f.judge('security', transcriptOf(f, first, { report })).outcome, 'accepted');
  close(f, one.runId);
  const resume = id => ({ resume: `reviews/held/${one.runId}/${id}.patch`, replan });
  await runBatch(f, [ticket('US-02', [PATH], resume('US-01')), ticket('US-05', [second], resume('US-04'))], { [PATH]: half('a'), [second]: half('b') });
  const { made } = briefOf(f), whole = made.diffs.map(item => item.diff);
  assert.ok(whole.every(diff => fenced(cutContext(diff), 'diff').length <= DIFF_CAP) && fenced(cutContext(whole.join('')), 'diff').length > DIFF_CAP, 'each diff fits the cap alone, not together');
  const result = externalPayload(inputOf(t, f, made));
  assert.equal(result.route, 'external', JSON.stringify(result.reasons));
  const text = result.buffer.toString('utf8');
  assert.ok(text.includes('HELD-MARK-A') && text.includes('HELD-MARK-B'), 'both held patches are in the prompt');
  assert.deepEqual(heldEntries(result).sort(), ['held/US-02.patch', 'held/US-05.patch']);
});

// A ticket whose generated files are briefed but not flagged: the evidence check verifies only flagged content.
const GENERATED = { 'src/gen/b.js': '// ORIGINAL-B\n', 'src/gen/alias.js': { link: 'b.js' }, 'src/gen/run.sh': '#!/bin/sh\necho run\n' };
test('the payload input holds the diffs made with the brief, not the product as it is later', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [], generated: ['src/gen/**'] }));
  await runBatch(f, [ticket('US-01', [PATH, ...Object.keys(GENERATED)], SENSITIVE)], { [PATH]: '// first\n', ...GENERATED });
  const { made } = briefOf(f);
  assert.equal(made.errors, undefined);
  assert.deepEqual(made.tickets[0].flaggedFiles, [PATH], 'the generated files are briefed, not flagged');
  writeFileSync(join(f.product, 'src/gen/b.js'), '// CHANGED-AFTER-BRIEF\n');
  rmSync(join(f.product, 'src/gen/alias.js')); symlinkSync('LINK-AFTER-BRIEF', join(f.product, 'src/gen/alias.js'));
  chmodSync(join(f.product, 'src/gen/run.sh'), 0o755);
  const diffs = Object.fromEntries(inputOf(t, f, made).diffs.map(item => [item.path, item.diff])), all = Object.values(diffs).join('');
  assert.ok(diffs['src/gen/b.js'].includes('+// ORIGINAL-B') && diffs['src/gen/alias.js'].includes('+b.js') && diffs['src/gen/run.sh'].includes('new file mode 100644'), 'the original diffs');
  for (const changed of ['CHANGED-AFTER-BRIEF', 'LINK-AFTER-BRIEF', '100755']) assert.ok(!all.includes(changed), changed);
});

test('a listed ADR is read only when it is a regular file inside the team or its kit', async t => {
  const f = live(t), marker = 'TEAM-LEDGER-MARK-8R';
  await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: '// first\n' });
  const { made } = briefOf(f), outside = temp(t, 'rw-ext-outside-');
  mkdirSync(join(f.root, 'decisions'), { recursive: true });
  writeFileSync(join(f.root, 'decisions/0001-regular.md'), '# ADR 0001: regular\n');
  writeFileSync(join(f.root, 'ledger-synthetic.md'), `${marker}\n`);
  symlinkSync('../ledger-synthetic.md', join(f.root, 'decisions/0002-link.md'));
  writeFileSync(join(outside, 'notes.md'), `${marker}\n`); symlinkSync(outside, join(f.root, 'decisions-linked'));
  const listed = adrs => inputOf(t, f, { ...made, adrs });
  assert.deepEqual(listed(['decisions/0001-regular.md', 'kit/decisions/0000-template.md']).adrs.map(adr => adr.text),
    ['# ADR 0001: regular\n', readFileSync(join(f.kit, 'decisions/0000-template.md'), 'utf8')]);
  for (const path of ['decisions/0002-link.md', 'decisions-linked/notes.md'])
    assert.throws(() => listed([path]), error => /not deliverable/.test(error.message) && !error.message.includes(marker), path);
  assert.throws(() => inputOf(t, f, { ...made, diffs: undefined }), /not deliverable/, 'a brief made without its per-path diffs gives nothing to send');
  const held = patch => inputOf(t, f, { ...made, tickets: [{ ...made.tickets[0], resume: { patch, paths: [PATH] } }] });
  assert.equal(held('decisions/0001-regular.md').tickets[0].resume.patch, '# ADR 0001: regular\n', 'a held patch is read as a regular file of the team');
  for (const path of ['decisions/0002-link.md', 'decisions-linked/notes.md'])
    assert.throws(() => held(path), error => /not deliverable/.test(error.message) && !error.message.includes(marker), `held patch ${path}`);
});
