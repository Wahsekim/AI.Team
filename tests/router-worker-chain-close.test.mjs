// `rw-batch.mjs close` as the PM runs it: the real commands on a batch run by the real engine, from the return to the prompts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { digest } from '../src/loop/contracts.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { recordExecutable, setupPaths } from '../src/router-worker/external-setup.mjs';
import { git, afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, edits, engineRun, transcriptOf, reportOf, failing } from './fixtures/router-worker/review.mjs';
import { setup, turn, until } from './support/codex-harness.mjs';

const TWO = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js'])], FILES = edits(['src/list/a.js', 'src/list/b.js']);
const PAYMENTS = [{ ...TWO[0], riskFlags: ['payments'] }, TWO[1]], STRAY = { ...FILES, 'src/other.js': '// stray\n' };
const GATE = base => [`test ! -f "${base}/gate-fails"`], ANSWER = new URL('./support/route-answer.mjs', import.meta.url).pathname;
const json = (f, file) => JSON.parse(f.read(file));
const reseal = (f, file, change) => { const { digest: _, ...body } = change(json(f, file)), record = { ...body, digest: digest(body) }; writeFileSync(join(f.root, file), JSON.stringify(record)); return record; };
const cli = (f, args, env = {}) => { const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: f.root, encoding: 'utf8', env: { ...process.env, ...env } }); return { status, stdout, stderr }; };
const lineOf = (f, ...more) => ['kit/scripts/rw-batch.mjs', 'close', join(f.base, 'RESULT.json'), '--instance', '.', '--observer', 'Fixture PM', '--coverage', 'attended', ...more];
const close = (f, ...more) => cli(f, lineOf(f, ...more));
const keep = (f, { result }) => writeFileSync(join(f.base, 'RESULT.json'), JSON.stringify(result));
// A batch the engine ran, its return in RESULT.json; `after`: closed already, by a command before this one.
async function returned(t, { tickets = TWO, files = FILES, commands, after = false } = {}) {
  const f = live(t, commands ? { commands } : {}), ran = await engineRun(f, tickets, files); keep(f, ran);
  if (after) assert.equal(afterBatch({ ...f.common, result: ran.result }).errors, undefined);
  return { f, runId: ran.open.runId, log: name => f.read(`.rw-chain/${ran.open.runId}/${name}`), result: ran.result };
}
const pastIn = run => /--past ([a-z-]+:[0-9a-f]{8})\b/.exec(run.stdout)?.[1];
const attested = f => /Monitoring attestation/.test(f.read('agents/lifecycle.md'));
const codeBriefs = f => existsSync(join(f.root, 'rw-batch-review-code.json')) ? json(f, 'rw-batch-review-code.json').entries.length : 0;

test('a clean run goes past exit 2 of after, prints each prompt as review-brief does, and changes nothing when run again', async t => {
  const { f, runId, log } = await returned(t, { tickets: PAYMENTS }), bin = join(f.base, 'bin'), calls = join(f.base, 'calls.txt');
  mkdirSync(bin);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  for (const name of ['git', 'gh', 'glab', 'az']) { writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${name === 'git' ? `exec "${real}" "$@"` : 'exit 1'}\n`); chmodSync(join(bin, name), 0o755); }
  const run = cli(f, lineOf(f), { PATH: `${bin}${delimiter}${process.env.PATH}` });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.equal(json(f, 'rw-batch-after.json').status, 'review', 'after exited 2');
  for (const reviewer of ['security', 'code']) {
    const printed = log(`${reviewer === 'security' ? '04' : '05'}-brief-${reviewer}.out`);
    assert.match(printed, /Your brief is the file/);
    assert.equal(run.stdout.split(printed).length, 2, `${reviewer}'s prompt, once, whole`);
    assert.ok(run.stdout.includes(`--review "${runId} ${reviewer} attempt 1"`), run.stdout);
  }
  assert.ok(attested(f));
  const made = readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  assert.ok(made.some(line => /^git .*diff/.test(line)), 'the recording git is the one that ran');
  assert.deepEqual(made.filter(line => /^(gh|glab|az) |^git (-\S+ \S+ )*(push|fetch|pull|merge)\b/.test(line)), []);
  git(f.root, 'init', '-q'); assert.equal(git(f.root, 'status', '--porcelain', '--', '.rw-chain'), '', 'the logs stay out of the team repository');
  const before = f.tree(), again = close(f);
  assert.equal(again.status, 0, again.stderr);
  assert.ok(again.stdout.includes(log('05-brief-code.out')) && /dispatch it only if you have not/.test(again.stdout));
  assert.doesNotMatch(run.stdout, /only if you have not/);
  assert.equal(f.tree(), before);
});

