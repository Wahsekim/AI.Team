// Inside one batch dependsOn is a delivery dependency: a ticket is committed only when every ticket of the batch it builds on,
// directly or through others, is delivered. resolve holds the dependents of a ticket a review held, before the commands run again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, live, engineRun, runBatch, reportOf, failing, transcriptOf, checker, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

const RESOLUTION = 'rw-batch-resolution.json';

// US-01 builds nothing on; US-02 builds on US-01 and US-03 on US-02; US-04 is unrelated.
const chain = first => [ticket('US-01', [first]), ticket('US-02', ['src/list/b.js'], { dependsOn: ['US-01'] }), ticket('US-03', ['src/list/c.js'], { dependsOn: ['US-02'] }), ticket('US-04', ['src/list/d.js'])];
const work = first => ({ [first]: 'export const one = 1;\n', 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n', 'src/list/d.js': '// d\n' });
const log = (f, open) => git(f.product, 'log', '--format=%s', `${open.productHead}..HEAD`).trim().split('\n').filter(Boolean).reverse();

// ADR 0010, amendment of 2026-12-03: the engine skips the dependents of a ticket whose check failed and runs the others.
test('a ticket whose check failed skips the tickets that depend on it, transitively; after records them as not run, and commits the independent ticket', async t => {
  const f = live(t), { open, after } = await runBatch(f, chain('src/list/a.js'), { 'src/list/a.js': '// a\n', 'src/list/d.js': '// d\n' }, {}, checker(1));
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.skippedBecauseOf]), [['US-01', 'not-passed', undefined], ['US-02', 'not-run', ['US-01']], ['US-03', 'not-run', ['US-01']], ['US-04', 'passed', undefined]]);
  assert.deepEqual(after.commits.map(commit => commit.ticket), ['US-04']);
  assert.ok(after.next.some(line => line.startsWith('US-02 (depends on US-01), US-03 (depends on US-01) did not run, because a ticket it depends on failed its check')), after.next.join('\n'));
  codeReviewed(f);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-04: Ticket US-04']);
});

// A checker that could not prove a clause either way: the ticket is held alone and is not retried.
const unprovenFirst = (f, n = 0) => ({ verifier: () => ++n === 1 ? { pass: false, staticPass: true, e2ePass: true, summary: 'no test reaches the retry path', failures: [], commandsRun: f.commands.map(command => ({ command, exitCode: 0 })),
    clauses: [{ clause: 1, verdict: 'unproven', evidence: 'src/list/a.js:1 \u001b[31mno test\u001b[0m reaches it' }] } : checker().verifier() });
