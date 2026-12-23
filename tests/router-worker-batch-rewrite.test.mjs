// Review finding R30-01: a verification command that rewrites the tree (a formatter, a generator) must not let
// commit certify bytes no command judged. after runs one more complete pass on what the first left;
// a tree that changes again is not verified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { commitBatch } from '../src/router-worker/batch-commit.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, engineRun, codeReviewed } from './fixtures/router-worker/review.mjs';

const CHECK = 'node validate.cjs', GENERATE = 'node generate.cjs';
const tools = (f, generator) => {
  writeFileSync(join(f.product, 'validate.cjs'), "process.exit(require('fs').readFileSync('src/sample.txt','utf8').trim() === 'expected' ? 0 : 1);\n");
  writeFileSync(join(f.product, 'generate.cjs'), generator);
  git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'fixture tools');
};
const head = f => git(f.product, 'rev-parse', 'HEAD').trim(), REASON = 'ran the commands on the planned commits: all passed';

test('a command that rewrites what another checked: the second pass fails on the rewritten bytes, every commit is held and HEAD does not move', async t => {
  const f = live(t, { commands: [CHECK, GENERATE] });
  tools(f, "require('fs').writeFileSync('src/sample.txt','generated\\n');\n");
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual(closed.verification.rewrittenByFirstPass.paths, ['src/sample.txt']);
  assert.equal(closed.verification.failed, true);
  assert.ok(closed.findings.some(finding => finding.code === 'VERIFICATION_FAILED'));
  const start = head(f), done = commitBatch(f.common);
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
  codeReviewed(f); const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.equal(done.verification.committedTree, 'verified');
  const clean = join(f.base, 'readback');
  git(f.product, 'worktree', 'add', '-q', '--detach', clean, done.commits[0].sha);
  assert.equal(spawnSync(process.execPath, ['validate.cjs'], { cwd: clean }).status, 0);
});

test('a command that changes the tree on every pass: after notes it, commit refuses without moving HEAD, and with --not-verified commits it as not-verified', async t => {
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
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /changed the tree they judged/);
  assert.equal(head(f), start);
  const done = commitBatch({ ...f.common, notVerified: REASON });
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.deepEqual([done.verification.committedTree, done.verification.exception], ['not-verified', REASON]);
});

test('commands that leave the tree as they found it run once; commit verifies, and refuses --not-verified for that tree', async t => {
  const f = live(t, { commands: [CHECK] });
  tools(f, '');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.equal(closed.verification.rewrittenByFirstPass, undefined);
  assert.deepEqual([closed.verification.commands.length, closed.verification.changed, closed.verification.outside, closed.verification.outsideTracked], [1, [], [], []]);
  codeReviewed(f); const start = head(f);
  assert.match(commitBatch({ ...f.common, notVerified: 'x' }).errors?.[0]?.reason ?? '', /^The kit verified the tree this batch would commit, so --not-verified has nothing to except; nothing was committed\. Run commit without it/);
  assert.equal(head(f), start);
  const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.deepEqual(done.verification, { committedTree: 'verified', after: 'passed', resolve: 'not-run' }, 'a verified tree carries no exception');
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
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /earlier kit that did not check whether the verification commands changed the tree/);
  assert.equal(head(f), start);
});

test('a check that writes a new report on every run, outside every ticket, decides nothing: one pass, and commit verifies', async t => {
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
  assert.deepEqual([closed.verification.outside, closed.verification.outsideTracked], [['report.xml'], []], 'a file a command created is not one the commits carry');
  assert.ok(!closed.findings.some(finding => finding.code === 'VERIFICATION_WROTE_OUTSIDE'));
  codeReviewed(f); const done = commitBatch(f.common);
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.equal(done.verification.committedTree, 'verified');
});

// Review R02-01: a pass that may rest on a write outside the commits is no evidence about them. The write is left in the work
// tree, and commit refuses unless given --not-verified.
const seed = (f, files) => { for (const [path, body] of Object.entries(files)) writeFileSync(join(f.product, path), body); git(f.product, 'add', '.'); git(f.product, 'commit', '-qm', 'seed'); };
const SCHEMA = { 'src/revision.txt': '1', 'schema-version.txt': '1',
  'check.cjs': "const r=p=>require('fs').readFileSync(p,'utf8');process.exit(r('src/revision.txt')===r('schema-version.txt')?0:1);",
  'refresh.cjs': "require('fs').copyFileSync('src/revision.txt','schema-version.txt');" };

