// The live smoke batch (docs/design/router-worker/smoke.md): plan writes one ticket every reviewer reviews, the batch
// runs through the normal commands, verify judges the archive, and the validator and the receipt say whether one is on record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdirSync, mkdtempSync, renameSync, existsSync, readdirSync, chmodSync, accessSync, realpathSync, constants } from 'node:fs';
import { join, delimiter, dirname, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { loadReview } from '../src/router-worker/review-triggers.mjs';
import { planSmoke, SMOKE_FILE } from '../src/router-worker/smoke-plan.mjs';
import { verifySmoke } from '../src/router-worker/smoke-verify.mjs';
import { covers, smokeFor, pinnedKit, runtimeVersion, RUNTIME_BOUNDARY, KIT_EVIDENCE } from '../src/router-worker/smoke-evidence.mjs';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { git, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { live, runBatch, engineRun, transcriptOf, reportOf, failing, briefReads, flaggedReads, COMMANDS } from './fixtures/router-worker/review.mjs';
import { setup, turn, OTHER } from './support/codex-harness.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';

stayAwake();

const MARK = 'ZQXMARK';
const handedBack = report => `Review done.\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`;
const refused = result => result.errors?.[0]?.reason;
// A reviewer dispatched by file whose transcript records the runtime version on each entry, as Claude Code writes it.
function byFile(f, made, { report = reportOf(made), version = '9.9.9' } = {}) {
  const file = transcriptOf(f, made, { prompt: made.prompt, reads: [...briefReads(made), ...flaggedReads(f, made)], handback: handedBack(report) });
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => ({ ...JSON.parse(line), version }));
  writeFileSync(file, [...rows, { type: 'system', version: `${MARK}-version` }].map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
}
const withReviewers = (meter, rows) => ({ ...meter, subagents: [...meter.subagents, ...rows.map(([file, agentType], i) => ({ agentId: `a-review-${i}`, workflowRunId: null, agentType, file, harnessEq: 40000 + i, finished: true }))] });
const settle = (f, meter, runId) => settleBatch({ ...f.common, meter, rules: loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root }), runId });

// The ticket a printed review-brief step names with --ticket, for a reviewer the note's path does not require.
const electiveFor = (planned, reviewer) => planned.steps.map(step => new RegExp(`review-brief --reviewer ${reviewer} --ticket (\\S+) `).exec(step)?.[1]).filter(Boolean);
// The whole smoke on the fixture team: plan, before, the engine on mock agents, after, each review by file with a hand-back,
// resolve, commit and settle. `architect`: the reports Architect returns, one per attempt. `unbriefed`: reviewers the PM forgets.
async function smokeRun(t, { architect = [null], markers = false, unbriefed = [] } = {}) {
  const f = live(t), kitCommit = pinKit(f), planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  assert.equal(planned.errors, undefined, JSON.stringify(planned.errors));
  const { tickets: [planTicket], ...fields } = JSON.parse(f.read(SMOKE_FILE));
  const smokeTicket = markers ? { ...planTicket, title: `${MARK} title`, goal: `${MARK} goal`, commitMessage: `${MARK} commit` } : planTicket;
  const note = `# ${markers ? MARK : 'Kit smoke'} note\n\nA kit smoke note.\n\nSee [${planned.link}](../../${planned.link}).\n`;
  const { open, guardianBrief } = await runBatch(f, [smokeTicket], { [planned.path]: note }, { ...fields, ...(markers ? { runId: `${MARK}-run` } : {}) });
  const rows = [];
  for (const reviewer of ['security', 'architect', 'code'].filter(name => !unbriefed.includes(name))) for (const given of reviewer === 'architect' ? architect : [null]) {
    const made = f.brief(reviewer, electiveFor(planned, reviewer)), file = byFile(f, made, given ? { report: given } : {});
    f.judge(reviewer, file); rows.push([file, made.record.wrapper]);
  }
  assert.equal(f.resolve().errors, undefined);
  const archived = f.commit().errors ? abortBatch(f.common) : null;
  assert.equal(archived?.errors, undefined);
  assert.equal(settle(f, withReviewers(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 5000]), rows), open.runId).errors, undefined);
  attest(f, open.runId);
  return { f, open, planned, rows, kitCommit };
}
// A versioned kit, pinned in kit.lock as a two-root instance pins it; a further commit with `files`, when given.
function pinKit(f, files) {
  if (!files) { git(f.kit, 'init', '-q'); git(f.kit, 'add', '-A'); git(f.kit, 'commit', '-q', '-m', 'kit'); }
  else { for (const [path, text] of Object.entries(files)) { mkdirSync(join(f.kit, path, '..'), { recursive: true }); writeFileSync(join(f.kit, path), text); } git(f.kit, 'add', '-A'); git(f.kit, 'commit', '-q', '-m', 'kit change'); }
  const sha = git(f.kit, 'rev-parse', 'HEAD').trim(); writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${sha}\n`);
  return sha;
}
// The PM's monitoring attestation of the run, written by the real reconciler from the kept return.
function attest(f, runId) {
  const attestation = join(f.base, 'attestation.json');
  writeFileSync(attestation, JSON.stringify({ runId, observer: 'the PM', intervalStartUtc: '2026-12-02T10:00:00Z', intervalEndUtc: '2026-12-02T10:30:00Z', coverage: 'attended', q3Events: [], q4Events: [], notes: 'smoke' }));
  const done = spawnSync(process.execPath, [join(f.kit, 'scripts/reconcile-run.mjs'), join(f.root, 'batches', runId, 'return.json'), f.root, '--monitoring', attestation], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
}
// A record changed and sealed again, as a kit of another version would have written it; an undefined value drops the field.
const reseal = (path, change) => {
  const { digest: _, ...body } = Object.fromEntries(Object.entries({ ...JSON.parse(readFileSync(path, 'utf8')), ...change }).filter(([, value]) => value !== undefined));
  writeFileSync(path, JSON.stringify({ ...body, digest: digest(body) }));
};
const failed = verified => verified.record.checks.filter(entry => !entry.pass).map(entry => entry.name);
// The same without what the code reviewer, which came later, adds, and with the reason of reviewers-required as it read before
// elective reviews counted; the tests judge that reason on its own.
const sansCode = ({ record, evidence }) => {
  const checks = list => list.filter(entry => !/-code$/.test(entry.name ?? entry)).map(entry => (entry.name === 'reviewers-required' && entry.reason ? { ...entry, reason: 'required: security, architect of security, architect' } : entry)), less = ({ code: _, ...rest }) => rest;
  const shown = { ...evidence, checks: checks(evidence.checks), observations: less(evidence.observations), tokens: { ...evidence.tokens, reviewers: less(evidence.tokens.reviewers) } };
  return { record: { ...record, checks: checks(record.checks), observations: less(record.observations), evidence: shown }, evidence: shown };
};
// The smoke record less verifiedAt, and the evidence, with what differs between two runs of the same fixture named instead:
// folders, times, dates, commits, the wall clock and the digest of the engine file.
function normalized(f, { record: { verifiedAt, ...record }, evidence }) {
  const text = JSON.stringify(sansCode({ record, evidence }));
  return [[realpathSync(f.base), '<base>'], [f.base, '<base>'], [evidence.engineDigest, '<engine>']].reduce((out, [from, to]) => out.replaceAll(from, to), text)
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>').replace(/\d{4}-\d{2}-\d{2}/g, '<date>').replace(/\b[0-9a-f]{40}\b/g, '<sha>').replace(/(on kit |commit\(s\), )[0-9a-f]{7,8}\b/g, '$1<sha>').replace(/"wallClockSeconds":\d+/g, '"wallClockSeconds":"<n>"');
}
// The normalized record and evidence of the whole smoke below, as the kit made them before external reviews were verified, on a team made by the first install (captured twice).
const WHOLE_SMOKE = 'sha256:ba903f675e1a2dd81296e76356def0ac0b3fc3eb6200a25e009c97e5b4e34528';

test('plan writes one ticket whose new note the code reviewer must review and the others review electively, with the confirmed command', t => {
  const f = live(t), first = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'], now: new Date('2026-12-02T10:00:00Z') });
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  const batch = JSON.parse(f.read(SMOKE_FILE)), [only] = batch.tickets;
  assert.deepEqual([only.id, only.paths, batch.verificationCommands, batch.sensitivePaths], ['SMOKE-1', ['docs/kit-smoke/note-20261202t100000.md'], [COMMANDS[0]], ['src/auth/**']]);
  assert.deepEqual(first.reviewers, ['security', 'architect', 'code']);
  assert.deepEqual([first.elective, first.because], [['security', 'architect'], ['code by kit.every-change']]);
  assert.deepEqual(first.steps.filter(step => step.startsWith('node ')), [
    'node kit/scripts/rw-batch.mjs before SMOKE-BATCH.json --instance . --receipt',
    'node kit/scripts/rw-batch.mjs close <the task output file> --instance . --observer "<who>" --coverage <attended|partial|unknown>',
    'node kit/scripts/rw-batch.mjs review-brief --reviewer security --ticket SMOKE-1 --instance .',
    'node kit/scripts/rw-batch.mjs review-brief --reviewer architect --ticket SMOKE-1 --instance .',
    'node kit/scripts/rw-batch.mjs finish --run <run id> --instance . --session <session-dir> --review security=<agent id> --review architect=<agent id> --review code=<agent id>',
    'node kit/scripts/rw-smoke.mjs verify --instance .']);
  assert.deepEqual(first.steps.flatMap(step => /^Dispatch the (\S+) wrapper/.exec(step)?.[1] ?? []), ['code', 'security', 'architect'], 'the reviewer close briefs, then each elective one after its brief');
  assert.equal(first.warning, undefined, 'a branch with no remote is taken as the scratch branch');
  assert.equal(first.link, 'src/app.js'); assert.ok(only.acceptance.some(line => line.includes('(../../src/app.js)')));
  assert.ok(only.acceptance.every(line => line.includes(only.paths[0]) || line.includes('src/app.js')), 'every item can be proved by reading the note: the checker has no command that lists the changed files');
  assert.equal('nextLifecycleNumber' in batch, false, 'before takes the number from the ledger when it runs');
  assert.ok(only.size === 'S' && only.estimate.outputTokens < 30000 && 5 * (only.estimate.outputTokens + 6000) < 4 * 36000, 'within the allowance and the stop line');
  const second = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'], command: COMMANDS[1], now: new Date('2026-12-02T10:05:00Z') });
  assert.notEqual(second.path, first.path, 'a fresh note per plan'); assert.equal(second.verificationCommand, COMMANDS[1]);
  assert.match(refused(planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'], command: 'rm -rf /' })), /not a command the owner confirmed/);
  assert.match(refused(planSmoke({ testOnlyPlatform: 'linux', instance: f.root })), /--sensitive <path>/);
});

test('plan names no ticket for a reviewer the project\'s own trigger already requires, and refuses a path the code reviewer is not required on', t => {
  const f = live(t), plan = () => planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [{ id: 'docs', reviewers: ['security'], match: { glob: ['docs/**'] } }], rules: [], adrs: [] }));
  const planned = plan();
  assert.deepEqual([planned.elective, electiveFor(planned, 'security'), electiveFor(planned, 'architect')], [['architect'], [], ['SMOKE-1']]);
  rmSync(join(f.root, SMOKE_FILE));
  const file = join(f.kit, 'config/router-worker/review.json'), list = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...list, triggers: list.triggers.filter(trigger => trigger.id !== 'kit.every-change') }));
  assert.match(refused(plan()), /docs\/kit-smoke\/note-\S+\.md does not require code under the review triggers/);
  assert.equal(existsSync(join(f.root, SMOKE_FILE)), false, 'nothing is planned');
});

test('plan requires Security when a declared sensitive path covers the note, as after does', async t => {
  const f = live(t), planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['docs/**'] });
  assert.equal(planned.errors, undefined, JSON.stringify(planned.errors));
  assert.deepEqual([planned.elective, electiveFor(planned, 'security'), electiveFor(planned, 'architect')], [['architect'], [], ['SMOKE-1']]);
  assert.deepEqual(planned.because, ['code by kit.every-change', 'security by sensitivePath:docs/**']);
  const { tickets, ...fields } = JSON.parse(f.read(SMOKE_FILE)), note = `# Kit smoke\n\nSee [${planned.link}](../../${planned.link}).\n`;
  const { after } = await runBatch(f, tickets, { [planned.path]: note }, fields);
  assert.deepEqual(after.tickets[0].review.required, planned.reviewers.filter(name => !planned.elective.includes(name)));
});