test('a finding of after stops before the attestation until its own digest is given', async t => {
  const { f } = await returned(t, { files: STRAY }), first = close(f);
  assert.equal(first.status, 2);
  assert.match(first.stdout, /WRITE_OUTSIDE_PATHS.*src\/other\.js/);
  assert.equal(pastIn(first), `after:${json(f, 'rw-batch-after.json').digest.slice(7, 15)}`);
  const stopped = f.tree(), again = close(f), wrong = close(f, '--past', 'after:00000000');
  assert.deepEqual([again.status, pastIn(again)], [2, pastIn(first)]);
  assert.deepEqual([wrong.status, wrong.stdout], [2, '']); assert.match(wrong.stderr, /after:00000000/);
  assert.equal(attested(f), false); assert.equal(f.tree(), stopped);
  const passed = close(f, '--past', pastIn(first));
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
  assert.deepEqual([attested(f), codeBriefs(f)], [true, 1]);
  assert.equal(close(f).status, 0, 'a stop the PM passed is over once the run is reconciled');
});

test('a batch held whole stops at after, and once passed ends after reconcile with no reviewer briefed', async t => {
  const { f } = await returned(t); git(f.product, 'commit', '-q', '--allow-empty', '-m', 'someone else');
  const first = close(f); assert.equal(first.status, 2); assert.match(first.stdout, /all-held/); assert.equal(attested(f), false);
  const passed = close(f, '--past', pastIn(first));
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /abort.*left.*settle/); assert.doesNotMatch(passed.stdout, /--- prompt/);
  assert.deepEqual([attested(f), existsSync(join(f.root, 'rw-batch-review-code.json'))], [true, false]);
});

test('a refusal of each step reaches standard error in its own words, with its exit code', async t => {
  const { f, result } = await returned(t), said = run => run.stderr.split('\n').filter(Boolean).flatMap(line => { try { return JSON.parse(line).errors.map(error => error.reason); } catch { return [line]; } });
  const same = (step, exit, run, direct) => {
    assert.deepEqual([run.status, direct.status], [exit, exit], run.stderr + run.stdout);
    for (const reason of said(direct)) assert.ok(run.stderr.includes(reason), `${step}: ${reason}\n${run.stderr}`);
    assert.match(run.stdout, new RegExp(`FAILED at ${step} \\(exit ${exit}\\)[\\s\\S]*command: node [\\s\\S]*-${step}\\.err[\\s\\S]*close `));
  };
  writeFileSync(join(f.base, 'RESULT.json'), JSON.stringify({ ...result, results: [] }));
  same('after', 2, close(f), cli(f, ['kit/scripts/rw-batch.mjs', 'after', join(f.base, 'RESULT.json'), '--instance', '.', '--receipt']));
  keep(f, { result });
  const file = join(f.base, 'ATTESTATION.json'), attest = (...more) => cli(f, ['kit/scripts/rw-batch.mjs', 'attest', file, '--instance', '.', '--observer', 'Fixture PM', '--coverage', 'attended', ...more]);
  same('attest', 2, close(f, '--q4', ''), attest('--q4', ''));
  const ledger = f.read('agents/lifecycle.md'), counter = join(f.root, 'agents/lifecycle.md');
  attest(); writeFileSync(counter, ledger.replace(/(Next NNN to assign[^\d\n]*)\d+/, '$1900'));
  same('reconcile', 1, close(f), cli(f, ['kit/scripts/reconcile-run.mjs', 'rw-batch-return.json', '.', '--monitoring', file]));
  writeFileSync(counter, ledger); writeFileSync(join(f.product, 'src/list/a.js'), '// changed since\n');
  same('brief-code', 2, close(f), cli(f, ['kit/scripts/rw-batch.mjs', 'review-brief', '--reviewer', 'code', '--instance', '.']));
  writeFileSync(join(f.product, 'src/list/a.js'), FILES['src/list/a.js']);
  assert.equal(close(f).status, 0, 'each reason dealt with, the same line goes on');
});