test('a command that repairs a tracked file outside every ticket turns a failed check green: commit refuses, names the file, and HEAD does not move', async t => {
  const f = live(t, { commands: ['node check.cjs', 'node refresh.cjs'] });
  seed(f, SCHEMA);
  const { result } = await engineRun(f, [ticket('T-1', ['src/revision.txt'])], { 'src/revision.txt': '2' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual([closed.verification.commands[0].exit, closed.verification.commands[0].again?.exit, closed.verification.outside, closed.verification.outsideTracked], [1, 0, ['schema-version.txt'], ['schema-version.txt']]);
  assert.deepEqual(closed.findings.filter(finding => finding.code.startsWith('VERIFICATION_')), [{ code: 'VERIFICATION_WROTE_OUTSIDE', tracked: ['schema-version.txt'], created: [] }, { code: 'VERIFICATION_PASSED_ON_RETRY', commands: ['node check.cjs'] }]);
  assert.equal(closed.holdAll, false);
  assert.ok(closed.next.some(line => /changed schema-version\.txt, which no commit carries/.test(line)), JSON.stringify(closed.next));
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /changed schema-version\.txt, which no commit carries as they left it/);
  assert.match(refused.errors[0].reason, /put such a file in a ticket's paths/);
  assert.equal(head(f), start);
  assert.equal(readFileSync(join(f.product, 'schema-version.txt'), 'utf8'), '2', 'the command\'s write is left in place');
  const done = commitBatch({ ...f.common, notVerified: REASON });
  assert.equal(done.errors, undefined, JSON.stringify(done));
  assert.deepEqual([done.verification.committedTree, done.left], ['not-verified', ['schema-version.txt']]);
});

test('a command that passes only on its retry, after another created an untracked file, is not verified', async t => {
  const f = live(t, { commands: [CHECK, 'node gate.cjs', 'node gen.cjs'] });
  tools(f, '');
  seed(f, { 'gate.cjs': "process.exit(require('fs').existsSync('gen.txt')?0:1);", 'gen.cjs': "require('fs').writeFileSync('gen.txt','x');" });
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual([closed.verification.failed, closed.verification.outside, closed.verification.outsideTracked], [false, ['gen.txt'], []]);
  assert.deepEqual(closed.findings.filter(finding => finding.code.startsWith('VERIFICATION_')), [{ code: 'VERIFICATION_PASSED_ON_RETRY', commands: ['node gate.cjs'] }]);
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /node gate\.cjs passed only when run again: a pass on a retry does not show that the commit passes/);
  assert.equal(head(f), start);
});

// Independent review of the fix: a retry passes on a write Git does not show at the end, so any retried pass is not verified.
const refusesRetry = async (t, files, commands) => {
  const f = live(t, { commands });
  seed(f, files);
  const { result } = await engineRun(f, [ticket('T-1', ['src/revision.txt'])], { 'src/revision.txt': '2' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual([closed.verification.commands[0].exit, closed.verification.commands[0].again?.exit, closed.verification.outside], [1, 0, []]);
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /node check\.cjs passed only when run again/);
  assert.equal(head(f), start);
};

test('a check that restores the tracked file another command repaired passes on its retry, with nothing left outside: not verified', t => refusesRetry(t, { ...SCHEMA,
  'check.cjs': "const r=p=>require('fs').readFileSync(p,'utf8'),ok=r('src/revision.txt')===r('schema-version.txt');require('child_process').execSync('git checkout -- schema-version.txt');process.exit(ok?0:1);" },
['node check.cjs', 'node refresh.cjs']));

test('a check that reads an ignored output a later command builds passes on its retry: not verified', t => refusesRetry(t, { 'src/revision.txt': '1', '.gitignore': 'dist/\n',
  'check.cjs': "const f=require('fs');process.exit(f.existsSync('dist/v')&&f.readFileSync('dist/v','utf8')===f.readFileSync('src/revision.txt','utf8')?0:1);",
  'build.cjs': "const f=require('fs');f.mkdirSync('dist',{recursive:true});f.copyFileSync('src/revision.txt','dist/v');" }, ['node check.cjs', 'node build.cjs']));

test('a second complete pass on a tree that still holds a file the first created outside the commits is not verified', async t => {
  const f = live(t, { commands: ['node check.cjs', 'node gen.cjs', 'node fmt.cjs'] });
  seed(f, { 'src/sample.txt': 'raw\n', 'check.cjs': "const f=require('fs');process.exit(f.readFileSync('src/sample.txt','utf8')==='formatted\\n'&&!f.existsSync('gen.txt')?1:0);",
    'gen.cjs': "require('fs').writeFileSync('gen.txt','x');", 'fmt.cjs': "require('fs').writeFileSync('src/sample.txt','formatted\\n');" });
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'raw, edited\n' });
  const closed = afterBatch({ ...f.common, result });
  assert.equal(closed.errors, undefined, JSON.stringify(closed));
  assert.deepEqual([closed.verification.rewrittenByFirstPass?.paths, closed.verification.failed, closed.verification.changed, closed.verification.outside], [['src/sample.txt'], false, [], ['gen.txt']]);
  assert.deepEqual(closed.findings.find(finding => finding.code === 'VERIFICATION_WROTE_OUTSIDE'), { code: 'VERIFICATION_WROTE_OUTSIDE', tracked: [], created: ['gen.txt'] });
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /second complete pass .* still held gen\.txt/);
  assert.equal(head(f), start);
});

test('a batch closed by an earlier kit, which recorded no writes outside the commits, is not verified', async t => {
  const f = live(t, { commands: [CHECK] });
  tools(f, '');
  const { result } = await engineRun(f, [ticket('T-1', ['src/sample.txt'])], { 'src/sample.txt': 'expected\n' });
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  const { digest: _, verification: { outside, outsideTracked, ...verification }, ...body } = JSON.parse(readFileSync(join(f.root, AFTER_FILE), 'utf8'));
  const earlier = { ...body, verification };
  writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ ...earlier, digest: digest(earlier) }));
  codeReviewed(f); const start = head(f), refused = commitBatch(f.common);
  assert.match(refused.errors?.[0]?.reason ?? '', /recorded by an earlier kit that did not record what the verification commands wrote outside the commits/);
  assert.equal(head(f), start);
});