test('plan warns, and still plans, when the product\'s branch tracks a remote branch', t => {
  const f = live(t), remote = join(f.base, 'remote.git'), branch = git(f.product, 'symbolic-ref', '--short', 'HEAD').trim();
  git(f.base, 'init', '-q', '--bare', remote); git(f.product, 'remote', 'add', 'origin', remote); git(f.product, 'push', '-q', '-u', 'origin', branch);
  const plan = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  assert.equal(plan.errors, undefined, JSON.stringify(plan.errors));
  assert.match(plan.warning, new RegExp(`on ${branch}, which tracks origin/${branch}: .*switch --no-track -c chore/kit-smoke-`));
});

test('plan refuses, saying what to do, a team that is not live, an open batch, the default branch and no confirmed command', t => {
  const f = live(t), profilePath = join(f.root, 'profiles/team-mode.json'), profile = JSON.parse(f.read('profiles/team-mode.json')), plan = () => refused(planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] }));
  writeFileSync(profilePath, JSON.stringify({ ...profile, status: 'proposed' })); assert.match(plan(), /not live in Router\/Worker mode/);
  writeFileSync(profilePath, JSON.stringify({ ...profile, limits: { ...profile.limits, allowedCommands: [] } })); assert.match(plan(), /allowedCommands is empty.*team-mode\.mjs limits/);
  writeFileSync(profilePath, JSON.stringify(profile));
  writeFileSync(join(f.root, BATCH_FILE), '{}'); assert.match(plan(), /A batch is open/); rmSync(join(f.root, BATCH_FILE));
  const main = git(f.product, 'branch', '--format=%(refname:short)').split('\n').find(name => ['main', 'master'].includes(name));
  const cut = /the owner names a scratch branch for it\. The PM cuts the branch the owner named.*git -C <product> switch --no-track -c chore\/kit-smoke-<date> <default branch>/;
  git(f.product, 'checkout', '-q', main); assert.match(plan(), /default branch/); assert.match(plan(), cut);
  git(f.product, 'checkout', '-q', '--detach'); assert.match(plan(), /not on a branch/); assert.match(plan(), cut);
  writeFileSync(profilePath, JSON.stringify({ ...profile, spec: { ...profile.spec, project: { ...profile.spec.project, productRoot: f.base } } }));
  assert.match(plan(), /is not the top of its own Git repository; productRoot in profiles\/team-mode\.json/);
});

