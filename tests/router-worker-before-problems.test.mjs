// A batch draft that before refuses for what the PM wrote reports every such problem in one answer, each naming its
// ticket (batch-reference.md, "What before does, in order"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_FILE, LAUNCH_FILE } from '../src/router-worker/batch.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { readBoundary } from '../src/router-worker/write-boundary.mjs';
import { ticket, live, batchOf } from './fixtures/router-worker/review.mjs';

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
