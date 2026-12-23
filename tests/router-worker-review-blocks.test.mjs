// ADR 0012, decisions 5, 10 and 11: a ticket with a HIGH finding the owner has not answered does not commit, under any id and
// by any route, until the owner acknowledges the block that covers that finding at a terminal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync, copyFileSync, writeFileSync, readFileSync, mkdtempSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { objectReview } from '../src/router-worker/review-objection.mjs';
import { proposeAcknowledge, acknowledgeEscalation, recordOutcomes, blockedTickets } from '../src/router-worker/escalations.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, reportOf, failing, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';
import { sealedReview, contest, SECRET, BOUNDARIES } from './fixtures/router-worker/dialogue.mjs';

const ESCALATIONS = 'reviews/escalations.jsonl';
const replan = { cause: 'A reviewer kept its finding', feasible: 'The owner answers the finding', change: 'The token is read from the environment' };
const count = (text, line) => text.split('\n').filter(row => row.includes(line)).length;
const ack = (f, id) => {
  const proposal = proposeAcknowledge({ ...f.common, id });
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors));
  assert.equal(acknowledgeEscalation({ ...f.common, id, confirm: proposal.digest, atTerminal: true }).errors, undefined);
  return proposal;
};
const discard = (f, runId) => {
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
};
const close = (f, open) => { const committed = f.commit(); assert.equal(committed.errors, undefined, JSON.stringify(committed.errors)); discard(f, open.runId); };
const refusedWith = async (f, code, why, ...tickets) => {
  const refused = refusal(await f.before(batchOf(...tickets)));
  assert.equal(refused?.code, code, `${why}: ${refused?.reason}`);
  return refused.reason;
};
const opens = async (f, why, ...tickets) => {
  const opened = await f.before(batchOf(...tickets));
  assert.equal(opened.errors, undefined, `${why}: ${JSON.stringify(opened.errors)}`);
  assert.equal(abortBatch(f.common).errors, undefined);
};
const holds = (s, reviewer, id, evidence) => {
  assert.equal(s.object({ contested: [contest(id, evidence ? { evidence } : {})] }, reviewer).errors, undefined);
  return s.f.noAnswer(reviewer, 'the reviewer agent was gone');
};
const reviewersOf = entry => entry.findings.map(item => item.reviewer);

test('a repeated hold of an owner whose edit its follower carries blocks a ticket resuming the follower\'s patch until the owner acknowledges it', async t => {
  const cases = [['after an earlier rejection', 'rejected', 'repeated-adverse', false], ['after an acknowledged first hold, by copied bytes', 'held-for-owner', 'held-for-owner-again', true]];
  for (const [why, earlier, kind, copied] of cases) await t.test(why, async t => {
    const f = live(t);
    const [first] = recordOutcomes({ instance: f.root, runId: 'r0', reviewer: 'security', outcomes: [{ ticket: 'US-01', outcome: earlier, finding: 'S-US-01-1' }], tickets: [{ id: 'US-01', paths: [] }], at: new Date().toISOString() });
    if (first) ack(f, first.id);
    const tickets = [ticket('US-01', ['src/shared.js'], { riskFlags: ['auth'] }), ticket('US-02', ['src/b.js', 'src/shared.js'], { sharedPaths: ['src/shared.js'], dependsOn: ['US-01'] }), ticket('US-03', ['src/other.js'])];
    const { open } = await runBatch(f, tickets, { 'src/shared.js': '// shared\n', 'src/b.js': '// b\n', 'src/other.js': '// other\n' });
    codePassed(f);
    const made = f.brief('security');
    assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', SECRET) })).outcome, 'accepted');
    const s = { f, object: (objection, reviewer) => objectReview({ ...f.common, reviewer, objection }) };
    assert.equal(holds(s, 'security', 'S-US-01-1', [{ path: 'src/shared.js', lines: [1, 1] }]).errors, undefined);
    const escalation = f.lines(ESCALATIONS).at(-1);
    assert.deepEqual([escalation.kind, escalation.ticket, escalation.paths], [kind, 'US-01', ['src/shared.js']], 'the block names the shared file the owner owns');
    assert.equal(f.resolve().errors, undefined);
    close(f, open);
    const held = `reviews/held/${open.runId}/US-02.patch`;
    assert.ok(existsSync(join(f.root, held)), 'the follower is held with the owner\'s edit');
    let resume = held;
    if (copied) { mkdirSync(join(f.root, 'handoff'), { recursive: true }); copyFileSync(join(f.root, held), join(f.root, 'handoff/US-02-again.patch')); resume = 'handoff/US-02-again.patch'; }
    const reason = await refusedWith(f, 'TICKET_ESCALATED', 'a ticket of another id resuming the follower\'s patch', ticket('US-09', ['lib/q.js'], { resume, replan }));
    assert.match(reason, new RegExp(escalation.id));
    ack(f, escalation.id);
    assert.notEqual(refusal(await f.before(batchOf(ticket('US-09', ['lib/q.js'], { resume, replan }))))?.code, 'TICKET_ESCALATED', 'the owner lifted the block');
  });
});

