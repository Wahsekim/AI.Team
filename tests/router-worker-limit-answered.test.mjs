// A limit proposal the owner declined stops neither `close` nor `finish` again, and the step says whose answer it went on with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerPrompt } from '../src/dashboard/todo-answer.mjs';
import { chainState } from '../src/router-worker/chain-state.mjs';
import { stepsOf } from '../src/router-worker/chain-steps.mjs';
import { ownerStepsOf } from '../src/router-worker/owner-step.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, runBatch } from './fixtures/router-worker/review.mjs';
import { TWO, FILES, json, reseal, close, finish, returned, engineMetered, answered, pastIn, pastsIn, said } from './fixtures/router-worker/chain.mjs';

// A limit by its name in a to-do ("outputAllowanceBySize.S"), read from the limits and written as a proposal holds it.
const at = (limits, name) => name.split('.').reduce((value, key) => value?.[key], limits), valued = (name, value) => name.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
const TICKET = 'authorizationPerTicket', OUTPUT = 'outputAllowanceBySize.S', TODO = 'owner-todo.json', PROFILE = 'profiles/team-mode.json';
const propose = (f, limit, observed, value, current) => ownerStepsOf({ stage: 'batch-settled', runId: 'RUN-EARLIER', limits: [{ limit, observed, current, proposal: valued(limit, value) }] }, f.root);
const items = f => json(f, TODO).items;
const decline = f => { const { id } = items(f).at(-1); assert.match(answerPrompt(f.root, `todo ${id}: 1=no`), new RegExp(`to-do ${id} closed: 1=no`)); return id; };
const declined = (f, limit, value) => { propose(f, limit, value - 1000, value); return decline(f); };
const setLimit = (f, limit, value) => { const profile = json(f, PROFILE); writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits: limit === OUTPUT ? { ...profile.limits, outputAllowanceBySize: { ...profile.limits.outputAllowanceBySize, S: value } } : { ...profile.limits, [limit]: value } })); };
const entry = (limit, value) => ({ limit, observed: 1, current: 1, proposal: valued(limit, value) });
const stopAt = (f, name) => { const s = chainState(f.root); return stepsOf(s).find(step => step.name === name).stop(s); };

test('after stops on a proposal until the owner declined it, and again on a higher value, a changed limit or an unreadable to-do list', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES), bare = { ...after, findings: [], setAside: [] };
  const why = (...limits) => { reseal(f, 'rw-batch-after.json', () => ({ ...bare, limits })); return stopAt(f, 'after')?.why ?? null; };
  assert.equal(why(entry(TICKET, 250000)), 'limit');
  propose(f, TICKET, 190000, 250000); assert.equal(why(entry(TICKET, 250000)), 'limit', 'an open to-do is no answer');
  decline(f);
  assert.deepEqual([why(entry(TICKET, 250000)), why(entry(TICKET, 240000)), why(entry(TICKET, 251000))], [null, null, 'limit']);
  assert.equal(why(entry(TICKET, 250000), entry(OUTPUT, 90000)), 'limit', 'one proposal of two has no answer');
  assert.equal(why({ ...entry(OUTPUT, 240000), proposal: { ...valued(OUTPUT, 240000), [TICKET]: 240000 } }), 'limit', 'nor has one value of two');
  const before = json(f, PROFILE).limits[TICKET];
  setLimit(f, TICKET, before - 1000); assert.equal(why(entry(TICKET, 250000)), 'limit');
  setLimit(f, TICKET, 260000); assert.equal(why(entry(TICKET, 250000)), null, 'the limit in force reaches the value');
  setLimit(f, TICKET, before); assert.equal(why(entry(TICKET, 250000)), null);
  writeFileSync(join(f.root, TODO), 'not JSON'); assert.equal(why(entry(TICKET, 250000)), 'limit');
});

