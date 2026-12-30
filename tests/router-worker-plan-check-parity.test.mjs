// plan-check reports what before would refuse from the draft and the team's profiles alone, with before's own code and
// sentence (batch-reference.md, "Plan checks"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';
import { decideCandidate } from '../src/router-worker/scan-decisions.mjs';
import { DRAFT_CHECKS, draftRefusals } from '../src/router-worker/batch-draft.mjs';
import { recordOutcomes } from '../src/router-worker/escalations.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { ticket, live, batchOf, runBatch, codePassed } from './fixtures/router-worker/review.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { sealedReview, contest } from './fixtures/router-worker/dialogue.mjs';

const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const cli = (f, ...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv, '--instance', f.root], { encoding: 'utf8' });
const planCheck = (f, batch) => {
  const draft = join(f.base, 'draft.json');
  writeFileSync(draft, JSON.stringify(batch));
  const run = cli(f, 'plan-check', draft);
  return { status: run.status, lines: run.stderr.split('\n').filter(Boolean), stdout: run.stdout };
};
const refusals = result => (result.errors ?? []).map(error => `${error.code} ${error.reason}`);

const packaged = f => {
  put(f.product, 'quarry/README.md', '# quarry\n'); git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'quarry');
  put(f.root, 'profiles/packages.json', JSON.stringify({ schemaVersion: 1, packages: [{ name: 'quarry', dir: 'quarry' }] }));
};
const gated = f => {
  const limits = { pushGateCheck: 'sh ci/scan.sh', pushGatePaths: ['ci/scan.sh'] }, proposal = proposeLimits({ ...f.common, limits });
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposal.digest, atTerminal: true }).errors, undefined);
};
const SCAN = 'scan-2030-01-01T00-00-00-000Z', fromScan = { origin: { scan: SCAN, candidate: 'C-1' } };
const scanned = f => {
  const item = { id: 'C-1', title: 'One module', problem: 'The same rule is written twice.', change: 'Gather it in one module.', benefit: 'Locality', blastRadius: 'src/ only', risk: 'Low', acceptance: 'One module holds the rule.', files: ['src/shared.js'], location: 'src/shared.js:1', cost: 'S' };
  const line = { schemaVersion: 1, stage: 'scan-review', id: SCAN, reviewer: 'architect', attempt: 1, outcome: 'accepted', counted: [], tokens: null, result: 'candidates', candidates: [item], at: '2030-01-01T00:00:00.000Z' };
  put(f.root, 'reviews/scan.jsonl', JSON.stringify({ ...line, digest: digest(line) }) + '\n');
  assert.equal(decideCandidate({ ...f.common, scan: SCAN, candidate: 'C-1', outcome: 'queued', reason: 'worth doing' }).errors, undefined);
};
const handmade = f => put(f.root, 'handmade.patch', 'diff --git a/src/made.js b/src/made.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/made.js\n@@ -0,0 +1 @@\n+// made\n');
const uncounted = f => { const path = join(f.root, 'agents/lifecycle.md'); writeFileSync(path, readFileSync(path, 'utf8').replaceAll('Next NNN to assign', 'Next entry')); };
const escalated = f => { for (const runId of ['r1', 'r2']) recordOutcomes({ instance: f.root, runId, reviewer: 'security', outcomes: [{ ticket: 'T-90', outcome: 'rejected', finding: 'S-T-90-1' }], tickets: [{ id: 'T-90', paths: ['src/shared.js'] }], at: '2030-01-01T00:00:00.000Z' }); };
const filesOf = f => readdirSync(f.root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort().map(path => [path, readFileSync(path, 'utf8')]);
const estimate = extra => ({ execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000, ...extra });
const setup = (id, from) => ticket(id, [`src/${id}.js`], { setupCommands: Array.from({ length: 6 }, (_, i) => `npm run prepare-${from + i}`) });
const one = extra => batchOf(ticket('T-01', ['src/a.js'], extra));
// The kit's sensitive-word trigger flags each path for Security; the code reviewer takes every ticket.
const flagged = n => batchOf(...Array.from({ length: n }, (_, i) => ticket(`T-0${i + 1}`, [`src/auth${i + 1}.js`])));
const settledCall = (f, tokens) => {
  const sealed = body => ({ ...body, digest: digest(body) }), id = 'rw-settled';
  put(f.root, `batches/${id}/settlement.json`, JSON.stringify(sealed({ stage: 'batch-settled', runId: id, settledAt: '2030-01-01T00:00:00.000Z', reviews: [{ reviewer: 'security', attempt: 1, spentTokens: tokens }] })));
  put(f.root, `batches/${id}/reviews.json`, JSON.stringify({ entries: [sealed({ stage: 'review-verdict', reviewer: 'security', attempt: 1, tickets: [{ id: 'T-90' }] })] }));
};

// One draft per check before shares with plan-check: `check` is its name in DRAFT_CHECKS, `says` how before's sentence begins.
const CASES = {
  'a defect of the form': { check: 'form', batch: () => one({ riskFlags: [] }), says: /^BATCH_REFUSED Ticket T-01: riskFlags must list/ },
  'a lesson the index does not hold': { check: 'lessons', batch: () => one({ lessons: ['L99'] }), says: /^BATCH_REFUSED These lessons are not in the index/ },
  'a verification command the limits do not list': { check: 'commands', batch: () => ({ ...one(), verificationCommands: ['pwd', 'make test'] }), says: /^BATCH_REFUSED These verification commands are not among .*\(make test\)/ },
  'setup commands the owner could not confirm, over all the tickets': { check: 'setup', batch: () => batchOf(setup('T-01', 0), setup('T-02', 6)), says: /^SETUP_NOT_CONFIRMED The setup commands of T-01, T-02 .*cannot confirm them as they are drafted/ },
  'a ticket over its output allowance': { check: 'output', batch: () => one({ estimate: estimate({ outputTokens: 30000 }) }), says: /^TICKET_OUTPUT_OVER_ALLOWANCE Ticket T-01 is estimated at 30000/ },
  'a batch over the stop line': { check: 'output', batch: () => batchOf(...['T-01', 'T-02', 'T-03'].map(id => ticket(id, [`src/${id}.js`], { estimate: estimate({ outputTokens: 24000 }) }))), says: /^BATCH_OUTPUT_OVER_STOP_LINE The tickets are estimated at 72000/ },
  'a review list that is not valid': { check: 'reviewList', arrange: f => put(f.root, 'profiles/review.json', '{'), batch: () => one(), says: /^BATCH_REFUSED profiles\/review\.json is not valid/ },
  'an origin of another shape': { check: 'origin', batch: () => one({ origin: 'C-1' }), says: /^ORIGIN_INVALID Ticket T-01: origin must carry exactly/ },
  'a reviewer call estimated to reach its authorization': { check: 'reviewCalls', batch: () => flagged(8), says: /^REVIEW_OVER_AUTHORIZATION security: 8 flagged ticket\(s\) .*the kit default.*at most 7 of them fit in one batch for security; code: 8 flagged/ },
  'a reviewer call estimated from a settled call to reach its authorization': { check: 'reviewCalls', arrange: f => settledCall(f, 200000), batch: () => flagged(5), says: /^REVIEW_OVER_AUTHORIZATION security: 5 flagged ticket\(s\) .*estimated at 320000 tokens .*from the last 1 settled reviewer call\(s\) of this team.*at most 4 of them fit in one batch for security\. Nothing was started/ },
  'a ticket inside one package that names none': { check: 'packages', arrange: packaged, batch: () => batchOf(ticket('T-01', ['quarry/a.js'])), says: /^BATCH_REFUSED Ticket T-01 writes only inside the folder of package quarry .*"package": "quarry"/ },
  'a package the team does not have': { check: 'packages', batch: () => one({ package: 'web' }), says: /^BATCH_REFUSED Ticket T-01 names package web, but the team has no packages file/ },
  'a packages file that is not valid': { check: 'packages', arrange: f => put(f.root, 'profiles/packages.json', '{'), batch: () => one(), says: /^BATCH_REFUSED profiles\/packages\.json is not valid/ },
  'an external reviewer setting that is not valid': { check: 'externalSetting', arrange: f => put(f.root, 'profiles/external-reviewer.json', '{'), batch: () => one(), says: /^EXTERNAL_SETTING_REFUSED profiles\/external-reviewer\.json is not JSON/ },
  'a ticket that could write a file of pushGatePaths': { check: 'pushGate', arrange: gated, batch: () => batchOf(ticket('T-01', ['ci/**'], { expectedPaths: ['ci/a.sh'] })), says: /^BATCH_REFUSED These tickets could write a file the push-gate check reads \(T-01 ci\/\*\*; pushGatePaths: ci\/scan\.sh\)/ },
  'a run id that is no plain identifier': { check: 'runId', batch: () => ({ ...one(), runId: 'run one' }), says: /^BATCH_REFUSED The run id run one is not a plain identifier/ },
  'an estimate over the authorization per ticket': { check: 'compiles', batch: () => one({ estimate: estimate({ execTokens: 500000 }) }), says: /^BATCH_REFUSED The batch cannot be frozen: proposal\.estimate: Execution, check and rework estimates exceed ticket authorization$/ },
  'a sensitive path that is a pattern': { check: 'compiles', batch: () => ({ ...one(), sensitivePaths: ['src/*.js'] }), says: /^BATCH_REFUSED The batch cannot be frozen: policy\.sensitivePaths\[0\]: / },
  'a sensitive path that is a pattern, once for all the tickets': { check: 'compiles', batch: () => ({ ...batchOf(ticket('T-01', ['src/a.js']), ticket('T-02', ['src/b.js'])), sensitivePaths: ['src/*.js'] }), says: /^BATCH_REFUSED The batch cannot be frozen: policy\.sensitivePaths\[0\]: / },
  'four tickets from one scan': { check: 'scanTickets', arrange: scanned, batch: () => batchOf(...['T-01', 'T-02', 'T-03', 'T-04'].map(id => ticket(id, [`src/${id}.js`], fromScan))), says: /^SCAN_TICKETS_OVER 4 tickets name scan-\S+ as origin \(T-01, T-02, T-03, T-04\): at most 3/ },
  'checkOnly on a patch the kit did not save': { check: 'checkOnlyResume', arrange: handmade, batch: () => batchOf(ticket('T-01', ['src/made.js'], { resume: 'handmade.patch', checkOnly: true })), says: /^BATCH_REFUSED Ticket T-01 cannot run check-only: its resume is not the patch the kit saved for it/ },
  'a ticket that shares a file with an escalated one, and one that depends on it': { check: 'escalated', arrange: escalated, batch: () => batchOf(ticket('T-01', ['src/shared.js']), ticket('T-02', ['src/b.js'], { dependsOn: ['T-01'] }), ticket('T-03', ['src/c.js'])), says: /^TICKET_ESCALATED These tickets are blocked by an escalation the owner has not acknowledged: T-01 \(ESC-T-90-r2\), T-02 \(ESC-T-90-r2\)\. / },
  'a date that is no text': { check: 'run', batch: () => ({ ...one(), date: 123 }), says: /^BATCH_REFUSED The batch cannot be frozen: run: run fields have the wrong type$/ },
  'a date the calendar does not have': { check: 'run', batch: () => ({ ...one(), date: '2026-02-30' }), says: /^BATCH_REFUSED The batch cannot be frozen: run: The engine validator rejected the arguments: date must be a real/ },
  'a lifecycle number over the cap of the engine': { check: 'run', arrange: uncounted, batch: () => ({ ...one(), nextLifecycleNumber: 1000001 }), says: /^BATCH_REFUSED The batch cannot be frozen: run: The engine validator rejected the arguments: nextLifecycleNumber exceeds the engine cap/ },
  'a lifecycle number that is no whole number': { check: 'run', arrange: uncounted, batch: () => ({ ...one(), nextLifecycleNumber: '7' }), says: /^BATCH_REFUSED The batch cannot be frozen: run: run fields have the wrong type$/ },
};
for (const [name, { arrange, batch, says }] of Object.entries(CASES)) test(`plan-check reports ${name} with the words of before`, async t => {
  const f = live(t);
  arrange?.(f);
  const refused = refusals(await f.before(batch()));
  assert.equal(refused.length, 1, JSON.stringify(refused));
  assert.match(refused[0], says);
  const checked = planCheck(f, batch());
  assert.deepEqual(checked, { status: 1, lines: refused, stdout: checked.stdout });
});

test('plan-check reports a product root a quoted shell command cannot hold with the words of before', async t => {
  const f = live(t), profile = join(f.root, 'profiles/team-mode.json'), odd = `${f.product}$1`;
  renameSync(f.product, odd);
  const mode = JSON.parse(readFileSync(profile, 'utf8')); mode.spec.project.productRoot = odd; writeFileSync(profile, JSON.stringify(mode));
  const refused = refusals(await f.before(one()));
  assert.equal(refused.length, 1, JSON.stringify(refused));
  assert.match(refused[0], /^BATCH_REFUSED The path of the product repository holds a character/);
  assert.ok(planCheck(f, one()).lines.includes(refused[0]));
});

test('plan-check reports two tickets that share a file with checkOnly on one of them with the words of before', async t => {
  const f = live(t), replan = { cause: 'The batch was held whole', feasible: 'The goal fits the paths', change: 'The saved work is checked again' };
  const owner = extra => ticket('T-01', ['src/a.js', 'src/shared.js'], extra), follower = extra => ticket('T-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['T-01'], ...extra });
  const { open } = await runBatch(f, [owner(), follower()], { 'src/a.js': '// a\n', 'src/shared.js': '// shared\n', 'src/b.js': '// b\n' });
  codePassed(f); assert.equal(abortBatch(f.common).errors, undefined);
  const saved = JSON.parse(cli(f, 'left').stdout), resume = id => ({ resume: saved.tickets.find(entry => entry.ticket === id).resume, replan });
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  const draft = () => batchOf(owner({ ...resume('T-01'), checkOnly: true }), follower(resume('T-02')));
  const refused = refusals(await f.before(draft()));
  assert.match(refused[0], /^BATCH_REFUSED Tickets T-01 and T-02 share src\/shared\.js: they run check-only together or not at all/);
  assert.deepEqual(planCheck(f, draft()).lines, refused);
});

const OVER = 'BATCH_REFUSED The batch cannot be frozen: proposal.estimate: Execution, check and rework estimates exceed ticket authorization';
test('plan-check names each ticket whose brief cannot be frozen, also beside a package problem and a date no calendar has', t => {
  const f = live(t), heavy = { estimate: estimate({ execTokens: 500000 }) };
  packaged(f);
  const { status, lines } = planCheck(f, { ...batchOf(ticket('T-01', ['quarry/a.js']), ticket('T-02', ['src/b.js'], heavy), ticket('T-03', ['src/c.js'], heavy)), date: '2026-02-30' });
  assert.equal(status, 1);
  assert.match(lines[0], /^BATCH_REFUSED Ticket T-01 writes only inside the folder of package quarry/);
  assert.deepEqual(lines.slice(1, 3), [`${OVER} (ticket T-02)`, `${OVER} (ticket T-03)`]);
  assert.match(lines[3], /date must be a real/);
  assert.equal(lines.length, 4);
  const none = planCheck(f, { ...batchOf(ticket('T-01', ['quarry/a.js'])), date: '2026-02-30' }).lines;
  assert.deepEqual(none, [lines[0], lines[3]], 'the date is judged when no brief can be compiled');
});

test('plan-check reports tickets whose briefs alone pass the bound of the engine arguments', async t => {
  const f = live(t), acceptance = Array.from({ length: 8 }, (_, i) => `Criterion ${i}: ${'the list keeps its order. '.repeat(40)}`), limits = { authorizationPerReviewerCall: 9000000 };
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
  const draft = batchOf(...Array.from({ length: 70 }, (_, i) => ticket(`T-${10 + i}`, [`src/t${i}.js`], { acceptance }))), said = /^ARGS_TOO_LARGE The batch cannot be frozen: run: The frozen arguments are \d+ bytes, over the 1048576 .*: 70 ticket\(s\)/;
  assert.match(refusals(await f.before(draft))[0], said);
  const { status, lines } = planCheck(f, draft);
  assert.equal(status, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0], said);
});

test('plan-check counts what a ticket depends on in the size of the engine arguments, as before does', async t => {
  const f = live(t), acceptance = Array.from({ length: 8 }, (_, i) => `Criterion ${i}: ${'the list keeps its order. '.repeat(40)}`), limits = { authorizationPerReviewerCall: 9000000 };
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
  const ids = Array.from({ length: 45 }, (_, i) => `T-DEPENDS-ON-EARLIER-${10 + i}`), drafted = chained => batchOf(...ids.map((id, i) => ticket(id, [`src/t${i}.js`], { acceptance, ...(chained ? { dependsOn: ids.slice(0, i) } : {}) })));
  const briefs = line => Number(/^ARGS_TOO_LARGE .* whose briefs take (\d+) bytes/.exec(line)?.[1]);
  const added = async said => briefs(await said(drafted(true))) - briefs(await said(drafted(false)));
  const inPlanCheck = await added(draft => planCheck(f, draft).lines[0]), inBefore = await added(async draft => refusals(await f.before(draft))[0]);
  assert.ok(inBefore > 0, `${inBefore} bytes`);
  assert.equal(inPlanCheck, inBefore);
});

test('plan-check judges with the limits before would use, and says so when before would use none', async t => {
  const f = live(t), path = join(f.root, 'profiles/team-mode.json'), kept = readFileSync(path, 'utf8'), draft = { ...one(), verificationCommands: ['make test'] };
  const edit = change => { const mode = JSON.parse(kept); change(mode); writeFileSync(path, JSON.stringify(mode)); };
  for (const [change, says] of [
    [mode => { delete mode.limits; }, /does not hold the limits of this team/],
    [mode => { delete mode.limits.authorizationPerReviewerCall; }, /does not hold authorizationPerReviewerCall/],
    [mode => { mode.limits.allowedCommands.push('make test'); }, /are not the limits the owner last confirmed/],
    [mode => { mode.limits.attemptsPerTicket = 0; }, /The limits in profiles\/team-mode\.json are not valid/],
  ]) {
    edit(change);
    assert.match(refusals(await f.before(draft))[0], says);
    const { status, lines, stdout } = planCheck(f, draft);
    assert.deepEqual([status, lines], [0, []]);
    assert.match(JSON.parse(stdout).notChecked, says);
  }
  for (const change of [mode => { delete mode.confirmedProposal; delete mode.specDigest; }, mode => { delete mode.spec.project.slug; }, mode => { delete mode.staffing.exec.tools; }]) {
    edit(change);
    const { status, lines, stdout } = planCheck(f, draft);
    assert.deepEqual([status, lines], [0, []]);
    assert.match(JSON.parse(stdout).notChecked, /profiles\/team-mode\.json is not the profile of a Router\/Worker team/);
  }
});

test('plan-check reports the problems of several checks in one answer, in the order of before, and writes nothing', async t => {
  const f = live(t);
  packaged(f); gated(f);
  const held = filesOf(f), draft = { ...batchOf(ticket('T-01', ['quarry/a.js'], { lessons: ['L99'] }), ticket('T-02', ['ci/scan.sh'])), verificationCommands: ['make test'] };
  const { status, lines } = planCheck(f, draft);
  assert.equal(status, 1);
  assert.deepEqual(lines.map(line => line.replace(/^(BATCH_REFUSED (?:\S+ ){3}).*$/, '$1').trim()), ['BATCH_REFUSED These lessons are', 'BATCH_REFUSED These verification commands', 'BATCH_REFUSED Ticket T-01 writes', 'BATCH_REFUSED These tickets could']);
  assert.deepEqual(filesOf(f), held);
});

test('plan-check reports a saved patch the system cannot read with the words of before', { skip: process.getuid?.() === 0 }, async t => {
  const f = live(t), path = 'left/r1/T-90.patch', draft = () => one({ resume: 'handmade.patch' });
  handmade(f); put(f.root, path, 'x'); chmodSync(join(f.root, path), 0o000); t.after(() => chmodSync(join(f.root, path), 0o600));
  const refused = refusals(await f.before(draft()));
  assert.deepEqual(refused, ['BATCH_REFUSED The batch could not be prepared: EACCES']);
  assert.deepEqual(planCheck(f, draft()).lines, refused);
});

test('plan-check reports a packages file, and a conventions file, the system cannot read with the words of before', { skip: process.getuid?.() === 0 }, async t => {
  const f = live(t), packages = 'profiles/packages.json', conventions = 'profiles/stack/app.md', draft = () => one({ package: 'app' });
  put(f.root, packages, JSON.stringify({ schemaVersion: 1, packages: [{ name: 'app', dir: 'src', conventions }] })); put(f.root, conventions, '# app\n');
  for (const [path, said] of [[packages, /^BATCH_REFUSED profiles\/packages\.json cannot be read \(EACCES\)\. /], [conventions, /^BATCH_REFUSED profiles\/packages\.json is not valid: profiles\/stack\/app\.md cannot be read \(EACCES\)\. /]]) {
    chmodSync(join(f.root, path), 0o000); t.after(() => chmodSync(join(f.root, path), 0o600));
    const refused = refusals(await f.before(draft()));
    assert.equal(refused.length, 1); assert.match(refused[0], said);
    assert.deepEqual(planCheck(f, draft()).lines, refused);
    chmodSync(join(f.root, path), 0o600);
  }
});

const unreadable = (t, f) => { const file = join(f.root, 'left/r1/T-90.patch'); handmade(f); put(f.root, 'left/r1/T-90.patch', 'x'); chmodSync(file, 0o000); t.after(() => chmodSync(file, 0o600)); };
test('before answers a saved patch the system cannot read with that error alone, whatever it found before, and asks the owner nothing', { skip: process.getuid?.() === 0 }, async t => {
  const f = live(t), told = join(f.root, 'owner-todo.json'), draft = () => ({ ...one({ resume: 'handmade.patch' }), verificationCommands: ['make test'] });
  const unconfirmed = await f.before({ ...one(), verificationCommands: ['make test'] });
  assert.match(refusals(unconfirmed)[0], /^BATCH_REFUSED These verification commands are not among/);
  assert.ok(existsSync(told), 'the command alone is a step for the owner');
  rmSync(told);
  unreadable(t, f);
  assert.deepEqual(await f.before(draft()), { errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: 'The batch could not be prepared: EACCES' }] });
  assert.ok(!existsSync(told));
  put(f.root, 'profiles/plan-checks.json', JSON.stringify({ schemaVersion: 1, suiteWide: { paths: ['tests/setup.js'], words: ['autoload'] }, rules: { 'suite-order': 'refuse' } }));
  const early = extra => batchOf(ticket('T-01', ['tests/setup.js'], extra), ticket('T-02', ['src/b.js']));
  assert.match(refusals(await f.before(early()))[0], /^PLAN_CHECK_REFUSED /);
  assert.deepEqual(refusals(await f.before(early({ resume: 'handmade.patch' }))), ['BATCH_REFUSED The batch could not be prepared: EACCES']);
});

