// ADR 0011, amendment of 2026-12-22: a Router/Worker team that went live before the kit had a code reviewer gets one from
// scripts/install-code-reviewer.mjs, and the commits made outside the kit before it are recorded as not reviewed by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, existsSync, mkdtempSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { put } from '../src/router-worker/code-reviewer.mjs';
import { fixture, git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, runBatch, edits, transcriptOf, withoutCode, setStart } from './fixtures/router-worker/review.mjs';

const WRAPPER = '.claude/agents/tag-list-fixture-code.md', MODE = 'profiles/team-mode.json', ROSTER = 'agents/roster.md', LIST = 'config/router-worker/review.json';
const OWN = ['agents/code.md', WRAPPER, ROSTER, MODE];
const readJSON = path => JSON.parse(readFileSync(path, 'utf8')), writeJSON = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

// A live team as a kit without the code reviewer installed it, with that kit's list of reviewers: no role file, wrapper, roster row or staffing for `code`.
function twoReviewers(t) {
  const shipped = live(t), listed = shipped.read(`kit/${LIST}`), f = withoutCode(shipped), fresh = Object.fromEntries(OWN.map(path => [path, f.read(path)])), mode = JSON.parse(fresh[MODE]);
  const without = ({ code: _, ...rest }) => rest, spec = { ...mode.spec, governance: without(mode.spec.governance) };
  rmSync(join(f.root, 'agents/code.md')); rmSync(join(f.root, WRAPPER));
  writeFileSync(join(f.root, ROSTER), fresh[ROSTER].split('\n').filter(line => !line.startsWith('| code |')).join('\n'));
  writeJSON(join(f.root, MODE), { ...mode, staffing: without(mode.staffing), spec, specDigest: digest(spec), ownFiles: mode.ownFiles.filter(path => path !== WRAPPER) });
  return { ...f, fresh, listed, run: (...flags) => run(f.kit, f.root, ...flags) };
}
function run(kit, root, ...flags) {
  const ran = spawnSync(process.execPath, [join(kit, 'scripts/install-code-reviewer.mjs'), ...flags, root], { encoding: 'utf8' });
  assert.equal(ran.stderr, '');
  return { code: ran.status, out: ran.stdout };
}
const validated = f => { const ran = spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8' }); assert.equal(ran.status, 0, ran.stdout.split('\n').filter(line => /^(FAIL|RESULT)/.test(line)).join('\n')); };
// The kit of the instance at a version whose list of reviewers names `code`.
const codeIsReviewer = f => writeFileSync(join(f.kit, LIST), f.listed);
const briefFor = (f, reviewer, ...more) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'outside-brief', '--reviewer', reviewer, '--instance', f.root, ...more], { encoding: 'utf8' });
const briefByKit = (f, ...more) => briefFor(f, 'code', ...more);
const briefed = f => readJSON(join(f.root, 'rw-outside-review-code.json')).entries.at(-1).tickets.flatMap(item => item.shas);
function byHand(f, path) {
  writeFileSync(join(f.product, path), `// ${path}\n`); git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`);
  return git(f.product, 'rev-parse', 'HEAD').trim();
}
async function committed(f, id, path) {
  const { open } = await runBatch(f, [ticket(id, [path])], edits([path]));
  assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  return open;
}

test('the script gives a two-reviewer team the files a fresh installation writes; the validator passes, and a second run changes nothing', t => {
  const f = twoReviewers(t), before = f.tree(), planned = f.run('--check');
  assert.equal(planned.code, 0, planned.out);
  for (const path of [...OWN, 'reviews/outside.jsonl']) assert.match(planned.out, new RegExp(`^PLAN - ${path.replaceAll('.', '\\.')}`, 'm'));
  assert.equal(f.tree(), before, '--check writes nothing');
  const done = f.run(); assert.equal(done.code, 0, done.out);
  assert.equal(done.out.replaceAll('DONE - ', 'PLAN - '), planned.out, 'it writes what --check said');
  for (const path of ['agents/code.md', ROSTER]) assert.equal(f.read(path), f.fresh[path], path);
  assert.match(f.read(WRAPPER), /role added by kit\/scripts\/install-code-reviewer\.mjs\. Work only from a frozen assignment/);
  assert.equal(f.read(WRAPPER).replace('role added by kit/scripts/install-code-reviewer.mjs', 'confirmed by the owner at its install'), f.fresh[WRAPPER]);
  assert.deepEqual(JSON.parse(f.read(MODE)), JSON.parse(f.fresh[MODE]));
  validated(f);
  const after = f.tree(), again = f.run();
  assert.deepEqual([again.code, again.out], [0, 'SKIP - code reviewer: already staffed\n']); assert.equal(f.tree(), after);
});

test('the new role copies the model and reasoning the roster gives Security now, and takes the place of a dormant row', t => {
  const f = twoReviewers(t);
  writeFileSync(join(f.root, ROSTER), f.read(ROSTER).replace(/^(\| security \|.*\| )sonnet \| medium( \| active \|)$/m, '$1opus | high$2\n| code | agents/code.md | — (pending governance staffing) | owner-selected | owner-selected | dormant |'));
  assert.equal(f.run().code, 0);
  assert.deepEqual(f.read(ROSTER).split('\n').filter(line => line.startsWith('| code |')), [`| code | agents/code.md | ${WRAPPER} | opus | high | active |`]);
  assert.match(f.read(WRAPPER), /^model: "opus"\neffort: "high"$/m);
});

test('a run that died half-way is completed by the next one, with one line for the commits before', t => {
  const f = twoReviewers(t), mode = f.read(MODE);
  assert.equal(f.run().code, 0);
  writeFileSync(join(f.root, MODE), mode); rmSync(join(f.root, WRAPPER));
  const again = f.run(); assert.equal(again.code, 0, again.out);
  assert.deepEqual(JSON.parse(f.read(MODE)), JSON.parse(f.fresh[MODE])); assert.ok(existsSync(join(f.root, WRAPPER)));
  assert.equal(f.lines('reviews/outside.jsonl').length, 1);
});

const refused = (f, why) => {
  const before = f.tree();
  for (const flags of [['--check'], []]) {
    const { code, out } = f.run(...flags);
    assert.equal(code, 1, out); assert.match(out, why); assert.match(out, /Nothing was written\n$/);
  }
  assert.equal(f.tree(), before, 'a refused run writes nothing');
};

test('the script refuses while a batch is open or in review, or a review between batches is open', async t => {
  const f = twoReviewers(t);
  assert.equal((await f.before(batchOf(ticket('T-01', ['src/one.js'])))).errors, undefined);
  refused(f, /a batch is open/);
  assert.equal(abortBatch(f.common).errors, undefined);
  await runBatch(f, [ticket('T-02', ['src/session.js'])], edits(['src/session.js']));
  assert.equal(f.brief('security').errors, undefined); assert.equal(f.state(), 'review');
  refused(f, /a batch is open/);
  assert.equal(abortBatch(f.common).errors, undefined);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-qfd');
  const sha = byHand(f, 'token.js');
  assert.equal(briefFor(f, 'security', '--commit', sha).status, 0);
  refused(f, /a review is open/);
});

for (const [name, spoil, why] of [
  ['a role file of the team\'s own', f => writeFileSync(join(f.root, 'agents/code.md'), '# Code\n\n## Base Agent\n\nA delivery role.\n'), /agents\/code\.md already exists with other content/],
  ['a wrapper of the team\'s own', f => writeFileSync(join(f.root, WRAPPER), '---\nname: "tag-list-fixture-code"\n---\n'), /\.claude\/agents\/tag-list-fixture-code\.md already exists with other content/],
  ['a roster row of the team\'s own', f => writeFileSync(join(f.root, ROSTER), f.read(ROSTER) + '| code | agents/coder.md | .claude/agents/coder.md | opus | high | active |\n'), /agents\/roster\.md already has another row for the role code/],
  ['a Security row that cannot be read', f => writeFileSync(join(f.root, ROSTER), f.read(ROSTER).replace(/^\| security \|.*\n/m, '')), /the row of security in agents\/roster\.md cannot be read/],
  ['a review file that was changed', f => { byHand(f, 'token.js'); writeFileSync(join(f.root, 'reviews/outside.jsonl'), '{"stage":"outside-review"}\n{}\n'); }, /reviews\/outside\.jsonl was changed/],
]) test(`the script refuses ${name} and names the file`, t => { const f = twoReviewers(t); if (name.includes('review file')) spawnSync('mkdir', ['-p', join(f.root, 'reviews')]); spoil(f); refused(f, why); });

test('an earlier team and a kit checkout are left alone, and the script says so', t => {
  const f = fixture(t, { specialist: true }), before = f.tree();
  assert.deepEqual(run(f.kit, f.root), { code: 0, out: 'SKIP - code reviewer: this is an earlier team, not a Router/Worker one; its owner switches it with team-mode.mjs switch rw REQUEST.json and it gets this reviewer then, or with switch rw alone when holiday/router-worker holds a packed team; run this script after that one\n' });
  assert.equal(f.tree(), before);
  assert.deepEqual(run(f.kit, f.kit), { code: 0, out: 'SKIP - code reviewer: this is a kit checkout, not an instance\n' });
});

test('the first outside brief for the code reviewer holds only commits made after the script ran; the earlier ones are said to be unreviewed everywhere, and can still be named', async t => {
  // Such a team went live under a kit that recorded no start.
  const f = setStart(twoReviewers(t), undefined), oldest = byHand(f, 'oldest.js');
  const open = await committed(f, 'T-01', 'src/one.js'), early = byHand(f, 'early.js');
  assert.equal(f.run().code, 0);
  const [line] = f.lines('reviews/outside.jsonl');
  assert.deepEqual([line.reviewer, line.outcome, line.reviewed, line.counted, line.productHead, line.passed, line.scope], ['code', 'before-reviewer', false, [early], early, [], []]);
  const said = f.ledger().split('\n').find(text => /OUTSIDE REVIEW outside-\S+ code /.test(text));
  assert.match(said, new RegExp(`code NOT REVIEWED: the commits made outside the kit up to ${early.slice(0, 8)} \\(1 known\\) predate this reviewer; it read none of them and passed none\\.$`));
  codeIsReviewer(f);
  const none = briefByKit(f);
  assert.notEqual(none.status, 0); assert.match(none.stderr + none.stdout, /or predates code and was not reviewed by it/);
  const late = byHand(f, 'late.js');
  assert.equal(briefByKit(f).status, 0); assert.deepEqual(briefed(f), [late]);
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(briefByKit(f, '--commit', early).status, 0); assert.deepEqual(briefed(f), [late, early], 'the PM may still ask for one by name');
  assert.equal(abortBatch(f.common).errors, undefined);
  writeFileSync(join(f.root, 'batches', open.runId, 'batch.json'), 'not json');
  assert.equal(briefByKit(f).status, 0);
  assert.deepEqual([briefed(f), briefed(f).includes(oldest)], [[late], false], 'where the newest batch ended is not known: the commits before the line stay out');
});

test('until the kit lists the code reviewer, a team that has it runs a batch with its two reviewers as before', async t => {
  const f = twoReviewers(t); assert.equal(f.run().code, 0);
  const { open, after } = await runBatch(f, [ticket('T-01', ['src/session.js']), ticket('T-02', ['src/plain.js'])], edits(['src/session.js', 'src/plain.js']));
  assert.deepEqual([open.review.reviewers, Object.keys(open.reviewWrappers), Object.keys(after.reviews)], [['security', 'architect'], ['security', 'architect'], ['security']]);
  assert.equal(f.judge('security', transcriptOf(f, f.brief('security'))).outcome, 'accepted');
  assert.equal(f.resolve().errors, undefined);
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors)); assert.equal(done.commits.length, 2);
  validated(f);
});

test('an external setting whose roles do not name the code reviewer is never changed: once the kit lists the reviewer, the script says its reviews run internally', t => {
  const f = twoReviewers(t), path = join(f.root, 'profiles/external-reviewer.json');
  writeJSON(path, { schemaVersion: 1, enabled: true, roles: ['security', 'architect'], timeoutSeconds: 900, maxPromptBytes: 400000 });
  const kept = readFileSync(path, 'utf8');
  assert.doesNotMatch(f.run().out, /external-reviewer/);
  codeIsReviewer(f);
  assert.match(f.run().out, /^SKIP - code reviewer: already staffed\nNOTE - profiles\/external-reviewer\.json: roles does not name code, so its reviews run internally/);
  assert.equal(readFileSync(path, 'utf8'), kept);
});

test('pin-kit.sh installs the code reviewer, also when the pin is unchanged; a refusal is printed and the pin goes on', t => {
  const f = twoReviewers(t), pin = (...flags) => { const ran = spawnSync('bash', [join(f.kit, 'scripts/pin-kit.sh'), ...flags, f.root], { encoding: 'utf8' }); return { code: ran.status, out: ran.stdout + ran.stderr }; };
  codeIsReviewer(f);
  git(f.kit, 'init', '-q'); git(f.kit, 'add', '-A'); git(f.kit, 'commit', '-q', '-m', 'kit');
  writeFileSync(join(f.root, 'agents/code.md'), '# Another role\n');
  const refusedPin = pin(); assert.equal(refusedPin.code, 0, refusedPin.out);
  assert.match(refusedPin.out, /FAIL - code reviewer: agents\/code\.md already exists[^]*WARN - code reviewer: not installed; the pin goes on\.[^]*RESULT: KIT-PINNED/);
  rmSync(join(f.root, 'agents/code.md'));
  const dry = pin('--dry-run'); assert.match(dry.out, /PLAN - agents\/code\.md/); assert.ok(!existsSync(join(f.root, 'agents/code.md')));
  const done = pin(); assert.equal(done.code, 0, done.out); assert.match(done.out, /DONE - agents\/code\.md[^]*RESULT: KIT-PIN-UNCHANGED/);
  validated(f);
});

test('a file that appears after the plan is left as it is, where the script meant to create one', t => {
  const dir = mkdtempSync(join(tmpdir(), 'code-reviewer-put-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'role.md'), 'theirs');
  assert.throws(() => put(dir, 'role.md', 'ours', true), /role\.md appeared while this ran and was left as it is/);
  assert.equal(readFileSync(join(dir, 'role.md'), 'utf8'), 'theirs');
  put(dir, 'new/role.md', 'ours', true); put(dir, 'role.md', 'replaced');
  assert.deepEqual([readFileSync(join(dir, 'new/role.md'), 'utf8'), readFileSync(join(dir, 'role.md'), 'utf8'), readdirSync(dir).sort()], ['ours', 'replaced', ['new', 'role.md']]);
});

test('a ledger whose last line has no line end keeps that line whole when the script appends to it', t => {
  const f = twoReviewers(t), outside = join(f.root, 'reviews/outside.jsonl'), ledger = join(f.root, 'pm-decisions.md');
  const body = { schemaVersion: 1, stage: 'outside-review', id: 'outside-earlier', reviewer: 'security', outcome: 'nothing-to-review', counted: [], passed: [], at: '2026-01-01T00:00:00.000Z' };
  mkdirSync(join(f.root, 'reviews'), { recursive: true });
  writeFileSync(outside, JSON.stringify({ ...body, digest: digest(body) }));
  writeFileSync(ledger, `${existsSync(ledger) ? readFileSync(ledger, 'utf8').trimEnd() : '# Decisions'}\nlast line by hand`);
  const ran = f.run();
  assert.equal(ran.code, 0, ran.out);
  const lines = readFileSync(outside, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => [line.reviewer, line.outcome]), [['security', 'nothing-to-review'], ['code', 'before-reviewer']]);
  assert.match(readFileSync(ledger, 'utf8'), /\nlast line by hand\n\d{4}-\d\d-\d\d OUTSIDE REVIEW /);
});
