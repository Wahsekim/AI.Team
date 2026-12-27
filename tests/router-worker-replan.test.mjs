// ADR 0010, amendment of 2026-11-27: a ticket that ran before and was not committed is replanned before it runs again, and
// a ticket runs at most three times without a commit (the initial run and two retries) before it goes to the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { saveLeftWork } from '../src/router-worker/batch-left.mjs';
import { proposeAcknowledge, acknowledgeEscalation, blockedTickets } from '../src/router-worker/escalations.mjs';
import { compile } from '../src/router-worker/compile.mjs';
import { RULES_NOTE } from '../src/router-worker/worker-rules.mjs';
import { digest, bytesDigest } from '../src/loop/contracts.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { inputFixture } from './fixtures/router-worker/input.mjs';
import { ticket, live, runBatch, batchOf, edits, checker, refusal, codeReviewed } from './fixtures/router-worker/review.mjs';

const taskData = brief => JSON.parse(brief.split('\n').find(line => line.startsWith('{"assignmentId"')));
const replan = n => ({ cause: `The checker failed run ${n}: a test fails`, feasible: 'The goal fits the paths as written', change: `Attempt ${n + 1}: the plan names the failing test first` });
const again = f => f.ledger().split('\n').filter(line => / RUNS \S+ AGAIN /.test(line));
// A batch run by the engine, closed by after and commit, the work it left saved by left, and its usage settled.
async function ran(f, tickets, paths, failing = [1]) {
  const { open, after } = await runBatch(f, tickets, edits(paths), {}, checker(...failing));
  if (f.state() === 'review') codeReviewed(f);
  assert.equal(f.commit().errors, undefined); assert.equal(saveLeftWork(f.common).errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  return { open, after };
}

test('a ticket that failed before is refused without a replan, with the evidence of that run; with one it opens, frozen, logged for the owner and in both briefs', async t => {
  const f = live(t), one = await ran(f, [ticket('US-01', ['src/list/a.js'])], ['src/list/a.js']), r1 = one.open.runId;
  assert.deepEqual(one.after.tickets.map(entry => entry.status), ['not-passed']);

  const bare = refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js']))));
  assert.equal(bare?.code, 'BATCH_REFUSED');
  for (const evidence of [`batches/${r1}/after.json`, `batches/${r1}/return.json`, `left/${r1}/US-01.patch`]) assert.ok(bare.reason.includes(evidence), `the refusal names ${evidence}: ${bare.reason}`);
  assert.match(bare.reason, /"replan": \{"cause".*"feasible".*"change"/); assert.match(bare.reason, /owner/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);

  const stray = refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(1) }), ticket('US-05', ['src/list/e.js'], { replan: replan(1) }))));
  assert.equal(stray?.code, 'BATCH_REFUSED'); assert.match(stray.reason, /US-05 carries a replan.*never ran/);
  const odd = refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: { ...replan(1), cause: 'two\nlines' } }))));
  assert.match(odd?.reason, /US-01: replan must carry exactly cause, feasible and change/);

  // The second run fails too: its replan is frozen in the archive.
  const two = await ran(f, [ticket('US-01', ['src/list/a.js'], { replan: replan(1) }), ticket('US-05', ['src/list/e.js'])], ['src/list/a.js', 'src/list/e.js']), r2 = two.open.runId;
  const runs = [{ runId: r1, ticket: 'US-01', status: 'not-passed' }];
  assert.deepEqual(two.open.tickets.map(entry => [entry.replan, entry.earlierRuns]), [[replan(1), { runs, count: 1 }], [undefined, { runs: [], count: 0 }]]);
  assert.deepEqual(two.open.runsAgain, [{ ticket: 'US-01', count: 1, replan: replan(1) }], 'before\'s output lists the ticket that runs again, for the PM to relay');
  assert.deepEqual(again(f), [`${two.open.openedAt.slice(0, 10)} BATCH ${r2} RUNS US-01 AGAIN (owner spot review): 1 earlier run(s) by the engine that the kit did not commit: ${r1} as US-01 (not-passed). Replanned by the PM: cause: ${replan(1).cause}; feasible: ${replan(1).feasible}; change: ${replan(1).change}.`]);
  const [exec, other] = two.open.args.plan;
  for (const brief of [exec.brief, exec.verifierBrief]) {
    assert.deepEqual(taskData(brief).ranBefore, { runs, count: 1, replan: replan(1) });
    assert.match(brief, /ranBefore names the earlier runs of this ticket/);
  }
  for (const brief of [other.brief, other.verifierBrief]) { assert.equal(taskData(brief).ranBefore, undefined); assert.doesNotMatch(brief, /ranBefore|replan/); }

  const same = refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(1) }))));
  assert.equal(same?.code, 'BATCH_REFUSED'); assert.match(same.reason, new RegExp(`US-01: its replan is the one batch ${r2} froze for it`));
  assert.ok(same.reason.includes(`batches/${r2}/after.json`), same.reason);
  const changed = await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(2) })));
  assert.equal(changed.errors, undefined, JSON.stringify(changed.errors));
  assert.deepEqual(changed.tickets[0].earlierRuns, { runs: [...runs, { runId: r2, ticket: 'US-01', status: 'not-passed' }], count: 2 });
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('a ticket runs at most three times without a commit, whatever kept each run from it: the fourth filing escalates, under its id, a new id that resumes or continues it, and again after the owner\'s acknowledgement', async t => {
  const f = live(t), file = (n, extra = {}) => ticket('US-01', ['src/list/a.js'], { ...(n ? { replan: replan(n) } : {}), ...extra });
  // Run 0 passes and its batch is archived without commit, as a held batch is.
  const held = await runBatch(f, [file(0)], edits(['src/list/a.js']));
  assert.equal(abortBatch(f.common).errors, undefined); git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: held.open.runId }).errors, undefined);
  assert.match(refusal(await f.before(batchOf(file(0))))?.reason, /US-01 ran before/, 'a run that passed and was not committed needs a replan');

  const failed = [];
  for (const n of [1, 2]) failed.push((await ran(f, [file(n)], ['src/list/a.js'])).open.runId);
  const spent = [held.open.runId, ...failed];

  const exhausted = refusal(await f.before(batchOf(file(3), ticket('US-05', ['src/list/e.js']))));
  assert.equal(exhausted?.code, 'TICKET_ATTEMPTS_EXHAUSTED');
  assert.match(exhausted.reason, new RegExp(`US-01 ran 3 times by the engine without a commit: ${spent[0]} \\(passed[^)]*\\), ${spent[1]} \\(did not pass its check\\), ${spent[2]} \\(did not pass its check\\)`));
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.kind, escalation.ticket, escalation.tickets, escalation.runIds, escalation.paths], ['attempts-exhausted', 'US-01', ['US-01'], spent, []]);
  assert.ok(exhausted.reason.includes(escalation.id));
  assert.match(f.ledger(), new RegExp(`ESCALATED ${escalation.id}: ticket US-01 ran 3 times by the engine without a commit: ${spent[0]} \\(passed.*team-mode\\.mjs acknowledge ${escalation.id}`));
  const blocked = refusal(await f.before(batchOf(file(3))));
  assert.equal(blocked?.code, 'TICKET_ESCALATED'); assert.match(blocked.reason, new RegExp(escalation.id));
  const renamed = refusal(await f.before(batchOf(ticket('US-11', ['src/list/a.js'], { resume: `left/${failed[1]}/US-01.patch`, replan: replan(3) }))));
  // ADR 0012, decision 11: every open escalation blocks a ticket that resumes the saved work of a ticket it blocks, before the count is read.
  assert.equal(renamed?.code, 'TICKET_ESCALATED', 'a new id that resumes the saved patch meets the same escalation');
  assert.ok(renamed.reason.includes(escalation.id));
  const named = refusal(await f.before(batchOf(ticket('US-12', ['src/list/b.js'], { continues: 'US-01', replan: replan(3) }))));
  assert.equal(named?.code, 'TICKET_ESCALATED', 'a new id that names the ticket it continues meets the same escalation'); assert.ok(named.reason.includes(escalation.id));
  assert.equal(f.lines('reviews/escalations.jsonl').length, 1);
  const shared = await f.before(batchOf(ticket('US-05', ['src/list/a.js'])));
  assert.equal(shared.errors, undefined, 'a ticket that only shares the file goes on'); assert.equal(abortBatch(f.common).errors, undefined);

  const proposal = proposeAcknowledge({ ...f.common, id: escalation.id });
  assert.equal(acknowledgeEscalation({ ...f.common, id: escalation.id, confirm: proposal.digest, atTerminal: true }).errors, undefined);
  assert.equal((await f.before(batchOf(file(0))))?.errors?.[0]?.code, 'BATCH_REFUSED', 'acknowledged, it still needs a replan');
  const fourth = await ran(f, [file(3)], ['src/list/a.js']);
  const again = refusal(await f.before(batchOf(file(4))));
  assert.equal(again?.code, 'TICKET_ATTEMPTS_EXHAUSTED');
  const second = f.lines('reviews/escalations.jsonl')[1];
  assert.notEqual(second?.id, escalation.id); assert.deepEqual(second.runIds, [...spent, fourth.open.runId]); assert.ok(again.reason.includes(second.id));
});

