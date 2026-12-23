// plan-check reports what before would refuse from the draft and the team's profiles alone, with before's own code and
// sentence (batch-reference.md, "Plan checks"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';
import { ticket, live, batchOf, runBatch, codePassed } from './fixtures/router-worker/review.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';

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
const estimate = extra => ({ execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000, ...extra });
const setup = (id, from) => ticket(id, [`src/${id}.js`], { setupCommands: Array.from({ length: 6 }, (_, i) => `npm run prepare-${from + i}`) });
const one = extra => batchOf(ticket('T-01', ['src/a.js'], extra));

// One draft per check before shares with plan-check: `check` is its name in DRAFT_CHECKS, `says` how before's sentence begins.
const CASES = {
  'a defect of the form': { check: 'form', batch: () => one({ riskFlags: [] }), says: /^BATCH_REFUSED Ticket T-01: riskFlags must list/ },
  'a lesson the index does not hold': { check: 'lessons', batch: () => one({ lessons: ['L99'] }), says: /^BATCH_REFUSED These lessons are not in the index/ },
  'a verification command the limits do not list': { check: 'commands', batch: () => ({ ...one(), verificationCommands: ['pwd', 'make test'] }), says: /^BATCH_REFUSED These verification commands are not among .*\(make test\)/ },
  'setup commands the owner could not confirm, over all the tickets': { check: 'setup', batch: () => batchOf(setup('T-01', 0), setup('T-02', 6)), says: /^SETUP_NOT_CONFIRMED The setup commands of T-01, T-02 .*cannot confirm them as they are drafted/ },
  'a ticket over its output allowance': { check: 'output', batch: () => one({ estimate: estimate({ outputTokens: 20000 }) }), says: /^TICKET_OUTPUT_OVER_ALLOWANCE Ticket T-01 is estimated at 20000/ },
  'a batch over the stop line': { check: 'output', batch: () => batchOf(...['T-01', 'T-02', 'T-03'].map(id => ticket(id, [`src/${id}.js`], { estimate: estimate({ outputTokens: 14000 }) }))), says: /^BATCH_OUTPUT_OVER_STOP_LINE The tickets are estimated at 42000/ },
  'a review list that is not valid': { check: 'reviewList', arrange: f => put(f.root, 'profiles/review.json', '{'), batch: () => one(), says: /^BATCH_REFUSED profiles\/review\.json is not valid/ },
  'an origin of another shape': { check: 'origin', batch: () => one({ origin: 'C-1' }), says: /^ORIGIN_INVALID Ticket T-01: origin must carry exactly/ },
  'a ticket inside one package that names none': { check: 'packages', arrange: packaged, batch: () => batchOf(ticket('T-01', ['quarry/a.js'])), says: /^BATCH_REFUSED Ticket T-01 writes only inside the folder of package quarry .*"package": "quarry"/ },
  'a package the team does not have': { check: 'packages', batch: () => one({ package: 'web' }), says: /^BATCH_REFUSED Ticket T-01 names package web, but the team has no packages file/ },
  'a packages file that is not valid': { check: 'packages', arrange: f => put(f.root, 'profiles/packages.json', '{'), batch: () => one(), says: /^BATCH_REFUSED profiles\/packages\.json is not valid/ },
  'an external reviewer setting that is not valid': { check: 'externalSetting', arrange: f => put(f.root, 'profiles/external-reviewer.json', '{'), batch: () => one(), says: /^EXTERNAL_SETTING_REFUSED profiles\/external-reviewer\.json is not JSON/ },
  'a ticket that could write a file of pushGatePaths': { check: 'pushGate', arrange: gated, batch: () => batchOf(ticket('T-01', ['ci/**'], { expectedPaths: ['ci/a.sh'] })), says: /^BATCH_REFUSED These tickets could write a file the push-gate check reads \(T-01 ci\/\*\*; pushGatePaths: ci\/scan\.sh\)/ },
  'a run id that is no plain identifier': { check: 'runId', batch: () => ({ ...one(), runId: 'run one' }), says: /^BATCH_REFUSED The run id run one is not a plain identifier/ },
  'an estimate over the authorization per ticket': { check: 'compiles', batch: () => one({ estimate: estimate({ execTokens: 500000 }) }), says: /^BATCH_REFUSED The batch cannot be frozen: proposal\.estimate: Execution, check and rework estimates exceed ticket authorization$/ },
  'a sensitive path that is a pattern': { check: 'compiles', batch: () => ({ ...one(), sensitivePaths: ['src/*.js'] }), says: /^BATCH_REFUSED The batch cannot be frozen: policy\.sensitivePaths\[0\]: / },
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

test('plan-check reports the problems of several checks in one answer, in the order of before, and writes nothing', async t => {
  const f = live(t);
  packaged(f); gated(f);
  const files = () => readdirSync(f.root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort().map(path => [path, readFileSync(path, 'utf8')]);
  const held = files(), draft = { ...batchOf(ticket('T-01', ['quarry/a.js'], { lessons: ['L99'] }), ticket('T-02', ['ci/scan.sh'])), verificationCommands: ['make test'] };
  const { status, lines } = planCheck(f, draft);
  assert.equal(status, 1);
  assert.deepEqual(lines.map(line => line.replace(/^(BATCH_REFUSED (?:\S+ ){3}).*$/, '$1').trim()), ['BATCH_REFUSED These lessons are', 'BATCH_REFUSED These verification commands', 'BATCH_REFUSED Ticket T-01 writes', 'BATCH_REFUSED These tickets could']);
  assert.deepEqual(files(), held);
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

test('every check before shares with plan-check has a draft here that triggers it', async () => {
  const { DRAFT_CHECKS } = await import('../src/router-worker/batch-draft.mjs');
  assert.deepEqual([...new Set([...Object.values(CASES).map(entry => entry.check), 'productRoot', 'checkOnlyPairs'])].sort(), Object.keys(DRAFT_CHECKS).sort());
});