test('an acknowledgement covers the findings its escalation named: a hold by the batch\'s other reviewer opens the block again, in either order, written once across restarts', async t => {
  for (const order of [['security', 'architect'], ['architect', 'security']]) await t.test(order.join(' then '), async t => {
    const s = await sealedReview(t), arch = s.f.brief('architect', ['US-01']), ids = { security: 'S-US-01-1', architect: 'A-US-01-1' };
    assert.equal(s.f.judge('architect', transcriptOf(s.f, arch, { report: failing(reportOf(arch), 'US-01', BOUNDARIES) })).outcome, 'accepted');
    // Each finalization stops after the history; the next command finishes it.
    const dies = reviewer => {
      mkdirSync(join(s.f.root, 'reviews/findings.jsonl'), { recursive: true });
      assert.ok(refusal(holds(s, reviewer, ids[reviewer])), `${reviewer}'s finalization stops part-way`);
      rmSync(join(s.f.root, 'reviews/findings.jsonl'), { recursive: true });
    };
    dies(order[0]);
    const [first] = s.f.lines(ESCALATIONS);
    assert.deepEqual(reviewersOf(first), [order[0]]);
    ack(s.f, first.id);
    dies(order[1]);
    assert.equal(s.f.resolve().errors, undefined);
    const written = s.f.lines(ESCALATIONS);
    assert.deepEqual(written.map(entry => [entry.id, reviewersOf(entry).sort()]), [[first.id, [order[0]]], [first.id, ['architect', 'security']]], 'the escalation as it stands names the second finding');
    assert.equal(count(s.f.ledger(), `ESCALATED ${first.id}:`), 2);
    assert.deepEqual(s.todos().map(item => item.steps.at(-1).text.includes(`acknowledge ${first.id} `)), [true, true]);
    close(s.f, s.open);
    assert.match(await refusedWith(s.f, 'TICKET_ESCALATED', 'the second finding is not answered', ticket('US-01', ['src/authz.js'], { replan })), new RegExp(first.id));
    assert.deepEqual(reviewersOf(ack(s.f, first.id).escalation).sort(), ['architect', 'security']);
    await opens(s.f, 'the owner answered both findings', ticket('US-01', ['src/authz.js'], { replan }));
  });
});

test('two reviewers holding one ticket at once: one acknowledgement of the escalation as it stands lifts the block', async t => {
  const s = await sealedReview(t), arch = s.f.brief('architect', ['US-01']);
  assert.equal(s.f.judge('architect', transcriptOf(s.f, arch, { report: failing(reportOf(arch), 'US-01', BOUNDARIES) })).outcome, 'accepted');
  assert.equal(holds(s, 'security', 'S-US-01-1').errors, undefined);
  assert.equal(holds(s, 'architect', 'A-US-01-1').errors, undefined);
  assert.equal(s.f.resolve().errors, undefined);
  close(s.f, s.open);
  const [{ id }] = s.f.lines(ESCALATIONS);
  assert.match(await refusedWith(s.f, 'TICKET_ESCALATED', 'held by both', ticket('US-01', ['src/authz.js'], { replan })), new RegExp(id));
  assert.deepEqual(reviewersOf(ack(s.f, id).escalation).sort(), ['architect', 'security'], 'the owner is shown both findings');
  await opens(s.f, 'one acknowledgement answers both', ticket('US-01', ['src/authz.js'], { replan }));
});

