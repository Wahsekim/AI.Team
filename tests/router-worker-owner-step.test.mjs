// A step only the owner can run, printed by a batch command, is recorded by that command as an owner to-do, once per cause.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { readTodos } from '../src/dashboard/todo.mjs';
import { answerPrompt } from '../src/dashboard/todo-answer.mjs';
import { collect } from '../src/dashboard/collect.mjs';
import { render } from '../src/dashboard/render.mjs';
import { holdsWork } from '../src/dashboard/todo-view.mjs';
import { AFTER_FILE, ARCHIVE, BATCH_FILE, SETTLE_FILE } from '../src/router-worker/batch-files.mjs';
import { LIMITS_PROPOSAL } from '../src/router-worker/batch-limits.mjs';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { intact, settles } from '../src/router-worker/batch-record.mjs';
import { ownerStepsOf, recordOwnerStep } from '../src/router-worker/owner-step.mjs';
import { setupDigest } from '../src/router-worker/setup.mjs';
import { changeLimits, proposeLimits } from '../src/router-worker/switch.mjs';
import { afterBatch, git } from './fixtures/router-worker/standing-team.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { refusal, ticket, batchOf, live, engineRun, runBatch, edits, codePassed, codeReviewed, COMMANDS } from './fixtures/router-worker/review.mjs';

// A limit by its name in a to-do ("outputAllowanceBySize.S"), read from the limits and written as a proposal holds it.
const at = (limits, name) => name.split('.').reduce((value, key) => value?.[key], limits), valued = (name, value) => name.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
const TODO = 'owner-todo.json', BY_HAND = /The owner to-do could not be recorded \([^)]+\): add it by hand with owner-todo\.mjs add/;
const items = f => existsSync(join(f.root, TODO)) ? JSON.parse(f.read(TODO)).items : [];
// What settle derives from the records is made good by the next one, so it is not the PM's to add.
const NOT_READ = /^The kit could not read the owner to-dos \(/;
const blockRecord = f => { rmSync(join(f.root, TODO), { recursive: true, force: true }); mkdirSync(join(f.root, TODO)); };
const one = () => batchOf(ticket('T-1', ['src/a.js']));
const profileOf = f => JSON.parse(f.read('profiles/team-mode.json'));
const editLimits = (f, change) => { const profile = profileOf(f); writeFileSync(join(f.root, 'profiles/team-mode.json'), JSON.stringify({ ...profile, limits: change(profile.limits) }, null, 2) + '\n'); };
// The command of a to-do as the owner would paste it, with no terminal: accepted as far as the code only a person types.
const reachesTheCode = (todo, shell = 'sh') => { const run = spawnSync(shell, ['-c', todo.steps.at(-1).command], { encoding: 'utf8', input: '' });
  assert.equal(run.status, 2, run.stderr); assert.match(run.stderr, /Nothing was changed\. This is confirmed by a person/); return JSON.parse(run.stdout); };

// As the owner does who types the code the command asks for.
const confirm = (f, todo) => { const { to, digest: code } = reachesTheCode(todo); const done = changeLimits({ ...f.common, limits: to, confirm: code, atTerminal: true }); assert.equal(done.errors, undefined, JSON.stringify(done.errors)); };
const setCommands = (f, allowedCommands) => { const limits = { allowedCommands }; assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined); };
const allowed = f => profileOf(f).limits.allowedCommands;

// What the command prints for the PM, and its exit code.
function cli(f, command, ...args) {
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), command, ...args.filter(arg => arg !== '--receipt'), '--instance', f.root, ...args.filter(arg => arg === '--receipt')], { encoding: 'utf8' });
  assert.ok(run.stdout, run.stderr); return { exit: run.status, printed: JSON.parse(run.stdout) };
}
const given = (f, name, value) => { const path = join(f.base, name); writeFileSync(path, JSON.stringify(value)); return path; };
// What left returned stands beside abort's note; in the record of after, `left` is a sealed field.
const body = ({ ownerTodo, monitoring, reviewRoutes, ...rest }) => { if (rest.stage !== 'batch-archived-without-commit') return rest; const { left, ...note } = rest; return note; };

const PATHS = ['src/app.js', 'src/list/view.js'];
async function tripped(t) {
  const f = live(t), run = await engineRun(f, PATHS.map((path, i) => ticket(`T-${i + 1}`, [path])), edits(PATHS));
  const result = { ...run.result, budgetGateTripped: true, budgetStatus: { ...run.result.budgetStatus, loopSpent: 64000, tripped: true }, guardianTokens: 2000, results: run.result.results.map(entry => ({ ...entry, workerTokens: 22000, verifierTokens: 9000 })) }, file = given(f, 'RESULT.json', result);
  const close = () => cli(f, 'after', file);
  // An after that died once it had claimed the close, taken up again.
  const closeAgain = () => { writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ stage: 'batch-closing', runId: run.open.runId, claimedAt: '2000-01-01T00:00:00.000Z' })); return close(); };
  return { f, close, closeAgain };
}