test('plan-check reports a saved patch the system cannot read once, beside the other refusals', { skip: process.getuid?.() === 0 }, async t => {
  const f = live(t);
  unreadable(t, f);
  const { status, lines } = planCheck(f, { ...one({ resume: 'handmade.patch' }), verificationCommands: ['make test'] });
  assert.equal(status, 1);
  assert.equal(lines.length, 2, JSON.stringify(lines));
  assert.match(lines[0], /^BATCH_REFUSED These verification commands are not among/);
  assert.equal(lines[1], 'BATCH_REFUSED The batch could not be prepared: EACCES');
});

test('plan-check refuses a ticket that waits for a review an abort could not finalize with the words of before, and finalizes nothing', async t => {
  const { f, open, object } = await sealedReview(t), { runId } = open, store = join(f.root, 'reviews/tickets.jsonl');
  assert.equal(object({ contested: [contest('S-US-01-1')] }).errors, undefined);
  mkdirSync(store, { recursive: true });
  assert.match(abortBatch(f.common).unsettled ?? '', /EISDIR/);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
  const replan = { cause: 'The review was not finalized', feasible: 'The goal fits the paths', change: 'The finding is answered' };
  const waits = () => batchOf(ticket('US-01', ['src/authz.js'], { replan })), refused = refusals(await f.before(waits()));
  assert.equal(refused.length, 1, JSON.stringify(refused));
  assert.match(refused[0], new RegExp(`^REVIEW_NOT_FINALIZED These tickets wait for reviews an abort could not finalize: US-01 \\(batch ${runId}: .*EISDIR`));
  assert.deepEqual(planCheck(f, waits()), { status: 1, lines: refused, stdout: planCheck(f, waits()).stdout });
  assert.deepEqual(planCheck(f, batchOf(ticket('US-10', ['lib/z.js']))).lines, [], 'an unrelated ticket goes on');
  rmSync(store, { recursive: true });
  const held = filesOf(f);
  assert.deepEqual(planCheck(f, waits()).lines, refused, 'only before retries the finalization');
  assert.deepEqual(filesOf(f), held);
});