test('wrong arguments, a return that names no run and an unknown run start nothing', async t => {
  const { f, result } = await returned(t), before = f.tree(), result1 = join(f.base, 'RESULT.json');
  for (const args of [[result1, '--instance', '.', '--coverage', 'attended'], [result1, '--instance', '.', '--observer', 'PM', '--coverage', 'full'], [...lineOf(f).slice(2), '--past', 'after'], [...lineOf(f).slice(2), '--run', 'x']]) {
    const run = cli(f, ['kit/scripts/rw-batch.mjs', 'close', ...args]); assert.equal(run.status, 1, args.join(' ')); assert.match(run.stderr, /^usage:/);
  }
  for (const text of ['{', '{}', JSON.stringify({ ...result, runId: 'run-unknown' })]) { writeFileSync(result1, text); const run = close(f); assert.equal(run.status, 2, text.slice(0, 20)); assert.notEqual(run.stderr, ''); }
  assert.equal(f.tree(), before);
});

test('a verification command that fails at a brief stops with the prompt withheld, with the external route off and on', async t => {
  for (const external of [false, true]) {
    const { f, log } = await returned(t, { commands: GATE, after: true });
    if (external) {
      const setting = { ...DEFAULT_SETTING, released: true, profiled: true }, { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
      reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
    }
    writeFileSync(join(f.base, 'gate-fails'), '');
    const run = close(f), direct = log('04-brief-code.err').trim().split('\n');
    assert.equal(run.status, 2, run.stderr + run.stdout);
    assert.ok(run.stdout.includes(direct[0]), run.stdout); assert.match(run.stdout, /verification-failed/); assert.doesNotMatch(run.stdout, /--- prompt/);
    assert.deepEqual([close(f).status, codeBriefs(f)], [2, 1], 'a rerun stops at the same brief');
    const passed = close(f, '--past', pastIn(run));
    assert.equal(passed.status, 0, passed.stderr + passed.stdout);
    assert.match(passed.stdout, /--- prompt/); assert.equal(codeBriefs(f), 1, 'the brief goes out as it stands');
    assert.deepEqual(Object.keys(external ? json(f, 'rw-batch-external.json').calls ?? {} : {}), [], 'no external call');
  }
});

test('a brief the external reviewer answered is done: its verdict is printed, a HIGH finding exits 2, and no brief is made twice', async t => {
  const { f, runId, log } = await returned(t, { after: true });
  const answered = variant => ({ session: true, events: turn(), answer: { module: ANSWER, variant } }), s = setup(t, [answered('high')], {}), base = join(s.base, 'user'); mkdirSync(base);
  const bytes = readFileSync(s.pin.path); assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: candidate => candidate.equals(bytes) }).refusal, undefined);
  const { home } = setupPaths(f.root, base); mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles: ['code'], timeoutSeconds: 60, released: true, profiled: true };
  const { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } })); reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
  // The kit of this fixture calls the fake executable of the adapter tests in the place of the pinned one. Its first call ends as
  // one whose answer was judged and refused, which no variant of the fake reaches: such an answer falls back before a verdict.
  const route = join(f.kit, 'src/router-worker/review-route.mjs'), text = readFileSync(route, 'utf8');
  writeFileSync(route, `${text.replace('export async function routeBrief(', 'async function routed(')}
import { existsSync, writeFileSync } from 'node:fs';
export async function routeBrief(args) {
  const again = ${JSON.stringify(join(f.base, 'answered'))};
  if (existsSync(again)) return routed({ ...args, testOnly: { ...${JSON.stringify({ setting, base, platform: 'darwin' })}, identify: () => true } });
  writeFileSync(again, ''); reviewBrief(args);
  return withEntry({ instance: args.instanceRoot, batch: openBatch(args.teamRoot, args.instanceRoot).batch, reviewer: args.reviewer }, { verdict: lockedIn(args.instanceRoot, () => record(inReview(args), args.reviewer, { refusals: [{ code: 'REVIEW_ITEM_MISSING', detail: 'no item' }], tickets: [], provider: 'codex' })) });
}
`);
  const refused = close(f), entry = log('04-brief-code.err').trim();
  assert.equal(refused.status, 2, refused.stderr + refused.stdout);
  assert.match(entry, new RegExp(`lifecycle entry.*--review "${runId} code attempt 1"`));
  assert.ok(refused.stdout.includes(entry), `the entry the spent attempt needs, word for word: ${refused.stdout}${refused.stderr}`);
  const high = close(f);
  assert.equal(high.status, 2, high.stderr + high.stdout);
  assert.match(high.stdout, /verdict accepted, attempt 2.*HIGH/); assert.match(high.stdout, /nothing to dispatch/); assert.match(high.stdout, /high-finding/); assert.ok(high.stdout.includes(`"${runId} code attempt 2"`));
  const before = f.tree(), again = close(f);
  assert.deepEqual([again.status, codeBriefs(f), f.tree() === before], [2, 2, true]);
});