test('a ticket the kit committed starts a new count when its id is filed again', async t => {
  const f = live(t);
  await ran(f, [ticket('US-01', ['src/list/a.js'])], ['src/list/a.js']);
  const done = await runBatch(f, [ticket('US-01', ['src/list/a.js'], { replan: replan(1) })], edits(['src/list/a.js']));
  codeReviewed(f);
  assert.deepEqual(f.commit().commits?.map(commit => commit.ticket), ['US-01']);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: done.open.runId }).errors, undefined);
  const fresh = await f.before(batchOf(ticket('US-01', ['src/list/a.js'])));
  assert.equal(fresh.errors, undefined, JSON.stringify(fresh.errors)); assert.deepEqual(fresh.tickets[0].earlierRuns, { runs: [], count: 0 });
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('a ticket exhausted under a new id is blocked under the id it continues too', async t => {
  const f = live(t);
  for (const n of [0, 1]) await ran(f, [ticket('US-01', ['src/list/a.js'], n ? { replan: replan(n) } : {})], ['src/list/a.js']);
  await ran(f, [ticket('US-02', ['src/list/a.js'], { continues: 'US-01', replan: replan(2) })], ['src/list/a.js']);
  assert.equal(refusal(await f.before(batchOf(ticket('US-02', ['src/list/a.js'], { continues: 'US-01', replan: replan(3) }))))?.code, 'TICKET_ATTEMPTS_EXHAUSTED');
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.ticket, escalation.tickets], ['US-02', ['US-01', 'US-02']]);
  const original = refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(3) }))));
  assert.equal(original?.code, 'TICKET_ESCALATED'); assert.match(original.reason, new RegExp(escalation.id));
  const onward = from => batchOf(ticket('US-03', ['src/list/c.js'], { continues: from, replan: replan(3) }));
  for (const from of ['US-01', 'US-02']) {
    const refused = refusal(await f.before(onward(from)));
    assert.equal(refused?.code, 'TICKET_ESCALATED', `a new id that continues ${from}`); assert.ok(refused.reason.includes(escalation.id));
  }
  const proposal = proposeAcknowledge({ ...f.common, id: escalation.id });
  assert.equal(acknowledgeEscalation({ ...f.common, id: escalation.id, confirm: proposal.digest, atTerminal: true }).errors, undefined);
  const opened = await f.before(onward('US-01')); assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('an open escalation of spent runs blocks work that continues it through a ticket that never ran, and what depends on it; a second rejection does not block by continues', t => {
  const f = live(t), entry = { id: 'ESC-1', kind: 'tokens-exhausted', ticket: 'US-02', tickets: ['US-01', 'US-02'], runIds: ['r1', 'r2'], paths: [] };
  const records = [{ id: 'r3', record: { openedAt: '2026-12-01T10:00:00.000Z', tickets: [{ id: 'US-03', paths: ['src/c.js'], continues: 'us-01' }] } }], archived = records[0].record.tickets;
  const tickets = [{ id: 'US-04', paths: ['src/d.js'], continues: 'US-03' }, { id: 'US-05', paths: ['src/e.js'], dependsOn: ['US-03'] }, { id: 'US-06', paths: ['src/f.js'], dependsOn: ['US-04'] }, { id: 'US-07', paths: ['src/g.js'] }];
  const blocked = kind => blockedTickets({ instance: f.root, tickets, archived, records, open: [{ ...entry, kind }] }).map(item => item.ticket);
  assert.deepEqual(blocked('tokens-exhausted'), ['US-04', 'US-05', 'US-06']);
  assert.deepEqual(blocked('attempts-exhausted'), ['US-04', 'US-05', 'US-06']);
  assert.deepEqual(blocked('second-rejection'), []);
});

