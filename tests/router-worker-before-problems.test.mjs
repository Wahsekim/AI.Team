// A batch draft that before refuses for what the PM wrote reports every such problem in one answer, each naming its
// ticket (batch-reference.md, "What before does, in order"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_FILE, LAUNCH_FILE } from '../src/router-worker/batch-files.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { readBoundary } from '../src/router-worker/write-boundary.mjs';
import { ticket, live, batchOf } from './fixtures/router-worker/review.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';

const reasons = result => (result.errors ?? []).map(error => error.reason);
const nothingStarted = f => {
  assert.equal(readLease({ productRoot: f.product }).status, 'free');
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  assert.equal(existsSync(join(f.root, LAUNCH_FILE)), false);
  assert.ok(Object.values(readBoundary(f.root).wrappers).every(entry => entry.writePaths.length === 0), 'the boundary is closed');
};

test('two tickets with a different form problem each are both reported, in ticket order', async t => {
  const f = live(t);
  const result = await f.before(batchOf(ticket('T-01', ['src/a.js'], { commitMessage: 'T-01: trailing ' }), ticket('T-02', ['src/b.js'], { riskFlags: ['auth', 'AUTH'] })));
  const said = reasons(result);
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: commitMessage must be one line/);
  assert.match(said[1], /^Ticket T-02: riskFlags must list/);
  assert.ok(result.errors.every(error => error.code === 'BATCH_REFUSED' && error.field === 'batch'));
  nothingStarted(f);
});

test('one ticket with two independent form problems reports both', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { title: ' Leading space', continues: 'T-01' }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: title must be one line/);
  assert.match(said[1], /^Ticket T-01: continues must name the id of the earlier ticket/);
});

test('a ticket that misses fields reports only that, with no follow-on problem of the same ticket', async t => {
  const f = live(t), incomplete = { id: 'T-02', title: ' bad ', riskFlags: ['a#b', 'a#b'], methods: {} };
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js']), incomplete)));
  assert.deepEqual(said, ['Ticket T-02 is incomplete: goal, acceptance, paths, estimate missing']);
});

test('a title over 120 characters and a goal over 4000 are refused by the form check, naming the ticket and the limit', async t => {
  const f = live(t);
  const result = await f.before(batchOf(ticket('T-01', ['src/a.js'], { title: 'x'.repeat(121) }), ticket('T-02', ['src/b.js'], { goal: 'y'.repeat(4001) })));
  const said = reasons(result);
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: title .*120 characters/);
  assert.match(said[1], /^Ticket T-02: goal .*4000 characters/);
  assert.ok(said.every(reason => !reason.includes('cannot be frozen')), JSON.stringify(said));
  nothingStarted(f);
});

test('an acceptance item over 4000 characters or with a line break is refused by the form check, naming the ticket', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { acceptance: ['fine', 'z'.repeat(4001)] }), ticket('T-02', ['src/b.js'], { acceptance: ['one\ntwo'] }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: acceptance .*4000 characters/);
  assert.match(said[1], /^Ticket T-02: acceptance /);
});

test('a form-clean draft with product problems on two tickets reports both, and nothing is started', async t => {
  const f = live(t);
  const result = await f.before(batchOf(ticket('T-01', ['src/gone-a.js'], { deletes: ['src/gone-a.js'] }), ticket('T-02', ['src/gone-b.js'], { deletes: ['src/gone-b.js'] })));
  const said = reasons(result);
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01 moves or deletes src\/gone-a\.js, which is not a file tracked at the product's HEAD/);
  assert.match(said[1], /^Ticket T-02 moves or deletes src\/gone-b\.js, which is not a file tracked at the product's HEAD/);
  nothingStarted(f);
});

test('the package scope of two tickets and the plan checks\' refusal come in one answer', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'profiles/plan-checks.json'), JSON.stringify({ schemaVersion: 1, suiteWide: { paths: ['tests/setup.js'], words: ['autoload'] }, rules: { 'suite-order': 'refuse' } }));
  const result = await f.before(batchOf(ticket('T-01', ['tests/setup.js'], { package: 'web' }), ticket('T-02', ['src/b.js'], { package: 'api' })));
  const said = reasons(result);
  assert.equal(said.length, 3, JSON.stringify(said));
  assert.equal(result.errors[0].code, 'PLAN_CHECK_REFUSED');
  assert.match(said[0], /suite-order T-01/);
  assert.match(said[1], /^Ticket T-01 names package web, but the team has no packages file/);
  assert.match(said[2], /^Ticket T-02 names package api, but the team has no packages file/);
  nothingStarted(f);
});

test('a draft with one problem gets the answer it got before', async t => {
  const f = live(t);
  assert.deepEqual(await f.before(batchOf(ticket('T-01', ['src/a.js'], { commitMessage: 'T-01: trailing ' }))),
    { errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: 'Ticket T-01: commitMessage must be one line of at most 200 characters, with no space at either end' }] });
  assert.deepEqual(await f.before(batchOf(ticket('T-01', ['src/gone-a.js'], { deletes: ['src/gone-a.js'] }))),
    { errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: 'Ticket T-01 moves or deletes src/gone-a.js, which is not a file tracked at the product\'s HEAD' }] });
  nothingStarted(f);
});

