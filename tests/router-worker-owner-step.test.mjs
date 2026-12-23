// A step only the owner can run, printed by a batch command, is recorded by that command as an owner to-do, once per cause.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { readTodos } from '../src/dashboard/todo.mjs';
import { answerPrompt } from '../src/dashboard/todo-answer.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { AFTER_FILE, BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { LIMITS_PROPOSAL } from '../src/router-worker/batch-limits.mjs';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { setupDigest } from '../src/router-worker/setup.mjs';
import { changeLimits, proposeLimits } from '../src/router-worker/switch.mjs';
import { afterBatch, git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { refusal, ticket, batchOf, live, engineRun, runBatch, edits, codePassed, codeReviewed, COMMANDS } from './fixtures/router-worker/review.mjs';

const TODO = 'owner-todo.json', BY_HAND = /The owner to-do could not be recorded \([^)]+\): add it by hand with owner-todo\.mjs add/;
const items = f => existsSync(join(f.root, TODO)) ? JSON.parse(f.read(TODO)).items : [];
const blockRecord = f => { rmSync(join(f.root, TODO), { recursive: true, force: true }); mkdirSync(join(f.root, TODO)); };
const one = () => batchOf(ticket('T-1', ['src/a.js']));
const profileOf = f => JSON.parse(f.read('profiles/team-mode.json'));
const editLimits = (f, change) => { const profile = profileOf(f); writeFileSync(join(f.root, 'profiles/team-mode.json'), JSON.stringify({ ...profile, limits: change(profile.limits) }, null, 2) + '\n'); };
// The command of a to-do as the owner would paste it, with no terminal: accepted as far as the code only a person types.
const reachesTheCode = todo => { const run = spawnSync('sh', ['-c', todo.steps.at(-1).command], { encoding: 'utf8', input: '' });
  assert.equal(run.status, 2, run.stderr); assert.match(run.stderr, /Nothing was changed\. This is confirmed by a person/); return JSON.parse(run.stdout); };

const PATHS = ['src/app.js', 'src/list/view.js'];
async function tripped(t) {
  const f = live(t), run = await engineRun(f, PATHS.map((path, i) => ticket(`T-${i + 1}`, [path])), edits(PATHS));
  const result = { ...run.result, budgetGateTripped: true, budgetStatus: { ...run.result.budgetStatus, loopSpent: 60000, tripped: true }, guardianTokens: 2000 };
  const close = () => afterBatch({ ...f.common, result });
  // An after that died once it had claimed the close, taken up again.
  const closeAgain = () => { writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ stage: 'batch-closing', runId: run.open.runId, claimedAt: '2000-01-01T00:00:00.000Z' })); return close(); };
  return { f, close, closeAgain };
}

test('after records the change of limits it proposes as one decision, and a second after adds none', async t => {
  const { f, close, closeAgain } = await tripped(t), closed = close();
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  const proposed = JSON.parse(f.read(LIMITS_PROPOSAL)), [todo, ...others] = items(f);
  assert.equal(others.length, 0);
  assert.equal(todo.kind, 'decision'); assert.equal(todo.doneAt, null);
  assert.deepEqual(todo.source, { kind: 'limits-proposed', id: digest(proposed) });
  assert.equal(todo.decisions.length, 1); assert.match(todo.decisions[0].change, new RegExp(`outputAllowancePerTicket.*${proposed.outputAllowancePerTicket}`));
  assert.ok(closed.next.some(line => line.includes(todo.steps.at(-1).command)), 'the command is the one after prints');
  assert.match(todo.steps[0].text, /refused while a batch runs or is in review/);
  assert.ok(closed.next.some(line => /recorded this as owner to-do 1/.test(line)), JSON.stringify(closed.next));
  assert.equal(readTodos(f.root).value.length, 1, 'the dashboard reads it');

  const again = closeAgain(); assert.equal(again.errors, undefined, JSON.stringify(again.errors));
  assert.deepEqual(items(f), [todo]);
  assert.ok(again.next.some(line => /Owner to-do 1 already records this/.test(line)), JSON.stringify(again.next));

  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(reachesTheCode(todo).to.outputAllowancePerTicket, proposed.outputAllowancePerTicket);
  assert.match(answerPrompt(f.root, 'todo 1: accept'), /to-do 1 closed: 1=yes/);
  assert.equal(items(f)[0].outcomes[0].answer, 'yes');
});