test('an id filed again without its continues carries the runs the archives link it to; a link it froze before the kit committed it is closed', async t => {
  const f = live(t);
  for (const n of [0, 1]) await ran(f, [ticket('US-01', ['src/list/a.js'], n ? { replan: replan(n) } : {})], ['src/list/a.js']);
  await ran(f, [ticket('US-02', ['src/list/a.js'], { continues: 'US-01', replan: replan(2) })], ['src/list/a.js']);
  assert.equal(refusal(await f.before(batchOf(ticket('US-02', ['src/list/a.js'], { replan: replan(3) }))))?.code, 'TICKET_ATTEMPTS_EXHAUSTED', 'the archive holds the link: the PM need not repeat it');
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.ticket, escalation.tickets], ['US-02', ['US-01', 'US-02']]);

  const g = live(t);
  await ran(g, [ticket('US-01', ['src/list/a.js'])], ['src/list/a.js']);
  const done = await runBatch(g, [ticket('US-02', ['src/list/a.js'], { continues: 'US-01', replan: replan(1) })], edits(['src/list/a.js']));
  codeReviewed(g);
  assert.deepEqual(g.commit().commits?.map(commit => commit.ticket), ['US-02']);
  assert.equal(markNotMetered({ ...g.common, reason: 'not measured in this test', runId: done.open.runId }).errors, undefined);
  await ran(g, [ticket('US-01', ['src/list/a.js'], { replan: replan(1) })], ['src/list/a.js']);
  const fresh = await g.before(batchOf(ticket('US-02', ['src/list/b.js'])));
  assert.equal(fresh.errors, undefined, JSON.stringify(fresh.errors));
  assert.deepEqual(fresh.tickets[0].earlierRuns, { runs: [], count: 0 }, 'new work under a committed id does not inherit what the ticket it once continued did since');
  assert.equal(abortBatch(g.common).errors, undefined);
  await ran(g, [ticket('US-01', ['src/list/a.js'], { replan: replan(2) })], ['src/list/a.js']);
  assert.equal(refusal(await g.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(3) }))))?.code, 'TICKET_ATTEMPTS_EXHAUSTED');
  const apart = await g.before(batchOf(ticket('US-02', ['src/list/b.js']), ticket('US-03', ['src/list/c.js'], { dependsOn: ['US-02'] })));
  assert.equal(apart.errors, undefined, `the escalation of US-01 does not reach work under the committed id, nor what depends on it: ${JSON.stringify(apart.errors)}`);
  assert.equal(abortBatch(g.common).errors, undefined);
});