test('a draft plan-check passes opens, and what only before can know is left to it', async t => {
  const f = live(t);
  packaged(f); gated(f);
  const draft = batchOf(ticket('T-01', ['quarry/a.js'], { package: 'quarry' }), ticket('T-02', ['src/b.js']));
  writeFileSync(join(f.product, 'stray.txt'), 'not committed\n');
  assert.deepEqual(planCheck(f, draft).lines, []);
  assert.match(refusals(await f.before(draft))[0], /stray\.txt/);
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'stray');
  assert.equal(planCheck(f, draft).status, 0);
  assert.equal((await f.before(draft)).errors, undefined);
});

test('without the team\'s limits plan-check says which checks it left out', t => {
  const f = live(t), draft = { ...one(), verificationCommands: ['make test'] };
  assert.equal(JSON.parse(planCheck(f, one()).stdout).notChecked, undefined);
  writeFileSync(join(f.root, 'profiles/team-mode.json'), '{ not json');
  const { status, stdout } = planCheck(f, draft);
  assert.equal(status, 0);
  assert.match(JSON.parse(stdout).notChecked, /profiles\/team-mode\.json/);
});

test('plan-check prints the estimate of each flagged reviewer, its parts, their basis and how many tickets fit, for a draft that opens', async t => {
  const f = live(t), { status, lines, stdout } = planCheck(f, flagged(2)), { review } = JSON.parse(stdout);
  assert.deepEqual([status, lines], [0, []]);
  assert.deepEqual(review.reviewers.map(({ provider, ...entry }) => entry), ['security', 'code'].map(reviewer => ({ reviewer, tickets: ['T-01', 'T-02'], estimate: 120000, typical: 120000, fixed: 60000, perTicket: 30000, basis: 'default', observations: 0, fit: 7 })));
  assert.deepEqual([review.authorization, review.warnings, review.lines.length], [300000, [], 2]);
  assert.match(review.lines[0], /^security.*: 2 flagged ticket\(s\) \(T-01, T-02\) are estimated at 120000 tokens \(60000 \+ 30000 per ticket, the kit default: .*\), the bound that is compared with the authorization; a call of this size typically costs about 120000 tokens, the estimate for its lifecycle entry; at most 7 flagged ticket\(s\) fit in one batch$/);
  const opened = await f.before(flagged(2), { testOnlyPlatform: process.platform });
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.deepEqual(review.reviewers.map(({ fit, ...entry }) => entry), opened.reviewEstimate.reviewers, 'the figures before records');
});

