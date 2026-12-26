// The output allowance of a ticket goes by its size, S, M or L; what an earlier kit wrote with one value for every ticket reads as that value for each size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { answerPrompt } from '../src/dashboard/todo-answer.mjs';
import { limitsReached } from '../src/router-worker/batch-limits.mjs';
import { draftRefusals } from '../src/router-worker/batch-draft.mjs';
import { chainState } from '../src/router-worker/chain-state.mjs';
import { stepsOf } from '../src/router-worker/chain-steps.mjs';
import { ownerStepsOf, recordOwnerStep } from '../src/router-worker/owner-step.mjs';
import { planSmoke } from '../src/router-worker/smoke-plan.mjs';
import { AT_TERMINAL, changeLimits, DEFAULT_LIMITS, proposeLimits } from '../src/router-worker/switch.mjs';
import { afterBatch, git } from './fixtures/router-worker/standing-team.mjs';
import { batchOf, engineRun, live, refusal, runBatch, ticket } from './fixtures/router-worker/review.mjs';
import { FILES, TWO, json, reseal } from './fixtures/router-worker/chain.mjs';

const PROFILE = 'profiles/team-mode.json', SIZES = 'outputAllowanceBySize', SINGLE = 'outputAllowancePerTicket', KIT = { S: 30000, M: 57000, L: 135000 };
const all = value => ({ S: value, M: value, L: value });
const limitsNow = f => json(f, PROFILE).limits;
const sizedTicket = (id, size, outputTokens) => ticket(id, [`src/${id}.js`], { size, estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens } });
const single = (limits, value) => { const { [SIZES]: _, ...rest } = limits; return { ...rest, [SINGLE]: value }; };
// A team an earlier kit left: one value in its profile, bound by its ledger line.
const earlierTeam = (t, value = 15000) => {
  const f = live(t), profile = json(f, PROFILE), limits = single(profile.limits, value);
  writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits }, null, 2) + '\n');
  appendFileSync(join(f.root, 'pm-decisions.md'), `2026-11-26 LIMITS CHANGED: ${SINGLE} 14000 -> ${value}; proposal sha256:${'2'.repeat(64)} was confirmed ${AT_TERMINAL}; limits ${digest(limits)}.\n`);
  return f;
};
// A team whose confirmed limits hold only some of the sizes.
const partialTeam = (t, sizes) => {
  const f = live(t), profile = json(f, PROFILE), limits = { ...profile.limits, [SIZES]: sizes };
  writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits }, null, 2) + '\n');
  appendFileSync(join(f.root, 'pm-decisions.md'), `2026-12-26 LIMITS CHANGED: ${SIZES}; proposal sha256:${'2'.repeat(64)} was confirmed ${AT_TERMINAL}; limits ${digest(limits)}.\n`);
  return f;
};
const change = (f, limits) => { const done = changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }); assert.equal(done.errors, undefined, JSON.stringify(done.errors)); return done; };
const reasonOf = async (f, ...tickets) => { const refused = refusal(await f.before(batchOf(...tickets))); assert.ok(refused, 'the batch is refused'); return refused.reason; };

test('before refuses a ticket with no size, or with another word for one, and names the three sizes', async t => {
  const f = live(t), { size, ...without } = ticket('T-1', ['src/a.js']);
  for (const given of [without, { ...without, size: 'XL' }, { ...without, size: 's' }, { ...without, size: null }])
    assert.match(await reasonOf(f, given), /^Ticket T-1: size must be "S", "M" or "L"/, JSON.stringify(given.size));
  assert.match((await draftRefusals(f.root, batchOf(without))).refusals[0].message, /size must be "S", "M" or "L"/, 'plan-check says the same');
});