test('a whole smoke verifies: every check passes, the runtime observations are recorded, and the evidence holds none of the instance\'s strings', async t => {
  const { f, open, rows, kitCommit } = await smokeRun(t, { markers: true }), verified = verifySmoke({ instance: f.root });
  assert.equal(verified.errors, undefined, JSON.stringify(verified.errors));
  assert.deepEqual(failed(verified), [], JSON.stringify(verified.record.checks, null, 1));
  assert.deepEqual(verified.record.checks.map(entry => entry.name), ['kit-commit', 'launch-script', 'after-accepted', 'worker-rules', 'monitoring-attested', 'ticket-passed', 'checker-dispatched', 'guardian-verdict', 'verification-settled', 'document-check', 'reviewers-required',
    'review-security', 'transcript-security', 'review-architect', 'transcript-architect', 'review-code', 'transcript-code', 'one-commit', 'settled-metered']);
  assert.equal(reasonOf(verified, 'reviewers-required'), 'security elective, architect elective, code required');
  assert.equal(digest(normalized(f, verified)), WHOLE_SMOKE, 'the record and the evidence are what they were, less verifiedAt');
  const { evidence } = verified;
  assert.deepEqual(evidence.observations, { security: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' }, architect: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' }, code: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' } });
  assert.deepEqual([evidence.passed, evidence.runtimeVersion, evidence.tokens.reviewers, evidence.tokens.perDuty], [true, '9.9.9', { security: 40000, architect: 40001, code: 40002 }, { exec: 12010, check: 6010, guard: 5010 }]);
  assert.ok(Number.isSafeInteger(evidence.tokens.mainSession) && Number.isSafeInteger(evidence.wallClockSeconds));
  assert.match(evidence.engineDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(evidence.engineDigest, bytesDigest(readFileSync(join(f.kit, '.claude/workflows/run-n-rounds.js'))), 'the engine file of the kit that ran');
  assert.equal(evidence.kitCommit, kitCommit, 'the kit the batch opened on');
  assert.deepEqual(Object.keys(evidence).sort(), ['checks', 'date', 'engineDigest', 'kitCommit', 'observations', 'passed', 'runtimeVersion', 'schemaVersion', 'tokens', 'wallClockSeconds']);
  const shown = JSON.stringify(evidence);
  for (const secret of [MARK, open.runId, 'SMOKE-1', f.base, f.root, f.product, 'kit-smoke', 'migrations', ...rows.map(([file, wrapper]) => wrapper), ...rows.map(([file]) => file)]) assert.ok(!shown.includes(secret), `${secret} leaked into ${shown}`);
  assert.equal(JSON.parse(f.read(`smoke/${open.runId}.json`)).passed, true);
  // The next smoke reads the sensitive paths from the archive and takes the next id.
  const next = planSmoke({ testOnlyPlatform: 'linux', instance: f.root });
  assert.equal(next.errors, undefined, JSON.stringify(next.errors)); assert.equal(next.ticket, 'SMOKE-2'); assert.deepEqual(JSON.parse(f.read(SMOKE_FILE)).sensitivePaths, ['src/auth/**']);
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-smoke.mjs'), 'verify', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.deepEqual(Object.keys(JSON.parse(cli.stdout)), Object.keys(evidence)); assert.match(cli.stderr, /PASS - launch-script/);
  assert.equal(spawnSync(process.execPath, [join(f.kit, 'scripts/rw-smoke.mjs'), 'verify', '--instance'], { encoding: 'utf8' }).status, 1);
});

test('verify names the check that fails when the launch script, the commit or the settlement is missing', async t => {
  const { f, open } = await smokeRun(t), folder = join(f.root, 'batches', open.runId);
  const broken = (file, check) => {
    renameSync(join(folder, file), join(folder, `${file}.away`));
    const verified = verifySmoke({ instance: f.root });
    assert.ok(failed(verified).includes(check), `${file}: ${failed(verified)}`); assert.equal(verified.evidence.passed, false);
    renameSync(join(folder, `${file}.away`), join(folder, file));
  };
  broken('launch.js', 'launch-script'); broken('commit.json', 'one-commit'); broken('settlement.json', 'settled-metered');
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-smoke.mjs'), 'verify', '--instance', f.root, '--run', 'absent-run'], { encoding: 'utf8' });
  assert.equal(cli.status, 2); assert.match(cli.stderr, /No archived batch of that run id/);
  assert.deepEqual(failed(verifySmoke({ instance: f.root })), []);
});

test('verify records the kit the batch opened on, not the pin at verify time, and fails kit-commit for a record without one', async t => {
  const { f, open, kitCommit } = await smokeRun(t), upgraded = pinKit(f, { 'docs/later.md': '# later\n' });
  assert.notEqual(upgraded, kitCommit);
  const verified = verifySmoke({ instance: f.root });
  assert.deepEqual(failed(verified), []); assert.equal(verified.evidence.kitCommit, kitCommit, 'an upgrade after the run is not credited');
  const record = join(f.root, 'batches', open.runId, 'batch.json'), kept = readFileSync(record, 'utf8');
  reseal(record, { kit: undefined });
  const earlier = verifySmoke({ instance: f.root });
  assert.ok(failed(earlier).includes('kit-commit'), failed(earlier).join(', ')); assert.equal(earlier.evidence.kitCommit, 'unknown', 'never the current pin');
  assert.match(earlier.record.checks.find(entry => entry.name === 'kit-commit').reason, /seals no kit commit: an earlier kit opened it/);
  writeFileSync(record, kept);
});

test('verify passes worker-rules on the digests the record holds, records the sizes locally only, and fails it when the frozen rules lack a file', async t => {
  const { f, open } = await smokeRun(t), record = join(f.root, 'batches', open.runId, 'batch.json'), kept = readFileSync(record, 'utf8'), batch = JSON.parse(kept);
  // The team's files now are not read: a rules file changed after the run leaves the check as it was.
  writeFileSync(join(f.root, 'agents/worker-exec.md'), '# changed after the run\n');
  const verified = verifySmoke({ instance: f.root });
  assert.deepEqual(failed(verified), []);
  assert.deepEqual(Object.keys(verified.record.workerRules.files), ['exec', 'check', 'guard', 'contract', 'meta', 'verify', 'chaos']);
  assert.ok(Object.values(verified.record.workerRules.files).every(Number.isSafeInteger) && Object.values(verified.record.workerRules.sections).every(Number.isSafeInteger));
  assert.ok(!('workerRules' in verified.evidence) && !JSON.stringify(verified.evidence).includes('worker-exec.md'), 'the evidence holds the check, not the files');
  const header = name => `Rules file: ${batch.workerRules[name].path} (${batch.workerRules[name].digest}), ${batch.workerRules[name].bytes} bytes:\n`;
  assert.ok(batch.args.workerRules.check.includes(header('check')));
  reseal(record, { args: { ...batch.args, workerRules: { ...batch.args.workerRules, check: batch.args.workerRules.check.replace(header('check'), '') } } });
  const lacking = verifySmoke({ instance: f.root });
  assert.ok(failed(lacking).includes('worker-rules'), failed(lacking).join(', '));
  assert.match(lacking.record.checks.find(entry => entry.name === 'worker-rules').reason, /the frozen rules lack check: agents\/worker-check\.md, check: agents\/router-worker-contract\.md, check: kit\/agents\/_shared\/meta-rules\.md, check: agents\/_shared\/verify-discipline\.md$/);
  writeFileSync(record, kept); reseal(record, { args: { ...batch.args, guardRules: batch.args.guardRules.replace(header('chaos'), '') } });
  assert.match(verifySmoke({ instance: f.root }).record.checks.find(entry => entry.name === 'worker-rules').reason, /lack guard: kit\/agents\/chaos\.md$/);
  writeFileSync(record, kept); reseal(record, { workerRules: { ...batch.workerRules, guard: { ...batch.workerRules.guard, digest: `sha256:${'0'.repeat(64)}` } } });
  assert.match(verifySmoke({ instance: f.root }).record.checks.find(entry => entry.name === 'worker-rules').reason, /lack guard: agents\/worker-guard\.md, guard: agents\/router-worker-contract\.md, guard: kit\/agents\/_shared\/meta-rules\.md, guard: kit\/agents\/chaos\.md$/);
  writeFileSync(record, kept); reseal(record, { workerRules: undefined });
  assert.match(verifySmoke({ instance: f.root }).record.checks.find(entry => entry.name === 'worker-rules').reason, /names no rules files: an earlier kit opened it/);
  writeFileSync(record, kept);
});

test('verify fails monitoring-attested without the PM\'s attestation, and one-commit for a commit record that is not chained or that held, left or escalated anything', async t => {
  const { f, open } = await smokeRun(t), lifecycle = join(f.root, 'agents/lifecycle.md'), ledger = readFileSync(lifecycle, 'utf8');
  writeFileSync(lifecycle, ledger.split('\n').filter(line => !line.startsWith('- Monitoring attestation ')).join('\n'));
  const unattested = verifySmoke({ instance: f.root });
  assert.deepEqual(failed(unattested), ['monitoring-attested']); assert.match(unattested.record.checks.find(entry => entry.name === 'monitoring-attested').reason, /^missing: no one attested/);
  writeFileSync(lifecycle, ledger);
  const file = join(f.root, 'batches', open.runId, 'commit.json'), kept = readFileSync(file, 'utf8');
  for (const change of [{ held: [{ ticket: 'US-02', reason: 'rejected' }] }, { left: ['notes.txt'] }, { escalations: [{ runIds: [open.runId] }] }, { batchDigest: `sha256:${'0'.repeat(64)}` }, { afterDigest: `sha256:${'0'.repeat(64)}` }]) {
    reseal(file, change);
    assert.deepEqual(failed(verifySmoke({ instance: f.root })), ['one-commit'], JSON.stringify(change));
    writeFileSync(file, kept);
  }
  assert.deepEqual(failed(verifySmoke({ instance: f.root })), []);
});

test('verify refuses a batch that is not one SMOKE ticket, also by --run, and a record that is not intact, writing nothing', async t => {
  const f = live(t), planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  const { tickets: [smokeTicket], ...fields } = JSON.parse(f.read(SMOKE_FILE)), note = `# Kit smoke\n\nSee [${planned.link}](../../${planned.link}).\n`;
  const other = { ...smokeTicket, id: 'US-02', title: 'Ticket US-02', goal: 'Goal of US-02', acceptance: ['US-02 acceptance holds'], paths: ['src/authz.js'] };
  const { open } = await runBatch(f, [smokeTicket, other], { [planned.path]: note, 'src/authz.js': 'export const token = "x";\n' }, fields);
  for (const reviewer of ['security', 'architect', 'code']) {
    const made = f.brief(reviewer, electiveFor(planned, reviewer)), report = reviewer === 'security' ? failing(reportOf(made), 'US-02', 'kit.sec.secret-in-code') : reportOf(made);
    assert.equal(f.judge(reviewer, byFile(f, made, { report })).outcome, 'accepted');
  }
  assert.deepEqual(f.resolve().removed.map(entry => entry.ticket), ['US-02'], 'the second ticket is held');
  assert.equal(f.commit().errors, undefined);
  assert.match(refused(verifySmoke({ instance: f.root, runId: open.runId })), /is not a smoke: a smoke holds exactly one SMOKE-<n> ticket, and it holds 2 \(SMOKE-1, US-02\)/);
  assert.match(refused(verifySmoke({ instance: f.root })), /No archived batch has a SMOKE- ticket/);
  const record = join(f.root, 'batches', open.runId, 'batch.json'), body = JSON.parse(readFileSync(record, 'utf8'));
  writeFileSync(record, JSON.stringify({ ...body, tickets: [smokeTicket] }));
  assert.match(refused(verifySmoke({ instance: f.root, runId: open.runId })), /not intact or names another run; nothing was written/);
  assert.ok(!existsSync(join(f.root, 'smoke')), 'no smoke record was written');
  assert.match(refused(verifySmoke({ instance: f.root, runId: '../escape' })), /No archived batch of that run id/);
});

test('verify fails review-architect when Architect\'s review was not obtained', async t => {
  const { f } = await smokeRun(t, { architect: [{}, {}] }), verified = verifySmoke({ instance: f.root });
  assert.ok(failed(verified).includes('review-architect'), failed(verified).join(', '));
  assert.ok(!failed(verified).includes('launch-script') && !failed(verified).includes('review-security'));
  assert.match(verified.record.checks.find(entry => entry.name === 'review-architect').reason, /no accepted verdict \(refused, not-obtained\)/);
});

for (const reviewer of ['security', 'architect']) test(`verify fails when the elective review of ${reviewer} was never briefed, though the batch committed`, async t => {
  const { f, open } = await smokeRun(t, { unbriefed: [reviewer] }), verified = verifySmoke({ instance: f.root });
  assert.ok(existsSync(join(f.root, 'batches', open.runId, 'commit.json')));
  assert.deepEqual(failed(verified), ['reviewers-required', `review-${reviewer}`, `transcript-${reviewer}`]);
  assert.match(reasonOf(verified, 'reviewers-required'), new RegExp(`${reviewer} not briefed`));
  assert.equal(verified.evidence.passed, false);
});

test('verify accepts a required review of each reviewer as it accepts an elective one, and no brief record that was changed', async t => {
  const { f, open } = await smokeRun(t), file = join(f.root, 'batches', open.runId, 'review-security.json'), kept = JSON.parse(readFileSync(file, 'utf8'));
  const [entry] = kept.entries, brief = body => { const { digest: _, ...rest } = body; return { ...rest, digest: digest(rest) }; };
  writeFileSync(file, JSON.stringify({ ...kept, entries: [brief({ ...entry, tickets: entry.tickets.map(item => ({ ...item, elective: false })) })] }));
  const required = verifySmoke({ instance: f.root });
  assert.deepEqual(failed(required), []); assert.equal(reasonOf(required, 'reviewers-required'), 'security required, architect elective, code required');
  for (const changed of [{ ...entry, briefDigest: `sha256:${'0'.repeat(64)}` }, brief({ ...entry, runId: 'another-run' }), brief({ ...entry, reviewer: 'architect' }), brief({ ...entry, tickets: [] })]) {
    writeFileSync(file, JSON.stringify({ ...kept, entries: [changed] }));
    assert.deepEqual(failed(verifySmoke({ instance: f.root })), ['reviewers-required']);
  }
});

test('verify fails when the accepted verdict answers an earlier brief than the latest one', async t => {
  const { f, open } = await smokeRun(t), file = join(f.root, 'batches', open.runId, 'review-security.json'), kept = JSON.parse(readFileSync(file, 'utf8'));
  const [first] = kept.entries, brief = body => { const { digest: _, ...rest } = body; return { ...rest, digest: digest(rest) }; };
  for (const [latest, why] of [[{ attempt: 2, briefDigest: `sha256:${'0'.repeat(64)}` }, /security elective, but its accepted verdict answers brief 1 and the latest is brief 2/],
    [{ briefDigest: `sha256:${'0'.repeat(64)}` }, /security elective, but its accepted verdict answers brief 1 with another digest/]]) {
    writeFileSync(file, JSON.stringify({ ...kept, entries: [first, brief({ ...first, ...latest })] }));
    const stale = verifySmoke({ instance: f.root });
    assert.deepEqual(failed(stale), ['reviewers-required']); assert.match(reasonOf(stale, 'reviewers-required'), why);
  }
});

const ROUTE_ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const THIRD = '0199aaaa-0000-7000-8000-000000000003';
const answered = (events = turn()) => ({ session: true, events, answer: { module: ROUTE_ANSWER, variant: 'pass' } });
// The engine's worker and checker transcripts, rewritten with the runtime version on each entry, before settle reads them.
function versioned(meter, version) {
  for (const row of meter.subagents.filter(entry => entry.workflowRunId && !/guard/.test(entry.agentId)))
    writeFileSync(row.file, readFileSync(row.file, 'utf8').trim().split('\n').map(line => JSON.stringify({ ...JSON.parse(line), version })).join('\n') + '\n');
  return meter;
}
// The whole smoke with the frozen setting routing `roles` to the stand-in for codex, whose calls are `calls`, in order. A review
// the stand-in did not answer goes to an internal reviewer by file.
async function externalSmoke(t, { calls = [answered(), answered(turn(OTHER)), answered(turn(THIRD))], roles = ['security', 'architect', 'code'] } = {}) {
  const f = live(t), kitCommit = pinKit(f), planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const { tickets: [smokeTicket], ...fields } = JSON.parse(f.read(SMOKE_FILE)), note = `# Kit smoke note\n\nSee [${planned.link}](../../${planned.link}).\n`;
  const { open, result, guardianBrief } = await engineRun(f, [smokeTicket], { [planned.path]: note }, fields);
  // The setting as before freezes it on a kit whose release flag is on.
  const setting = { ...DEFAULT_SETTING, roles, timeoutSeconds: 60, released: true, profiled: true };
  reseal(join(f.root, BATCH_FILE), { externalReviewer: { setting, digest: digest(setting) } });
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  const s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const rows = [];
  for (const reviewer of ['security', 'architect', 'code']) {
    const made = await routeBrief({ ...f.common, reviewer, tickets: electiveFor(planned, reviewer), testOnly: { base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });
    assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    if (made.verdict) continue;
    const file = byFile(f, made); assert.equal(f.judge(reviewer, file).outcome, 'accepted'); rows.push([file, made.record.wrapper]);
  }
  // Disposal takes its setup base from its caller: this commit names the test's.
  assert.equal(f.resolve().errors, undefined); assert.equal(f.commit(undefined, { testOnlyBase: base }).errors, undefined);
  const meter = versioned(withReviewers(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 5000]), rows), '9.9.9');
  assert.equal(settle(f, meter, open.runId).errors, undefined);
  attest(f, open.runId);
  const paths = reviewer => reviewPaths({ instance: f.root, runId: open.runId, reviewer, attempt: 1, base });
  return { f, open, kitCommit, paths, verify: () => verifySmoke({ instance: f.root, projectsRoot: f.base }) };
}
const reasonOf = (verified, name) => verified.record.checks.find(entry => entry.name === name)?.reason;

test('A smoke whose reviews were external verifies with a codex observation, external usage in its own unit and no reviewer token row of 0', async t => {
  const { f, open, paths, verify } = await externalSmoke(t), verified = verify();
  assert.equal(verified.errors, undefined, JSON.stringify(verified.errors));
  assert.deepEqual(failed(verified), [], JSON.stringify(verified.record.checks, null, 1));
  assert.deepEqual(verified.record.checks.map(entry => entry.name).filter(name => /security$/.test(name)), ['review-security', 'transcript-security', 'external-security', 'routed-security']);
  assert.ok(!existsSync(paths('security').snapshot) && existsSync(paths('security').first.stream), 'transcript-security passed after disposal, on the kept stream');
  const { evidence } = verified;
  assert.deepEqual(evidence.observations, { security: { provider: 'codex', cliVersion: '0.175.0' }, architect: { provider: 'codex', cliVersion: '0.175.0' }, code: { provider: 'codex', cliVersion: '0.175.0' } });
  assert.deepEqual(evidence.tokens.reviewers, {}, 'an external reviewer has no kit token row');
  assert.deepEqual(evidence.tokens.external, { security: { unit: 'codex-tokens', input: 1200, output: 450 }, architect: { unit: 'codex-tokens', input: 1200, output: 450 }, code: { unit: 'codex-tokens', input: 1200, output: 450 } });
  assert.equal(evidence.runtimeVersion, '9.9.9', 'read from the settled worker and checker transcripts');
  const shown = JSON.stringify(evidence);
  for (const secret of [open.runId, 'SMOKE-1', f.base, f.root, f.product, 'kit-smoke', paths('security').first.stream]) assert.ok(!shown.includes(secret), `${secret} leaked into ${shown}`);
});

test('A smoke whose routed review fell back fails routed-<r> and names the reason', async t => {
  const { verify } = await externalSmoke(t, { calls: [{ session: true, events: [], exit: 1 }] }), verified = verify();
  assert.deepEqual(failed(verified), ['routed-security', 'routed-architect', 'routed-code'], JSON.stringify(verified.record.checks, null, 1));
  assert.match(reasonOf(verified, 'routed-security'), /^fell back to the internal reviewer: [\w-]+ \(.+\)$/);
  assert.ok(!verified.record.checks.some(entry => entry.name.startsWith('external-')), 'no verdict names the provider');
  assert.deepEqual(verified.evidence.observations.security, { briefCarriage: 'file-read', reportSource: 'SubagentHandback' });
  assert.ok(!('external' in verified.evidence.tokens) || Object.keys(verified.evidence.tokens.external).length === 0);
});

test('A smoke whose external review was retried once verifies, with the usage of both calls', async t => {
  const { verify } = await externalSmoke(t, { calls: [{ session: true, events: turn(), last: 'not JSON' }, answered(turn(OTHER))], roles: ['security'] }), verified = verify();
  assert.match(reasonOf(verified, 'external-security'), /^answered by codex/);
  assert.deepEqual(verified.evidence.tokens.external, { security: { unit: 'codex-tokens', input: 2400, output: 900 } });
});

test('A smoke whose stream was changed fails external-<r>, as does a missing manifest, a first call not answered and an absent usage', async t => {
  const { f, open, paths, verify } = await externalSmoke(t, { roles: ['security'] }), file = join(f.root, 'batches', open.runId, 'external.json'), kept = readFileSync(file, 'utf8');
  assert.deepEqual(failed(verify()), []);
  const stream = readFileSync(paths('security').first.stream);
  writeFileSync(paths('security').first.stream, Buffer.concat([stream, Buffer.from('{"type":"item.completed"}\n')]).subarray(1));
  assert.match(reasonOf(verify(), 'external-security'), /stream .*changed/);
  writeFileSync(paths('security').first.stream, stream);
  writeFileSync(paths('security').first.stream, Buffer.concat([stream, Buffer.from('{"type":"item.completed"}\n')]));
  assert.deepEqual(failed(verify()), [], 'bytes after the prefix the adapter validated leave the verdict\'s stream intact');
  writeFileSync(paths('security').first.stream, stream);
  const state = JSON.parse(kept), call = state.calls['security-1-first'], claim = state.claims['security-1'].at(-1);
  const broken = (change, why) => {
    writeFileSync(file, JSON.stringify(change(structuredClone(state))));
    const verified = verify();
    assert.deepEqual(failed(verified), ['external-security'], why.source); assert.match(reasonOf(verified, 'external-security'), why);
  };
  broken(next => { delete next.claims['security-1'].at(-1).manifest; return next; }, /manifest/);
  broken(next => { next.calls['security-1-first'] = { ...call, result: { ...call.result, outcome: 'internal' } }; return next; }, /first call .*not answered/);
  broken(next => { const { usage, ...rest } = call.result; next.calls['security-1-first'] = { ...call, result: rest }; return next; }, /usage/);
  assert.equal(claim.route, 'external');
  writeFileSync(file, kept); assert.deepEqual(failed(verify()), []);
});

test('A smoke with Security external and Architect internal verifies each by its own route, and a usage count the stream did not give stays unavailable', async t => {
  const { f, open, verify } = await externalSmoke(t, { roles: ['security'] }), file = join(f.root, 'batches', open.runId, 'external.json');
  const verified = verify();
  assert.deepEqual(failed(verified), [], JSON.stringify(verified.record.checks, null, 1));
  const names = verified.record.checks.map(entry => entry.name);
  assert.ok(names.includes('external-security') && names.includes('routed-security') && !names.some(name => /-architect$/.test(name) && /^(external|routed)-/.test(name)), names.join(', '));
  assert.deepEqual(verified.evidence.observations, { security: { provider: 'codex', cliVersion: '0.175.0' }, architect: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' }, code: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' } });
  assert.deepEqual(Object.keys(verified.evidence.tokens.reviewers), ['architect', 'code'], 'only an internal reviewer has a kit token row');
  assert.ok(verified.evidence.tokens.reviewers.architect > 0);
  assert.deepEqual(verified.evidence.tokens.external, { security: { unit: 'codex-tokens', input: 1200, output: 450 } });
  assert.equal(verified.evidence.runtimeVersion, '9.9.9', 'read from the internal reviewer\'s transcript');
  const state = JSON.parse(readFileSync(file, 'utf8')), call = state.calls['security-1-first'];
  writeFileSync(file, JSON.stringify({ ...state, calls: { ...state.calls, 'security-1-first': { ...call, result: { ...call.result, usage: { ...call.result.usage, output: 'unavailable' } } } } }));
  const partial = verify();
  assert.deepEqual(failed(partial), [], 'one count unavailable is still a recorded usage');
  assert.deepEqual(partial.evidence.tokens.external, { security: { unit: 'codex-tokens', input: 1200, output: 'unavailable' } });
});

