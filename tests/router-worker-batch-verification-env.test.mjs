// The environment the kit's verification commands run under is a limit the owner confirms (limits.verificationEnv), frozen
// at before and named in the batch record; the PM's shell does not decide it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { BASELINE_FILE } from '../src/router-worker/baseline.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';
import { runGate } from '../src/router-worker/push-gate.mjs';
import { git, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, refusal, engineRun, batchOf, edits, codeReviewed } from './fixtures/router-worker/review.mjs';

// A check that fails unless the declared variable is set, as a static analysis that needs a higher memory limit.
const CHECK = 'test "$RW_FIXTURE_MEMORY" = 512M', ENV = { RW_FIXTURE_MEMORY: '512M' };
const setLimits = (f, limits) => {
  const proposal = proposeLimits({ ...f.common, limits });
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors));
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposal.digest, atTerminal: true }).errors, undefined);
};
// Limits written by hand, which no ledger line binds; the returned function puts the file back.
const handEdited = (f, env) => {
  const path = join(f.root, 'profiles/team-mode.json'), was = readFileSync(path, 'utf8'), profile = JSON.parse(was);
  profile.limits.verificationEnv = env; writeFileSync(path, JSON.stringify(profile, null, 2) + '\n');
  return () => writeFileSync(path, was);
};
const withCheck = t => live(t, { commands: [CHECK] });
const realBefore = (f, tickets = [ticket('US-01', ['src/a.js'])]) => beforeBatch({ ...f.common, batch: { ...batchOf(...tickets), verificationCommands: f.commands } });
// A batch run by the engine, closed by after with the kit's own runner of the commands.
async function closed(f, paths = ['src/a.js']) {
  const { result } = await engineRun(f, [ticket('US-01', paths)], edits(paths));
  return afterBatch({ ...f.common, result });
}

test('the declared environment is a bounded set of variables that cannot redirect Git, the shell or the loader', async t => {
  const f = live(t), refused = limits => refusal(proposeLimits({ ...f.common, limits: { verificationEnv: limits } }))?.reason ?? '';
  for (const name of ['GIT_DIR', 'PATH', 'HOME', 'SHELL', 'ENV', 'BASH_ENV', 'IFS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS', 'BASE', 'HEAD',
    'XDG_CONFIG_HOME', 'NPM_CONFIG_IGNORE_SCRIPTS', 'CDPATH', 'SHELLOPTS', 'PYTHONPATH', 'PERL5OPT', 'RUBYOPT', 'JAVA_TOOL_OPTIONS', 'NODE_PATH', 'PHPRC', 'PHP_INI_SCAN_DIR'])
    assert.match(refused({ [name]: 'x' }), /verificationEnv may not set .*could redirect/, name);
  for (const name of ['COMPOSER_AUTH', 'NPM_TOKEN', 'DB_PASSWORD', 'API_KEY', 'AWS_SECRET_ACCESS_KEY'])
    assert.match(refused({ [name]: 'x' }), /verificationEnv may not set .*a secret has no place there/, name);
  assert.doesNotMatch(refused({ PHP_MEMORY_LIMIT: '1G', MONKEY_COUNT: '2' }), /may not set/);
  assert.match(refused({ 'php memory': '1G' }), /verificationEnv must map 1 to 20 names/);
  assert.match(refused({ lower_case: '1G' }), /verificationEnv must map 1 to 20 names/);
  assert.match(refused({ PHP_MEMORY_LIMIT: 1024 }), /verificationEnv must map 1 to 20 names/);
  assert.match(refused({ PHP_MEMORY_LIMIT: 'a\nb' }), /verificationEnv must map 1 to 20 names/);
  assert.match(refused({ PHP_MEMORY_LIMIT: 'x'.repeat(301) }), /verificationEnv must map 1 to 20 names/);
  assert.match(refused({}), /verificationEnv must map 1 to 20 names/);
  assert.match(refused(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`V${i}`, '1']))), /verificationEnv must map 1 to 20 names/);
  assert.equal(proposeLimits({ ...f.common, limits: { verificationEnv: { PHP_MEMORY_LIMIT: '1G' } } }).errors, undefined);
});