test('one half of a split keeps its own runs when the kit commits the other half', async t => {
  const f = live(t);
  for (const n of [0, 1]) await ran(f, [ticket('US-01', ['src/list/a.js', 'src/list/b.js'], n ? { replan: replan(n) } : {})], ['src/list/a.js', 'src/list/b.js']);
  // The third batch runs the two halves: the kit commits the first, and the second does not pass.
  const split = await runBatch(f, [ticket('US-01', ['src/list/a.js'], { replan: replan(2) }), ticket('US-02', ['src/list/b.js'], { continues: 'US-01', replan: replan(2) })], edits(['src/list/a.js', 'src/list/b.js']), {}, checker(2));
  assert.deepEqual(split.after.tickets.map(entry => entry.status), ['passed', 'not-passed']);
  codeReviewed(f);
  assert.deepEqual(f.commit().commits?.map(commit => commit.ticket), ['US-01']); assert.equal(saveLeftWork(f.common).errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: split.open.runId }).errors, undefined);
  assert.match(refusal(await f.before(batchOf(ticket('US-02', ['src/list/b.js'], { continues: 'US-01' }))))?.reason, /US-02 ran before/);
  const next = await f.before(batchOf(ticket('US-02', ['src/list/b.js'], { continues: 'US-01', replan: replan(3) })));
  assert.equal(next.errors, undefined, JSON.stringify(next.errors));
  assert.deepEqual(next.tickets[0].earlierRuns, { runs: [{ runId: split.open.runId, ticket: 'US-02', status: 'not-passed' }], count: 1 }, 'the committed half closes its own earlier runs, not the run of the other half');
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('a new id that resumes the saved patch of a failed ticket, at its place, as a copy or through a chain, or names it in continues, carries its count; tickets that share a file and link nothing do not', async t => {
  const f = live(t), table = 'src/table.json';
  const one = await ran(f, [ticket('US-01', ['src/list/a.js', table])], ['src/list/a.js', table]), r1 = one.open.runId, patch = `left/${r1}/US-01.patch`;
  assert.ok(existsSync(join(f.root, patch)), 'left saved the failed ticket\'s work');
  const runs = [{ runId: r1, ticket: 'US-01', status: 'not-passed' }];

  const shared = await f.before(batchOf(ticket('US-02', [table, 'src/list/b.js'])));
  assert.equal(shared.errors, undefined, 'a ticket on the shared file with no resume needs no replan'); assert.deepEqual(shared.tickets[0].earlierRuns, { runs: [], count: 0 });
  assert.equal(abortBatch(f.common).errors, undefined);

  const resumed = refusal(await f.before(batchOf(ticket('US-11', ['src/list/a.js', table], { resume: patch }))));
  assert.match(resumed?.reason, new RegExp(`US-11 ran before.*${r1} as US-01`));
  mkdirSync(join(f.root, 'handoff'), { recursive: true }); copyFileSync(join(f.root, patch), join(f.root, 'handoff/copy.patch'));
  const copied = await f.before(batchOf(ticket('US-12', ['src/list/a.js', table], { resume: 'handoff/copy.patch', replan: replan(1) })));
  assert.equal(copied.errors, undefined, JSON.stringify(copied.errors)); assert.deepEqual(copied.tickets[0].earlierRuns, { runs, count: 1 }, 'a copy is told by its bytes');
  assert.equal(abortBatch(f.common).errors, undefined); git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');

  const two = await ran(f, [ticket('US-11', ['src/list/a.js', table], { resume: patch, replan: replan(1) })], ['src/list/a.js']), r2 = two.open.runId;
  assert.deepEqual(two.open.tickets[0].earlierRuns, { runs, count: 1 });
  const chained = await f.before(batchOf(ticket('US-13', ['src/list/a.js', table], { resume: `left/${r2}/US-11.patch`, replan: replan(2) })));
  assert.equal(chained.errors, undefined, JSON.stringify(chained.errors));
  assert.deepEqual(chained.tickets[0].earlierRuns, { runs: [...runs, { runId: r2, ticket: 'US-11', status: 'not-passed' }], count: 2 }, 'the chain of resumes is followed');
  assert.equal(abortBatch(f.common).errors, undefined); git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');

  // A new id that does the work again from nothing names the ticket it continues; the links that ticket froze are followed.
  assert.match(refusal(await f.before(batchOf(ticket('US-14', ['src/list/b.js'], { continues: 'US-99' }))))?.reason, /US-14: continues names US-99, and no archived batch holds a ticket of that id/);
  assert.match(refusal(await f.before(batchOf(ticket('US-14', ['src/list/b.js'], { continues: 'US-14' }))))?.reason, /US-14: continues must name the id of the earlier ticket/);
  assert.match(refusal(await f.before(batchOf(ticket('US-14', ['src/list/b.js'], { continues: 'US-11' }))))?.reason, new RegExp(`US-14 ran before.*${r2} as US-11`));
  const named = await f.before(batchOf(ticket('US-14', ['src/list/b.js'], { continues: 'US-11', replan: replan(2) })));
  assert.equal(named.errors, undefined, JSON.stringify(named.errors));
  assert.deepEqual([named.tickets[0].continues, named.tickets[0].earlierRuns], ['US-11', { runs: [...runs, { runId: r2, ticket: 'US-11', status: 'not-passed' }], count: 2 }]);
  assert.match(again(f).at(-1), / RUNS US-14 AGAIN \(continues US-11\) \(owner spot review\): 2 earlier run/);
  assert.deepEqual(again(f).map(line => line.match(/ RUNS (\S+) AGAIN/)[1]), ['US-12', 'US-11', 'US-13', 'US-14']);
});