test('after records the change of limits it proposes as one decision, and a second after adds none', async t => {
  const { f, close, closeAgain } = await tripped(t), { printed: closed } = close();
  const proposed = JSON.parse(f.read(LIMITS_PROPOSAL)), [todo, ...others] = items(f);
  assert.equal(others.length, 0);
  assert.equal(todo.kind, 'decision'); assert.equal(todo.doneAt, null);
  assert.deepEqual(todo.source, { kind: 'limits-proposed', id: digest({ [OUTPUT]: at(proposed, OUTPUT) }) });
  assert.equal(todo.decisions.length, 1); assert.match(todo.decisions[0].change, new RegExp(`^outputAllowanceBySize\\.S ${at(proposed, OUTPUT)}$`));
  assert.match(todo.decisions[0].now, /^outputAllowanceBySize\.S 30000$/);
  assert.match(todo.steps[0].text, /refused while a batch runs or is in review/);
  assert.match(closed.ownerTodo.join('\n'), /recorded this as owner to-do 1/);
  assert.equal(readTodos(f.root).value.length, 1, 'the dashboard reads it');

  const { printed: again } = closeAgain();
  assert.deepEqual(items(f), [todo]);
  assert.deepEqual(again.ownerTodo, ['Owner to-do 1 already records this']);

  cli(f, 'abort');
  assert.equal(at(reachesTheCode(todo).to, OUTPUT), at(proposed, OUTPUT));
  assert.match(answerPrompt(f.root, 'todo 1: accept'), /to-do 1 closed: 1=yes/);
  assert.equal(items(f)[0].outcomes[0].answer, 'yes');
});

test('the to-do of an older proposal proposes its own values after a later batch replaced the proposal file', async t => {
  const { f, close } = await tripped(t); close(); cli(f, 'abort');
  const older = JSON.parse(f.read(LIMITS_PROPOSAL)), [todo] = items(f);
  writeFileSync(join(f.root, LIMITS_PROPOSAL), JSON.stringify(valued(OUTPUT, at(older, OUTPUT) + 7000)));
  assert.equal(at(reachesTheCode(todo).to, OUTPUT), at(older, OUTPUT));
  assert.doesNotMatch(JSON.stringify(todo), /other values/);
});

test('after with --receipt says the same of the to-do', async t => {
  const { f } = await tripped(t), { printed } = cli(f, 'after', join(f.base, 'RESULT.json'), '--receipt');
  assert.match(printed.ownerTodo.join('\n'), /recorded this as owner to-do 1/); assert.equal(items(f).length, 1);
});

async function toSettle(t) {
  const f = live(t), { open, guardianBrief } = await runBatch(f, PATHS.map((path, i) => ticket(`T-${i + 1}`, [path])), edits(PATHS));
  codeReviewed(f);
  // The first ticket's exec call alone goes past the 200000 authorized.
  const meter = meterOf({ ...f, open, guardianBrief }, [210000, 6000, 12000, 6000, 5000]), file = given(f, 'METER.json', meter);
  return { f, meter, settle: () => cli(f, 'settle', file) };
}

test('settle records the change of limits its usage proposes, once, with a command that carries the values', async t => {
  const { f, settle } = await toSettle(t), { printed: settled } = settle();
  const proposal = Object.assign({}, ...settled.limits.map(entry => entry.proposal ?? {})), [todo, ...others] = items(f);
  assert.ok(proposal.authorizationPerTicket > 210000); assert.equal(others.length, 0);
  assert.equal(todo.kind, 'decision'); assert.deepEqual(todo.source, { kind: 'limits-proposed', id: digest({ authorizationPerTicket: proposal.authorizationPerTicket }) });
  assert.equal(reachesTheCode(todo).to.authorizationPerTicket, proposal.authorizationPerTicket);
  assert.equal(holdsWork(todo), false, 'the next batch runs under the limits as they are, so it shows no lock');
  assert.match(settled.ownerTodo.join('\n'), /recorded this as owner to-do 1/);
});

// What settle prints for one more batch of the team that used `observed` of its authorization.
const settledAt = (f, runId, ...limits) => proposing(f, runId, ...limits.map(([limit, observed, value]) => ({ limit, observed, proposal: valued(limit, value) })));
const proposing = (f, runId, ...limits) => ownerStepsOf({ stage: 'batch-settled', runId, limits }, f.root).ownerTodo;
const TICKET = 'authorizationPerTicket', REVIEWER = 'authorizationPerReviewerCall', OUTPUT = 'outputAllowanceBySize.S';
const openIn = f => items(f).filter(todo => !todo.doneAt), changeOf = todo => todo.decisions[0].change, changes = f => openIn(f).map(todo => [todo.id, changeOf(todo)]);
const doneCli = (f, id) => spawnSync(process.execPath, [join(f.kit, 'scripts/owner-todo.mjs'), 'done', String(id), '--quote', 'no', '--answer', '1=no', '--instance', f.root], { encoding: 'utf8' });