test('before runs the base tree\'s check under the declared environment, freezes it, and keys its kept pass by it', async t => {
  const f = withCheck(t);
  assert.equal(refusal(await realBefore(f))?.code, 'BASE_TREE_NOT_VERIFIED', 'the PM\'s shell does not hold the variable');
  setLimits(f, { verificationEnv: ENV });
  const open = await realBefore(f);
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(JSON.parse(f.read(BATCH_FILE)).limits.verificationEnv, ENV, 'the batch freezes the environment');
  assert.equal(abortBatch(f.common).errors, undefined);
  setLimits(f, { verificationEnv: null });
  assert.equal(refusal(await realBefore(f))?.code, 'BASE_TREE_NOT_VERIFIED', 'a pass under the declared environment is not reused without it');
  assert.equal(JSON.parse(f.read(BASELINE_FILE)).passes.length, 1);
});
test('after runs the verification under the frozen environment and the record names it, and nothing else of the PM\'s', async t => {
  const f = withCheck(t);
  setLimits(f, { verificationEnv: ENV });
  const after = await closed(f);
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  assert.deepEqual(after.findings.map(finding => finding.code), []);
  assert.deepEqual(after.verification.env, ENV);
  assert.equal(after.commits.length, 1);
});

test('after refuses VERIFICATION_ENV_CHANGED when the confirmed environment is not the frozen one, naming the owner\'s command', async t => {
  const f = withCheck(t);
  setLimits(f, { verificationEnv: ENV });
  const { result } = await engineRun(f, [ticket('US-01', ['src/a.js'])], edits(['src/a.js']));
  handEdited(f, { RW_FIXTURE_MEMORY: '2G' });
  const held = refusal(afterBatch({ ...f.common, result }));
  assert.equal(held?.code, 'VERIFICATION_ENV_CHANGED', JSON.stringify(held));
  assert.match(held.reason, /RW_FIXTURE_MEMORY=512M/);
  assert.match(held.reason, /team-mode\.mjs limits/);
});

test('commit refuses VERIFICATION_ENV_CHANGED when the owner changed the environment after the batch opened', async t => {
  const f = withCheck(t);
  setLimits(f, { verificationEnv: ENV });
  const after = await closed(f);
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  codeReviewed(f);
  setLimits(f, { verificationEnv: { RW_FIXTURE_MEMORY: '2G' } });
  const held = refusal(f.commit());
  assert.equal(held?.code, 'VERIFICATION_ENV_CHANGED', JSON.stringify(held));
  assert.match(held.reason, /frozen when the batch opened \(RW_FIXTURE_MEMORY=512M\) is not the one the owner confirms for this team now \(RW_FIXTURE_MEMORY=2G\)/);
  setLimits(f, { verificationEnv: ENV });
  assert.equal(f.commit().errors, undefined, 'the frozen environment confirmed again commits');
});

test('review-brief refuses an environment edited by hand, and its run of the commands names the frozen one', async t => {
  const f = withCheck(t);
  setLimits(f, { verificationEnv: ENV });
  const after = await closed(f, ['src/authz.js']);
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  const restore = handEdited(f, { RW_FIXTURE_MEMORY: '2G' });
  assert.match(refusal(f.brief('security'))?.reason ?? '', /verification environment frozen when the batch opened \(RW_FIXTURE_MEMORY=512M\) is not the one the owner confirms for this team now \(no ledger line binds/);
  restore();
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.deepEqual(made.record.verificationEnv, ENV);
  assert.deepEqual(made.record.verification.map(run => run.exit), [0], 'the check passed under the frozen environment');
});

test('the push-gate check runs under the declared environment too', t => {
  const f = live(t), head = git(f.product, 'rev-parse', 'HEAD').trim();
  assert.equal(runGate(f.product, CHECK, head, head).exit, 1);
  assert.equal(runGate(f.product, CHECK, head, head, undefined, ENV).exit, 0);
});