test('the briefs of a ticket that never ran are the briefs the kit wrote before replans existed', () => {
  const input = inputFixture({ standing: true }), { renderedBriefs } = compile(input, { standingBatch: true });
  // A standing brief says that the workers' rules files follow it; without that line each brief is the pinned one, byte for byte.
  assert.deepEqual(compile(input, { standingBatch: true }).manifest.briefDigests, {
    exec: 'sha256:9adfd37b85cab1eee21317607a50c6f98868adc4fd217bb8a12cf79b82f81b7f', check: 'sha256:5d0510f6059b4d05f2ae5d6b52ce636bed5a84331324f5def32a53f62cdb61ef' });
  const withoutRules = brief => brief.replace(`${RULES_NOTE}\n`, '');
  assert.deepEqual({ exec: bytesDigest(withoutRules(renderedBriefs.exec)), check: bytesDigest(withoutRules(renderedBriefs.check)) }, {
    exec: 'sha256:51c0ee1cd8f642fb3619202f0edc5c14d1ae2551f3166b5cfdbcd3fbaad9c310', check: 'sha256:989c2dc5d9ef82e8a6f918127ca3541e20e32c93e988569f02991049866fdf01' });
  for (const brief of Object.values(renderedBriefs)) assert.doesNotMatch(brief, /ranBefore|replan/);
});