test('an abort whose finalization fails leaves it to the next before, which finishes it from the archive once; until then only the tickets it covers are refused', async t => {
  for (const [why, store] of [['the store fails after the ticket append', ESCALATIONS], ['the store fails before the ticket append', 'reviews/tickets.jsonl']]) await t.test(why, async t => {
    const s = await sealedReview(t), runId = s.open.runId;
    assert.equal(s.object({ contested: [contest('S-US-01-1')] }).errors, undefined);
    mkdirSync(join(s.f.root, store), { recursive: true });
    const aborted = abortBatch(s.f.common);
    assert.equal(aborted.errors, undefined, JSON.stringify(aborted.errors));
    assert.match(aborted.unsettled ?? '', /EISDIR/);
    discard(s.f, runId);
    const patch = `reviews/held/${runId}/US-01.patch`;
    assert.ok(existsSync(join(s.f.root, patch)));
    for (const [what, item] of [['the ticket the review covered', ticket('US-01', ['src/authz.js'], { replan })], ['a ticket resuming its saved work', ticket('US-05', ['lib/q.js'], { resume: patch })]])
      assert.match(await refusedWith(s.f, 'REVIEW_NOT_FINALIZED', what, item), new RegExp(`${runId}.*EISDIR`));
    await opens(s.f, 'an unrelated ticket goes on', ticket('US-10', ['lib/z.js']));
    const archive = join(s.f.root, 'batches', runId), saved = ['batch.json', 'reviews.json'].map(name => [join(archive, name), readFileSync(join(archive, name))]);
    for (const [path] of saved) writeFileSync(path, '{');
    assert.match(await refusedWith(s.f, 'REVIEW_NOT_FINALIZED', 'no ticket can be named: no batch opens', ticket('US-10', ['lib/z.js'])), new RegExp(`${runId}.*name no ticket`));
    for (const [path, bytes] of saved) writeFileSync(path, bytes);
    rmSync(join(s.f.root, store), { recursive: true });
    for (let i = 0; i < 2; i++) assert.match(await refusedWith(s.f, 'TICKET_ESCALATED', 'the finalization was finished: the block opens', ticket('US-01', ['src/authz.js'], { replan })), new RegExp(`ESC-US-01-${runId}`));
    assert.deepEqual(s.f.lines('reviews/tickets.jsonl').map(line => [line.ticket, line.outcome]), [['US-01', 'held-for-owner']]);
    assert.equal(s.f.lines(ESCALATIONS).length, 1);
    assert.equal(count(s.f.ledger(), 'ESCALATED '), 1);
    assert.equal(count(s.f.ledger(), `REVIEW ${runId} security FINAL (abort)`), 1);
    assert.deepEqual(s.findings().map(line => [line.id, line.result]), [['S-US-01-1', 'escalated']]);
    assert.equal(s.todos().length, 1);
    ack(s.f, `ESC-US-01-${runId}`);
    await opens(s.f, 'the owner lifted the block', ticket('US-01', ['src/authz.js'], { replan }));
  });
});