// The archived reviews.json with each entry `change` returns resealed; an undefined value drops the field.
function reviewsChanged(f, runId, change) {
  const path = join(f.root, 'batches', runId, 'reviews.json'), kept = JSON.parse(readFileSync(path, 'utf8'));
  const seal = entry => { const { digest: _, ...body } = Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)); return { ...body, digest: digest(body) }; };
  writeFileSync(path, JSON.stringify({ ...kept, entries: kept.entries.flatMap(entry => change(entry).map(seal)) }));
  return () => writeFileSync(path, JSON.stringify(kept));
}

test('routed-<r> needs the final verdict to name a provider and its brief attempt to hold a claim, and an archived external.json of another run is none', async t => {
  const { f, open, verify } = await externalSmoke(t, { roles: ['security'] }), file = join(f.root, 'batches', open.runId, 'external.json'), kept = readFileSync(file, 'utf8');
  assert.deepEqual(failed(verify()), []);
  const security = entry => entry.reviewer === 'security' && entry.provider === 'codex';
  let restore = reviewsChanged(f, open.runId, entry => [security(entry) ? { ...entry, provider: undefined } : entry]);
  let verified = verify();
  assert.deepEqual(failed(verified), ['routed-security'], JSON.stringify(verified.record.checks, null, 1));
  assert.match(reasonOf(verified, 'routed-security'), /final verdict names no provider/);
  restore();
  restore = reviewsChanged(f, open.runId, entry => [entry.reviewer === 'security' ? { ...entry, briefAttempt: 2 } : entry]);
  verified = verify();
  assert.ok(failed(verified).includes('routed-security'), JSON.stringify(verified.record.checks, null, 1));
  assert.match(reasonOf(verified, 'routed-security'), /brief 2 .*no claim/);
  restore();
  writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), runId: `${open.runId}x` }));
  verified = verify();
  assert.deepEqual(failed(verified), ['external-security', 'routed-security'], JSON.stringify(verified.record.checks, null, 1));
  assert.match(reasonOf(verified, 'routed-security'), /no brief of it was claimed/);
  writeFileSync(file, kept); assert.deepEqual(failed(verify()), []);
});