// The settlement of an archived run as settle seals it, with what the meter read for its tickets.
const spend = (f, runId, tokens) => {
  const path = join(f.root, 'batches', runId, 'settlement.json'), { digest: _, reason, ...marked } = JSON.parse(readFileSync(path, 'utf8'));
  const body = { ...marked, stage: 'batch-settled', tickets: Object.entries(tokens).map(([id, spentTokens]) => ({ ticket: id, spentTokens })) };
  writeFileSync(path, JSON.stringify({ ...body, digest: digest(body) }));
};
const bound = f => 2 * JSON.parse(f.read('profiles/team-mode.json')).limits.authorizationPerTicket;

test('a ticket whose settled runs spent more than twice its authorization goes to the owner, under its id or one that continues it, and again after one more run', async t => {
  const f = live(t), limit = bound(f);
  const r1 = (await ran(f, [ticket('US-01', ['src/list/a.js']), ticket('US-05', ['src/list/e.js'])], ['src/list/a.js', 'src/list/e.js'])).open.runId;
  const r2 = (await ran(f, [ticket('US-02', ['src/list/a.js'], { continues: 'US-01', replan: replan(1) })], ['src/list/a.js'])).open.runId;
  const next = n => batchOf(ticket('US-02', ['src/list/a.js'], { replan: replan(n) }));
  const opens = async (batch, why) => { const opened = await f.before(batch); assert.equal(opened.errors, undefined, `${why}: ${JSON.stringify(opened.errors)}`); assert.equal(abortBatch(f.common).errors, undefined); };
  spend(f, r1, { 'US-01': limit - 1000, 'US-05': limit });
  await opens(next(2), 'a run marked not metered counts for nothing');
  spend(f, r2, { 'US-02': 1000 });
  await opens(next(2), 'twice the authorization is not over it');

  spend(f, r2, { 'US-02': 1001 });
  const over = refusal(await f.before(next(2)));
  assert.equal(over?.code, 'TICKET_TOKENS_EXHAUSTED');
  assert.ok(over.reason.includes(`US-02 spent ${limit + 1} tokens`) && over.reason.includes(`bound of ${limit}`), over.reason);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.kind, escalation.ticket, escalation.tickets, escalation.runIds, escalation.paths, escalation.spentTokens, escalation.boundTokens], ['tokens-exhausted', 'US-02', ['US-01', 'US-02'], [r1, r2], [], limit + 1, limit]);
  assert.ok(over.reason.includes(escalation.id)); assert.match(f.ledger(), new RegExp(`ESCALATED ${escalation.id}: ticket US-02 spent ${limit + 1} tokens.*team-mode\\.mjs acknowledge ${escalation.id}`));
  assert.equal(refusal(await f.before(batchOf(ticket('US-01', ['src/list/a.js'], { replan: replan(2) }))))?.code, 'TICKET_ESCALATED', 'the id it continues is blocked too');
  const onward = from => batchOf(ticket('US-03', ['src/list/c.js'], { continues: from, replan: replan(2) }));
  for (const from of ['US-01', 'US-02']) {
    const refused = refusal(await f.before(onward(from)));
    assert.equal(refused?.code, 'TICKET_ESCALATED', `a new id that continues ${from}`); assert.ok(refused.reason.includes(escalation.id));
  }
  await opens(batchOf(ticket('US-09', ['src/list/a.js'])), 'a ticket that only shares the file goes on');

  const proposal = proposeAcknowledge({ ...f.common, id: escalation.id });
  assert.equal(acknowledgeEscalation({ ...f.common, id: escalation.id, confirm: proposal.digest, atTerminal: true }).errors, undefined);
  await opens(onward('US-01'), 'acknowledged, a new id may continue the work');
  const r3 = (await ran(f, [ticket('US-02', ['src/list/a.js'], { replan: replan(2) })], ['src/list/a.js'])).open.runId;
  // The third run reaches the cap of runs as well: the owner sees both at once.
  const both = await f.before(next(3));
  assert.deepEqual(both.errors?.map(error => error.code), ['TICKET_ATTEMPTS_EXHAUSTED', 'TICKET_TOKENS_EXHAUSTED']);
  assert.ok(both.errors[1].reason.includes(`${r3} (not metered)`), both.errors[1].reason);
  assert.deepEqual(f.lines('reviews/escalations.jsonl').slice(1).map(line => [line.kind, line.runIds]), [['attempts-exhausted', [r1, r2, r3]], ['tokens-exhausted', [r1, r2, r3]]]);
});

