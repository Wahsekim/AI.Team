// The live smoke batch (docs/design/router-worker/smoke.md): plan writes one ticket every reviewer must review, the batch
// runs through the normal commands, verify judges the archive, and the validator and the receipt say whether one is on record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdirSync, renameSync, existsSync, readdirSync, chmodSync, accessSync, constants } from 'node:fs';
import { join, delimiter } from 'node:path';
import { spawnSync } from 'node:child_process';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { abortBatch, BATCH_FILE } from '../src/router-worker/batch.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { loadReview } from '../src/router-worker/review-triggers.mjs';
import { planSmoke, SMOKE_FILE } from '../src/router-worker/smoke-plan.mjs';
import { verifySmoke } from '../src/router-worker/smoke-verify.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { live, runBatch, transcriptOf, reportOf, briefReads, flaggedReads, COMMANDS } from './fixtures/router-worker/review.mjs';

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

// The whole smoke on the fixture team: plan, before, the engine on mock agents, after, both reviews by file with a hand-back,
// resolve, commit and settle. `architect`: the reports Architect returns, one per attempt.
async function smokeRun(t, { architect = [null], markers = false } = {}) {
  const f = live(t), planned = planSmoke({ instance: f.root, sensitive: ['src/auth/**'] });
  assert.equal(planned.errors, undefined, JSON.stringify(planned.errors));
  const { tickets: [planTicket], ...fields } = JSON.parse(f.read(SMOKE_FILE));
  const smokeTicket = markers ? { ...planTicket, title: `${MARK} title`, goal: `${MARK} goal`, commitMessage: `${MARK} commit` } : planTicket;
  const note = `# ${markers ? MARK : 'Kit smoke'} note\n\nA kit smoke note.\n\nSee [${planned.link}](../../../${planned.link}).\n`;
  const { open, guardianBrief } = await runBatch(f, [smokeTicket], { [planned.path]: note }, { ...fields, ...(markers ? { runId: `${MARK}-run` } : {}) });
  const rows = [];
  for (const reviewer of ['security', 'architect']) for (const given of reviewer === 'security' ? [null] : architect) {
    const made = f.brief(reviewer), file = byFile(f, made, given ? { report: given } : {});
    f.judge(reviewer, file); rows.push([file, made.record.wrapper]);
  }
  assert.equal(f.resolve().errors, undefined);
  const archived = f.commit().errors ? abortBatch(f.common) : null;
  assert.equal(archived?.errors, undefined);
  assert.equal(settle(f, withReviewers(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 5000]), rows), open.runId).errors, undefined);
  return { f, open, planned, rows };
}
const failed = verified => verified.record.checks.filter(entry => !entry.pass).map(entry => entry.name);

test('plan writes one ticket whose new note every reviewer must review by the kit\'s own triggers, with the confirmed command and the catalog\'s check method', t => {
  const f = live(t), first = planSmoke({ instance: f.root, sensitive: ['src/auth/**'], now: new Date('2026-12-02T10:00:00Z') });
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  const batch = JSON.parse(f.read(SMOKE_FILE)), [only] = batch.tickets;
  assert.deepEqual([only.id, only.paths, batch.verificationCommands, batch.sensitivePaths, only.methods], ['SMOKE-1', ['docs/kit-smoke/migrations/session-note-20261202t100000.md'], [COMMANDS[0]], ['src/auth/**'], { check: 'pstack-blast-radius' }]);
  assert.deepEqual(first.reviewers, ['security', 'architect']);
  assert.ok(first.because.includes('architect by kit.migration') && first.because.includes('security by kit.migration') && first.because.includes('security by kit.sensitive-word'), first.because.join(', '));
  assert.equal(first.link, 'src/app.js'); assert.ok(only.acceptance.some(line => line.includes('(../../../src/app.js)')));
  assert.equal(batch.nextLifecycleNumber, 1, 'read from the lifecycle counter line');
  assert.ok(only.estimate.outputTokens < 15000 && 5 * (only.estimate.outputTokens + 6000) < 4 * 21000, 'within the allowance and the stop line');
  const second = planSmoke({ instance: f.root, sensitive: ['src/auth/**'], command: COMMANDS[1], method: 'none', now: new Date('2026-12-02T10:05:00Z') });
  assert.notEqual(second.path, first.path, 'a fresh note per plan'); assert.equal(second.verificationCommand, COMMANDS[1]); assert.equal(second.method, 'none');
  assert.match(refused(planSmoke({ instance: f.root, sensitive: ['src/auth/**'], command: 'rm -rf /' })), /not a command the owner confirmed/);
  assert.match(refused(planSmoke({ instance: f.root, sensitive: ['src/auth/**'], method: 'other' })), /not a check method/);
  assert.match(refused(planSmoke({ instance: f.root })), /--sensitive <path>/);
});