test('an unproven clause holds its ticket alone: its dependents are skipped, the independent ticket is committed, and the next step names the clause to replan', async t => {
  const f = live(t), unproven = unprovenFirst(f);
  const { open, after } = await runBatch(f, chain('src/list/a.js'), { 'src/list/a.js': '// a\n', 'src/list/d.js': '// d\n' }, {}, unproven);
  assert.deepEqual(after.tickets.map(entry => [entry.id, entry.status, entry.verificationStatus]), [['US-01', 'not-passed', 'unproven'], ['US-02', 'not-run', undefined], ['US-03', 'not-run', undefined], ['US-04', 'passed', undefined]]);
  assert.equal(after.holdAll, false, JSON.stringify(after.findings)); assert.equal(after.runCheck?.fault ?? null, null);
  assert.deepEqual(after.commits.map(commit => commit.ticket), ['US-04']);
  const line = after.next.find(entry => entry.startsWith('US-01 '));
  assert.ok(line, after.next.join('\n'));
  assert.match(line, /clause 1 \("US-01 acceptance holds"\)/); assert.match(line, /src\/list\/a\.js:1 \?\[31mno test\?\[0m reaches it/, 'the evidence is made safe for a terminal');
  assert.match(line, /[Rr]eplan the clause so that it can be proved/); assert.doesNotMatch(line, /\u001b/);
  codeReviewed(f);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-04: Ticket US-04']);
});

test('a ticket that passed after one whose check failed, when the failed work cannot be set aside, is held: commit refuses and names the failed ticket', async t => {
  const f = live(t), tickets = [ticket('US-01', ['src/list/a.js']), ticket('US-02', ['src/list/b.js'])];
  const { open, result } = await engineRun(f, tickets, { 'src/list/a.js': '// a\n', 'src/list/b.js': '// b\n' }, {}, checker(1));
  assert.deepEqual(result.results.map(r => [r.ticket, r.done]), [['US-01', false], ['US-02', true]]);
  const taken = join(f.root, `left/${open.runId}/US-01.patch`);
  mkdirSync(dirname(taken), { recursive: true }); writeFileSync(taken, 'another patch\n');
  const after = afterBatch({ ...f.common, result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  assert.deepEqual(after.setAside.map(entry => [entry.ticket, entry.state]), [['US-01', 'in-tree']]);
  assert.deepEqual(after.findings.find(finding => finding.code === 'WRITTEN_BESIDE_FAILED')?.tickets, [{ ticket: 'US-02', after: ['US-01'] }]);
  assert.equal(after.holdAll, true); assert.deepEqual(after.commits, []);
  assert.match(after.next.join('\n'), /US-02 \(after US-01\) passed after a ticket whose check failed.*rw-batch\.mjs abort.*rw-batch\.mjs left/);
  assert.match(refusal(f.commit()).reason, /Every commit of this batch is held \(.*WRITTEN_BESIDE_FAILED/);
  assert.deepEqual(log(f, open), []);
});

test('a batch in which no ticket passed and nothing is held: commit archives it with no commit and exits clean', async t => {
  const f = live(t), { open, after } = await runBatch(f, chain('src/list/a.js'), { 'src/list/a.js': '// a\n' }, {}, checker(1));
  assert.equal(after.holdAll, false); assert.deepEqual(after.commits, []);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(done.stage, 'batch-committed'); assert.deepEqual(done.commits, []); assert.deepEqual(log(f, open), []);
  assert.ok(existsSync(join(f.root, 'batches', open.runId, 'commit.json')));
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} COMMITTED on .*: 0 commit\\(s\\)`));
});

async function reviewed(t, tickets, edits, commands) {
  const f = live(t, { commands }), ran = await runBatch(f, tickets, edits);
  const made = f.brief('security');
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', 'kit.sec.secret-in-code') })).outcome, 'accepted');
  codePassed(f);
  return { f, ...ran };
}

test('the reviewer\'s case: a ticket that depends on one Security rejected is held with it, and commit commits nothing', async t => {
  const { f, open, after } = await reviewed(t, chain('src/authz.js').slice(0, 2),{ 'src/authz.js': 'export const token = "x";\n', 'src/list/b.js': '// b\n' }, ['pwd']);
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason, entry.waitsOn]), [['US-01', 'rejected', undefined], ['US-02', 'dependency-held', ['US-01']]]);
  assert.deepEqual(resolved.commits, []);
  assert.ok(existsSync(join(f.root, `reviews/held/${open.runId}/US-02.patch`)));
  // A resolution rewritten to commit the dependent, sealed again, with its work applied back, is refused.
  const { digest: sealed, ...body } = resolved, forged = { ...body, removed: body.removed.slice(0, 1), commits: after.commits.filter(commit => commit.ticket === 'US-02') };
  writeFileSync(join(f.root, RESOLUTION), JSON.stringify({ ...forged, digest: digest(forged) }));
  git(f.product, 'apply', join(f.root, `reviews/held/${open.runId}/US-02.patch`));
  assert.match(refusal(f.commit()).reason, /less the tickets a review held and those that depend on them/);
  rmSync(join(f.product, 'src/list/b.js')); writeFileSync(join(f.root, RESOLUTION), JSON.stringify({ ...body, digest: sealed }));
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(done.commits, []); assert.deepEqual(log(f, open), []);
});

test('resolve holds the dependents of a rejected ticket, transitively, before the commands run again, so they judge the tree that is committed; an unrelated ticket lands; the hold is no rejection', async t => {
  // The commands fail while US-03's file is in the tree, once the marker exists: the brief runs them on what after left.
  const { f, open } = await reviewed(t, chain('src/authz.js'), work('src/authz.js'), base => [`test ! -e ${base}/edit || test ! -e src/list/c.js`]);
  writeFileSync(join(f.base, 'edit'), '');
  const resolved = f.resolve();
  assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  assert.deepEqual(resolved.removed.map(entry => [entry.ticket, entry.reason]), [['US-01', 'rejected'], ['US-02', 'dependency-held'], ['US-03', 'dependency-held']]);
  assert.equal(resolved.verification.ran, true); assert.equal(resolved.verification.failed, false, 'the rerun judged a tree without the held dependents');
  assert.deepEqual(resolved.commits.map(commit => commit.ticket), ['US-04']);
  for (const id of ['US-02', 'US-03']) git(f.product, 'apply', '--check', join(f.root, `reviews/held/${open.runId}/${id}.patch`));
  assert.match(f.ledger(), /RESOLVED: held US-01 \(rejected\), US-02 \(dependency-held on US-01\), US-03 \(dependency-held on US-02\)/);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(log(f, open), ['US-04: Ticket US-04']);
  assert.deepEqual(f.lines('reviews/tickets.jsonl').map(line => [line.ticket, line.outcome]), [['US-01', 'rejected']], 'only the review\'s own outcome counts toward a second rejection');
});

test('a return whose unproven result holds no list of clauses still closes: after does not stop, and the next step says the clause is not named', async t => {
  const f = live(t), { result } = await engineRun(f, chain('src/list/a.js'), { 'src/list/a.js': '// a\n', 'src/list/d.js': '// d\n' }, {}, unprovenFirst(f));
  const after = afterBatch({ ...f.common, result: { ...result, results: result.results.map((entry, i) => i ? entry : { ...entry, verifier: { ...entry.verifier, clauses: {} } }) } });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  assert.ok(after.next.some(line => /^US-01 is not committed: its checker could not prove an acceptance clause either way, and the return does not say which/.test(line)), after.next.join('\n'));
});