// US-01 and US-02, which continues it, each ran once; `third` continues US-01 too.
async function siblings(f) {
  const file = 'src/list/a.js', r1 = (await ran(f, [ticket('US-01', [file])], [file])).open.runId;
  const r2 = (await ran(f, [ticket('US-02', [file], { continues: 'US-01', replan: replan(1) })], [file])).open.runId;
  return { r1, r2, third: batchOf(ticket('US-03', [file], { continues: 'US-01', replan: replan(2) })) };
}

test('a second new id that continues the same ticket counts the run of the first one', async t => {
  const f = live(t), { r1, r2, third } = await siblings(f), opened = await f.before(third);
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors)); assert.equal(abortBatch(f.common).errors, undefined);
  assert.deepEqual(opened.tickets[0].earlierRuns, { runs: [{ runId: r1, ticket: 'US-01', status: 'not-passed' }, { runId: r2, ticket: 'US-02', status: 'not-passed' }], count: 2 });
});

test('a second new id that continues the same ticket counts the tokens of the first one', async t => {
  const f = live(t), limit = bound(f), { r1, r2, third } = await siblings(f);
  spend(f, r1, { 'US-01': 1000 }); spend(f, r2, { 'US-02': limit - 999 });
  assert.equal(refusal(await f.before(third))?.code, 'TICKET_TOKENS_EXHAUSTED');
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.tickets, escalation.runIds, escalation.spentTokens], [['US-01', 'US-02'], [r1, r2], limit + 1]);
});