test('an after whose to-do cannot be recorded closes the batch as it would, and says to add it by hand', async t => {
  const good = await tripped(t), usual = good.close();
  const { f, close } = await tripped(t); blockRecord(f);
  const closed = close();
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual([closed.status, closed.findings, closed.limits, closed.commits.length], [usual.status, usual.findings, usual.limits, usual.commits.length]);
  assert.match(closed.next.join('\n'), BY_HAND);
});

async function toSettle(t) {
  const f = live(t), { open, guardianBrief } = await runBatch(f, PATHS.map((path, i) => ticket(`T-${i + 1}`, [path])), edits(PATHS));
  codeReviewed(f);
  // The first ticket's exec call alone goes past the 200000 authorized.
  const meter = meterOf({ ...f, open, guardianBrief }, [210000, 6000, 12000, 6000, 5000]);
  return { f, settle: () => settleBatch({ ...f.common, meter, rules: loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root }) }) };
}

test('settle records the change of limits its usage proposes, once, with a command that carries the values', async t => {
  const { f, settle } = await toSettle(t), settled = settle();
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  const proposal = Object.assign({}, ...settled.limits.map(entry => entry.proposal ?? {})), [todo, ...others] = items(f);
  assert.ok(proposal.authorizationPerTicket > 210000); assert.equal(others.length, 0);
  assert.equal(todo.kind, 'decision'); assert.deepEqual(todo.source, { kind: 'limits-proposed', id: digest(proposal) });
  assert.equal(reachesTheCode(todo).to.authorizationPerTicket, proposal.authorizationPerTicket);
  assert.match(settled.ownerTodo, /recorded this as owner to-do 1/);
  assert.match(refusal(settle()).reason, /already settled/); assert.equal(items(f).length, 1);
});

test('a settle whose to-do cannot be recorded keeps its settlement and says so', async t => {
  const { f, settle } = await toSettle(t); blockRecord(f);
  const settled = settle();
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors)); assert.equal(settled.stage, 'batch-settled');
  assert.match(settled.ownerTodo, BY_HAND);
});

const setup = () => batchOf(ticket('T-1', ['web/**', 'package.json'], { expectedPaths: ['package.json'], setupCommands: ['npx make-app web'] }));
const REFUSED = [
  { name: 'limits the owner did not confirm', code: 'LIMITS_NOT_BOUND', batch: one, arrange: f => editLimits(f, limits => ({ ...limits, attemptsPerTicket: 3 })),
    source: f => ({ kind: 'limits-not-confirmed', id: digest(profileOf(f).limits) }) },
  { name: 'a limit the kit added later', code: 'LIMITS_NOT_BOUND', batch: one, arrange: f => editLimits(f, ({ authorizationPerReviewerCall, ...older }) => older),
    source: f => ({ kind: 'limits-not-confirmed', id: digest(profileOf(f).limits) }) },
  { name: 'setup commands the owner did not confirm', code: 'SETUP_NOT_CONFIRMED', batch: setup, arrange: () => {}, source: () => ({ kind: 'setup-not-confirmed', id: setupDigest(['npx make-app web']) }) },
  { name: 'a verification command the owner did not confirm', code: 'BATCH_REFUSED', batch: () => ({ ...one(), verificationCommands: [...COMMANDS, "node -e 'check()'"] }), arrange: () => {},
    source: () => ({ kind: 'commands-not-confirmed', id: digest(["node -e 'check()'"]) }), check: proposal => assert.deepEqual(proposal.to.allowedCommands, [...COMMANDS, "node -e 'check()'"], 'the whole list') },
  { name: 'a write boundary that was changed', code: 'BATCH_REFUSED', batch: one, arrange: f => writeFileSync(join(f.root, '.claude/rw-write-boundary.json'), '{}'), source: () => ({ kind: 'boundary-rebuild', id: 'write-boundary' }) },
];
for (const { name, code, batch, arrange, source, check } of REFUSED) test(`before refused for ${name} records one to-do, and none when refused again`, async t => {
  const f = live(t); arrange(f);
  const first = refusal(await f.before(batch())), [todo, ...others] = items(f);
  assert.equal(first?.code, code, JSON.stringify(first)); assert.equal(others.length, 0);
  assert.deepEqual(todo?.source, source(f)); assert.equal(todo.kind, 'security');
  assert.match(first.reason, /recorded this as owner to-do 1/);
  const proposal = reachesTheCode(todo); check?.(proposal);
  const second = refusal(await f.before(batch()));
  assert.equal(second.code, code); assert.match(second.reason, /Owner to-do 1 already records this/); assert.deepEqual(items(f), [todo]);

  blockRecord(f);
  const mute = refusal(await f.before(batch()));
  assert.equal(mute.code, code); assert.match(mute.reason, BY_HAND);
  assert.equal(mute.reason.replace(BY_HAND, ''), first.reason.replace(/The kit recorded this as owner to-do 1[^]*$/, ''), 'the refusal is the same');
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
});