test('a ticket is held to the allowance of its own size; the refusal names the first larger size that admits it, or only a split', async t => {
  const f = live(t);
  const small = await reasonOf(f, sizedTicket('T-1', 'S', 30000));
  assert.match(small, /T-1 is estimated at 30000 output tokens, which reaches the output allowance of 30000 for its size, S\. Give it size M, with an allowance of 57000, or split it into smaller tickets, each estimated below 30000/);
  assert.match(await reasonOf(f, sizedTicket('T-1', 'M', 57000)), /allowance of 57000 for its size, M\. Give it size L, with an allowance of 135000, or split it/);
  const large = await reasonOf(f, sizedTicket('T-1', 'L', 135000));
  assert.match(large, /allowance of 135000 for its size, L\. Split it into smaller tickets, each estimated below 135000/); assert.doesNotMatch(large, /Give it size/);
  assert.match(await reasonOf(f, sizedTicket('T-1', 'S', 57000)), /allowance of 30000 for its size, S\. Give it size L, with an allowance of 135000, or split it/, 'M would refuse the same estimate');
  const none = await reasonOf(f, sizedTicket('T-1', 'S', 135000)); assert.match(none, /for its size, S\. Split it into smaller tickets/); assert.doesNotMatch(none, /Give it/);
  assert.equal((await f.before(batchOf(sizedTicket('T-1', 'L', 106799)))).errors, undefined, 'a ticket far above the smaller sizes opens as L, up to the stop line of its batch');
});

for (const [count, size, measured] of [[1, 'L', 106501], [5, 'S', 22000], [1, 'S', 22000], [1, 'M', 44000], [2, 'M', 44000]]) test(`with the kit's allowances a batch of ${count} ${size} estimated at the measured ${measured} opens`, async t => {
  const open = await live(t).before(batchOf(...Array.from({ length: count }, (_, i) => sizedTicket(`T-${i + 1}`, size, measured))));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
});

test('the ceiling of a mixed batch is the sum of the allowances of its tickets and the Guardian\'s share', async t => {
  const f = live(t), mixed = [sizedTicket('T-1', 'S', 20000), sizedTicket('T-2', 'M', 40000), sizedTicket('T-3', 'L', 70000)], ceiling = 30000 + 57000 + 135000 + 6000;
  const open = await f.before(batchOf(...mixed)); assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual([open.args.budgetCeilingTokens, open.ceiling], [ceiling, { outputTokens: ceiling, stopLine: Math.floor(ceiling * 4 / 5) }]);
  assert.deepEqual(open.tickets.map(entry => entry.size), ['S', 'M', 'L'], 'the record keeps the size of each ticket');
  const g = live(t), over = refusal(await g.before(batchOf(mixed[0], mixed[1], sizedTicket('T-3', 'L', 117000))));
  assert.equal(over.code, 'BATCH_OUTPUT_OVER_STOP_LINE'); assert.match(over.reason, /80% of the ceiling of 228000/);
});

test('a team with the one value of an earlier kit runs with it for each size, and its file stays as it is until a limit changes', async t => {
  const f = earlierTeam(t), profile = f.read(PROFILE);
  const reason = await reasonOf(f, sizedTicket('T-1', 'S', 15000));
  assert.match(reason, /allowance of 15000 for its size, S\. Split it/, 'a larger size allows no more, so none is named'); assert.doesNotMatch(reason, /Give it size/);
  assert.match(await reasonOf(f, sizedTicket('T-1', 'L', 15000)), /allowance of 15000 for its size, L/);
  const { from, to } = proposeLimits({ ...f.common, limits: { attemptsPerTicket: 2 } });
  assert.deepEqual([from[SIZES], to], [all(15000), { ...from, attemptsPerTicket: 2 }], 'another limit changes nothing else');
  const open = await f.before(batchOf(sizedTicket('T-1', 'S', 8000), sizedTicket('T-2', 'L', 8000)));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors)); assert.equal(open.args.budgetCeilingTokens, 36000);
  assert.equal(f.read(PROFILE), profile);
});