test('a higher proposal closes the open to-do of the limit as superseded and opens a new one; an answer to the old number is refused and names the new', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); const [first] = items(f);
  assert.match(settledAt(f, 'RUN-2', [TICKET, 240000, 301000]).join(), /recorded this as owner to-do 2.*replaces owner to-do 1, now closed as superseded/);
  const [old, next, ...others] = items(f); assert.deepEqual(others, []);
  assert.deepEqual(old, { ...first, doneAt: next.askedAt, supersededBy: [2] }, 'what the owner was shown is kept');
  assert.deepEqual([changeOf(next), next.doneAt], [`${TICKET} 301000`, null]); assert.match(next.decisions[0].reason, /RUN-2 used 240000/);
  assert.equal(reachesTheCode(next).to[TICKET], 301000, 'the command applies what the to-do shows');
  const before = f.read(TODO);
  for (const line of ['todo 1: 1=no', 'todo 1: accept', 'todo 1: done']) assert.match(answerPrompt(f.root, line), /to-do 1 not closed: it was superseded by to-do 2; answer the open one: 2/);
  const refused = doneCli(f, 1); assert.equal(refused.status, 2); assert.match(refused.stderr, /to-do 1 .*superseded by to-do 2; answer the open one: 2/);
  assert.equal(f.read(TODO), before, 'a refused answer declines nothing');
  settledAt(f, 'RUN-3', [TICKET, 260000, 326000]);
  assert.match(answerPrompt(f.root, 'todo 1: accept'), /answer the open one: 3/);
  answerPrompt(f.root, 'todo 3: accept'); assert.match(answerPrompt(f.root, 'todo 1: accept'), /superseded by to-do 2; nothing in it waits for an answer/);
});

test('a use that proposes the value of the open to-do, or a lower one, leaves it as it is', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); const before = f.read(TODO);
  for (const [observed, value] of [[210100, 263000], [200000, 251000]]) assert.deepEqual(settledAt(f, 'RUN-2', [TICKET, observed, value]), ['Owner to-do 1 already records this']);
  assert.equal(f.read(TODO), before);
});

test('each limit a settlement proposes has a to-do of its own', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); settledAt(f, 'RUN-2', [TICKET, 210000, 263000], [REVIEWER, 320000, 401000]);
  assert.deepEqual(changes(f), [[1, `${TICKET} 263000`], [2, `${REVIEWER} 401000`]]);
  confirm(f, items(f)[1]); confirm(f, items(f)[0]);
  assert.deepEqual([TICKET, REVIEWER].map(limit => profileOf(f).limits[limit]), [263000, 401000]);
});

// An output allowance above the authorization, as after proposes it.
const both = (value, observed) => ({ limit: OUTPUT, observed, proposal: { ...valued(OUTPUT, value), [TICKET]: value } });
const setLimits = (f, limits) => assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
const lowAuthorization = f => setLimits(f, { outputAllowanceBySize: { S: 15000, M: 15000, L: 15000 }, [TICKET]: 20000 });

test('an output allowance above the authorization is two to-dos, and a later one keeps the higher authorization proposed since', async t => {
  const f = live(t); lowAuthorization(f); proposing(f, 'RUN-1', both(27000, 21000));
  assert.deepEqual(changes(f), [[1, `${TICKET} 27000`], [2, `${OUTPUT} 27000`]]);
  settledAt(f, 'RUN-2', [TICKET, 24000, 31000]); proposing(f, 'RUN-3', both(28000, 22000));
  assert.deepEqual(changes(f), [[3, `${TICKET} 31000`], [4, `${OUTPUT} 28000`]]);
  confirm(f, openIn(f)[0]); confirm(f, openIn(f)[1]);
  assert.deepEqual([TICKET, OUTPUT].map(limit => at(profileOf(f).limits, limit)), [31000, 28000]);
});

test('the command of an output allowance applies with the authorization declined, raising it only to the same value, and says so', async t => {
  const f = live(t); lowAuthorization(f); proposing(f, 'RUN-1', both(28000, 22000)); answerPrompt(f.root, 'todo 1: 1=no');
  const [output] = openIn(f); assert.match(output.steps[0].text, /cannot be above that of a larger size, nor above authorizationPerTicket: where one of them is lower, the command also raises it to the same value/);
  const { from, to } = reachesTheCode(output); assert.deepEqual(to, { ...from, outputAllowanceBySize: { S: 28000, M: 28000, L: 28000 }, [TICKET]: 28000 });
  assert.match(proposing(f, 'RUN-2', both(28000, 22000)).join('\n'), /No owner to-do was recorded for authorizationPerTicket 28000: the owner declined authorizationPerTicket 28000 in to-do 1/);
  assert.deepEqual(changes(f), [[2, `${OUTPUT} 28000`]]);
});

test('the command of an output allowance above the default authorization applies when the one in force is already enough', async t => {
  for (const authorization of [263000, 301000]) {
    const f = live(t); settledAt(f, 'RUN-1', [OUTPUT, 210000, 263000]); setLimits(f, { [TICKET]: authorization });
    const { to } = reachesTheCode(items(f).find(todo => changeOf(todo) === `${OUTPUT} 263000`));
    assert.deepEqual([at(to, OUTPUT), to[TICKET]], [263000, authorization]);
  }
});

test('an answer to a superseded to-do names the open one of its limit, also after the one between was declined', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 200000, 251000]); settledAt(f, 'RUN-2', [TICKET, 210000, 263000]);
  answerPrompt(f.root, 'todo 2: 1=no'); settledAt(f, 'RUN-3', [TICKET, 240000, 301000]);
  assert.match(answerPrompt(f.root, 'todo 1: 1=no'), /answer the open one: 3/);
});