test('plan refuses, saying what to do, a team that is not live, an open batch, the default branch and no confirmed command', t => {
  const f = live(t), profilePath = join(f.root, 'profiles/team-mode.json'), profile = JSON.parse(f.read('profiles/team-mode.json')), plan = () => refused(planSmoke({ instance: f.root, sensitive: ['src/auth/**'] }));
  writeFileSync(profilePath, JSON.stringify({ ...profile, status: 'proposed' })); assert.match(plan(), /not live in Router\/Worker mode/);
  writeFileSync(profilePath, JSON.stringify({ ...profile, limits: { ...profile.limits, allowedCommands: [] } })); assert.match(plan(), /allowedCommands is empty.*team-mode\.mjs limits/);
  writeFileSync(profilePath, JSON.stringify(profile));
  writeFileSync(join(f.root, BATCH_FILE), '{}'); assert.match(plan(), /A batch is open/); rmSync(join(f.root, BATCH_FILE));
  const main = git(f.product, 'branch', '--format=%(refname:short)').split('\n').find(name => ['main', 'master'].includes(name));
  git(f.product, 'checkout', '-q', main); assert.match(plan(), /default branch.*scratch branch/);
});

test('a whole smoke verifies: every check passes, the runtime observations are recorded, and the evidence holds none of the instance\'s strings', async t => {
  const { f, open, rows } = await smokeRun(t, { markers: true }), verified = verifySmoke({ instance: f.root });
  assert.equal(verified.errors, undefined, JSON.stringify(verified.errors));
  assert.deepEqual(failed(verified), [], JSON.stringify(verified.record.checks, null, 1));
  assert.deepEqual(verified.record.checks.map(entry => entry.name), ['launch-script', 'after-accepted', 'ticket-passed', 'checker-dispatched', 'guardian-verdict', 'verification-settled', 'document-check', 'reviewers-required',
    'review-security', 'transcript-security', 'review-architect', 'transcript-architect', 'one-commit', 'settled-metered']);
  const { evidence } = verified;
  assert.deepEqual(evidence.observations, { security: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' }, architect: { briefCarriage: 'file-read', reportSource: 'SubagentHandback' } });
  assert.deepEqual([evidence.passed, evidence.runtimeVersion, evidence.tokens.reviewers, evidence.tokens.perDuty], [true, '9.9.9', { security: 40000, architect: 40001 }, { exec: 12010, check: 6010, guard: 5010 }]);
  assert.ok(Number.isSafeInteger(evidence.tokens.mainSession) && Number.isSafeInteger(evidence.wallClockSeconds));
  assert.match(evidence.engineDigest, /^sha256:[a-f0-9]{64}$/); assert.equal(evidence.kitCommit, 'unknown', 'the fixture kit is unversioned');
  assert.deepEqual(Object.keys(evidence).sort(), ['checks', 'date', 'engineDigest', 'kitCommit', 'observations', 'passed', 'runtimeVersion', 'schemaVersion', 'tokens', 'wallClockSeconds']);
  const shown = JSON.stringify(evidence);
  for (const secret of [MARK, open.runId, 'SMOKE-1', f.base, f.root, f.product, 'kit-smoke', 'migrations', ...rows.map(([file, wrapper]) => wrapper), ...rows.map(([file]) => file)]) assert.ok(!shown.includes(secret), `${secret} leaked into ${shown}`);
  assert.equal(JSON.parse(f.read(`smoke/${open.runId}.json`)).passed, true);
  // The next smoke reads the sensitive paths from the archive and takes the next id.
  const next = planSmoke({ instance: f.root });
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

test('verify fails review-architect when Architect\'s review was not obtained', async t => {
  const { f } = await smokeRun(t, { architect: [{}, {}] }), verified = verifySmoke({ instance: f.root });
  assert.ok(failed(verified).includes('review-architect'), failed(verified).join(', '));
  assert.ok(!failed(verified).includes('launch-script') && !failed(verified).includes('review-security'));
  assert.match(verified.record.checks.find(entry => entry.name === 'review-architect').reason, /no accepted verdict \(refused, not-obtained\)/);
});

// A `claude` that prints `version`, first on PATH; or no `claude` at all.
function runtimePath(t, f, version) {
  const bin = join(f.base, `bin-${version ?? 'none'}`), clean = process.env.PATH.split(delimiter).filter(dir => { try { accessSync(join(dir, 'claude'), constants.X_OK); return false; } catch { return true; } });
  mkdirSync(bin, { recursive: true });
  if (version) { writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "${version} (Claude Code)"\n`); chmodSync(join(bin, 'claude'), 0o755); }
  return [bin, ...clean].join(delimiter);
}
const smokeLine = (f, PATH) => spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8', env: { ...process.env, PATH } }).stdout.split('\n').filter(line => line.includes('rw-smoke'));
const SHA = 'a'.repeat(40), evidenceOf = (kitCommit, runtimeVersion) => ({ schemaVersion: 1, kitCommit, runtimeVersion, date: '2026-12-02', passed: true });

test('validate-team --mode deployment warns until a passing smoke is on record for the pinned kit and the installed Claude Code, and never fails for it', t => {
  const f = live(t);
  writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${SHA}\n`);
  assert.deepEqual(smokeLine(f, runtimePath(t, f, null)), ['WARN - rw-smoke: Claude Code version unknown (claude not on PATH, or it printed no version): smoke evidence cannot be matched; run node kit/scripts/rw-smoke.mjs plan --instance . and follow its steps once it is installed']);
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

test('the receipt says whether a smoke is on record, and shows the first five trigger changes with their counts', t => {
  const f = live(t), file = join(f.base, 'batch.json');
  // A versioned kit, pinned, so the receipt can name it; the preflight checks the pin.
  git(f.kit, 'init', '-q'); git(f.kit, 'add', '-A'); git(f.kit, 'commit', '-q', '-m', 'kit');
  const sha = git(f.kit, 'rev-parse', 'HEAD').trim(); writeFileSync(join(f.root, 'kit.lock'), `instance_schema=1\nkit_commit=${sha}\n`);
  // An archived list with fewer triggers than the project's list now holds: seven patterns were added since.
  const previous = loadReview({ instance: f.root, kit: f.kit });
  mkdirSync(join(f.root, 'batches/rw-earlier'), { recursive: true }); writeFileSync(join(f.root, 'batches/rw-earlier/batch.json'), JSON.stringify({ openedAt: '2026-01-01T00:00:00.000Z', review: previous }));
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [{ id: 'billing', reviewers: ['security'], match: { glob: Array.from({ length: 7 }, (_, i) => `src/billing${i}/**`) } }], rules: [], adrs: [] }));
  writeFileSync(file, JSON.stringify({ tickets: [{ id: 'US-01', title: 'One', goal: 'One', acceptance: ['works'], paths: ['src/a.js'], estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, methods: { check: 'none' } }],
    verificationCommands: COMMANDS, sensitivePaths: ['src/auth/**'], nextLifecycleNumber: 1 }));
  const before = PATH => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'before', file, '--instance', f.root, '--receipt'], { encoding: 'utf8', env: { ...process.env, PATH } });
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