test('the limits command takes a proposal of an earlier kit as one value for each size, and a new one for the sizes it names', t => {
  const f = earlierTeam(t);
  assert.deepEqual(change(f, { [SINGLE]: 20000 }).changed, [SIZES]);
  assert.deepEqual(limitsNow(f), { ...DEFAULT_LIMITS, allowedCommands: limitsNow(f).allowedCommands, [SIZES]: all(20000) }); assert.equal(Object.hasOwn(limitsNow(f), SINGLE), false);
  change(f, { [SIZES]: { L: 135000 } }); assert.deepEqual(limitsNow(f)[SIZES], { S: 20000, M: 20000, L: 135000 });
  change(f, { [SIZES]: { M: 140000, L: 150000 } }); assert.deepEqual(limitsNow(f)[SIZES], { S: 20000, M: 140000, L: 150000 }, 'judged beside the sizes in force, not the kit\'s defaults');
});

test('a team file that holds only some sizes reads the same to the owner\'s commands and to before: a missing size is at its default', async t => {
  const f = partialTeam(t, { S: 15000 }), held = { S: 15000, M: 57000, L: 135000 };
  assert.match(await reasonOf(f, sizedTicket('T-1', 'M', 57000)), /allowance of 57000 for its size, M/);
  assert.deepEqual(proposeLimits({ ...f.common, limits: { attemptsPerTicket: 2 } }).from[SIZES], held);
  proposed(f, 'RUN-1', forSize('S', 20000)); proposed(f, 'RUN-1', forSize('M', 72000));
  const [small, medium] = items(f);
  assert.equal(medium.decisions[0].now, `${SIZES}.M 57000`);
  assert.deepEqual(reachesTheCode(small)[SIZES], { ...held, S: 20000 }, 'a size the owner did not name keeps its value');
  assert.deepEqual(change(f, { [SIZES]: { S: 20000 } }).changed, [SIZES]); assert.deepEqual(limitsNow(f)[SIZES], { ...held, S: 20000 });
});

test('the limits command refuses sizes out of order, unknown sizes, no whole number, both names at once, and L above the authorization', t => {
  const f = live(t), says = limits => { const refused = refusal(proposeLimits({ ...f.common, limits })); assert.equal(refused?.code, 'LIMITS_REFUSED', JSON.stringify(limits)); return refused.reason; };
  assert.match(says({ [SIZES]: { S: 60000 } }), /output allowance of size S \(60000\) cannot be above that of size M \(57000\)/);
  assert.match(says({ [SIZES]: { L: 30000 } }), /output allowance of size M \(57000\) cannot be above that of size L \(30000\)/);
  for (const sizes of [{ XL: 5 }, { S: 0 }, { S: 1.5 }, { S: '5' }, {}, null, [1], 5]) assert.match(says({ [SIZES]: sizes }), /outputAllowanceBySize must give one or more of the sizes "S", "M" and "L", each a whole number above 0/, JSON.stringify(sizes));
  assert.match(says({ [SINGLE]: 0 }), /whole number above 0/);
  says({ [SINGLE]: 20000, [SIZES]: { S: 20000 } });
  assert.match(says({ [SIZES]: { L: 200001 } }), /authorization per ticket cannot be lower than the output allowance of size L/);
});

test('a batch an earlier kit opened, with one allowance and no size, closes under the new one and proposes from it', async t => {
  const f = live(t), { result } = await engineRun(f, TWO, FILES);
  reseal(f, 'rw-batch.json', batch => ({ ...batch, limits: single(batch.limits, 15000), tickets: batch.tickets.map(({ size, ...rest }) => rest) }));
  const closed = afterBatch({ ...f.common, result: { ...result, budgetGateTripped: true, budgetStatus: { ...result.budgetStatus, loopSpent: 60000, tripped: true }, guardianTokens: 2000, results: result.results.map(entry => ({ ...entry, workerTokens: 20000, verifierTokens: 9000 })) } });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.limits[0], { limit: `${SIZES}.L`, observed: 29000, current: 15000, proposal: { [SIZES]: { L: 37000 } } });
});