test('plan-check prints the warning of before for a reviewer call at 80% of its authorization, and passes the draft', async t => {
  const f = live(t), { status, lines, stdout } = planCheck(f, flagged(6)), { review } = JSON.parse(stdout);
  assert.deepEqual([status, lines, review.warnings.length], [0, [], 2]);
  assert.match(review.warnings[0], /^security.*240000 tokens.*, 80% or more of the authorization per reviewer call of 300000/);
  assert.deepEqual(review.warnings, (await f.before(flagged(6), { testOnlyPlatform: process.platform })).reviewEstimate.warnings);
});

test('plan-check prints the estimate of a refused draft too, and none when the review list cannot be read', t => {
  const f = live(t), refused = planCheck(f, flagged(8));
  assert.equal(refused.status, 1);
  assert.deepEqual(JSON.parse(refused.stdout).review.reviewers.map(entry => [entry.reviewer, entry.estimate, entry.fit]), [['security', 300000, 7], ['code', 300000, 7]]);
  put(f.root, 'profiles/review.json', '{');
  const unread = planCheck(f, flagged(8));
  assert.equal(unread.lines.length, 1);
  assert.match(unread.lines[0], /^BATCH_REFUSED profiles\/review\.json is not valid/);
  assert.equal(JSON.parse(unread.stdout).review, undefined);
});

