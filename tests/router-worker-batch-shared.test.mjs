// A ticket may edit a file an earlier ticket of the batch claims, the one it depends on, through an ordered shared claim
// (sharedPaths): the file goes into the follower's commit, and the owner is never committed without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, reportOf, failing, transcriptOf, checker, changed } from './fixtures/router-worker/review.mjs';

// US-01 writes the seeder and owns db/seed.sql; US-02 removes a column and fixes the seeder that used it; US-03 is unrelated.
const seeder = () => ticket('US-01', ['src/seed.js', 'db/seed.sql']);
const removal = (extra = {}) => ticket('US-02', ['db/schema.sql', 'db/seed.sql'], { sharedPaths: ['db/seed.sql'], dependsOn: ['US-01'], ...extra });
const work = { 'src/seed.js': '// seeds\n', 'db/seed.sql': 'INSERT INTO items (name) VALUES (\'a\');\n', 'db/schema.sql': 'CREATE TABLE items (name TEXT);\n', 'src/other.js': '// other\n' };
const log = (f, open) => git(f.product, 'log', '--format=%s', `${open.productHead}..HEAD`).trim().split('\n').filter(Boolean).reverse();
const filesOf = (f, subject) => git(f.product, 'log', '--format=', '--name-only', '--grep', `^${subject}:`).trim().split('\n').filter(Boolean).sort();

test('before refuses a shared claim that is not one exact file of an earlier ticket this one depends on', async t => {
  const f = live(t), refused = async (tickets, pattern) => assert.match(refusal(await f.before(batchOf(...tickets)))?.reason ?? 'opened', pattern);
  await refused([ticket('US-01', ['db/**'], { expectedPaths: ['db/seed.sql'] }), ticket('US-02', ['db/**'], { expectedPaths: ['db/schema.sql'], sharedPaths: ['db/**'], dependsOn: ['US-01'] })], /sharedPaths must list exact files of its own paths/);
  await refused([seeder(), ticket('US-02', ['db/schema.sql'], { sharedPaths: ['db/seed.sql'], dependsOn: ['US-01'] })], /sharedPaths must list exact files of its own paths/);
  await refused([seeder(), removal({ dependsOn: undefined })], /US-02 shares db\/seed\.sql with US-01, but does not list US-01 in dependsOn/);
  await refused([ticket('US-01', ['src/seed.js', 'db/seed.sql'], { sharedPaths: ['db/seed.sql'] }), ticket('US-02', ['db/schema.sql', 'db/seed.sql'])], /US-01 shares db\/seed\.sql, which US-02 claims, but US-02 runs after it/);
  await refused([seeder(), removal(), ticket('US-03', ['db/seed.sql'], { sharedPaths: ['db/seed.sql'], dependsOn: ['US-01'] })], /db\/seed\.sql is claimed by US-02, US-01, US-03: a file is shared by two tickets at most.*split the batch/);
  await refused([ticket('US-01', ['src/seed.js']), removal()], /US-02 shares db\/seed\.sql, which no other ticket of the batch claims/);
  await refused([ticket('US-01', ['src/seed.js', 'db/Seed.sql']), removal()], /US-01 claims db\/seed\.sql only in another case/);
  // A shared claim opens that one file and no other.
  await refused([seeder(), removal({ paths: ['db/schema.sql', 'db/seed.sql', 'src/seed.js'] })], /US-01 and US-02 claim the same file \(src\/seed\.js\)/);
});

test('the follower commits the shared file, after the owner\'s commit; the file counts for both tickets\' review triggers', async t => {
  const f = live(t), { open, after } = await runBatch(f, [seeder(), removal(), ticket('US-03', ['src/other.js'])], work);
  assert.deepEqual(open.tickets[1].sharedPaths, ['db/seed.sql']);
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.changedPaths]), [['US-01', 'passed', ['src/seed.js']], ['US-02', 'passed', ['db/schema.sql', 'db/seed.sql']], ['US-03', 'passed', ['src/other.js']]]);
  assert.deepEqual(after.commits.map(commit => [commit.ticket, commit.paths]), [['US-01', ['src/seed.js']], ['US-02', ['db/schema.sql', 'db/seed.sql']], ['US-03', ['src/other.js']]]);
  assert.deepEqual(after.shared, [{ path: 'db/seed.sql', owner: 'US-01', follower: 'US-02' }]);
  const owner = after.tickets[0];
  assert.deepEqual(owner.review.flaggedFiles, ['db/seed.sql']); assert.deepEqual(owner.review.required, ['security', 'architect']);
  assert.ok(Object.hasOwn(owner.content, 'db/seed.sql'), 'the owner\'s review reads the shared file as after saw it');
  for (const reviewer of ['security', 'architect']) {
    const made = f.brief(reviewer);
    assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    assert.equal(f.judge(reviewer, transcriptOf(f, made)).outcome, 'accepted');
  }
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-01: Ticket US-01', 'US-02: Ticket US-02', 'US-03: Ticket US-03']);
  assert.deepEqual(filesOf(f, 'US-01'), ['src/seed.js']); assert.deepEqual(filesOf(f, 'US-02'), ['db/schema.sql', 'db/seed.sql']);
});

test('a follower whose check failed takes its owner out with it: both are set aside, the shared file with the follower, and neither is committed', async t => {
  const f = live(t), { open, after } = await runBatch(f, [ticket('US-03', ['src/other.js']), seeder(), removal()], work, {}, checker(3));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.waitsOn]), [['US-03', 'passed', undefined], ['US-01', 'not-passed', ['US-02']], ['US-02', 'not-passed', undefined]]);
  assert.deepEqual(after.setAside.map(entry => [entry.ticket, entry.state, entry.paths]), [['US-01', 'patch', ['src/seed.js']], ['US-02', 'patch', ['db/schema.sql', 'db/seed.sql']]]);
  assert.deepEqual(changed(f), ['src/other.js'], 'the shared file went back to the batch\'s start with the follower\'s work');
  assert.match(readFileSync(join(f.root, `left/${open.runId}/US-02.patch`), 'utf8'), /db\/seed\.sql/);
  assert.doesNotMatch(readFileSync(join(f.root, `left/${open.runId}/US-01.patch`), 'utf8'), /db\/seed\.sql/);
  assert.equal(after.verification.ran, true); assert.equal(after.holdAll, false);
  assert.deepEqual(after.commits.map(commit => commit.ticket), ['US-03']);
  assert.ok(after.next.some(line => line.includes('US-01 is not committed: its shared file db/seed.sql went with US-02')), after.next.join('\n'));
});

test('resolve holds the owner with a follower a review rejected, since the shared file goes with the follower', async t => {
  const f = live(t), { open } = await runBatch(f, [seeder(), removal(), ticket('US-03', ['src/other.js'])], work);
  const security = f.brief('security'), architect = f.brief('architect');
  assert.equal(f.judge('security', transcriptOf(f, security, { report: failing(reportOf(security), 'US-02', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  assert.equal(f.judge('architect', transcriptOf(f, architect)).outcome, 'accepted');
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason, entry.waitsOn]), [['US-02', 'rejected', undefined], ['US-01', 'dependency-held', ['US-02']]]);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-03: Ticket US-03']);
});