// What `after` proposes for a batch whose gate tripped: [size, worker, verifier, earlier attempts, skipped] per ticket.
const reached = (rows, { guardian = 2000, limits = {}, spent } = {}) => {
  const tickets = rows.map(({ size }, i) => ({ id: `T-${i + 1}`, ...(size ? { size } : {}) }));
  const results = rows.map(({ worker, verifier, prior = [], skipped }, i) => ({ ticket: `T-${i + 1}`, workerStatus: skipped ? 'skipped' : 'succeeded', verificationStatus: 'passed', attempts: 1, workerTokens: worker, verifierTokens: verifier, priorAttempts: prior.map(([workerTokens, verifierTokens]) => ({ workerTokens, verifierTokens })) }));
  const loopSpent = spent ?? rows.reduce((sum, { worker = 0, verifier = 0, prior = [] }) => sum + worker + verifier + prior.flat().reduce((a, b) => a + b, 0), guardian ?? 0);
  return limitsReached({ limits: { ...DEFAULT_LIMITS, ...limits }, tickets, verificationCommands: [] }, { results, budgetGateTripped: true, budgetStatus: { loopSpent }, ...(guardian === null ? {} : { guardianTokens: guardian }) }, [], [])[0];
};
const larger = (size, allowance) => `a ticket this large can instead be given size ${size}, whose allowance is ${allowance}: that changes no limit`;

test('a batch that reached the ceiling proposes for the size used most against its allowance, by its largest ticket', () => {
  const mixed = [{ size: 'S', worker: 5000, verifier: 1000 }, { size: 'S', worker: 38000, verifier: 12000 }, { size: 'L', worker: 90000, verifier: 10000 }];
  assert.deepEqual(reached(mixed), { limit: `${SIZES}.S`, observed: 50000, current: 30000, proposal: { [SIZES]: { S: 63000, M: 63000 } }, note: larger('M', 57000) }, 'M is raised with S, L is above it already');
  assert.deepEqual(reached([{ size: 'S', worker: 8000, verifier: 2000 }, { size: 'L', worker: 120000, verifier: 25000 }]), { limit: `${SIZES}.L`, observed: 145000, current: 135000, proposal: { [SIZES]: { L: 182000 } } }, 'no larger size to name');
  assert.deepEqual(reached([{ size: 'M', worker: 10000, verifier: 5000, prior: [[30000, 13000]] }]).observed, 58000, 'the earlier attempts of a ticket count');
  assert.deepEqual(reached([{ size: 'L', worker: 180000, verifier: 20000 }]).proposal, { [SIZES]: { L: 251000 }, authorizationPerTicket: 251000 });
  assert.equal(reached([{ size: 'S', worker: 20000, verifier: 1000 }], { guardian: 12000 }).limit, 'guardianOutputShare');
  assert.equal(reached([{ size: 'S', worker: 30000, verifier: 1000 }], { limits: { [SIZES]: all(28000) } }).note, undefined, 'a larger size that allows no more is no remedy');
  assert.equal(reached([{ worker: 130000, verifier: 10000 }]).limit, `${SIZES}.L`, 'a ticket of an earlier kit has no size and reads as L');
});

test('with no figure per ticket the average is proposed for the largest size of the batch, and never a value below the limit', () => {
  const unsplit = 'The engine return does not give the Guardian\'s spend apart: the figure per ticket includes it';
  assert.deepEqual(reached([{ size: 'S', worker: 1, verifier: 1 }, { size: 'M', worker: 1, verifier: 1 }], { guardian: null, spent: 120000 }), { limit: `${SIZES}.M`, observed: 60000, current: 57000, proposal: { [SIZES]: { M: 76000 } }, note: `${unsplit}; ${larger('L', 135000)}` });
  const averaged = reached([{ size: 'M' }, { size: 'M' }], { spent: 122000 });
  assert.deepEqual([averaged.observed, averaged.proposal], [60000, { [SIZES]: { M: 76000 } }]); assert.match(averaged.note, /does not give the output of each ticket: the figure is the average of the batch/);
  const low = reached([{ size: 'S' }, { size: 'S' }, { size: 'L' }], { spent: 152000 });
  assert.deepEqual([low.limit, low.observed, low.proposal], [SIZES, 50000, null]); assert.match(low.note, /not above the limit in force, so nothing is proposed/);
});