test('a review the next before finalizes holds none of its tickets there when another reviewer\'s finalization still fails', async t => {
  const s = await sealedReview(t, { code: false }), runId = s.open.runId, arch = s.f.brief('architect', ['US-02']);
  assert.equal(s.f.judge('architect', transcriptOf(s.f, arch, { report: failing(reportOf(arch), 'US-02', BOUNDARIES) })).outcome, 'accepted');
  assert.equal(s.object({ contested: [contest('A-US-02-1', { evidence: [{ path: 'src/session.js', lines: [1, 1] }] })] }, 'architect').errors, undefined);
  // Both finalizations fail at abort; at the next before only the architect's, whose kept finding writes an owner to-do, still does.
  mkdirSync(join(s.f.root, 'reviews/tickets.jsonl'), { recursive: true });
  assert.match(abortBatch(s.f.common).unsettled ?? '', /EISDIR/);
  discard(s.f, runId);
  rmSync(join(s.f.root, 'reviews/tickets.jsonl'), { recursive: true });
  mkdirSync(join(s.f.root, 'owner-todo.json'));
  const reason = await refusedWith(s.f, 'REVIEW_NOT_FINALIZED', 'the architect\'s review is still open', ticket('US-01', ['src/authz.js'], { replan }), ticket('US-02', ['src/session.js'], { replan }));
  assert.deepEqual(s.findings().filter(line => line.reviewer === 'security').map(line => [line.id, line.result]), [['S-US-01-1', 'accepted-by-author']], 'this before finalized Security\'s review');
  assert.match(reason, new RegExp(`US-02 \\(batch ${runId}: .*EISDIR`));
  assert.doesNotMatch(reason, /US-01 \(batch/, 'a ticket only Security\'s review covered does not wait');
});

// A team folder with the history files only, for the rules of the stores themselves.
const storeIn = t => { const instance = mkdtempSync(join(tmpdir(), 'rw-blocks-')); t.after(() => rmSync(instance, { recursive: true, force: true })); return instance; };
const outcome = (instance, runId, id, verdict, resume) => recordOutcomes({ instance, runId, reviewer: 'security', outcomes: [{ ticket: id, outcome: verdict, finding: 'x' }], tickets: [{ id, paths: ['src/a.js'], resume }], at: '2026-12-17T10:00:00.000Z' });
const put = (instance, path, text) => { mkdirSync(join(instance, path, '..'), { recursive: true }); writeFileSync(join(instance, path), text); return path; };
const linesIn = (instance, file) => { try { return readFileSync(join(instance, file), 'utf8').split('\n').filter(Boolean); } catch { return []; } };

test('a hold whose escalation write died at either boundary is written once, with its ledger line, when it runs again', t => {
  for (const [why, store] of [['before the escalation', ESCALATIONS], ['between the escalation and the ledger', 'pm-decisions.md']]) {
    const instance = storeIn(t);
    mkdirSync(join(instance, store), { recursive: true });
    assert.throws(() => outcome(instance, 'r1', 'T-1', 'held-for-owner'), /EISDIR/, why);
    rmSync(join(instance, store), { recursive: true });
    outcome(instance, 'r1', 'T-1', 'held-for-owner');
    assert.equal(linesIn(instance, ESCALATIONS).length, 1, why);
    assert.equal(count(linesIn(instance, 'pm-decisions.md').join('\n'), 'ESCALATED ESC-T-1-r1:'), 1, why);
  }
});

test('a hold whose ledger line died and that a second reviewer\'s hold superseded is named in the superseding line', t => {
  const instance = storeIn(t), held = reviewer => recordOutcomes({ instance, runId: 'r1', reviewer, outcomes: [{ ticket: 'T-1', outcome: 'held-for-owner', finding: 'x' }],
    tickets: [{ id: 'T-1', paths: ['src/a.js'] }], at: '2026-12-17T10:00:00.000Z' });
  mkdirSync(join(instance, 'pm-decisions.md'), { recursive: true });
  assert.throws(() => held('security'), /EISDIR/);
  rmSync(join(instance, 'pm-decisions.md'), { recursive: true });
  held('architect');
  held('security');
  assert.equal(linesIn(instance, ESCALATIONS).length, 2);
  const lines = linesIn(instance, 'pm-decisions.md').filter(line => line.includes('ESCALATED ESC-T-1-r1:'));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /Findings named: security in r1, architect in r1\.$/);
});