test('a refusal the PM resolves alone records nothing', async t => {
  const f = live(t), flagged = Array.from({ length: 8 }, (_, i) => ticket(`T-${i + 1}`, [`src/auth${i + 1}.js`]));
  assert.equal(refusal(await f.before(batchOf(...flagged))).code, 'REVIEW_OVER_AUTHORIZATION');
  assert.equal(refusal(await f.before(batchOf(ticket('T-1', ['src/a.js'], { estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 90000 } })))).code, 'TICKET_OUTPUT_OVER_ALLOWANCE');
  assert.deepEqual(items(f), []);
});

test('a commit refused because no ledger line binds the limits records the step before would record for them', async t => {
  const f = live(t); await runBatch(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' }); codeReviewed(f);
  const head = () => git(f.product, 'rev-parse', 'HEAD'), start = head(); editLimits(f, limits => ({ ...limits, attemptsPerTicket: 3 }));
  assert.match(refusal(f.commit()).reason, /No line of pm-decisions\.md binds the limits.*recorded this as owner to-do 1/s);
  assert.deepEqual(items(f).map(todo => todo.source), [{ kind: 'limits-not-confirmed', id: digest(profileOf(f).limits) }]);
  assert.match(refusal(f.commit()).reason, /Owner to-do 1 already records this/); reachesTheCode(items(f)[0]);
  blockRecord(f);
  const mute = refusal(f.commit()); assert.equal(mute.code, 'BATCH_REFUSED'); assert.match(mute.reason, BY_HAND); assert.equal(head(), start);
});

test('after, review-brief and resolve refused because no ledger line binds the frozen environment record one to-do between them', async t => {
  const f = live(t), limits = { verificationEnv: { APP_MODE: 'check' } }, path = join(f.root, 'profiles/team-mode.json');
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
  const { result } = await engineRun(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' }), confirmed = f.read('profiles/team-mode.json');
  editLimits(f, own => ({ ...own, attemptsPerTicket: 3 })); const edited = f.read('profiles/team-mode.json'), close = () => afterBatch({ ...f.common, result });
  const stopped = refusal(close()); assert.equal(stopped.code, 'VERIFICATION_ENV_CHANGED'); assert.match(stopped.reason, /recorded this as owner to-do 1/);
  writeFileSync(path, confirmed); assert.equal(close().errors, undefined);
  writeFileSync(path, edited); assert.match(refusal(f.brief('code')).reason, /No brief was made.*Owner to-do 1 already records this/s);
  writeFileSync(path, confirmed); codePassed(f);
  writeFileSync(path, edited); assert.match(refusal(f.resolve()).reason, /Nothing was changed.*Owner to-do 1 already records this/s);
  assert.deepEqual(items(f).map(todo => todo.source.kind), ['limits-not-confirmed']);
});

test('after and abort record the rebuild of a changed write boundary as one to-do', async t => {
  const f = live(t), { result } = await engineRun(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' });
  writeFileSync(join(f.root, '.claude/rw-write-boundary.json'), '{}');
  const closed = afterBatch({ ...f.common, result }); assert.equal(closed.errors, undefined, JSON.stringify(closed.errors)); assert.equal(closed.boundaryClosed, false);
  assert.match(closed.next.join('\n'), /recorded this as owner to-do 1/);
  const aborted = abortBatch(f.common); assert.equal(aborted.errors, undefined, JSON.stringify(aborted.errors));
  assert.match(aborted.next, /the owner rebuilds it with.*Owner to-do 1 already records this/s);
  assert.deepEqual(items(f).map(todo => todo.source), [{ kind: 'boundary-rebuild', id: 'write-boundary' }]);
});

test('a to-do the kit records in a Git work tree is kept out of Git', async t => {
  const f = live(t); git(f.root, 'init', '-q'); editLimits(f, limits => ({ ...limits, attemptsPerTicket: 3 }));
  assert.match(refusal(await f.before(one())).reason, /ignored: added \/owner-todo\.json/);
  assert.match(readFileSync(join(f.root, '.gitignore'), 'utf8'), /^\/owner-todo\.json$/m);
});