test('a Guardian share the batch did not reach is not proposed; an average that shows no size reached names none', () => {
  const found = reached([{ size: 'S' }, { size: 'S' }, { size: 'S' }, { size: 'L' }], { guardian: 3300, spent: 185000 });
  assert.deepEqual([found.limit, found.observed, found.current, found.proposal], [SIZES, 45425, KIT, null]);
  assert.match(found.note, /the figure is the average of the batch; it does not show which size reached its allowance/);
});

test('the other remedy is the first larger size whose allowance is above the spend, or none', () => {
  const noteOf = (size, worker, limits) => reached([{ size, worker, verifier: 0 }], { limits }).note;
  assert.equal(noteOf('S', 56999), larger('M', 57000));
  assert.equal(noteOf('S', 57000), larger('L', 135000));
  assert.equal(noteOf('S', 60000), larger('L', 135000));
  assert.equal(noteOf('S', 135000), undefined);
  assert.equal(noteOf('S', 27000, { [SIZES]: all(28000) }), undefined, 'a larger size with the same allowance is no remedy, whatever the spend');
});

const items = f => json(f, 'owner-todo.json').items;
const proposed = (f, runId, ...limits) => ownerStepsOf({ stage: 'batch-closed', boundaryClosed: true, runId, limits }, f.root).ownerTodo?.join('\n');
const forSize = (size, value, proposal = { [size]: value }) => ({ limit: `${SIZES}.${size}`, observed: value - 1000, current: KIT[size], proposal: { [SIZES]: proposal } });
const reachesTheCode = todo => { const run = spawnSync('sh', ['-c', todo.steps.at(-1).command], { encoding: 'utf8', input: '' }); assert.equal(run.status, 2, run.stderr); return JSON.parse(run.stdout).to; };
// The to-do an earlier kit recorded for its one value; its command calls the kit without a size.
const earlierTodo = (f, value, now) => recordOwnerStep(() => ({ instance: f.root, kind: 'decision', title: `Decide the change of the limit ${SINGLE}`, why: 'Only the owner changes a limit.', blocks: [{ note: 'Nothing waits', waits: false }],
  decisions: [{ title: 'Change a limit of the team', now: `${SINGLE} ${now}`, change: `${SINGLE} ${value}`, recommend: 'yes', reason: 'Batch RUN-0 used it', ifRejected: 'The limit stays' }],
  steps: [{ text: 'If you accept, run this.', command: `cd '${f.root}' && (f=$(mktemp) && trap 'rm -f "$f"' EXIT INT && node -e 'import("./kit/src/router-worker/owner-step.mjs").then(kit => kit.printOutputAllowance(Number(process.argv[1])))' -- ${value} > "$f" && node kit/scripts/team-mode.mjs limits "$f" --instance .)` }],
  source: { kind: 'limits-proposed', id: digest({ [SINGLE]: value }) } }));

test('a size raised with the larger ones is one to-do, whose command raises what stands below it when the owner runs it', t => {
  const f = live(t); proposed(f, 'RUN-1', { ...forSize('S', 63000, { S: 63000, M: 63000 }), observed: 50000 });
  const [todo, ...others] = items(f); assert.deepEqual(others, []);
  assert.deepEqual([todo.decisions[0].now, todo.decisions[0].change], [`${SIZES}.S 30000`, `${SIZES}.S 63000`]); assert.match(todo.decisions[0].ifRejected, /can instead be given size M, whose allowance is 57000/);
  assert.deepEqual(reachesTheCode(todo)[SIZES], { S: 63000, M: 63000, L: 135000 });
  change(f, { [SIZES]: { M: 70000 } }); assert.deepEqual(reachesTheCode(todo)[SIZES], { S: 63000, M: 70000, L: 135000 });
});

test('a to-do names the first larger size above the spend of the batch', t => {
  const f = live(t), without = live(t);
  proposed(f, 'RUN-1', { ...forSize('S', 76000), observed: 60000 }); assert.match(items(f)[0].decisions[0].ifRejected, /can instead be given size L, whose allowance is 135000/);
  proposed(without, 'RUN-1', { ...forSize('S', 170000), observed: 135000 }); assert.doesNotMatch(items(without)[0].decisions[0].ifRejected, /can instead be given/);
});