test('an external setting that cannot be read is refused once, and the estimate is still printed', t => {
  const f = live(t);
  put(f.root, 'profiles/external-reviewer.json', '{');
  const { lines, stdout } = planCheck(f, flagged(2));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^EXTERNAL_SETTING_REFUSED /);
  assert.deepEqual(JSON.parse(stdout).review.reviewers.map(entry => entry.estimate), [120000, 120000]);
});

// Existing files of the product, each of `bytes` bytes, as one commit.
const holding = (f, bytes, paths) => { for (const path of paths) put(f.product, path, 'x'.repeat(99).concat('\n').repeat(bytes / 100)); git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'files'); };
const SUITES = Array.from({ length: 5 }, (_, i) => `spec/suite${i}.js`), SMALL = Array.from({ length: 20 }, (_, i) => `lib/part${i}.js`);
const wide = (extra = {}) => batchOf(ticket('T-01', [...SUITES, 'lib/new.js'], extra), ticket('T-02', SMALL));
const SECURE = { riskFlags: ['payments'] };
const payloadWarnings = async (f, batch, platform = 'darwin') => (await draftRefusals(f.root, batch, { testOnlyPlatform: platform })).review.warnings.filter(line => line.includes('maxPromptBytes'));

test('plan-check warns, and passes the draft, when the files a routed reviewer gets whole are already near its maxPromptBytes', async t => {
  const f = live(t);
  holding(f, 60000, SUITES); holding(f, 2000, SMALL); routing(f, { maxPromptBytes: 370000 });
  const warned = await payloadWarnings(f, wide());
  assert.equal(warned.length, 1, 'security and the architect are not called');
  assert.match(warned[0], /^code \(external reviewer codex\): the 5 existing file\(s\) of ticket T-01 hold 300000 bytes .*maxPromptBytes of 370000.*Largest: (spec\/suite\d\.js \(60000\), ){4}spec\/suite\d\.js \(60000\)\..*split the ticket/);
  assert.deepEqual((await draftRefusals(f.root, wide())).refusals, []);
  assert.equal(planCheck(f, wide()).status, 0);
});