test('external-<r> checks the stream its second answer was judged from against the recorded second call', async t => {
  const { f, open, verify } = await externalSmoke(t, { roles: ['security'] }), file = join(f.root, 'batches', open.runId, 'external.json'), kept = JSON.parse(readFileSync(file, 'utf8'));
  const second = join(f.base, 'second-stream.jsonl'), unrelated = join(f.base, 'unrelated.jsonl'), bytes = Buffer.from('{"type":"item.completed"}\n'), other = Buffer.from('{"type":"other"}\n');
  writeFileSync(second, bytes); writeFileSync(unrelated, other);
  const judged = { file: second, bytes: bytes.length, digest: bytesDigest(bytes) };
  const call = { result: { outcome: 'answered', files: { stream: second }, streamed: { bytes: judged.bytes, digest: judged.digest } } };
  const recorded = calls => writeFileSync(file, JSON.stringify({ ...kept, calls: { ...kept.calls, ...calls } }));
  const finalized = answerTranscript => reviewsChanged(f, open.runId, entry => [entry.reviewer === 'security' && entry.finalizes ? { ...entry, finalizes: 'second-answer', answerTranscript } : entry]);
  const fails = why => { const verified = verify(); assert.deepEqual(failed(verified), ['external-security'], JSON.stringify(verified.record.checks, null, 1)); assert.match(reasonOf(verified, 'external-security'), why); };
  recorded({ 'security-1-second': call });
  let restore = finalized(judged);
  assert.deepEqual(failed(verify()), [], 'the second answer judged from the stream its recorded call names');
  writeFileSync(second, Buffer.concat([bytes, Buffer.from('later\n')]));
  assert.deepEqual(failed(verify()), [], 'bytes after the judged prefix leave it intact');
  writeFileSync(second, Buffer.from('{"type":"item.changed"}\n'));
  fails(/second answer.*changed/);
  rmSync(second);
  fails(/second answer.*cannot be read/);
  writeFileSync(second, bytes); restore();
  restore = finalized({ file: unrelated, bytes: other.length, digest: bytesDigest(other) });
  fails(/second answer is not the one its recorded second call names/);
  restore(); restore = finalized(undefined);
  fails(/second answer names no stream/);
  restore(); restore = finalized(judged);
  recorded({});
  fails(/second answer is not the one its recorded second call names/);
  recorded({ 'security-1-second': { result: { ...call.result, streamed: { ...call.result.streamed, bytes: 1 } } } });
  fails(/second answer is not the one its recorded second call names/);
});