test('the page lists the open to-do of a limit and not the superseded one, and leaves no item out', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); settledAt(f, 'RUN-2', [TICKET, 240000, 301000]);
  const read = readTodos(f.root); assert.deepEqual([read.value.map(todo => todo.id), read.leftOut], [[2], undefined]);
  const html = render(collect(f.root, { now: new Date(), timezone: 'UTC' })); assert.match(html, /todo 2: accept/); assert.match(html, /authorizationPerTicket 301000/);
  assert.doesNotMatch(html, /todo 1: accept|authorizationPerTicket 263000|could not be read/);
});

test('a value the owner declined is not proposed again; a higher one is, and names the answer', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 240000, 301000]); assert.match(answerPrompt(f.root, 'todo 1: 1=no'), /to-do 1 closed: 1=no/);
  const declined = items(f);
  for (const [observed, value] of [[240000, 301000], [210000, 263000]]) assert.match(settledAt(f, 'RUN-2', [TICKET, observed, value]).join(), /^No owner to-do was recorded.*declined authorizationPerTicket 301000 in to-do 1/);
  assert.deepEqual(items(f), declined);
  assert.match(settledAt(f, 'RUN-3', [TICKET, 260000, 326000]).join(), /recorded this as owner to-do 2/);
  const [first, second] = items(f); assert.deepEqual([first], declined);
  assert.match(second.decisions[0].reason, /declined authorizationPerTicket 301000 in to-do 1/);
});

test('a declined value is proposed again once the limit itself changed, and names the answer; one the limits in force reach is not', async t => {
  const f = live(t), setTicket = value => editLimits(f, limits => ({ ...limits, [TICKET]: value })), again = runId => settledAt(f, runId, [TICKET, 170000, 213000]).join();
  settledAt(f, 'RUN-1', [TICKET, 180000, 226000]); answerPrompt(f.root, 'todo 1: 1=no');
  assert.match(again('RUN-2'), /^No owner to-do was recorded.*declined authorizationPerTicket 226000 in to-do 1/);
  setTicket(240000); assert.match(again('RUN-3'), /^No owner to-do was recorded/, 'an older batch settled late asks for less than the limit is'); assert.equal(items(f).length, 1);
  setTicket(190000); assert.match(again('RUN-4'), /recorded this as owner to-do 2/);
  const reason = items(f)[1].decisions[0].reason; assert.match(reason, /declined authorizationPerTicket 226000 in to-do 1/);
  answerPrompt(f.root, 'todo 2: 1=no'); assert.match(again('RUN-5'), /^No owner to-do was recorded.*declined authorizationPerTicket 213000 in to-do 2/, 'the new answer stands for the new limit');
});

test('a declined further attempt is not proposed again until the attempts allowed change', async t => {
  const f = live(t), propose = (runId, attempts) => settledAt(f, runId, ['attemptsPerTicket', attempts, attempts + 1]).join();
  propose('RUN-1', 1); answerPrompt(f.root, 'todo 1: 1=no');
  for (const runId of ['RUN-2', 'RUN-3']) assert.match(propose(runId, 1), /^No owner to-do was recorded.*declined attemptsPerTicket 2 in to-do 1/);
  assert.equal(items(f).length, 1);
  editLimits(f, limits => ({ ...limits, attemptsPerTicket: 2 })); assert.match(propose('RUN-4', 2), /recorded this as owner to-do 2/);
});

test('an accepted value that did not reach the limits is proposed again', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); answerPrompt(f.root, 'todo 1: accept');
  settledAt(f, 'RUN-2', [TICKET, 210000, 263000]); assert.equal(items(f).length, 2);
});

// An earlier kit recorded one to-do for the whole proposal, under its digest.
const EARLIER = values => ({ kind: 'decision', title: 'Decide the change of limits proposed by batch RUN-0', why: 'Only the owner changes a limit.', blocks: [{ note: 'Nothing waits' }],
  decisions: [{ title: 'Change the limits of the team', now: 'as they are', change: Object.entries(values).map(([limit, value]) => `${limit} ${value}`).join(', '), recommend: 'yes', reason: 'Batch RUN-0 reached these limits' }],
  steps: [{ text: 'If you accept, run this.', command: 'true' }], source: { kind: 'limits-proposed', id: digest(values) } });

const earlier = (f, values) => recordOwnerStep(() => ({ instance: f.root, ...EARLIER(values) }));
test('a higher proposal supersedes every open to-do an earlier kit recorded for the limit; the other limits of one are proposed in to-dos of their own', async t => {
  const f = live(t); earlier(f, { [TICKET]: 251000 }); earlier(f, { [TICKET]: 263000, [REVIEWER]: 401000 });
  settledAt(f, 'RUN-1', [TICKET, 200000, 251000]); assert.equal(items(f).length, 2);
  assert.match(settledAt(f, 'RUN-2', [TICKET, 240000, 301000]).join(), /to-do 3.*replaces owner to-dos 1, 2.*authorizationPerReviewerCall 401000 of to-do 2 is now owner to-do 4/);
  assert.deepEqual(changes(f), [[3, `${TICKET} 301000`], [4, `${REVIEWER} 401000`]]); assert.deepEqual(items(f).slice(0, 2).map(todo => todo.supersededBy), [[3], [3, 4]]);
  assert.match(answerPrompt(f.root, 'todo 2: accept'), /superseded by to-dos 3, 4; answer the open ones: 3, 4/);
  const { from, to } = reachesTheCode(openIn(f)[1]); assert.deepEqual(to, { ...from, [REVIEWER]: 401000 });
});