test('the payload warning of a code review looks at its largest ticket, since its review can be split, and that of Security at all its tickets', async t => {
  const f = live(t);
  holding(f, 90000, SUITES); holding(f, 2000, SMALL);
  const warned = await payloadWarnings(f, batchOf(ticket('T-01', [...SUITES, 'lib/new.js'], SECURE), ticket('T-02', SMALL, SECURE)));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^security \(external reviewer codex\): the 25 existing file\(s\) of its tickets hold 490000 bytes .*maxPromptBytes of 600000.*split the batch/);
});

test('the payload warning of a code review counts the ADRs and rules every call carries with its largest ticket', async t => {
  const f = live(t), adr = 'decisions/9001-shared.md', list = JSON.parse(readFileSync(join(f.root, 'profiles/review.json'), 'utf8'));
  holding(f, 45500, ['spec/large.js']); holding(f, 2000, SMALL); routing(f, { maxPromptBytes: 100000 });
  const draft = batchOf(ticket('T-01', ['spec/large.js']), ticket('T-02', SMALL.slice(0, 2)));
  assert.deepEqual(await payloadWarnings(f, draft), []);
  put(f.root, adr, 'x'.repeat(55000)); put(f.root, 'profiles/review.json', JSON.stringify({ ...list, adrs: [adr] }));
  const warned = await payloadWarnings(f, draft);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^code .*ticket T-01 hold 45500 bytes now.*ADRs and rules.*carries hold 55\d{3} bytes.*maxPromptBytes of 100000/);
});