test('an archived batch whose record is damaged is refused while another is open, which keeps its one objection', async t => {
  const { f, runId: X } = await returned(t, { tickets: [TWO[0]], files: edits(['src/list/a.js']) }); assert.equal(close(f).status, 0);
  const judge = change => { const [entry] = json(f, 'rw-batch-review-code.json').entries, made = { record: entry, file: join(f.root, `reviews/briefs/${entry.runId}/code-1.md`) }; made.brief = readFileSync(made.file, 'utf8'); return f.judge('code', transcriptOf(f, made, { report: change(reportOf(made), made) })); };
  judge(report => report);
  for (const done of [f.resolve(), f.commit(), markNotMetered({ ...f.common, reason: 'fixture', runId: X }), recordDelivery({ ...f.common, runId: X, state: 'abandoned', note: 'fixture' })]) assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  const returnX = readFileSync(join(f.base, 'RESULT.json')); keep(f, await engineRun(f, [TWO[1]], edits(['src/list/b.js']), { runId: 'run-second' })); assert.equal(close(f).status, 0);
  assert.equal(judge((report, made) => failing(report, 'T-2', made.record.ruleIds[0])).outcome, 'accepted');
  writeFileSync(join(f.root, `batches/${X}/reviews.json`), '{'); writeFileSync(join(f.base, 'RESULT.json'), returnX);
  const before = f.tree(), run = close(f);
  assert.equal(run.status, 2); assert.match(run.stderr, new RegExp(`run-second.*${X}`)); assert.equal(f.tree(), before);
});

test('a signal reaches the command that runs, the chain waits for it, and the next close goes on', async t => {
  const { f } = await returned(t, { commands: base => [`node "${base}/wait.mjs"`] }), started = join(f.base, 'started');
  writeFileSync(join(f.base, 'wait.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(started)}, '');\nsetTimeout(() => {}, 1500);\n`);
  const child = spawn(process.execPath, lineOf(f), { cwd: f.root }), ended = new Promise(done => child.on('close', done)); let out = ''; child.stdout.on('data', data => { out += data; });
  await until(assert, () => existsSync(started), 'the command started', 20000); const { pid } = json(f, 'rw-batch-after.json');
  child.kill('SIGTERM');
  assert.equal(await ended, 143); assert.match(out, /after \(exit 143\)/);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  writeFileSync(join(f.base, 'wait.mjs'), '');
  const again = close(f); assert.equal(again.status, 0, again.stderr + again.stdout);
});