test('new ids that each continue the same ticket share its three runs, and so does that ticket filed again', async t => {
  const f = live(t), file = 'src/list/a.js', from = (id, n) => ticket(id, [file], { continues: 'US-01', replan: replan(n) });
  await ran(f, [ticket('US-01', [file])], [file]);
  for (const [i, id] of ['US-02', 'US-03'].entries()) await ran(f, [from(id, i + 1)], [file]);
  const fourth = refusal(await f.before(batchOf(from('US-04', 3))));
  assert.equal(fourth?.code, 'TICKET_ATTEMPTS_EXHAUSTED');
  const [escalation] = f.lines('reviews/escalations.jsonl');
  assert.deepEqual([escalation.ticket, escalation.tickets, escalation.runIds.length], ['US-03', ['US-01', 'US-02', 'US-03'], 3]);
  assert.equal(refusal(await f.before(batchOf(ticket('US-01', [file], { replan: replan(3) }))))?.code, 'TICKET_ESCALATED');
});

test('a new id whose only earlier runs are those of another continuation is replanned too', async t => {
  const f = live(t), a = 'src/list/a.js', b = 'src/list/b.js';
  const first = await ran(f, [ticket('US-08', [b]), ticket('US-01', [a], { dependsOn: ['US-08'] })], [b]);
  assert.deepEqual(first.after.tickets.map(entry => entry.status), ['not-passed', 'not-run']);
  const r2 = (await ran(f, [ticket('US-02', [a], { continues: 'US-01' })], [a])).open.runId;
  const third = extra => batchOf(ticket('US-03', [a], { continues: 'US-01', ...extra }));
  const bare = refusal(await f.before(third()));
  assert.match(bare?.reason, new RegExp(`US-03 ran before.*${r2} as US-02`)); assert.ok(bare.reason.includes(`batches/${r2}/after.json`), bare.reason);
  const opened = await f.before(third({ replan: replan(1) }));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors)); assert.equal(opened.tickets[0].earlierRuns.count, 1);
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('the halves of a split filed in one batch keep their own runs and tokens', async t => {
  const f = live(t), limit = bound(f), files = { 'US-02': 'src/list/a.js', 'US-03': 'src/list/b.js' };
  const half = (id, n) => ticket(id, [files[id]], { continues: 'US-01', replan: replan(n) });
  const r1 = (await ran(f, [ticket('US-01', Object.values(files))], Object.values(files))).open.runId;
  const two = await ran(f, [half('US-02', 1), half('US-03', 1)], Object.values(files), [1, 2]), r2 = two.open.runId;
  assert.deepEqual(two.after.tickets.map(entry => entry.status), ['not-passed', 'not-passed']);
  spend(f, r1, { 'US-01': 1000 }); spend(f, r2, { 'US-02': limit - 1000, 'US-03': limit - 1000 });
  const opened = await f.before(batchOf(half('US-02', 2), half('US-03', 2)));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors)); assert.equal(abortBatch(f.common).errors, undefined);
  assert.deepEqual(opened.tickets.map(entry => entry.earlierRuns), ['US-02', 'US-03'].map(id => ({ runs: [{ runId: r1, ticket: 'US-01', status: 'not-passed' }, { runId: r2, ticket: id, status: 'not-passed' }], count: 2 })));
});