test('plan-check does not warn of the payload below 80% of the limit, with external routing off for the reviewer, or for files the payload does not give whole', async t => {
  const f = live(t), setting = value => routing(f, value);
  holding(f, 60000, SUITES); holding(f, 2000, SMALL);
  assert.deepEqual(await payloadWarnings(f, wide(), 'linux'), [], 'no reviewer permission profile for the platform');
  setting({ enabled: false }); assert.deepEqual(await payloadWarnings(f, wide()), []);
  setting({ roles: ['security'] }); assert.deepEqual(await payloadWarnings(f, wide()), []);
  setting({ maxPromptBytes: 376500 }); assert.deepEqual(await payloadWarnings(f, wide()), []);
  setting({ maxPromptBytes: 375000 }); assert.equal((await payloadWarnings(f, wide())).length, 1);
  setting({ maxPromptBytes: 370000 }); assert.deepEqual(await payloadWarnings(f, wide({ deletes: [SUITES[0]] })), [], 'a deleted file is named, not shown');
  holding(f, 300000, [SUITES[0]]); assert.deepEqual(await payloadWarnings(f, wide()), [], 'a file over 256 KB is judged from its diff');
});

const routing = (f, value) => put(f.root, 'profiles/external-reviewer.json', JSON.stringify({ schemaVersion: 1, enabled: true, roles: ['security', 'architect', 'code'], timeoutSeconds: 900, maxPromptBytes: 400000, ...value }));

test('plan-check neither opens nor counts a file under a linked folder, wherever the link points', async t => {
  const f = live(t), away = join(f.base, 'away'), linked = ['outward/secret.js', 'inward/suite0.js'], opened = [];
  put(away, 'secret.js', 'x'.repeat(60000));
  holding(f, 60000, SUITES); holding(f, 2000, SMALL); routing(f, { maxPromptBytes: 370000 });
  symlinkSync(away, join(f.product, 'outward')); symlinkSync('spec', join(f.product, 'inward'));
  const { readFileSync: read, openSync: open } = fs, noted = call => (path, ...rest) => { opened.push(String(path)); return call(path, ...rest); };
  fs.readFileSync = noted(read); fs.openSync = noted(open); syncBuiltinESMExports();
  let warned;
  try { warned = await payloadWarnings(f, batchOf(ticket('T-01', [...SUITES, ...linked]), ticket('T-02', SMALL))); } finally { fs.readFileSync = read; fs.openSync = open; syncBuiltinESMExports(); }
  assert.match(warned[0], / 5 existing file\(s\) .* 300000 bytes /);
  assert.ok(opened.includes(join(f.product, SUITES[0])), 'the files of the product are read');
  assert.deepEqual(opened.filter(path => linked.some(name => path.endsWith(name))), []);
});

test('plan-check does not count a file that is not valid UTF-8, which the payload only names', async t => {
  const f = live(t);
  holding(f, 60000, SUITES); holding(f, 2000, SMALL); routing(f, { maxPromptBytes: 370000 });
  assert.equal((await payloadWarnings(f, wide())).length, 1);
  writeFileSync(join(f.product, SUITES[0]), Buffer.alloc(60000, 0xe9));
  assert.deepEqual(await payloadWarnings(f, wide()), []);
});