// A `claude` that prints `version`, first on PATH; or no `claude` at all.
function runtimePath(t, f, version) {
  const bin = join(f.base, `bin-${version ?? 'none'}`), clean = process.env.PATH.split(delimiter).filter(dir => { try { accessSync(join(dir, 'claude'), constants.X_OK); return false; } catch { return true; } });
  mkdirSync(bin, { recursive: true });
  if (version) { writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "${version} (Claude Code)"\n`); chmodSync(join(bin, 'claude'), 0o755); }
  return [bin, ...clean].join(delimiter);
}
const smokeLine = (f, PATH) => spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8', env: { ...process.env, PATH, CLAUDE_CODE_EXECPATH: '' } }).stdout.split('\n').filter(line => line.includes('rw-smoke'));
const SHA = 'a'.repeat(40), evidenceOf = (kitCommit, runtimeVersion) => ({ schemaVersion: 1, kitCommit, runtimeVersion, date: '2026-12-02', passed: true });

test('validate-team --mode deployment warns until a passing smoke is on record for the pinned kit and the session\'s Claude Code, and never fails for it', t => {
  const f = live(t);
  writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${SHA}\n`);
  assert.deepEqual(smokeLine(f, runtimePath(t, f, null)), ['WARN - rw-smoke: Claude Code version unknown (neither CLAUDE_CODE_EXECPATH nor claude --version gives one): smoke evidence cannot be matched; run node kit/scripts/rw-smoke.mjs plan --instance . and follow its steps']);
  const PATH = runtimePath(t, f, '9.9.9');
  assert.match(smokeLine(f, PATH)[0], /^WARN - rw-smoke: no live smoke evidence for kit aaaaaaa on Claude Code 9\.9\.9 .*rw-smoke\.mjs plan --instance \./);
  mkdirSync(join(f.root, 'smoke')); writeFileSync(join(f.root, 'smoke/other.json'), JSON.stringify({ passed: true, evidence: evidenceOf(SHA, '9.9.8') }));
  assert.match(smokeLine(f, PATH)[0], /^WARN - rw-smoke: no live smoke/, 'another Claude Code version is not evidence');
  writeFileSync(join(f.kit, 'config/router-worker/smoke-evidence.json'), JSON.stringify([evidenceOf(SHA, '9.9.9')]));
  assert.deepEqual(smokeLine(f, PATH), ['PASS - rw-smoke: live smoke passed 2026-12-02 (kit) for kit aaaaaaa on Claude Code 9.9.9']);
  writeFileSync(join(f.kit, 'config/router-worker/smoke-evidence.json'), '[]');
  writeFileSync(join(f.root, 'smoke/run.json'), JSON.stringify({ passed: true, evidence: { ...evidenceOf(SHA, '9.9.9'), date: '2026-12-03' } }));
  assert.deepEqual(smokeLine(f, PATH), ['PASS - rw-smoke: live smoke passed 2026-12-03 (instance) for kit aaaaaaa on Claude Code 9.9.9']);
  const profile = JSON.parse(f.read('profiles/team-mode.json'));
  writeFileSync(join(f.root, 'profiles/team-mode.json'), JSON.stringify({ ...profile, mode: 'specialist' }));
  assert.deepEqual(smokeLine(f, PATH), [], 'only a live Router/Worker team is checked');
});