test('a ticket that depends on an incomplete ticket of the draft gets only the incomplete-ticket refusal', async t => {
  const f = live(t), incomplete = { id: 'T-01', title: 'Ticket T-01', methods: { check: 'none' } };
  const said = reasons(await f.before(batchOf(incomplete, ticket('T-02', ['src/b.js'], { dependsOn: ['T-01'] }))));
  assert.deepEqual(said, ['Ticket T-01 is incomplete: goal, acceptance, paths, estimate missing']);
  nothingStarted(f);
});

test('a forward dependency is reported beside an unrelated form problem of another ticket', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { commitMessage: 'T-01: trailing ' }), ticket('T-02', ['src/b.js'], { dependsOn: ['T-03'] }), ticket('T-03', ['src/c.js']))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: commitMessage must be one line/);
  assert.equal(said[1], 'Ticket T-02 depends on T-03, which does not run before it in this batch');
});

test('a malformed folder grant gives one refusal, not a second one for the expected path it holds; another ticket\'s problem stays visible', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/./**'], { expectedPaths: ['src/app.js'] }), ticket('T-02', ['src/b.js'], { riskFlags: ['auth', 'AUTH'] }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-02: riskFlags must list/);
  assert.match(said[1], /^Ticket T-01: paths must name each file or folder grant once/);
  nothingStarted(f);
});

test('malformed moves on a check-only ticket give the moves refusal alone', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { moves: [{ from: 'src/a.js' }], resume: 'handoff/T-01/left.patch', checkOnly: true }))));
  assert.deepEqual(said, ['Ticket T-01: moves must list at most 100 moves, each { "from": "<file>", "to": "<file>" }']);
});

test('a move source in another case gives one refusal under the lock, not a second one from the files of the product', async t => {
  const f = live(t), foldsCase = existsSync(join(f.product, '.GIT'));
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/**'], { expectedPaths: ['src/new.js'], moves: [{ from: 'src/APP.js', to: 'src/new.js' }] }))));
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.match(said[0], foldsCase ? /^Ticket T-01 names src\/APP\.js, which the product spells src\/app\.js/ : /^Ticket T-01 moves or deletes src\/APP\.js, which is not a file tracked at the product's HEAD/);
  nothingStarted(f);
});

test('a refusal the form check gave before comes ahead of a limit the compiler used to refuse, on one ticket', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { title: 'x'.repeat(121), commitMessage: 'T-01: trailing ' }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: commitMessage must be one line/);
  assert.equal(said[1], 'Ticket T-01: title must be at most 120 characters (121 given)');
});

test('a refusal the form check gave before comes ahead of a limit the compiler used to refuse, across tickets', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { goal: 'one\ntwo' }), ticket('T-02', ['src/b.js'], { riskFlags: ['auth', 'AUTH'] }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-02: riskFlags must list/);
  assert.match(said[1], /^Ticket T-01: goal must be text on one line/);
});

test('an invalid resume and an invalid readFirst on one ticket are both reported', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { resume: '/abs/left.patch', readFirst: ['src/*'] }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01: resume must name a patch file/);
  assert.match(said[1], /^Ticket T-01: readFirst must list/);
});

test('an unconfirmed verification command does not stop the package scope check', async t => {
  const f = live(t, { commands: ['echo verified-by-kit'] });
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { package: 'web' }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^These verification commands are not among the commands the owner confirmed for this team \(pwd\)/);
  assert.match(said[1], /^Ticket T-01 names package web, but the team has no packages file/);
  nothingStarted(f);
});

test('a ticket of a package that writes and reads first outside its folder gets both refusals', async t => {
  const f = live(t);
  mkdirSync(join(f.product, 'quarry')); writeFileSync(join(f.product, 'quarry/README.md'), '# quarry\n');
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-qm', 'quarry');
  writeFileSync(join(f.root, 'profiles/packages.json'), JSON.stringify({ schemaVersion: 1, packages: [{ name: 'quarry', dir: 'quarry' }] }));
  const said = reasons(await f.before(batchOf(ticket('T-01', ['quarry/a.js', 'src/b.js'], { package: 'quarry', readFirst: ['src/c.js'] }))));
  assert.equal(said.length, 2, JSON.stringify(said));
  assert.match(said[0], /^Ticket T-01 writes src\/b\.js, outside the folder of its package quarry/);
  assert.match(said[1], /^Ticket T-01 reads first src\/c\.js, outside the folder of its package quarry/);
  nothingStarted(f);
});

test('every ticket over its output allowance is reported', async t => {
  const f = live(t), over = (id, path) => ticket(id, [path], { estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 20000 } });
  const result = await f.before(batchOf(over('T-01', 'src/a.js'), over('T-02', 'src/b.js')));
  assert.deepEqual(result.errors.map(error => error.code), ['TICKET_OUTPUT_OVER_ALLOWANCE', 'TICKET_OUTPUT_OVER_ALLOWANCE']);
  assert.match(result.errors[0].reason, /^Ticket T-01 is estimated at 20000 output tokens/);
  assert.match(result.errors[1].reason, /^Ticket T-02 is estimated at 20000 output tokens/);
  nothingStarted(f);
});

test('a ticket whose id is no identifier is named by its position, whatever the id holds', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js']), { id: { toString: 0 }, title: 'Ticket two' })));
  assert.deepEqual(said, ['Ticket 2 is incomplete: goal, acceptance, paths, estimate missing']);
});

test('a title over 200 characters is told the limit that applies, 120', async t => {
  const f = live(t);
  const said = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { title: 'x'.repeat(201) }))));
  assert.deepEqual(said, ['Ticket T-01: title must be one line of at most 120 characters, with no space at either end (201 given)']);
});
