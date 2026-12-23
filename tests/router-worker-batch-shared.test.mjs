// A ticket may edit a file an earlier ticket of the batch claims, the one it depends on, through an ordered shared claim
// (sharedPaths): the file goes into the follower's commit, and the owner is never committed without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { verdictsOf } from '../src/router-worker/review-judge.mjs';
import { RESOLUTION_FILE } from '../src/router-worker/review-resolve.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, reportOf, failing, transcriptOf, checker, changed, codePassed } from './fixtures/router-worker/review.mjs';

// US-01 writes the seeder and owns db/seed.sql; US-02 removes a column and fixes the seeder that used it; US-03 is unrelated.
const seeder = () => ticket('US-01', ['src/seed.js', 'db/seed.sql']);
const removal = (extra = {}) => ticket('US-02', ['db/schema.sql', 'db/seed.sql'], { sharedPaths: ['db/seed.sql'], dependsOn: ['US-01'], ...extra });
const work = { 'src/seed.js': '// seeds\n', 'db/seed.sql': 'INSERT INTO items (name) VALUES (\'a\');\n', 'db/schema.sql': 'CREATE TABLE items (name TEXT);\n', 'src/other.js': '// other\n' };
const log = (f, open) => git(f.product, 'log', '--format=%s', `${open.productHead}..HEAD`).trim().split('\n').filter(Boolean).reverse();
const filesOf = (f, subject) => git(f.product, 'log', '--format=', '--name-only', '--grep', `^${subject}:`).trim().split('\n').filter(Boolean).sort();
// US-01's only change is src/shared.js, which US-02 commits; Security reviews both for US-01's declared flag. US-03 is unrelated.
const sharedOnly = () => [ticket('US-01', ['src/shared.js'], { riskFlags: ['auth'] }), ticket('US-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['US-01'] }), ticket('US-03', ['src/other.js'])];
const sharedWork = { 'src/shared.js': '// shared\n', 'src/b.js': '// b\n', 'src/other.js': '// other\n' };
const rejectedBy = (f, made, id) => assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), id, 'kit.sec.secret-in-code') })).outcome, 'accepted');
const committedFiles = (f, open) => git(f.product, 'log', '--format=', '--name-only', `${open.productHead}..HEAD`).trim().split('\n').filter(Boolean).sort();
const holdsShared = (f, patch) => assert.match(readFileSync(join(f.root, patch), 'utf8'), /^diff --git a\/src\/shared\.js /m);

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
  assert.deepEqual([...new Set(owner.review.because.filter(entry => entry.reviewer !== 'code').map(entry => entry.path))], ['db/seed.sql']); assert.deepEqual(owner.review.required, ['security', 'architect', 'code']);
  assert.deepEqual([...owner.review.flaggedFiles].sort(), ['db/seed.sql', 'src/seed.js'], 'the code reviewer reads the shared file for the owner too');
  assert.ok(Object.hasOwn(owner.content, 'db/seed.sql'), 'the owner\'s review reads the shared file as after saw it');
  for (const reviewer of ['security', 'architect', 'code']) {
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
  codePassed(f);
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason, entry.waitsOn]), [['US-02', 'rejected', undefined], ['US-01', 'dependency-held', ['US-02']]]);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-03: Ticket US-03']);
});

test('an owner whose only change is the shared file is still reviewed, and the follower that commits it carries the owner\'s declared reasons', async t => {
  const f = live(t), owner = ticket('US-01', ['src/shared.js'], { riskFlags: ['auth'] });
  const follower = ticket('US-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['US-01'] });
  const { open, after } = await runBatch(f, [owner, follower], { 'src/shared.js': '// shared\n', 'src/b.js': '// b\n' });
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.changedPaths]), [['US-01', 'passed', []], ['US-02', 'passed', ['src/b.js', 'src/shared.js']]]);
  assert.deepEqual(after.reviews.security.tickets, ['US-01', 'US-02']);
  assert.deepEqual(after.tickets[0].review.flaggedFiles, ['src/shared.js']);
  assert.ok(after.tickets[1].review.because.some(entry => entry.reviewer === 'security' && entry.declared === 'riskFlag:auth' && entry.path === 'src/shared.js'), JSON.stringify(after.tickets[1].review));
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const body = made.brief;
  assert.match(body, /Shared file src\/shared\.js: committed with US-02, which edited it after this ticket; its diff below carries US-02's edit too/);
  assert.match(body, /\+\+\+ b\/src\/shared\.js/, 'the owner\'s brief holds the shared file\'s diff');
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
  codePassed(f);
  assert.equal(f.resolve().errors, undefined);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-02: Ticket US-02']);
});

test('a review that rejects an owner whose only change is the shared file holds the follower that commits it: the file is saved with the follower, and only the unrelated ticket commits', async t => {
  const f = live(t), { open } = await runBatch(f, sharedOnly(), sharedWork);
  codePassed(f);
  rejectedBy(f, f.brief('security'), 'US-01');
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason, entry.waitsOn]), [['US-02', 'dependency-held', ['US-01']]]);
  holdsShared(f, `reviews/held/${open.runId}/US-02.patch`);
  assert.deepEqual(changed(f), ['src/other.js']);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-03: Ticket US-03']); assert.deepEqual(committedFiles(f, open), ['src/other.js']);
});