test('a declined proposal takes no other stop away from after or settle', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES), limits = [entry(TICKET, 250000)]; declined(f, TICKET, 250000);
  const why = change => { reseal(f, 'rw-batch-after.json', () => ({ ...after, findings: [], setAside: [], limits, ...change })); return stopAt(f, 'after')?.why ?? null; };
  assert.deepEqual([why({}), why({ findings: [{ code: 'WRITE_OUTSIDE_PATHS' }] }), why({ setAside: [{ ticket: 'T-2', state: 'in-tree', paths: ['src/list/b.js'] }] }), why({ holdAll: true })], [null, 'finding', 'stuck', 'all-held']);
});

// The engine's return as one whose budget gate tripped: `after` then proposes a higher output allowance.
const tripped = async (t, answer = () => {}) => {
  const made = await returned(t), { f, result } = made; answer(f);
  writeFileSync(join(f.base, 'RESULT.json'), JSON.stringify({ ...result, budgetGateTripped: true, budgetStatus: { ...result.budgetStatus, loopSpent: 60000, tripped: true }, guardianTokens: 2000, results: result.results.map(entry => ({ ...entry, workerTokens: 20000, verifierTokens: 9000 })) }));
  return made;
};

test('close stops once for a proposed limit; after the owner\'s no both the line it printed and the plain one go on, and name the answer', async t => {
  const { f } = await tripped(t), first = close(f);
  assert.equal(first.status, 2, said(first)); assert.match(first.stdout, /STOPPED at after \(limit\)/);
  const id = decline(f), sealed = f.read('rw-batch-after.json'), { limits: [{ limit, proposal }] } = JSON.parse(sealed), names = new RegExp(`no stop for ${limit} ${at(proposal, limit)}: the owner declined ${limit} ${at(proposal, limit)} in to-do ${id}`);
  const printed = close(f, '--past', pastIn(first)); assert.equal(printed.status, 0, said(printed)); assert.match(printed.stdout, names); assert.doesNotMatch(printed.stdout, /its stop \(limit\)/);
  const plain = close(f); assert.equal(plain.status, 0, said(plain)); assert.match(plain.stdout, names);
  assert.equal(f.read('rw-batch-after.json'), sealed);
});

test('a line printed for limit does not pass a stuck ticket of the same record once the owner declined, and the line for stuck does not pass limit', async t => {
  const { f } = await tripped(t); close(f);
  const bare = reseal(f, 'rw-batch-after.json', record => ({ ...record, limits: [], setAside: [{ ticket: 'T-2', state: 'in-tree', paths: ['src/list/b.js'] }] })), alone = pastIn(close(f));
  assert.equal(alone, `after:${bare.digest.slice(7, 15)}`, 'the line of an earlier kit for a record that only holds stuck work');
  const [proposed] = items(f)[0].decisions, [limit, value] = proposed.change.split(' '); reseal(f, 'rw-batch-after.json', record => ({ ...record, limits: [entry(limit, Number(value))] }));
  const first = close(f), forLimit = pastIn(first); assert.match(first.stdout, /STOPPED at after \(limit\)/, said(first)); decline(f);
  const stuck = close(f, '--past', forLimit), forStuck = pastIn(stuck); assert.equal(stuck.status, 2, said(stuck));
  assert.match(stuck.stdout, /STOPPED at after \(stuck\)/); assert.match(stuck.stdout, new RegExp(`${forLimit}, given to --past, .*passed nothing`));
  assert.deepEqual(pastsIn(stuck), ['--past', forStuck]); assert.notEqual(forStuck, forLimit); assert.equal(pastIn(close(f)), forStuck);
  const force = at(json(f, PROFILE).limits, limit); setLimit(f, limit, force - 1000);
  const other = close(f, '--past', forStuck); assert.equal(other.status, 2); assert.match(said(other), /names no stop/); assert.match(close(f).stdout, /STOPPED at after \(limit\)/);
  setLimit(f, limit, force); const passed = close(f, '--past', forStuck); assert.equal(passed.status, 0, said(passed));
});