test('with no limits in the profile, the command of an output allowance is refused in words, with no error of the code', async t => {
  const f = live(t); settledAt(f, 'RUN-1', [OUTPUT, 210000, 263000]); editLimits(f, () => undefined);
  const run = spawnSync('sh', ['-c', items(f).find(todo => changeOf(todo) === `${OUTPUT} 263000`).steps.at(-1).command], { encoding: 'utf8', input: '' });
  assert.doesNotMatch(run.stdout + run.stderr, /TypeError/); assert.match(run.stderr, /does not hold the limits of this team/);
});

test('with no limits in the profile, a higher proposal still supersedes a to-do an earlier kit bundled, and its other limit gets a to-do of its own', async t => {
  const f = live(t); earlier(f, { [TICKET]: 263000, [REVIEWER]: 401000 }); editLimits(f, () => undefined);
  assert.match(settledAt(f, 'RUN-2', [TICKET, 240000, 301000]).join(), /replaces owner to-do 1.*authorizationPerReviewerCall 401000 of to-do 1 is now owner to-do 3/);
  assert.deepEqual(changes(f), [[2, `${TICKET} 301000`], [3, `${REVIEWER} 401000`]]);
});

test('a limit an earlier kit bundled takes the value the same settlement proposes for it, and is not proposed again once declined or in force', async t => {
  const start = () => { const f = live(t); earlier(f, { [TICKET]: 263000, [REVIEWER]: 401000 }); return f; };
  const f = start(); settledAt(f, 'RUN-1', [TICKET, 240000, 301000], [REVIEWER, 360000, 451000]);
  assert.deepEqual(changes(f), [[2, `${TICKET} 301000`], [3, `${REVIEWER} 451000`]]); assert.equal(items(f).length, 3);
  const g = start(); setLimits(g, { [REVIEWER]: 450000 });
  settledAt(g, 'RUN-1', [TICKET, 240000, 301000]); assert.deepEqual(changes(g), [[2, `${TICKET} 301000`]], 'the limit in force is above it');
  const h = live(t); earlier(h, { [REVIEWER]: 401000 }); answerPrompt(h.root, 'todo 1: 1=no'); earlier(h, { [TICKET]: 263000, [REVIEWER]: 401000 });
  settledAt(h, 'RUN-1', [TICKET, 240000, 301000]); assert.deepEqual(changes(h), [[3, `${TICKET} 301000`]]);
});

test('a number too large to be a limit hides no later proposal', async t => {
  const f = live(t); earlier(f, { [TICKET]: '9'.repeat(400) }); answerPrompt(f.root, 'todo 1: 1=no');
  settledAt(f, 'RUN-1', [TICKET, 210000, 263000]); assert.deepEqual(changes(f), [[2, `${TICKET} 263000`]]);
});

test('a malformed number in an old to-do is skipped, and hides neither a valid no nor the other limit beside it', async t => {
  const f = live(t); for (const values of [{ [TICKET]: '3e5x' }, { [TICKET]: 301000 }, { [TICKET]: 'none', [REVIEWER]: 401000 }]) { earlier(f, values); answerPrompt(f.root, `todo ${items(f).length}: 1=no`); }
  const declined = f.read(TODO);
  assert.match(settledAt(f, 'RUN-1', [TICKET, 210000, 263000]).join(), /declined authorizationPerTicket 301000 in to-do 2/);
  assert.match(settledAt(f, 'RUN-1', [REVIEWER, 320000, 401000]).join(), /declined authorizationPerReviewerCall 401000 in to-do 3/);
  assert.equal(f.read(TODO), declined);
});

test('a no given to a proposal of an earlier kit stays an answer', async t => {
  const f = live(t); recordOwnerStep(() => ({ instance: f.root, ...EARLIER({ [TICKET]: 301000 }) })); answerPrompt(f.root, 'todo 1: 1=no');
  assert.match(settledAt(f, 'RUN-1', [TICKET, 210000, 263000]).join(), /No owner to-do was recorded/); assert.equal(items(f).length, 1);
});

test('the settlement that settle returns with a proposal is a settlement of its batch', async t => {
  const { f, meter } = await toSettle(t), settled = settleBatch({ ...f.common, meter, rules: loadRetryRules({ teamRoot: f.kit, instanceRoot: f.root }) });
  assert.ok(settled.limits.some(entry => entry.proposal)); assert.equal(settles(settled, settled.runId), true);
});

