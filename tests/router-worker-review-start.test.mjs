// The commit a team answers for reviews from: a commit made by hand after it, before the first batch too, is an outside commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { outsideNow } from '../src/router-worker/outside-commits.mjs';
import { headAtStart } from '../src/router-worker/lease.mjs';
import { outsideBrief, judgeOutside, periodicDue } from '../src/router-worker/review-periodic.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';
import { git, fixture } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, codeReviewed, setStart } from './fixtures/router-worker/review.mjs';

stayAwake();

const PROFILE = 'profiles/team-mode.json';
const profileOf = f => JSON.parse(f.read(PROFILE));
function team(t) {
  const f = live(t);
  return { ...f, outsideBrief: (reviewer, commits) => outsideBrief({ ...f.common, reviewer, ...(commits ? { commits } : {}) }),
    outside: (reviewer, transcript) => judgeOutside({ ...f.common, reviewer, transcript, projectsRoot: f.projectsRoot }) };
}
const headOf = f => git(f.product, 'rev-parse', 'HEAD').trim();
function byHand(f, path) {
  mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), `// ${path} by hand\n`);
  git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`);
  return headOf(f);
}
async function committed(f, id, path) {
  const { open } = await runBatch(f, [ticket(id, [path])], edits([path]));
  codeReviewed(f); const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  return open;
}
const next = f => f.before(batchOf(ticket('US-99', ['src/next.js'])));
const countedBy = made => { assert.equal(made.errors, undefined, JSON.stringify(made.errors)); return made.record.counted; };

test('a commit made by hand before the first batch is found by the plain outside brief, before that batch and after it, and counts for the periodic review', async t => {
  const f = team(t), hand = byHand(f, 'migrations/first.sql');
  assert.deepEqual(countedBy(f.outsideBrief('security')), [hand], 'the commit the team stood on is not its to review');
  assert.equal(abortBatch(f.common).errors, undefined);
  const open = await committed(f, 'US-01', 'src/one.js');
  assert.deepEqual(open.outsideCommits.commits, [hand], '"before" names the commit');
  assert.match(f.ledger(), new RegExp(`COMMITS MADE OUTSIDE THE KIT \\(owner spot review\\): 1 commit\\(s\\) on work since the team went live at [0-9a-f]{8} \\(${hand.slice(0, 8)}\\)`));
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due, []);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `2`'));
  assert.deepEqual(periodicDue({ instance: f.root, reviewers: ['security'], kit: f.kit }).due, [{ reviewer: 'security', pending: 2 }]);
  const made = f.outsideBrief('security');
  assert.deepEqual(countedBy(made), [hand]);
  assert.equal(f.outside('security', transcriptOf(f, made)).outcome, 'accepted');
});

test('a commit made by hand on a new branch before its first batch is found; a kit commit of the earlier branch and a commit an earlier batch named are not named again', async t => {
  const f = team(t), first = byHand(f, 'migrations/first.sql');
  await committed(f, 'US-01', 'src/one.js');
  git(f.product, 'checkout', '-q', '-b', 'later'); const second = byHand(f, 'migrations/second.sql');
  assert.deepEqual(countedBy(f.outsideBrief('security')), [first, second], 'neither is reviewed yet');
  assert.equal(abortBatch(f.common).errors, undefined);
  const open = await next(f);
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.outsideCommits.commits, [second]);
});

test('a start point that left the branch: the commits that replaced it are counted; with no history in common every command that counts refuses and gives the way out', async t => {
  const f = team(t);
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'the start'); setStart(f, { commit: headOf(f) });
  git(f.product, 'commit', '-q', '--amend', '--allow-empty', '-m', 'the start, amended'); const amended = headOf(f), hand = byHand(f, 'migrations/first.sql');
  assert.deepEqual(countedBy(f.outsideBrief('security')), [amended, hand]);
  assert.equal(abortBatch(f.common).errors, undefined);
  git(f.product, 'checkout', '-q', '--orphan', 'rewritten'); git(f.product, 'commit', '-q', '-m', 'one new root'); const root = headOf(f), after = byHand(f, 'migrations/second.sql');
  for (const reason of [refusal(f.outsideBrief('security')).reason, refusal(await next(f)).reason])
    assert.match(reason, /went live at \([0-9a-f]{8}\) shares no history with the branch.*reviewsFrom\.commit in profiles\/team-mode\.json/);
  setStart(f, { commit: root });
  assert.deepEqual(countedBy(f.outsideBrief('security')), [after], 'the way out works');
  assert.equal(abortBatch(f.common).errors, undefined);
  setStart(f, { commit: 'main' });
  assert.match(refusal(f.outsideBrief('security')).reason, /reviewsFrom in profiles\/team-mode\.json is damaged or cannot be read/);
});

test('a team with no recorded start is told once, by before, which commits the kit cannot vouch for and how to have them reviewed', async t => {
  const f = team(t); setStart(f, undefined);
  const early = byHand(f, 'migrations/first.sql');
  assert.match(refusal(f.outsideBrief('security')).reason, /No commit made outside the kit is left/, 'its history is not reviewed unasked');
  const open = await committed(f, 'US-01', 'src/one.js'), said = open.notVouchedFor;
  assert.deepEqual([said.branch, said.upTo, open.outsideCommits.commits], ['work', early, null]);
  assert.match(said.note, new RegExp(`cannot vouch for.*${early.slice(0, 8)}.*outside-brief --reviewer <reviewer> --commit <sha> --instance <instance-root>`));
  const lines = () => f.ledger().match(/COMMITS NOT VOUCHED FOR/g) ?? [];
  assert.equal(lines().length, 1);
  const again = await next(f);
  assert.equal(again.errors, undefined, JSON.stringify(again.errors));
  assert.deepEqual([again.notVouchedFor, lines().length], [undefined, 1], 'said once');
});

test('the receipt of before carries what the kit cannot vouch for; a team with a recorded start gets no such note', async t => {
  const f = live(t, { commands: ['pwd'] });
  const file = join(f.base, 'batch.json'); writeFileSync(file, JSON.stringify({ ...batchOf(ticket('US-01', ['src/one.js'])), verificationCommands: ['pwd'] }));
  const receipt = () => { const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root, '--receipt'], { ...AS_SESSION, encoding: 'utf8' }); assert.equal(run.status, 0, run.stdout + run.stderr); return JSON.parse(run.stdout); };
  assert.equal(receipt().notVouchedFor, undefined);
  assert.equal(abortBatch(f.common).errors, undefined);
  setStart(f, undefined);
  assert.match(receipt().notVouchedFor, /cannot vouch for/);
});

test('the start is the commit the product was on at the switch, and a packed team comes back with the start it had', t => {
  const f = fixture(t, { specialist: true }), head = headOf(f);
  assert.equal(f.apply().errors, undefined);
  const start = profileOf(f).reviewsFrom;
  assert.equal(start.commit, head);
  assert.equal(f.apply('specialist', {}).errors, undefined);
  byHand(f, 'migrations/between.sql');
  assert.equal(f.apply('router-worker', {}).errors, undefined);
  assert.deepEqual(profileOf(f).reviewsFrom, start, 'a commit made while the team was packed is counted');
});

test('a product with no commit when the team went live: every commit is the team\'s to have reviewed', async t => {
  const f = fixture(t); git(f.product, 'checkout', '-q', '--orphan', 'work'); git(f.product, 'rm', '-q', '-r', '-f', '.');
  const done = f.apply(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(profileOf(f).reviewsFrom.commit, null);
  const first = byHand(f, 'src/first.js'), second = byHand(f, 'src/second.js');
  assert.deepEqual(outsideNow(f.root, f.product), { since: { runId: null, commit: null }, commits: [first, second], count: 2 });
});

test('a commit made before the first batch and amended while its outside review is open is read through its replacement, with no commit named', async t => {
  const f = team(t), lost = byHand(f, 'migrations/first.sql');
  assert.deepEqual(countedBy(f.outsideBrief('security')), [lost]);
  writeFileSync(join(f.product, 'migrations/first.sql'), 'amended\n'); git(f.product, 'commit', '-q', '-a', '--amend', '-m', 'amended');
  assert.deepEqual(countedBy(f.outsideBrief('security')), [headOf(f)]);
});

// `git` first on the PATH fails when `pattern` is in its arguments, from the `nth` such call on.
function failing(t, f, pattern, nth) {
  const dir = join(f.base, `git-${nth}-${pattern.replace(/\W/g, '')}`), real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim(), path = process.env.PATH;
  mkdirSync(dir); writeFileSync(join(dir, 'git'), `#!/bin/sh\ncase "$*" in *'${pattern}'*) echo x >> '${dir}/calls'; [ $(wc -l < '${dir}/calls') -ge ${nth} ] && { echo 'fatal: made to fail' >&2; exit 1; };; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${path}`; const restore = () => { process.env.PATH = path; }; t.after(restore);
  return { restore, calls: () => readFileSync(join(dir, 'calls'), 'utf8').length / 2 };
}
for (const pattern of ['rev-list --reverse', 'merge-base']) test(`a "${pattern}" that fails while before freezes the commits refuses it, and the next before finds every commit`, async t => {
  const f = team(t); setStart(f, { commit: headOf(f) }); const hand = byHand(f, 'src/plain.js');
  const probe = failing(t, f, pattern, 99); outsideNow(f.root, f.product); const each = probe.calls(); probe.restore();
  const broken = failing(t, f, pattern, each + 1), refused = refusal(await next(f)); broken.restore();
  assert.match(refused.reason, /made outside the kit cannot be counted \(.*made to fail.*\), and none may go uncounted/);
  const open = await next(f); assert.equal(open.errors, undefined, JSON.stringify(open.errors)); assert.deepEqual(open.outsideCommits.commits, [hand]);
});