test('a proposal of an earlier kit gives the owner the use that was observed, and the authorization it needs comes first', t => {
  const f = live(t), raise = { [SINGLE]: 251000, authorizationPerTicket: 251000 };
  proposed(f, 'RUN-1', { limit: SINGLE, observed: 50000, current: 15000, proposal: { [SINGLE]: 63000 } });
  assert.deepEqual([items(f)[0].decisions[0].change, items(f)[0].decisions[0].reason], [`${SIZES}.S 63000`, `Batch RUN-1 used 50000 of ${SINGLE}, one value for every size; the value proposed is computed from that use`]);
  const g = live(t); proposed(g, 'RUN-2', { limit: SINGLE, observed: 200000, current: 15000, proposal: raise });
  assert.deepEqual(items(g).map(todo => [todo.decisions[0].change, todo.decisions[0].reason]), [
    ['authorizationPerTicket 251000', `Batch RUN-2 also proposes ${SIZES}.S 251000, which cannot be above this limit`],
    [`${SIZES}.S 251000`, `Batch RUN-2 used 200000 of ${SINGLE}, one value for every size; the value proposed is computed from that use`]]);
});

test('the sizes a superseded to-do of an earlier kit still proposes keep its reason', t => {
  const f = earlierTeam(t); earlierTodo(f, 20000, 15000); proposed(f, 'RUN-1', forSize('M', 30000));
  assert.deepEqual(items(f).slice(1).map(todo => [todo.decisions[0].change, todo.decisions[0].reason]).filter(([change]) => !change.includes('.M ')), [
    [`${SIZES}.S 20000`, 'From to-do 1: Batch RUN-0 used it'], [`${SIZES}.L 20000`, 'From to-do 1: Batch RUN-0 used it']]);
});

test('a to-do and an answer of an earlier kit hold for each size', t => {
  const f = earlierTeam(t); earlierTodo(f, 20000, 15000);
  assert.deepEqual(reachesTheCode(items(f)[0])[SIZES], all(20000), 'its command still applies');
  assert.equal(proposed(f, 'RUN-1', forSize('M', 19000)), 'Owner to-do 1 already records this');
  answerPrompt(f.root, 'todo 1: 1=no');
  for (const size of ['S', 'M', 'L']) assert.match(proposed(f, 'RUN-2', forSize(size, 20000)), new RegExp(`No owner to-do was recorded for ${SIZES}\\.${size} 20000: the owner declined ${SIZES}\\.${size} 20000 in to-do 1`));
  assert.match(proposed(f, 'RUN-3', forSize('M', 30000)), /recorded this as owner to-do 2/);
});

test('one no to a size ends the stop of after, also when a larger size was raised with it, and for the record of an earlier kit', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES), entry = forSize('S', 63000, { S: 63000, M: 63000 });
  const why = limit => { reseal(f, 'rw-batch-after.json', () => ({ ...after, findings: [], setAside: [], limits: [limit] })); const s = chainState(f.root); return stepsOf(s).find(step => step.name === 'after').stop(s)?.why ?? null; };
  const earlier = { limit: SINGLE, observed: 50000, current: 15000, proposal: { [SINGLE]: 63000 } };
  assert.deepEqual([why(entry), why(earlier)], ['limit', 'limit']);
  proposed(f, 'RUN-1', entry); answerPrompt(f.root, 'todo 1: 1=no');
  assert.deepEqual([why(entry), why(earlier)], [null, null]);
});

test('the smoke batch is a small ticket, inside the allowance of a team an earlier kit left', t => {
  const f = earlierTeam(t); git(f.product, 'switch', '-q', '-c', 'chore/kit-smoke');
  const planned = planSmoke({ testOnlyPlatform: 'linux', instance: f.root, sensitive: ['src/auth/**'] }); assert.equal(planned.errors, undefined, JSON.stringify(planned.errors));
  const [only] = json(f, 'SMOKE-BATCH.json').tickets; assert.equal(only.size, 'S'); assert.ok(only.estimate.outputTokens < 15000);
});