test('a ticket resuming a blocked ticket\'s saved work through a chain or by copied bytes is blocked, whatever kind the block is', t => {
  const instance = storeIn(t);
  outcome(instance, 'r0', 'T-1', 'rejected');
  const [escalation] = outcome(instance, 'r1', 'T-1', 'rejected');
  assert.equal(escalation.kind, 'second-rejection');
  const first = put(instance, 'reviews/held/r1/T-1.patch', 'patch of T-1\n');
  const archived = [{ id: 'T-2', paths: ['src/b.js'], dependsOn: [], resume: { patch: first, digest: bytesDigest(readFileSync(join(instance, first))) } }];
  const second = put(instance, 'reviews/held/r2/T-2.patch', 'patch of T-2\n'), copy = put(instance, 'handoff/T-2.patch', 'patch of T-2\n');
  const tickets = [{ id: 'T-3', paths: ['src/c.js'], resume: second }, { id: 'T-4', paths: ['src/d.js'], resume: copy }, { id: 'T-5', paths: ['src/e.js'] }];
  assert.deepEqual(blockedTickets({ instance, tickets, archived }), [{ ticket: 'T-3', escalation: escalation.id }, { ticket: 'T-4', escalation: escalation.id }]);
});

test('a copy of bytes two saved patches share, or the unblocked one named by its place, is blocked when either one\'s ticket is', t => {
  const instance = storeIn(t), [escalation] = outcome(instance, 'r1', 'T-2', 'held-for-owner');
  put(instance, 'reviews/held/r0/T-1.patch', 'the same work\n'); put(instance, 'reviews/held/r1/T-2.patch', 'the same work\n');
  const copy = put(instance, 'handoff/work.patch', 'the same work\n'), tickets = [{ id: 'T-3', paths: ['src/c.js'], resume: copy }, { id: 'T-4', paths: ['src/d.js'], resume: 'reviews/held/r0/T-1.patch' }];
  assert.deepEqual(blockedTickets({ instance, tickets, archived: [] }), [{ ticket: 'T-3', escalation: escalation.id }, { ticket: 'T-4', escalation: escalation.id }]);
});

test('a resume that names an unblocked saved patch by its place is blocked while a saved patch of the same bytes under left/ has an open escalation', t => {
  const instance = storeIn(t), [escalation] = outcome(instance, 'r1', 'T-2', 'held-for-owner');
  put(instance, 'reviews/held/r0/T-1.patch', 'the same work\n'); put(instance, 'left/r1/T-2.patch', 'the same work\n');
  const tickets = [{ id: 'T-4', paths: ['src/d.js'], resume: 'reviews/held/r0/T-1.patch' }];
  assert.deepEqual(blockedTickets({ instance, tickets, archived: [] }), [{ ticket: 'T-4', escalation: escalation.id }]);
});

test('a resume is read only as a regular file inside the team folder: a link out of it is not followed, a FIFO does not hang', t => {
  const instance = storeIn(t), outside = storeIn(t);
  outcome(instance, 'r0', 'T-1', 'held-for-owner');
  put(instance, 'reviews/held/r0/T-1.patch', 'patch of T-1\n');
  put(outside, 'T-1.patch', 'patch of T-1\n');
  mkdirSync(join(instance, 'handoff'), { recursive: true });
  symlinkSync(join(outside, 'T-1.patch'), join(instance, 'handoff/link.patch'));
  symlinkSync(outside, join(instance, 'linked'));
  assert.equal(spawnSync('mkfifo', [join(instance, 'handoff/fifo.patch')]).status, 0);
  const tickets = [{ id: 'T-2', paths: ['src/b.js'], resume: 'handoff/link.patch' }, { id: 'T-3', paths: ['src/c.js'], resume: 'linked/T-1.patch' }, { id: 'T-4', paths: ['src/d.js'], resume: 'handoff/fifo.patch' }];
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import { blockedTickets } from ${JSON.stringify(new URL('../src/router-worker/escalations.mjs', import.meta.url).href)};
process.stdout.write(JSON.stringify(blockedTickets(${JSON.stringify({ instance, tickets, archived: [] })})));`], { encoding: 'utf8', timeout: 10000 });
  assert.equal(run.status, 0, `the read returns: ${run.signal ?? run.stderr}`);
  assert.deepEqual(JSON.parse(run.stdout), []);
});
