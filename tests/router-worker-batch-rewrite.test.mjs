// Review finding R30-01: a verification command that rewrites the tree (a formatter, a generator) must not let
// commit --verified-only certify bytes no command judged. after runs one more complete pass on what the first left;
// a tree that changes again is not verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { afterBatch, commitBatch } from '../src/router-worker/batch-close.mjs';
import { AFTER_FILE } from '../src/router-worker/batch.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, engineRun } from './fixtures/router-worker/review.mjs';

const CHECK = 'node validate.cjs', GENERATE = 'node generate.cjs';
const tools = (f, generator) => {
  writeFileSync(join(f.product, 'validate.cjs'), "process.exit(require('fs').readFileSync('src/sample.txt','utf8').trim() === 'expected' ? 0 : 1);\n");
  writeFileSync(join(f.product, 'generate.cjs'), generator);
  git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'fixture tools');
};
const head = f => git(f.product, 'rev-parse', 'HEAD').trim();

test('a command that rewrites what another checked: the second pass fails on the rewritten bytes, every commit is held and HEAD does not move', async t => {
  const f = live(t, { commands: [CHECK, GENERATE] });
  tools(f, "require('fs').writeFileSync('src/sample.txt','generated\\n');\n");
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual(closed.verification.rewrittenByFirstPass.paths, ['src/sample.txt']);
  assert.equal(closed.verification.failed, true);
  assert.ok(closed.findings.some(finding => finding.code === 'VERIFICATION_FAILED'));
  const start = head(f), done = commitBatch({ ...f.common, verifiedOnly: true });
  assert.ok(done.errors, 'a held batch commits nothing');
  assert.equal(head(f), start);
});

test('a generator that settles: the second complete pass judges the bytes committed, and a clean checkout of the commit passes', async t => {
  const f = live(t, { commands: [CHECK, GENERATE] });
  // Writes what the check expects, so the tree it leaves passes and stays as it is.
  tools(f, "require('fs').writeFileSync('src/sample.txt','expected\\n');\n");
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected  \n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual(closed.verification.rewrittenByFirstPass.paths, ['src/sample.txt']);
  assert.deepEqual([closed.verification.failed, closed.verification.changed], [false, []]);
  const done = commitBatch({ ...f.common, verifiedOnly: true });
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.equal(done.verification.committedTree, 'verified');
  const clean = join(f.base, 'readback');
  git(f.product, 'worktree', 'add', '-q', '--detach', clean, done.commits[0].sha);
  assert.equal(spawnSync(process.execPath, ['validate.cjs'], { cwd: clean }).status, 0);
});

test('a command that changes the tree on every pass: after notes it, --verified-only refuses without moving HEAD, a plain commit says not-verified', async t => {
  const f = live(t, { commands: [CHECK, GENERATE] });
  // Keeps the line the check reads, and appends a new one on every run.
  tools(f, "const fs = require('fs'); fs.appendFileSync('src/sample.txt', String(Date.now()) + Math.random() + '\\n');\n");
  writeFileSync(join(f.product, 'validate.cjs'), "process.exit(require('fs').readFileSync('src/sample.txt','utf8').split('\\n')[0] === 'expected' ? 0 : 1);\n");
  git(f.product, 'commit', '-qam', 'first line only');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.equal(closed.verification.failed, false);
  assert.deepEqual(closed.verification.changed, ['src/sample.txt']);
  assert.ok(closed.findings.some(finding => finding.code === 'VERIFICATION_CHANGED_TREE'));
  assert.ok(closed.next.some(line => /changed src\/sample\.txt again on a second complete pass/.test(line)));
  const start = head(f), strict = commitBatch({ ...f.common, verifiedOnly: true });
  assert.match(strict.errors?.[0]?.reason ?? '', /changed the tree they judged/);
  assert.equal(head(f), start);
  const done = commitBatch({ ...f.common });
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.equal(done.verification.committedTree, 'not-verified');
});

test('commands that leave the tree as they found it run once, and strict commit still verifies', async t => {
  const f = live(t, { commands: [CHECK] });
  tools(f, '');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.equal(closed.verification.rewrittenByFirstPass, undefined);
  assert.deepEqual([closed.verification.commands.length, closed.verification.changed], [1, []]);
  const done = commitBatch({ ...f.common, verifiedOnly: true });
  assert.equal(done.verification.committedTree, 'verified');
});

test('a batch closed by an earlier kit, which recorded no check of the tree after the commands, is not verified', async t => {
  const f = live(t, { commands: [CHECK] });
  tools(f, '');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  // The record as an earlier kit sealed it: the same, without the tree check.
  const { digest: _, verification: { changed, ...verification }, ...body } = JSON.parse(readFileSync(join(f.root, AFTER_FILE), 'utf8'));
  const earlier = { ...body, verification };
  writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ ...earlier, digest: digest(earlier) }));
  const start = head(f), strict = commitBatch({ ...f.common, verifiedOnly: true });
  assert.match(strict.errors?.[0]?.reason ?? '', /earlier kit that did not check whether the verification commands changed the tree/);
  assert.equal(head(f), start);
});

test('a check that writes a new report on every run, outside every ticket, decides nothing: one pass, and strict commit verifies', async t => {
  const report = 'node report.cjs';
  const f = live(t, { commands: [CHECK, report] });
  tools(f, '');
  writeFileSync(join(f.product, 'report.cjs'), "require('fs').writeFileSync('report.xml', String(Date.now()) + Math.random() + '\\n');\n");
  git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'report tool');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual([closed.verification.rewrittenByFirstPass, closed.verification.changed], [undefined, []]);
  assert.ok(!closed.findings.some(finding => finding.code === 'VERIFICATION_CHANGED_TREE'));
  const done = commitBatch({ ...f.common, verifiedOnly: true });
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.equal(done.verification.committedTree, 'verified');
});