test('a decline given while the limit was not set does not hold once a limit is set', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES), profile = json(f, PROFILE), { [TICKET]: _gone, ...rest } = profile.limits;
  const stop = () => { reseal(f, 'rw-batch-after.json', () => ({ ...after, findings: [], setAside: [], limits: [entry(TICKET, 250000)] })); return stopAt(f, 'after')?.why ?? null; };
  writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits: rest })); propose(f, TICKET, 190000, 250000); decline(f);
  for (const shown of ['not set', 'undefined']) {
    const list = json(f, TODO); assert.equal(list.items.length, 1); Object.assign(list.items[0].decisions[0], { now: `${TICKET} ${shown}` }); writeFileSync(join(f.root, TODO), JSON.stringify(list));
    setLimit(f, TICKET, 200000); assert.equal(stop(), 'limit', `declined on "${shown}", the owner is asked again under a limit that is set`);
  }
  assert.match(propose(f, TICKET, 190000, 250000).ownerTodo.join(), /recorded this as owner to-do 2/);
  setLimit(f, TICKET, 1.5); propose(f, TICKET, 190000, 260000); assert.equal(items(f).at(-1).decisions[0].now, `${TICKET} not set`, 'a value that is no whole number is not shown as a limit');
});

test('limits that are missing, null, empty or without the proposed one leave no answer, and the stop fires', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES), kept = f.read(PROFILE); declined(f, OUTPUT, 240000); declined(f, TICKET, 250000);
  const list = json(f, TODO), [bundle] = list.items, why = (...limits) => { reseal(f, 'rw-batch-after.json', () => ({ ...after, findings: [], setAside: [], limits })); return stopAt(f, 'after')?.why ?? null; };
  // An earlier kit put several limits in one to-do and showed no value in force.
  Object.assign(bundle.decisions[0], { now: 'the limits as they are', change: `outputAllowancePerTicket 240000, ${TICKET} 250000` }); writeFileSync(join(f.root, TODO), JSON.stringify({ ...list, items: [bundle] }));
  const both = [entry(OUTPUT, 240000), entry(TICKET, 250000)]; assert.equal(why(...both), null);
  const withLimits = change => { const profile = JSON.parse(kept); writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits: change(profile.limits) })); };
  for (const [name, change] of [['missing', () => undefined], ['null', () => null], ['empty', () => ({})], ['no object', () => 'none'], ['no number', limits => ({ ...limits, [TICKET]: null })]]) { withLimits(change); assert.equal(why(...both), 'limit', name); }
  withLimits(({ [TICKET]: _gone, ...rest }) => rest);
  assert.deepEqual([why(...both), why(entry(TICKET, 250000)), why(entry(OUTPUT, 240000))], ['limit', 'limit', null], 'one limit missing');
});

test('with the limit in force missing, a value declined under an earlier kit is proposed again in a to-do of its own, and the chain stops', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, FILES); declined(f, TICKET, 250000);
  const list = json(f, TODO), profile = json(f, PROFILE), { [TICKET]: _gone, ...rest } = profile.limits, stop = () => { reseal(f, 'rw-batch-after.json', () => ({ ...after, findings: [], setAside: [], limits: [entry(TICKET, 250000)] })); return stopAt(f, 'after')?.why ?? null; };
  Object.assign(list.items[0].decisions[0], { now: 'the limits as they are' }); writeFileSync(join(f.root, TODO), JSON.stringify(list));
  assert.match(propose(f, TICKET, 190000, 250000).ownerTodo.join(), /^No owner to-do was recorded/); assert.deepEqual([items(f).length, stop()], [1, null]);
  writeFileSync(join(f.root, PROFILE), JSON.stringify({ ...profile, limits: rest }));
  assert.match(propose(f, TICKET, 190000, 250000).ownerTodo.join(), /recorded this as owner to-do 2/);
  assert.deepEqual([items(f).length, items(f)[1].doneAt, stop()], [2, null, 'limit']);
  assert.equal(items(f)[1].decisions[0].now, `${TICKET} not set`, 'the to-do says that no value is in force');
  const { limits: _all, ...bare } = profile; writeFileSync(join(f.root, PROFILE), JSON.stringify(bare));
  assert.match(propose(f, TICKET, 190000, 260000).ownerTodo.join(), /recorded this as owner to-do 3/, 'a profile without limits still gets its to-do');
  assert.equal(items(f)[2].decisions[0].now, `${TICKET} not set`);
});

