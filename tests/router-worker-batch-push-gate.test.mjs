// The product's push-gate check, declared by the team and run by commit on the commits it is about to make, and by review-brief before a reviewer is briefed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, refusal, runBatch, changed, batchOf, transcriptOf, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';
import { leaseHolder, endsReview } from './fixtures/router-worker/lease-holder.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';
import { runGate } from '../src/router-worker/push-gate.mjs';
import { acquireLease, releaseLease } from '../src/router-worker/lease.mjs';
import { REVIEW_FILE } from '../src/router-worker/batch-files.mjs';

const GATE = 'sh ci/scan.sh', GATE_PATHS = ['ci/scan.sh'];
// A fake scanner of the commit range, as a pipeline runs one: it fails when a commit of BASE..HEAD adds the marker.
const SCANNER = ['#!/bin/sh', 'echo "range $BASE..$HEAD"', 'git log --format=%s "$BASE..$HEAD"', 'cat src/app.js',
  'if git log -p "$BASE..$HEAD" | grep -q "LEAK-""MARKER"; then echo "finding: a secret in the range" >&2; exit 3; fi',
  // A verdict that changes with no change of the scanner's files, as a rule database updated upstream does.
  'if [ -f "$(git rev-parse --git-common-dir)/../../scan-fails" ]; then echo "finding: a rule added upstream" >&2; exit 5; fi', ''].join('\n');
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const setLimits = (f, limits) => {
  const proposal = proposeLimits({ ...f.common, limits });
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors));
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposal.digest, atTerminal: true }).errors, undefined);
};
const worktreesOf = product => git(product, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));
const leftovers = product => worktreesOf(product).filter(path => basename(path).startsWith('rw-push-gate-'));