test('the runtime is the Claude Code the session runs, named by its binary, else the installed one; a smoke counts for the session that ran it', t => {
  assert.equal(runtimeVersion({ execPath: '/home/someone/.local/share/claude/versions/9.9.8' }), '9.9.8');
  const f = live(t), PATH = runtimePath(t, f, '9.9.9');
  writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${SHA}\n`);
  mkdirSync(join(f.root, 'smoke')); writeFileSync(join(f.root, 'smoke/run.json'), JSON.stringify({ passed: true, evidence: evidenceOf(SHA, '9.9.8') }));
  const line = execPath => spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8', env: { ...process.env, PATH, CLAUDE_CODE_EXECPATH: execPath } }).stdout.split('\n').filter(text => text.includes('rw-smoke'));
  assert.deepEqual(line('/opt/claude/versions/9.9.8'), ['PASS - rw-smoke: live smoke passed 2026-12-02 (instance) for kit aaaaaaa on Claude Code 9.9.8'], 'the session that ran the smoke, still on its version after an update');
  assert.match(line('/opt/claude/versions/9.9.9')[0], /^WARN - rw-smoke: no live smoke evidence for kit aaaaaaa on Claude Code 9\.9\.9/, 'a session on the updated version needs its own smoke');
  assert.match(line('/usr/local/bin/node')[0], /on Claude Code 9\.9\.9/, 'a binary not named after a version: the installed claude answers');
});

test('evidence run on an earlier kit commit covers the pin only when no runtime-boundary file changed since, in the kit list and in the instance\'s records', t => {
  const f = live(t), ran = pinKit(f), PATH = runtimePath(t, f, '9.9.9'), list = join(f.kit, 'config/router-worker/smoke-evidence.json');
  const docsOnly = pinKit(f, { 'docs/later.md': '# later\n', 'config/router-worker/smoke-evidence.json': JSON.stringify([evidenceOf(ran, '9.9.9')]) });
  assert.deepEqual([covers(f.kit, ran, ran), covers(f.kit, ran, docsOnly), covers(f.kit, docsOnly, ran)], [true, true, false], 'the pin, a descendant with docs and the evidence list only, not an older pin');
  assert.equal(covers(f.kit, 'f'.repeat(40), docsOnly), false, 'a commit the clone does not hold covers nothing');
  assert.equal(covers(join(f.base, 'no-kit'), ran, docsOnly), false, 'a git error covers nothing');
  assert.equal(smokeLine(f, PATH)[0], `PASS - rw-smoke: live smoke passed 2026-12-02 (kit) for kit ${docsOnly.slice(0, 7)} on Claude Code 9.9.9 (run on kit ${ran.slice(0, 7)}, no runtime-boundary change since)`);
  mkdirSync(join(f.root, 'smoke')); writeFileSync(join(f.root, 'smoke/run.json'), JSON.stringify({ passed: true, evidence: { ...evidenceOf(ran, '9.9.9'), date: '2026-12-03' } }));
  assert.deepEqual(smokeFor({ instance: f.root, runtime: '9.9.9' }).passed, { date: '2026-12-03', source: 'instance', ranOn: ran });
  const boundary = pinKit(f, { 'src/router-worker/smoke-plan.mjs': `${readFileSync(join(f.kit, 'src/router-worker/smoke-plan.mjs'), 'utf8')}\n` });
  assert.equal(covers(f.kit, ran, boundary), false); assert.equal(covers(f.kit, docsOnly, boundary), false);
  assert.equal(smokeFor({ instance: f.root, runtime: '9.9.9' }).passed, null, 'neither the kit list nor the instance record covers a runtime change');
  assert.match(smokeLine(f, PATH)[0], new RegExp(`^WARN - rw-smoke: no live smoke evidence for kit ${boundary.slice(0, 7)} on Claude Code 9\\.9\\.9`));
  writeFileSync(list, JSON.stringify([evidenceOf(boundary, '9.9.9')]));
  assert.deepEqual(smokeFor({ instance: f.root, runtime: '9.9.9' }).passed, { date: '2026-12-02', source: 'kit', ranOn: boundary }, 'evidence for the pin itself');
});

const scratch = t => { const dir = mkdtempSync(join(tmpdir(), 'rw-smoke-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const commitAll = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD').trim(); };

test('the pinned kit is the kit.lock pin, else the HEAD of a repository rooted at kit/, never an enclosing instance repository', t => {
  const root = scratch(t), lock = commit => writeFileSync(join(root, 'kit.lock'), `instance_schema=1\nkit_commit=${commit}\n`);
  mkdirSync(join(root, 'kit')); writeFileSync(join(root, 'kit/example.txt'), 'kit\n'); lock('unversioned');
  git(root, 'init', '-q'); commitAll(root, 'instance');
  assert.equal(pinnedKit(root), 'unknown', 'a plain kit/ folder inside a Git-managed instance');
  git(join(root, 'kit'), 'init', '-q'); const head = commitAll(join(root, 'kit'), 'kit');
  assert.equal(pinnedKit(root), head, 'a real kit checkout');
  const exported = process.env.GIT_DIR; process.env.GIT_DIR = join(root, '.git');
  try { assert.equal(pinnedKit(root), head, 'an exported GIT_DIR naming the instance repository does not stand in for kit/'); }
  finally { if (exported === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = exported; }
  lock(SHA); assert.equal(pinnedKit(root), SHA, 'an explicit pin wins');
});

test('a change to any file the launch runs is a runtime-boundary change; docs and the evidence list are not', t => {
  const kit = scratch(t), paths = ['scripts/preflight-run.mjs', 'scripts/lib/workflow-harness.mjs', 'docs/later.md', KIT_EVIDENCE];
  for (const path of paths) { mkdirSync(join(kit, path, '..'), { recursive: true }); writeFileSync(join(kit, path), 'one\n'); }
  git(kit, 'init', '-q'); let ran = commitAll(kit, 'kit');
  for (const [path, covered] of [['scripts/preflight-run.mjs', false], ['scripts/lib/workflow-harness.mjs', false], ['docs/later.md', true], [KIT_EVIDENCE, true]]) {
    writeFileSync(join(kit, path), `${readFileSync(join(kit, path), 'utf8')}more\n`); const pin = commitAll(kit, path);
    assert.equal(covers(kit, ran, pin), covered, path); ran = pin;
  }
  const exported = process.env.GIT_LITERAL_PATHSPECS; process.env.GIT_LITERAL_PATHSPECS = '1';
  t.after(() => { if (exported === undefined) delete process.env.GIT_LITERAL_PATHSPECS; else process.env.GIT_LITERAL_PATHSPECS = exported; });
  writeFileSync(join(kit, KIT_EVIDENCE), 'exported\n');
  assert.equal(covers(kit, ran, commitAll(kit, 'evidence')), true, 'an exported GIT_LITERAL_PATHSPECS does not pull the evidence list into the boundary');
});

test('every file a live batch imports or spawns, from rw-batch, the hooks and the engine, is inside the runtime boundary', () => {
  const kit = fileURLToPath(new URL('..', import.meta.url)), inBoundary = path => RUNTIME_BOUNDARY.some(entry => entry.endsWith('/') ? path.startsWith(entry) : path === entry);
  const seen = new Set(), queue = ['scripts/rw-batch.mjs', 'scripts/hooks/rw-dispatch-gate.mjs', 'scripts/hooks/rw-write-boundary.mjs', 'scripts/rw-search.mjs', '.claude/workflows/run-n-rounds.js'];
  while (queue.length) {
    const file = queue.shift(); if (seen.has(file)) continue; seen.add(file);
    const text = readFileSync(join(kit, file), 'utf8');
    const specs = [...text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s*['"](\.[^'"]+)['"]/gm), ...text.matchAll(/new URL\(\s*['"](\.[^'"]+\.m?js)['"],\s*import\.meta\.url\)/g)].map(match => match[1]);
    queue.push(...specs.map(spec => relative(kit, resolve(kit, dirname(file), spec))));
  }
  assert.ok(seen.has('src/router-worker/batch.mjs') && seen.has('scripts/measure-spawn.mjs'), 'the walk follows imports and spawns');
  assert.deepEqual([...seen].filter(path => !inBoundary(path)), []);
});

test('the receipt says whether a smoke is on record, and shows the first five trigger changes with their counts', t => {
  const f = live(t), file = join(f.base, 'batch.json');
  // A versioned kit, pinned, so the receipt can name it; the preflight checks the pin.
  git(f.kit, 'init', '-q'); git(f.kit, 'add', '-A'); git(f.kit, 'commit', '-q', '-m', 'kit');
  const sha = git(f.kit, 'rev-parse', 'HEAD').trim(); writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${sha}\n`);
  // An archived list with fewer triggers than the project's list now holds: seven patterns were added since.
  const previous = loadReview({ instance: f.root, kit: f.kit });
  mkdirSync(join(f.root, 'batches/rw-earlier'), { recursive: true }); writeFileSync(join(f.root, 'batches/rw-earlier/batch.json'), JSON.stringify({ openedAt: '2026-01-01T00:00:00.000Z', review: previous }));
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match: { glob: Array.from({ length: 7 }, (_, i) => `src/billing${i}/**`) } }], rules: [], adrs: [] }));
  writeFileSync(file, JSON.stringify({ tickets: [{ id: 'US-01', title: 'One', goal: 'One', acceptance: ['works'], paths: ['src/a.js'], estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, size: 'S' }],
    verificationCommands: COMMANDS, sensitivePaths: ['src/auth/**'], nextLifecycleNumber: 1 }));
  const before = PATH => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root, '--receipt'], { ...AS_SESSION, encoding: 'utf8', env: { ...process.env, PATH, CLAUDE_CODE_EXECPATH: '' } });
  const PATH = runtimePath(t, f, '9.9.9'), first = before(PATH);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const receipt = JSON.parse(first.stdout), record = JSON.parse(f.read(BATCH_FILE));
  assert.equal(receipt.smoke, `none for kit ${sha.slice(0, 7)} on Claude Code 9.9.9`);
  assert.equal(record.triggerChanges.added.length, 7, 'the record keeps every change');
  assert.deepEqual(receipt.triggerChanges, { previous: previous.digest, addedCount: 7, removedCount: 0, added: record.triggerChanges.added.slice(0, 5), removed: [], more: `...and 2 more in ${BATCH_FILE}` });
  assert.equal(abortBatch(f.common).errors, undefined);
  mkdirSync(join(f.root, 'smoke')); writeFileSync(join(f.root, 'smoke/run.json'), JSON.stringify({ passed: true, evidence: evidenceOf(sha, '9.9.9') }));
  const second = before(PATH);
  assert.equal(second.status, 0, second.stderr); assert.equal(JSON.parse(second.stdout).smoke, `passed 2026-12-02 (instance) for kit ${sha.slice(0, 7)} on Claude Code 9.9.9`);
  assert.equal(abortBatch(f.common).errors, undefined);
  const third = before(runtimePath(t, f, null));
  assert.equal(third.status, 0, third.stderr); assert.equal(JSON.parse(third.stdout).smoke, `none for kit ${sha.slice(0, 7)} on Claude Code unknown`, 'a missing claude never refuses the batch');
});