test('a later batch that proposes a value declined before runs through close and finish, and both name the answer', async t => {
  const { f, runId, engine } = await tripped(t, team => { declined(team, OUTPUT, 900000); declined(team, TICKET, 900000); }); engineMetered(engine, { first: 160000 });
  const closed = close(f); assert.equal(closed.status, 0, said(closed)); assert.match(closed.stdout, /no stop for outputAllowanceBySize\.S \d+: the owner declined outputAllowanceBySize\.S 900000 in to-do 1/);
  assert.notDeepEqual(json(f, 'rw-batch-after.json').limits, [], 'the sealed record keeps the proposal');
  const done = finish(f, runId, '--review', `code=${answered(f)}`); assert.equal(done.status, 0, said(done));
  const names = /no stop for authorizationPerTicket \d+: the owner declined authorizationPerTicket 900000 in to-do 2/; assert.match(done.stdout, names);
  assert.ok(json(f, `batches/${runId}/settlement.json`).limits[0].proposal[TICKET] > 0); assert.equal(items(f).length, 2);
  setLimit(f, TICKET, json(f, PROFILE).limits[TICKET] - 1000); const again = finish(f, runId); assert.equal(again.status, 2, said(again)); assert.match(again.stdout, /STOPPED at settle \(limit\)/); assert.doesNotMatch(again.stdout, names);
});

test('finish goes on with the line it printed once the owner declined, and still stops on a settlement in review', async t => {
  for (const [why, first, status] of [['limit', 160000, 0], ['review', 210000, 2]]) {
    const { f, runId, engine } = await returned(t); git(f.product, 'remote', 'add', 'origin', join(f.base, 'forge.git')); engineMetered(engine, { first }); assert.equal(close(f).status, 0);
    const run = finish(f, runId, '--review', `code=${answered(f)}`); assert.match(run.stdout, new RegExp(`STOPPED at settle \\(${why}\\)`), said(run)); decline(f);
    const plain = finish(f, runId); assert.equal(plain.status, status, said(plain));
    const printed = finish(f, runId, ...pastsIn(run)); assert.equal(printed.status, 0, said(printed));
    assert.match(printed.stdout, /finish .*--pushed/);
    assert.equal(pastsIn(printed).includes('--past'), why === 'review', 'the lines to run next pass only a stop that stands');
  }
});

test('the to-do of a use inside the authorization gives the figures and says no limit was reached; one of a use past it does not change', t => {
  const f = live(t); propose(f, TICKET, 311418, 390000, 361000); propose(f, TICKET, 400000, 501000, 361000); propose(f, OUTPUT, 40000, 51000, 45000); propose(f, TICKET, 809000, 1100000, 1000000); propose(f, TICKET, 1600001, 2200000, 2000000);
  const [near, past, output, ...justAbove] = items(f).map(todo => todo.decisions[0]);
  assert.match(near.reason, /RUN-EARLIER used 311418 of the 361000 authorized for a ticket \(86\.3%\).*inside the limit.*above 80%/);
  assert.deepEqual(justAbove.map(({ reason }) => /\((.*?)%\)/.exec(reason)[1]), ['80.9', '80.1'], 'a share above 80% never reads as 80%');
  assert.equal(near.ifRejected, 'The limit stays as it is, and a batch like this one may come near it again');
  const larger = '. A ticket this large can instead be given size M, whose allowance is 55000: that changes no limit';
  for (const [decision, use, remedy] of [[past, `400000 of ${TICKET}`, ''], [output, `40000 of ${OUTPUT}`, larger]]) {
    assert.ok(decision.reason.startsWith(`Batch RUN-EARLIER used ${use}; the value proposed is computed from that use`), decision.reason);
    assert.equal(decision.ifRejected, `The limit stays as it is, and a batch like this one may reach it again${remedy}`);
  }
});