test('plan-check flags the files of the payload by all the paths of a ticket, also when its only authored file is deleted', async t => {
  const f = live(t), made = Array.from({ length: 6 }, (_, i) => `gen/part${i}.js`), draft = (paths, extra) => batchOf(ticket('T-01', paths, { riskFlags: ['payments'], ...extra }));
  put(f.root, 'profiles/review.json', JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [], generated: ['gen/**'] }));
  routing(f, { roles: ['security'] });
  holding(f, 60000, made); holding(f, 100, ['src/old.js']);
  assert.equal((await payloadWarnings(f, draft(made))).length, 1, 'generated files alone are all reviewed');
  assert.deepEqual(await payloadWarnings(f, draft([...made, 'src/old.js'], { deletes: ['src/old.js'] })), []);
});

test('plan-check prints a file name in the payload warning without its control characters', async t => {
  const f = live(t), odd = 'spec/suite\u202e0.js', paths = [odd, ...SUITES.slice(1)];
  holding(f, 100000, paths);
  const [warned] = await payloadWarnings(f, batchOf(ticket('T-01', paths)));
  assert.match(warned, /spec\/suite\?0\.js \(100000\)/);
  assert.ok(!warned.includes('\u202e'));
});

test('every check before shares with plan-check has a draft here that triggers it', () => {
  assert.deepEqual([...new Set([...Object.values(CASES).map(entry => entry.check), 'productRoot', 'checkOnlyPairs', 'waiting'])].sort(), Object.keys(DRAFT_CHECKS).sort());
});

// The call sites that can refuse a batch, per file of before's path. A new one is sorted before its number is raised.
const SITES = { 'src/router-worker/batch.mjs': 36, 'src/router-worker/run-args.mjs': 16 };
for (const [file, recorded] of Object.entries(SITES)) test(`every refusal written in ${file} was sorted as one only before can know`, () => {
  const found = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').match(/\b(?:need|needNone|refuse)\(|\bnew Refusals?\(/g).length;
  assert.equal(found, recorded, `${file} holds ${found} refusal call sites and ${recorded} were sorted. A refusal that the draft, the team's profiles and the kit alone show belongs in DRAFT_CHECKS of src/router-worker/batch-draft.mjs, where plan-check runs it too. For one that only before can know, set the number here to ${found}`);
});

// Two unfinished resumes of the archived run-1, each inside its own package; both packages' commands are in the batch's list.
const packagedPair = (f, own = {}) => {
  for (const dir of ['quarry', 'mill']) put(f.product, `${dir}/README.md`, `# ${dir}\n`);
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'packages');
  put(f.root, 'profiles/packages.json', JSON.stringify({ schemaVersion: 1, packages: [{ name: 'quarry', dir: 'quarry', verificationCommands: ['pwd'] }, { name: 'mill', dir: 'mill', verificationCommands: ['echo verified-by-kit'] }] }));
  const sealed = record => { const body = { schemaVersion: 1, runId: 'run-1', ...record }; return JSON.stringify({ ...body, digest: digest(body) }); }, pair = [['T-08', 'quarry'], ['T-09', 'mill']];
  put(f.root, 'batches/run-1/after.json', sealed({ stage: 'batch-closed', tickets: pair.map(([id]) => ({ id, status: 'not-passed', workerStatus: 'done', verificationStatus: 'failed' })), findings: [] }));
  put(f.root, 'batches/run-1/settlement.json', sealed({ stage: 'batch-not-metered' }));
  for (const [id, dir] of pair) put(f.root, `left/run-1/${id}.patch`, `diff --git a/${dir}/made.js b/${dir}/made.js\nnew file mode 100644\n--- /dev/null\n+++ b/${dir}/made.js\n@@ -0,0 +1 @@\n+// made\n`);
  return { ...batchOf(...pair.map(([id, dir]) => ticket(id, [`${dir}/made.js`], { package: dir, resume: `left/run-1/${id}.patch`, ...own[id] }))), verificationCommands: ['pwd', 'echo verified-by-kit'] };
};
const together = checks => checks['resumed-together'].findings.map(({ ticket: id, text, hint }) => [id, /both run ([^:]+):/.exec(text)?.[1], hint]);

test('two unfinished resumes in packages with commands of their own are only hinted at, by before and by plan-check', async t => {
  const f = live(t), draft = packagedPair(f), checked = planCheck(f, draft);
  assert.deepEqual([checked.status, checked.lines], [0, []]);
  const open = await f.before(draft);
  assert.deepEqual(refusals(open), []);
  for (const checks of [JSON.parse(checked.stdout).planChecks, open.planChecks]) assert.deepEqual(together(checks), [['T-08', undefined, true]]);
});

test('a command of the ticket that is the command of the other package refuses two unfinished resumes, in before and in plan-check', async t => {
  const f = live(t), draft = packagedPair(f, { 'T-08': { verificationCommands: ['echo verified-by-kit'] } });
  const refused = refusals(await f.before(draft)), checked = planCheck(f, draft);
  assert.equal(refused.length, 1, JSON.stringify(refused));
  assert.match(refused[0], /^PLAN_CHECK_REFUSED .*resumed-together T-08: .*both run echo verified-by-kit:/);
  assert.equal(checked.status, 1);
  assert.deepEqual(together(JSON.parse(checked.stdout).planChecks), [['T-08', 'echo verified-by-kit', undefined]]);
});