function seeded(t) {
  const f = live(t);
  write(f.product, 'ci/scan.sh', SCANNER); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'seed');
  return { ...f, head: () => git(f.product, 'rev-parse', 'HEAD').trim(), worktrees: () => worktreesOf(f.product).length };
}
// `afterReview`: the owner declares the check only once the batch is reviewed; one declared earlier refuses the review's brief first.
async function gated(t, text, { afterReview = false } = {}) {
  const f = seeded(t), declare = () => setLimits(f, { pushGateCheck: GATE, pushGatePaths: GATE_PATHS });
  if (!afterReview) declare();
  const start = f.head(), { after } = await runBatch(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': text });
  assert.equal(after.commits.length, 1, JSON.stringify(after.findings));
  codeReviewed(f);
  if (afterReview) declare();
  return { ...f, start };
}

test('a finding in the planned commits holds the commit with its own code and one bounded tail, and HEAD does not move', async t => {
  const f = await gated(t, 'token = "LEAK-MARKER"\n', { afterReview: true });
  const held = refusal(f.commit());
  assert.equal(held?.code, 'PUSH_GATE_FAILED', JSON.stringify(held));
  assert.equal(held.exit, 3);
  assert.match(held.tail, /finding: a secret in the range/);
  assert.ok(held.tail.length <= 2000);
  assert.match(held.reason, /sh ci\/scan\.sh exited with 3 on the 1 commit\(s\) commit would make/);
  assert.doesNotMatch(held.reason, /finding: a secret in the range/, 'the output is given once, in tail');
  assert.equal(f.head(), f.start, 'nothing is committed');
  assert.deepEqual(changed(f), ['src/app.js'], 'the work stays in the work tree');
  assert.equal(f.worktrees(), 1, 'the disposable work tree is removed');
  assert.match(f.ledger(), /BATCH \S+ PUSH GATE FAILED: sh ci\/scan\.sh exited with 3 on the planned commits; nothing was committed\./);
});

test('a pass is recorded beside the verification without the output, and the command judged the commits commit then made', async t => {
  const f = await gated(t, 'x = 2\n');
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const gate = done.pushGate;
  assert.deepEqual(Object.keys(gate).sort(), ['base', 'command', 'exit', 'head', 'outputDigest']);
  assert.equal(gate.command, GATE); assert.equal(gate.exit, 0); assert.equal(gate.base, f.start);
  assert.equal(git(f.product, 'rev-parse', `${gate.head}^{tree}`), git(f.product, 'rev-parse', 'HEAD^{tree}'), 'the candidate is the tree committed');
  assert.equal(git(f.product, 'log', '--format=%s', `${f.start}..${gate.head}`).trim(), 'T-1: Ticket T-1', 'the range holds the candidate commit');
  assert.equal(f.worktrees(), 1);
  assert.match(f.ledger(), /COMMITTED on work: 1 commit\(s\) .*; the push-gate check passed on the planned commits\./);
});

test('a check frozen when the batch opened that the owner no longer confirms refuses the commit', async t => {
  const f = await gated(t, 'x = 2\n');
  setLimits(f, { pushGateCheck: null, pushGatePaths: null });
  assert.match(refusal(f.commit())?.reason ?? '', /The push-gate check frozen when the batch opened \(sh ci\/scan\.sh\) is not the one the owner confirms/);
  assert.equal(f.head(), f.start);
});

test('limits no ledger line binds refuse the commit though the batch froze no check', async t => {
  const f = seeded(t), start = f.head();
  await runBatch(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' });
  codeReviewed(f);
  const path = join(f.root, 'profiles/team-mode.json'), profile = JSON.parse(readFileSync(path, 'utf8'));
  profile.limits.pushGateCheck = GATE; profile.limits.pushGatePaths = GATE_PATHS; writeFileSync(path, JSON.stringify(profile, null, 2) + '\n');
  assert.match(refusal(f.commit())?.reason ?? '', /No line of pm-decisions\.md binds the limits/);
  assert.equal(f.head(), start, 'a check written by hand is not skipped');
});

test('the push-gate check is one command, declared with the scanner files it reads', async t => {
  const f = live(t);
  assert.match(refusal(proposeLimits({ ...f.common, limits: { pushGateCheck: 'sh  ci/scan.sh', pushGatePaths: GATE_PATHS } }))?.reason ?? '', /pushGateCheck must be null or one command/);
  assert.match(refusal(proposeLimits({ ...f.common, limits: { pushGateCheck: GATE } }))?.reason ?? '', /pushGatePaths/);
  assert.match(refusal(proposeLimits({ ...f.common, limits: { pushGateCheck: GATE, pushGatePaths: ['../ci/scan.sh'] } }))?.reason ?? '', /pushGatePaths must list/);
});

test('before refuses a ticket that could write the scanner\'s own files', async t => {
  const f = seeded(t);
  setLimits(f, { pushGateCheck: GATE, pushGatePaths: ['ci/scan.sh', '.scanner'] });
  for (const paths of [['ci/scan.sh'], ['ci/**'], ['.scanner/allow.toml']]) {
    const held = refusal(await f.before(batchOf(ticket('T-1', [...paths, 'src/app.js'], { expectedPaths: ['src/app.js'] }))));
    assert.match(held?.reason ?? '', /a file the push-gate check reads \(T-1 .*owner-reviewed commit outside the batch/, `${paths}: ${JSON.stringify(held)}`);
  }
});

test('a scanner file a batch changed holds the commit when the owner declared the check after before', async t => {
  const f = seeded(t), start = f.head();
  await runBatch(f, [ticket('T-1', ['ci/scan.sh'])], { 'ci/scan.sh': '#!/bin/sh\nexit 0\n' });
  codeReviewed(f);
  setLimits(f, { pushGateCheck: GATE, pushGatePaths: GATE_PATHS });
  assert.match(refusal(f.commit())?.reason ?? '', /files the push-gate check reads \(T-1: ci\/scan\.sh/);
  assert.equal(f.head(), start);
});

test('the check does not see the PM\'s Git variables', t => {
  const f = seeded(t), head = f.head(), set = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'rw.probe', GIT_CONFIG_VALUE_0: 'leaked' };
  Object.assign(process.env, set);
  let gate;
  try { gate = runGate(f.product, 'test -z "$GIT_CONFIG_COUNT" && ! git config --get rw.probe', head, head); } finally { for (const key of Object.keys(set)) delete process.env[key]; }
  assert.equal(gate.exit, 0, 'no GIT_* variable of the caller reaches the command');
});

test('a check that times out leaves no registered work tree', t => {
  const f = seeded(t), head = f.head();
  const gate = runGate(f.product, 'sleep 5', head, head, 300);
  assert.equal(gate.timedOut, true);
  assert.deepEqual(leftovers(f.product), []);
});

test('a command that died mid-check leaves a work tree the next check clears and before names', async t => {
  const f = seeded(t), head = f.head(), other = join(dirname(f.product), 'kept-tree');
  const script = `import { runGate } from ${JSON.stringify(new URL('../src/router-worker/push-gate.mjs', import.meta.url).href)}; runGate(${JSON.stringify(f.product)}, 'kill -9 $PPID', null, ${JSON.stringify(head)});`;
  spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  const [left] = leftovers(f.product);
  assert.ok(left, 'the killed process left its work tree registered');
  const held = refusal(await f.before(batchOf(ticket('T-1', ['src/app.js']))));
  assert.match(held?.reason ?? '', /rw-push-gate-\S+ is a push-gate work tree a command left behind; clear it with: git -C \S+ worktree remove --force \S+/, JSON.stringify(held));
  rmSync(left, { recursive: true, force: true });
  git(f.product, 'worktree', 'add', '--quiet', '--detach', other, head);
  assert.equal(runGate(f.product, 'true', head, head).exit, 0);
  assert.deepEqual(leftovers(f.product), [], 'a leftover whose folder is gone is removed too');
  assert.ok(worktreesOf(f.product).some(path => basename(path) === 'kept-tree'), 'another work tree is kept');
});

test('a work tree of the same name outside the temporary folder is not the kit\'s: the check keeps it and before gives no command to remove it', async t => {
  const f = seeded(t), head = f.head(), mine = join(dirname(f.product), 'rw-push-gate-notes');
  git(f.product, 'worktree', 'add', '--quiet', '--detach', mine, head);
  writeFileSync(join(mine, 'draft.txt'), 'uncommitted work\n');
  assert.equal(runGate(f.product, 'true', head, head).exit, 0);
  assert.equal(readFileSync(join(mine, 'draft.txt'), 'utf8'), 'uncommitted work\n', 'the uncommitted file survives');
  assert.ok(worktreesOf(f.product).includes(mine), 'the work tree stays registered');
  const held = refusal(await f.before(batchOf(ticket('T-1', ['src/app.js']))));
  assert.match(held?.reason ?? '', /2 work trees share this repository's metadata/, JSON.stringify(held));
  assert.doesNotMatch(held.reason, /worktree remove --force/);
});

// The check runs before each brief, on the commits the batch would make, so a refused candidate reaches no reviewer.
// src/authz.js is flagged for Security (its path holds "auth").
async function inReview(t, text, limits = { pushGateCheck: GATE, pushGatePaths: GATE_PATHS }) {
  const f = seeded(t);
  if (limits) setLimits(f, limits);
  const start = f.head(), { after } = await runBatch(f, [ticket('T-1', ['src/authz.js'])], { 'src/authz.js': text });
  assert.equal(after.commits.length, 1, JSON.stringify(after.findings));
  assert.equal(f.state(), 'review');
  const fails = () => writeFileSync(join(dirname(f.product), 'scan-fails'), '');
  const briefs = () => { const folder = join(f.root, 'reviews/briefs'); return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter(name => name.endsWith('.md')) : []; };
  const entries = reviewer => { const path = join(f.root, `rw-batch-review-${reviewer}.json`); return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).entries : []; };
  return { ...f, start, fails, briefs, entries };
}

test('a finding in the commits the batch would make refuses the brief: no brief, no review entry, one ledger line', async t => {
  const f = await inReview(t, 'token = "LEAK-MARKER"\n');
  const held = refusal(f.brief('security'));
  assert.equal(held?.code, 'PUSH_GATE_FAILED', JSON.stringify(held));
  assert.deepEqual([held.command, held.exit, held.timedOut], [GATE, 3, false]);
  assert.match(held.tail, /finding: a secret in the range/);
  assert.ok(held.tail.length <= 2000);
  assert.match(held.reason, /sh ci\/scan\.sh exited with 3 on the 1 commit\(s\) the batch would make .*no brief was made/);
  assert.match(held.reason, /Fix the finding in a ticket of a later batch, or have the owner decide an exception in the product's own scanner configuration.*rw-batch\.mjs abort --instance <instance-root>/);
  assert.doesNotMatch(held.reason, /nothing was committed/);
  assert.deepEqual(f.briefs(), [], 'no brief file is written');
  assert.deepEqual(f.entries('security'), [], 'no review entry is added');
  assert.equal(f.ledger().match(/PUSH GATE FAILED/g)?.length, 1);
  assert.match(f.ledger(), /BATCH \S+ PUSH GATE FAILED: sh ci\/scan\.sh exited with 3 on the planned commits before review; no brief was made\./);
  assert.equal(f.head(), f.start);
  assert.deepEqual(changed(f), ['src/authz.js'], 'the work stays in the work tree');
  assert.equal(f.worktrees(), 1, 'the disposable work tree is removed');
});

test('a passing check is recorded in the brief record, from the batch start, and runs again for every brief', async t => {
  const f = await inReview(t, 'export const can = () => true;\n');
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const gate = made.record.pushGate;
  assert.deepEqual(Object.keys(gate ?? {}).sort(), ['base', 'command', 'exit', 'head', 'outputDigest']);
  assert.deepEqual([gate.command, gate.base, gate.exit], [GATE, f.start, 0]);
  assert.equal(git(f.product, 'log', '--format=%s', `${f.start}..${gate.head}`).trim(), 'T-1: Ticket T-1', 'the range holds the candidate commit');
  assert.deepEqual(f.entries('security').at(-1).pushGate, gate, 'the review file keeps it');
  f.fails();
  const again = refusal(f.brief('architect', ['T-1']));
  assert.equal(again?.code, 'PUSH_GATE_FAILED', 'the earlier pass is not reused');
  assert.equal(again.exit, 5);
  assert.deepEqual(f.entries('architect'), []);
});

test('a team that declares no check gets its brief with no push-gate record', async t => {
  const f = await inReview(t, 'export const can = () => true;\n', null);
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.equal(Object.hasOwn(made.record, 'pushGate'), false);
  assert.doesNotMatch(f.ledger(), /PUSH GATE/);
  const other = acquireLease({ teamRoot: f.root, productRoot: f.product, command: true });
  t.after(() => releaseLease({ productRoot: f.product, lease: other.lease.digest }));
  assert.equal(f.brief('architect', ['T-1']).errors, undefined, 'with no check to run, a brief takes no lock');
});

test('a brief runs the check under the product lock, as commit does: while another command holds it, no brief is made', async t => {
  const f = await inReview(t, 'export const can = () => true;\n');
  const other = acquireLease({ teamRoot: f.root, productRoot: f.product, command: true });
  assert.equal(other.status, 'held', JSON.stringify(other.errors));
  const held = refusal(f.brief('security'));
  assert.match(held?.reason ?? '', /The lock on the product repository could not be taken: .*still running.*No brief was made/, JSON.stringify(held));
  assert.deepEqual(f.briefs(), []);
  assert.doesNotMatch(f.ledger(), /PUSH GATE/);
  assert.equal(releaseLease({ productRoot: f.product, lease: other.lease.digest }).errors, undefined);
  assert.equal(f.brief('security').record?.pushGate?.exit, 0, 'the lock is free again after a brief');
  assert.equal(f.brief('architect', ['T-1']).record?.pushGate?.exit, 0, 'and after that brief');
});

test('a brief that waited for the product lock runs no check when the review ended meanwhile', async t => {
  const f = await inReview(t, 'export const can = () => true;\n'), ended = await leaseHolder(t, f, endsReview(f));
  assert.match(refusal(f.brief('security'))?.reason ?? 'not refused', /The batch was resolved, or is being resolved, since this brief was asked for/);
  await ended();
  assert.deepEqual(f.briefs(), []); assert.doesNotMatch(f.ledger(), /PUSH GATE/);
});

test('a brief that waited for the product lock does not write over one made for the same reviewer meanwhile', async t => {
  const f = await inReview(t, 'export const can = () => true;\n'), first = f.brief('security'), list = join(f.root, REVIEW_FILE('security')), kept = [list, first.file].map(path => [path, readFileSync(path, 'utf8')]);
  for (const [path] of kept) rmSync(path);
  const ended = await leaseHolder(t, f, `for (const [path, text] of ${JSON.stringify(kept)}) (await import('node:fs')).writeFileSync(path, text);`);
  assert.match(refusal(f.brief('security', ['T-1']))?.reason ?? 'not refused', /changed while this brief was made.*No brief was made/);
  await ended();
  for (const [path, text] of kept) assert.equal(readFileSync(path, 'utf8'), text);
});

test('limits edited by hand during the review refuse the brief, saying no brief was made', async t => {
  const f = await inReview(t, 'export const can = () => true;\n');
  const path = join(f.root, 'profiles/team-mode.json'), profile = JSON.parse(readFileSync(path, 'utf8'));
  profile.limits.pushGateCheck = null; writeFileSync(path, JSON.stringify(profile, null, 2) + '\n');
  const held = refusal(f.brief('security'));
  assert.match(held?.reason ?? '', /No line of pm-decisions\.md binds the limits .*; no brief was made\./, JSON.stringify(held));
  assert.doesNotMatch(held.reason, /nothing was committed/);
  assert.deepEqual(f.briefs(), []);
});

test('commit runs the check again after a passing scan before review, and refuses a verdict that changed since', async t => {
  const f = await inReview(t, 'export const can = () => true;\n');
  const made = f.brief('security');
  assert.equal(made.record.pushGate?.exit, 0, JSON.stringify(made.errors));
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
  codePassed(f);
  assert.equal(f.resolve().errors, undefined);
  f.fails();
  const held = refusal(f.commit());
  assert.equal(held?.code, 'PUSH_GATE_FAILED', JSON.stringify(held));
  assert.equal(held.exit, 5);
  assert.match(held.reason, /on the 1 commit\(s\) commit would make .*nothing was committed and HEAD did not move/);
  assert.equal(f.head(), f.start);
});