const breakBoundary = f => writeFileSync(join(f.root, '.claude/rw-write-boundary.json'), '{}');
const oneRun = f => engineRun(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' });
// Each command that seals what it returns, with an owner step to tell: the printed record, and the file that keeps it.
const SEALED = {
  after: { stage: 'batch-closed', async run(t, prepare) { const { f, close } = await tripped(t); breakBoundary(f); prepare(f); return { f, ...close(), kept: () => f.read(AFTER_FILE) }; } },
  'abort of a closed batch': { stage: 'batch-archived-without-commit', async run(t, prepare) { const f = live(t), { result } = await oneRun(f); cli(f, 'after', given(f, 'RESULT.json', result)); breakBoundary(f); prepare(f); const done = cli(f, 'abort'); return { f, ...done, kept: () => f.read(join(ARCHIVE, done.printed.runId, 'abandoned.json')) }; } },
  'abort of an open batch': { stage: 'batch-aborted', async run(t, prepare) { const f = live(t); await oneRun(f); git(f.product, 'checkout', '-q', '--', '.'); breakBoundary(f); prepare(f); return { f, ...cli(f, 'abort') }; } },
  settle: { stage: 'batch-settled', async run(t, prepare) { const { f, settle } = await toSettle(t); prepare(f); return { f, ...settle(), kept: () => f.read(SETTLE_FILE) }; } },
};
// The sources the four commands above can record, each open before the command runs.
const seeded = found => f => { for (const { id, ...item } of found) recordOwnerStep(() => ({ instance: f.root, kind: item.kind, title: item.title, why: item.why, blocks: item.blocks, steps: item.steps, ...(item.decisions ? { decisions: item.decisions } : {}), source: item.source })); };
// Two runs differ in their times, their run id, their agents, their folder and the digests over them, and in nothing else.
const alike = (f, value) => JSON.stringify(value).replaceAll(f.base, '<base>').replaceAll(value.runId, '<run>').replace(/sha256:[a-f0-9]{64}/g, '<digest>').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>').replace(/agent-a\d+/g, 'agent').replace(/"(durationMs|ms|pid|elapsedMs)":\d+/g, '"$1":0');
for (const [name, { stage, run }] of Object.entries(SEALED)) test(`${name}: the sealed record is the same with the to-do recorded, already open and not recordable`, async t => {
  const recorded = await run(t, () => {}), found = items(recorded.f);
  const same = ({ f, exit, printed, kept }) => {
    assert.equal(exit, recorded.exit);
    assert.equal(intact(body(printed), stage), true, 'the digest covers the record without the to-do');
    if (kept) assert.deepEqual(JSON.parse(kept()), body(printed));
    assert.doesNotMatch(JSON.stringify(body(printed)), /owner to-do/i);
    assert.equal(alike(f, body(printed)), alike(recorded.f, body(recorded.printed)));
    if (stage === 'batch-settled') assert.equal(settles(body(printed), printed.runId), true);
  };
  assert.ok(found.length, 'an owner step is recorded'); same(recorded); assert.match(recorded.printed.ownerTodo.join('\n'), /recorded this as owner to-do 1/);
  const duplicate = await run(t, seeded(found)); assert.equal(items(duplicate.f).length, found.length);
  assert.ok(duplicate.printed.ownerTodo.every(line => /already records this$/.test(line)), JSON.stringify(duplicate.printed.ownerTodo));
  const mute = await run(t, blockRecord); const rest = mute.printed.ownerTodo.filter(line => !BY_HAND.test(line));
  assert.ok(rest.length < mute.printed.ownerTodo.length, 'the step is said'); assert.ok(rest.length === (stage === 'batch-settled' ? 1 : 0) && rest.every(line => NOT_READ.test(line)), JSON.stringify(mute.printed.ownerTodo));
  same(duplicate); same(mute);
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
  { name: 'two verification commands the owner did not confirm', code: 'BATCH_REFUSED', batch: () => ({ ...one(), verificationCommands: [...COMMANDS, 'npm test', 'npm run lint | cat'] }), arrange: () => {},
    source: () => ({ kind: 'commands-not-confirmed', id: digest(['npm run lint | cat', 'npm test']) }), check: proposal => assert.deepEqual(proposal.to.allowedCommands, [...COMMANDS, 'npm test', 'npm run lint | cat']) },
  { name: 'a write boundary that was changed', code: 'BATCH_REFUSED', batch: one, arrange: f => writeFileSync(join(f.root, '.claude/rw-write-boundary.json'), '{}'), source: () => ({ kind: 'boundary-rebuild', id: 'write-boundary' }) },
];
for (const { name, code, batch, arrange, source, check } of REFUSED) test(`before refused for ${name} records one to-do, and none when refused again`, async t => {
  const f = live(t); arrange(f);
  const refused = await f.before(batch()), first = refusal(refused), [todo, ...others] = items(f);
  assert.match(refused.ownerTodo.join(), /recorded this as owner to-do 1/);
  assert.equal(first?.code, code, JSON.stringify(first)); assert.equal(others.length, 0);
  assert.deepEqual(todo?.source, source(f)); assert.equal(todo.kind, 'security');
  const tree = readdirSync(f.root).sort();
  const proposal = reachesTheCode(todo); check?.(proposal);
  assert.deepEqual(readdirSync(f.root).sort(), tree, 'the command leaves no file in the instance');
  const second = await f.before(batch());
  assert.deepEqual(second.errors, refused.errors); assert.deepEqual(second.ownerTodo, ['Owner to-do 1 already records this']); assert.deepEqual(items(f), [todo]);

  blockRecord(f);
  const mute = await f.before(batch());
  assert.deepEqual(mute.errors, refused.errors, 'the refusal is the same'); assert.match(mute.ownerTodo.join(), BY_HAND);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
});

const asking = (f, ...commands) => f.before({ ...one(), verificationCommands: [...COMMANDS, ...commands] });
test('confirming a command adds it to the list as it stands: a revoked command stays out and a newer approval stays in', async t => {
  const f = live(t); await asking(f, 'npm test');
  setCommands(f, ['pwd', 'npm run newer']); confirm(f, items(f)[0]);
  assert.deepEqual(allowed(f), ['pwd', 'npm run newer', 'npm test']);
});

test('two pending commands confirmed in reverse order are both allowed', async t => {
  const f = live(t); await asking(f, 'npm test'); await asking(f, "node -e 'check()'");
  const [first, second] = items(f); confirm(f, second); confirm(f, first);
  assert.deepEqual(allowed(f), [...COMMANDS, "node -e 'check()'", 'npm test']);
});

const LEFTOVER = 'profiles/team-mode.json.tmp';
test('confirming a command starts from the limits a cut-off change confirmed: a command that change revoked stays out', async t => {
  const f = live(t), path = join(f.root, 'profiles/team-mode.json'), before = f.read('profiles/team-mode.json'); await asking(f, 'npm test');
  setCommands(f, ['npm run new']); writeFileSync(join(f.root, LEFTOVER), f.read('profiles/team-mode.json')); writeFileSync(path, before);
  assert.deepEqual(reachesTheCode(items(f)[0]).to.allowedCommands, ['npm run new', 'npm test']);
  confirm(f, items(f)[0]); assert.deepEqual(allowed(f), ['npm run new', 'npm test']);
});

test('a limit a cut-off change confirmed is not proposed again below it', async t => {
  const f = live(t), path = join(f.root, 'profiles/team-mode.json'), before = f.read('profiles/team-mode.json'); earlier(f, { [TICKET]: 263000, [REVIEWER]: 401000 });
  setLimits(f, { [REVIEWER]: 450000 }); writeFileSync(join(f.root, LEFTOVER), f.read('profiles/team-mode.json')); writeFileSync(path, before);
  settledAt(f, 'RUN-1', [TICKET, 240000, 301000]); assert.deepEqual(changes(f), [[2, `${TICKET} 301000`]]);
});

test('confirming a command takes nothing from a cut-off change no ledger line confirmed', async t => {
  const f = live(t), profile = profileOf(f); await asking(f, 'npm test');
  writeFileSync(join(f.root, LEFTOVER), JSON.stringify({ ...profile, limits: { ...profile.limits, allowedCommands: ['npm run new'] } }));
  assert.deepEqual(reachesTheCode(items(f)[0]).to.allowedCommands, [...COMMANDS, 'npm test']);
});

const SHELLS = ['sh', 'zsh'].filter(shell => !spawnSync(shell, ['-c', ':']).error);
test('a command to confirm reaches the proposal as the draft wrote it, whatever the shell makes of its first character', async t => {
  const f = live(t), drafted = ['=node', '~', 'pwd2']; await asking(f, ...drafted); const [todo] = items(f);
  assert.ok(todo.steps.at(-1).command.includes(" -- '=node' '~' 'pwd2'"), todo.steps.at(-1).command);
  for (const shell of SHELLS) assert.deepEqual(reachesTheCode(todo, shell).to.allowedCommands, [...COMMANDS, ...drafted], shell);
});

// The confirmation itself is stood in for, since its success needs a terminal: it ends as told, with the values still there.
const ENDS = { 'the owner confirmed': ['exit 0', 0], 'the owner cancelled': ['exit 2', 2], 'the owner pressed Ctrl-C': ['kill -INT 0; sleep 5', null] };
for (const [name, [ending, status]] of Object.entries(ENDS)) test(`the command of a to-do leaves no temporary file once ${name}`, async t => {
  const f = live(t), bin = join(f.base, 'bin'), kept = join(f.base, 'kept'), seen = join(f.base, 'seen'); await asking(f, 'npm test'); mkdirSync(bin); mkdirSync(kept);
  const script = (file, text) => writeFileSync(join(bin, file), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  script('mktemp', `f='${kept}/values'; : > "$f"; echo "$f"`);
  script('node', `case "$1" in kit/scripts/team-mode.mjs) cp "$3" '${seen}'; ${ending};; *) exec '${process.execPath}' "$@";; esac`);
  for (const shell of SHELLS) {
    rmSync(seen, { force: true });
    const run = spawn(shell, ['-c', items(f)[0].steps.at(-1).command], { detached: true, stdio: 'ignore', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }), [code] = await once(run, 'exit');
    if (status !== null) assert.equal(code, status, shell); else assert.notEqual(code, 0, shell);
    assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), { allowedCommands: [...COMMANDS, 'npm test'] }, shell);
    assert.deepEqual(readdirSync(kept), [], shell);
  }
});

test('each command to confirm is shown on its own', async t => {
  const f = live(t); await asking(f, 'npm test', 'npm run lint | cat');
  const [todo] = items(f), shown = todo.steps.slice(0, -1).map(step => step.text);
  assert.equal(shown.length, 2); assert.match(shown[0], /: npm test$/); assert.match(shown[1], /: npm run lint \| cat$/);
  assert.doesNotMatch(JSON.stringify(todo), /npm test \| npm run lint/);
  const g = live(t); await g.before(batchOf(ticket('T-1', ['web/**', 'package.json'], { expectedPaths: ['package.json'], setupCommands: ['npx make-app web', 'npm install left'] })));
  assert.deepEqual(items(g)[0].steps.slice(0, -1).map(step => step.text.replace(/^.*?: /, '')), ['npx make-app web', 'npm install left']);
});

const setupTicket = (id, setupCommands) => ticket(id, [`${id}/**`], { expectedPaths: [`${id}/package.json`], setupCommands });
const many = (n, name) => Array.from({ length: n }, (_, i) => `npm run ${name}${i}`);
const UNCONFIRMABLE = [
  ['a verification command listed twice', () => ({ ...one(), verificationCommands: [...COMMANDS, 'npm test', 'npm test'] })],
  ['a malformed verification command', () => ({ ...one(), verificationCommands: [...COMMANDS, 'npm  test'] })],
  ['more verification commands than a team may confirm', () => ({ ...one(), verificationCommands: [...COMMANDS, ...many(49, 'v')] })],
  ['more setup commands than a confirmation takes', () => batchOf(setupTicket('T-1', many(6, 'a')), setupTicket('T-2', many(6, 'b')))],
];
for (const [name, batch] of UNCONFIRMABLE) test(`a draft with ${name} is refused for the PM to correct, and records nothing`, async t => {
  const f = live(t), refused = await f.before(batch());
  assert.match(refused.errors.map(error => error.reason).join('\n'), /owner cannot confirm .*correct the draft/is); assert.deepEqual(items(f), []); assert.equal(refused.ownerTodo, undefined);
});

test('a step whose builder throws anything is reported as not recorded', () => {
  for (const thrown of [Object.create(null), null, undefined, new Error('no profile: x'), { get message() { throw new Error('again'); } }]) assert.match(recordOwnerStep(() => { throw thrown; }), BY_HAND);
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
  const refused = f.commit(); assert.match(refusal(refused).reason, /No line of pm-decisions\.md binds the limits/); assert.match(refused.ownerTodo.join(), /recorded this as owner to-do 1/);
  assert.deepEqual(items(f).map(todo => todo.source), [{ kind: 'limits-not-confirmed', id: digest(profileOf(f).limits) }]);
  assert.deepEqual(f.commit(), { ...refused, ownerTodo: ['Owner to-do 1 already records this'] }); reachesTheCode(items(f)[0]);
  blockRecord(f);
  const mute = f.commit(); assert.deepEqual(mute.errors, refused.errors); assert.match(mute.ownerTodo.join(), BY_HAND); assert.equal(head(), start);
});

test('after, review-brief and resolve refused because no ledger line binds the frozen environment record one to-do between them', async t => {
  const f = live(t), limits = { verificationEnv: { APP_MODE: 'check' } }, path = join(f.root, 'profiles/team-mode.json');
  assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
  const { result } = await engineRun(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'x = 2\n' }), confirmed = f.read('profiles/team-mode.json');
  editLimits(f, own => ({ ...own, attemptsPerTicket: 3 })); const edited = f.read('profiles/team-mode.json'), close = () => afterBatch({ ...f.common, result });
  const stopped = close(), already = ['Owner to-do 1 already records this']; assert.equal(refusal(stopped).code, 'VERIFICATION_ENV_CHANGED'); assert.match(stopped.ownerTodo.join(), /recorded this as owner to-do 1/);
  writeFileSync(path, confirmed); assert.equal(close().errors, undefined);
  writeFileSync(path, edited); const unbriefed = f.brief('code'); assert.match(refusal(unbriefed).reason, /No brief was made/); assert.deepEqual(unbriefed.ownerTodo, already);
  writeFileSync(path, confirmed); codePassed(f);
  writeFileSync(path, edited); const unresolved = f.resolve(); assert.match(refusal(unresolved).reason, /Nothing was changed/); assert.deepEqual(unresolved.ownerTodo, already);
  assert.deepEqual(items(f).map(todo => todo.source.kind), ['limits-not-confirmed']);
});

test('after and abort record the rebuild of a changed write boundary as one to-do', async t => {
  const f = live(t), { result } = await oneRun(f); breakBoundary(f);
  const { printed: closed } = cli(f, 'after', given(f, 'RESULT.json', result)); assert.equal(closed.boundaryClosed, false);
  assert.match(closed.ownerTodo.join(), /recorded this as owner to-do 1/);
  const { printed: aborted } = cli(f, 'abort'); assert.match(aborted.next, /the owner rebuilds it with/); assert.deepEqual(aborted.ownerTodo, ['Owner to-do 1 already records this']);
  assert.deepEqual(items(f).map(todo => todo.source), [{ kind: 'boundary-rebuild', id: 'write-boundary' }]);
});

test('a to-do the kit records in a Git work tree is kept out of Git', async t => {
  const f = live(t); git(f.root, 'init', '-q'); editLimits(f, limits => ({ ...limits, attemptsPerTicket: 3 }));
  assert.match((await f.before(one())).ownerTodo.join(), /ignored: added \/owner-todo\.json/);
  assert.match(readFileSync(join(f.root, '.gitignore'), 'utf8'), /^\/owner-todo\.json$/m);
});