test('a start that is no text is damaged, also when it reads as a commit id', t => {
  const f = team(t); setStart(f, { commit: [headOf(f)] });
  assert.match(refusal(f.outsideBrief('security')).reason, /reviewsFrom in profiles\/team-mode\.json is damaged or cannot be read/);
});

test('a head Git cannot read is no product without commits: the start is not recorded as none', t => {
  const f = team(t), was = headOf(f); assert.equal(headAtStart(f.product), was);
  const broken = failing(t, f, 'status', 1); assert.throws(() => headAtStart(f.product), /cannot tell the commit the product is on/); broken.restore();
  git(f.product, 'checkout', '-q', '--orphan', 'empty'); assert.equal(headAtStart(f.product), null);
});

test('a mode file that cannot be read is no team without a start: its commits are not counted as none', t => {
  const f = team(t); setStart(f, { commit: headOf(f) }); byHand(f, 'src/plain.js'); const counted = outsideNow(f.root, f.product).commits.length; assert.equal(counted, 1);
  for (const broken of ['{"mode": ', null]) {
    if (broken === null) rmSync(join(f.root, PROFILE)); else writeFileSync(join(f.root, PROFILE), broken);
    const { commits, reason } = outsideNow(f.root, f.product); assert.equal(commits, null); assert.match(reason, /cannot be read/);
  }
});