test('a review that rejects the follower holds it with the shared file; the owner whose only change is that file commits nothing', async t => {
  const f = live(t), { open } = await runBatch(f, sharedOnly(), sharedWork);
  codePassed(f);
  rejectedBy(f, f.brief('security'), 'US-02');
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason]), [['US-02', 'rejected']]);
  holdsShared(f, `reviews/held/${open.runId}/US-02.patch`);
  assert.deepEqual(changed(f), ['src/other.js']);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-03']); assert.deepEqual(committedFiles(f, open), ['src/other.js']);
});

test('commit refuses a resolution that keeps the follower of an owner no review passed, as resolve made it before the owner held its follower', async t => {
  const f = live(t), { open, after } = await runBatch(f, sharedOnly(), sharedWork);
  codePassed(f);
  rejectedBy(f, f.brief('security'), 'US-01');
  // The verdict is final only once resolve has run (ADR 0012, decision 5); its resolution is then replaced.
  assert.equal(f.resolve().errors, undefined);
  const body = { schemaVersion: 1, stage: 'batch-resolved', runId: open.runId, batchDigest: after.batchDigest, afterDigest: after.digest, reviewsDigest: digest(verdictsOf(f.root, open.runId)), resolvedAt: new Date().toISOString(),
    removed: [], verification: { ran: false, failed: false, commands: [], dropped: [], changed: [], wrote: [] }, failedAtBrief: [], commits: after.commits, left: after.left };
  writeFileSync(join(f.root, RESOLUTION_FILE), JSON.stringify({ ...body, digest: digest(body) }));
  assert.match(refusal(f.commit())?.reason ?? 'committed', /does not hold after's commits less the tickets a review held and those that depend on them/);
  assert.equal(git(f.product, 'rev-parse', 'HEAD').trim(), open.productHead);
});

test('a command that failed when the review was briefed does not hold resolve when the review rejected an owner whose only change is the shared file: the tree then held its follower', async t => {
  const f = live(t, { commands: base => [`test ! -f "${base}/gate-fails"`] }), { open } = await runBatch(f, sharedOnly(), sharedWork);
  codePassed(f);
  writeFileSync(join(f.base, 'gate-fails'), '');
  const made = f.brief('security');
  rmSync(join(f.base, 'gate-fails'));
  rejectedBy(f, made, 'US-01');
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason]), [['US-02', 'dependency-held']]);
  assert.equal(resolved.verification.failed, false);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-03']); assert.deepEqual(committedFiles(f, open), ['src/other.js']);
});

test('abort before resolve takes out the follower that holds the edit of an owner a review rejected, whose only change is the shared file', async t => {
  const f = live(t), { open } = await runBatch(f, sharedOnly(), sharedWork);
  codePassed(f);
  rejectedBy(f, f.brief('security'), 'US-01');
  const aborted = abortBatch(f.common), patch = `reviews/held/${open.runId}/US-02.patch`;
  assert.equal(aborted.errors, undefined, JSON.stringify(aborted.errors));
  assert.deepEqual(aborted.held, [{ ticket: 'US-01', reason: 'rejected', state: 'not-in-tree' }, { ticket: 'US-02', reason: 'dependency-held', state: 'patch', patch, by: 'abort' }]);
  holdsShared(f, patch);
  assert.deepEqual(changed(f), ['src/other.js']);
});

test('abort before resolve takes out the follower of an owner a review rejected, with the owner\'s own files', async t => {
  const f = live(t), { open } = await runBatch(f, [seeder(), removal(), ticket('US-03', ['src/other.js'])], work);
  const security = f.brief('security'), architect = f.brief('architect');
  rejectedBy(f, security, 'US-01');
  assert.equal(f.judge('architect', transcriptOf(f, architect)).outcome, 'accepted');
  codePassed(f);
  const aborted = abortBatch(f.common), at = id => `reviews/held/${open.runId}/${id}.patch`;
  assert.equal(aborted.errors, undefined, JSON.stringify(aborted.errors));
  assert.deepEqual(aborted.held, [{ ticket: 'US-01', reason: 'rejected', state: 'patch', patch: at('US-01'), by: 'abort' }, { ticket: 'US-02', reason: 'dependency-held', state: 'patch', patch: at('US-02'), by: 'abort' }]);
  assert.match(readFileSync(join(f.root, at('US-02')), 'utf8'), /^diff --git a\/db\/seed\.sql /m);
  assert.deepEqual(changed(f), ['src/other.js']);
});

test('the file check leaves out an owner its failed follower takes out: a link to the owner\'s new file fails that ticket, not the whole batch', async t => {
  // The engine stops at a failed check, so the independent ticket runs first.
  const f = live(t), a = ticket('US-01', ['docs/new.md', 'src/x.js']), b = ticket('US-02', ['src/x.js'], { sharedPaths: ['src/x.js'], dependsOn: ['US-01'] }), c = ticket('US-03', ['docs/c.md']);
  const { after } = await runBatch(f, [c, a, b], { 'docs/new.md': '# New\n', 'src/x.js': '// x\n', 'docs/c.md': 'See [new](new.md).\n' }, {}, checker(3));
  const codes = after.findings.map(finding => finding.code);
  assert.ok(!codes.includes('TICKET_FILES_CHANGED_BY_COMMANDS'), codes.join(', '));
  assert.deepEqual(after.findings.find(finding => finding.code === 'TICKET_FILES_FAILED')?.tickets.map(entry => entry.ticket), ['US-03']);
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status]), [['US-03', 'not-passed'], ['US-01', 'not-passed'], ['US-02', 'not-passed']]);
  assert.equal(after.holdAll, false);
});