test('plan leaves the lifecycle number to before, so entries opened after the plan do not make before refuse', async t => {
  const f = live(t), planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] });
  assert.equal(planned.errors, undefined, JSON.stringify(planned.errors)); assert.equal('nextLifecycleNumber' in planned, false);
  const ledger = join(f.root, 'agents/lifecycle.md'), text = readFileSync(ledger, 'utf8'), counter = /Next NNN to assign: \**(\d+)/.exec(text);
  assert.ok(counter, 'the fixture ledger has a counter');
  writeFileSync(ledger, text.replace(counter[0], counter[0].replace(counter[1], String(Number(counter[1]) + 2).padStart(3, '0'))));
  const opened = await f.before(JSON.parse(f.read(SMOKE_FILE)));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.match(opened.runId, new RegExp(`-L${Number(counter[1]) + 2}-`));
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('plan refuses, naming the fix, when the external reviewer is on but this instance has no pinned executable or no login', t => {
  const f = live(t), s = setup(t, []), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path), identify = candidate => candidate.equals(bytes);
  mkdirSync(base);
  const plan = () => planSmoke({ testOnlyPlatform: 'darwin', testOnlyBase: base, testOnlyIdentify: identify, instance: f.root, sensitive: ['src/auth/**'] });
  const fix = /external reviewer is on .* not ready .*external-reviewer\.mjs setup --instance <instance-root> and log in.*"enabled" to false in profiles\/external-reviewer\.json/;
  assert.match(refused(plan()), fix);
  assert.equal(existsSync(join(f.root, SMOKE_FILE)), false, 'nothing is planned');
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: identify }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  assert.match(refused(plan()), /no login in its Codex home/, 'pinned but not logged in');
  writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  assert.equal(plan().errors, undefined, 'pinned and logged in');
  writeFileSync(join(f.root, 'profiles/external-reviewer.json'), JSON.stringify({ ...DEFAULT_SETTING, enabled: false }));
  rmSync(join(home, 'auth.json'));
  assert.equal(plan().errors, undefined, 'off for this instance: nothing to check');
});
