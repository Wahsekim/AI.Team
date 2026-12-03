// The product's push-gate check, declared by the team and run by commit on the commits it is about to make.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, refusal, runBatch, changed } from './fixtures/router-worker/review.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';

const GATE = 'sh ci/scan.sh';
// A fake scanner of the commit range, as a pipeline runs one: it fails when a commit of BASE..HEAD adds the marker.
const SCANNER = ['#!/bin/sh', 'echo "range $BASE..$HEAD"', 'git log --format=%s "$BASE..$HEAD"', 'cat src/app.js',
  'if git log -p "$BASE..$HEAD" | grep -q "LEAK-""MARKER"; then echo "finding: a secret in the range" >&2; exit 3; fi', ''].join('\n');
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

async function gated(t, text) {
  const f = live(t);
  write(f.product, 'ci/scan.sh', SCANNER); git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'seed');
  const proposal = proposeLimits({ ...f.common, limits: { pushGateCheck: GATE } });
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors));
  assert.equal(changeLimits({ ...f.common, limits: { pushGateCheck: GATE }, confirm: proposal.digest, atTerminal: true }).errors, undefined);
  const start = git(f.product, 'rev-parse', 'HEAD').trim(), { after } = await runBatch(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': text });
  assert.equal(after.commits.length, 1, JSON.stringify(after.findings));
  return { ...f, start, head: () => git(f.product, 'rev-parse', 'HEAD').trim(), worktrees: () => git(f.product, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length };
}

test('a finding in the planned commits holds the commit with its own code, and HEAD does not move', async t => {
  const f = await gated(t, 'token = "LEAK-MARKER"\n');
  const held = refusal(f.commit());
  assert.equal(held?.code, 'PUSH_GATE_FAILED', JSON.stringify(held));
  assert.equal(held.exit, 3);
  assert.match(held.tail, /finding: a secret in the range/);
  assert.match(held.reason, /sh ci\/scan\.sh exited with 3 on the 1 commit\(s\) commit would make/);
  assert.equal(f.head(), f.start, 'nothing is committed');
  assert.deepEqual(changed(f), ['src/app.js'], 'the work stays in the work tree');
  assert.equal(f.worktrees(), 1, 'the disposable work tree is removed');
  assert.match(f.ledger(), /BATCH \S+ PUSH GATE FAILED: sh ci\/scan\.sh exited with 3 on the planned commits; nothing was committed\./);
});

test('a pass is recorded beside the verification, and the command judged the commits commit then made', async t => {
  const f = await gated(t, 'x = 2\n');
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const gate = done.pushGate;
  assert.equal(gate.command, GATE); assert.equal(gate.exit, 0); assert.equal(gate.base, f.start);
  assert.match(gate.tail, new RegExp(`range ${f.start}\\.\\.${gate.head}\\nT-1: Ticket T-1\\nx = 2\\n`), 'the range holds the candidate commit, checked out');
  assert.equal(git(f.product, 'rev-parse', `${gate.head}^{tree}`), git(f.product, 'rev-parse', 'HEAD^{tree}'), 'the candidate is the tree committed');
  assert.equal(f.worktrees(), 1);
  assert.match(f.ledger(), /COMMITTED on work: 1 commit\(s\) .*; the push-gate check passed on the planned commits\./);
});

test('a check frozen when the batch opened that the owner no longer confirms refuses the commit', async t => {
  const f = await gated(t, 'x = 2\n'), path = join(f.root, 'profiles/team-mode.json'), profile = JSON.parse(readFileSync(path, 'utf8'));
  delete profile.limits.pushGateCheck; writeFileSync(path, JSON.stringify(profile, null, 2) + '\n');
  assert.match(refusal(f.commit())?.reason ?? '', /The push-gate check frozen when the batch opened \(sh ci\/scan\.sh\) is not the one the owner confirms/);
  assert.equal(f.head(), f.start);
});

test('the push-gate check is one command, as the owner reads it', async t => {
  const f = live(t);
  assert.match(refusal(proposeLimits({ ...f.common, limits: { pushGateCheck: 'sh  ci/scan.sh' } }))?.reason ?? '', /pushGateCheck must be null or one command/);
});
