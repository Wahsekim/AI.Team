// ADR 0010, note of 2026-12-27: the earlier runs of a ticket are those of its whole piece of work, whichever way the links lead.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesDigest, digest } from '../src/loop/contracts.mjs';
import { checkRunsAgain } from '../src/router-worker/batch-admission.mjs';
import { earlierRuns } from '../src/router-worker/earlier-runs.mjs';

// `batches`: per archived batch, oldest first, its tickets as filed; `ran: false` was not run, `committed` was committed.
// Returns, for a ticket filed now, what earlierRuns gives and its runs as `<batch>:<ticket>`.
function team(t, batches) {
  const instance = mkdtempSync(join(tmpdir(), 'rw-tree-')); t.after(() => rmSync(instance, { recursive: true, force: true }));
  const put = (path, value) => { mkdirSync(join(instance, path, '..'), { recursive: true }); writeFileSync(join(instance, path), value); };
  const archived = batches.map((tickets, i) => {
    const id = `rw-${i}`;
    put(`batches/${id}/after.json`, JSON.stringify({ tickets: tickets.map(entry => ({ id: entry.id, status: entry.ran === false ? 'not-run' : entry.committed ? 'passed' : 'not-passed' })) }));
    put(`batches/${id}/commit.json`, JSON.stringify({ commits: tickets.filter(entry => entry.committed).map(entry => ({ ticket: entry.id })) }));
    for (const entry of tickets) put(`left/${id}/${entry.id}.patch`, `work of ${entry.id} in ${id}\n`);
    return { id, record: { openedAt: `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`, tickets: tickets.map(({ ran, committed, ...entry }) => entry) } };
  });
  return (ticket, resume = null) => { const found = earlierRuns(instance, archived)(ticket, resume); return { ...found, instance, seen: found.runs.map(run => `${run.runId.slice(3)}:${run.ticket}`) }; };
}
const patch = (batch, id) => ({ patch: `left/rw-${batch}/${id}.patch`, digest: bytesDigest(Buffer.from(`work of ${id} in rw-${batch}\n`)) });
const copy = (batch, id) => ({ ...patch(batch, id), patch: 'handoff/copy.patch' });

test('siblings are counted over each kind of link, and a chain counts as it did', t => {
  assert.deepEqual(team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A' }]])({ id: 'C', continues: 'a' }).seen, ['0:A', '1:B'], 'continues, compared without case');
  assert.deepEqual(team(t, [[{ id: 'A' }], [{ id: 'B', resume: patch(0, 'A') }]])({ id: 'C' }, patch(0, 'A')).seen, ['0:A', '1:B'], 'a resumed patch');
  assert.deepEqual(team(t, [[{ id: 'A' }], [{ id: 'B', resume: copy(0, 'A') }]])({ id: 'C', continues: 'A' }).seen, ['0:A', '1:B'], 'a copy of a saved patch');
  assert.deepEqual(team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A' }]])({ id: 'A' }).seen, ['0:A', '1:B'], 'the same id filed again');
  assert.deepEqual(team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A' }]])({ id: 'C', continues: 'B' }).seen, ['0:A', '1:B'], 'a chain');
});

test('a sibling is reached through any number of links, and through a ticket that never ran', t => {
  const runsOf = team(t, [[{ id: 'A', ran: false }], [{ id: 'B', continues: 'A' }], [{ id: 'D', continues: 'B' }], [{ id: 'E', continues: 'D' }], [{ id: 'X' }]]);
  const found = runsOf({ id: 'C', continues: 'A' });
  assert.deepEqual(found.seen, ['1:B', '2:D', '3:E']); assert.equal(found.count, 3); assert.equal(found.every.length, 3);
  assert.deepEqual(runsOf({ id: 'X' }).seen, ['4:X'], 'work no link reaches is not counted');
});

test('a commit closes the runs of its own ticket and the links to and from it, and no others', t => {
  const landed = team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A' }], [{ id: 'D', continues: 'B' }], [{ id: 'B', committed: true }]]);
  assert.deepEqual(landed({ id: 'C', continues: 'A' }).seen, ['0:A'], 'the committed branch, and what hangs on it alone, is closed; the run of A still counts');
  assert.deepEqual(landed({ id: 'B' }).seen, [], 'a committed id filed again is new work');

  const open = team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A', committed: true }], [{ id: 'D', continues: 'A' }]]);
  assert.deepEqual(open({ id: 'C', continues: 'A' }).seen, ['0:A', '2:D'], 'the branch that was not committed counts beside the one that was');

  const root = team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A' }], [{ id: 'A', committed: true }], [{ id: 'D', continues: 'A' }]]);
  assert.deepEqual(root({ id: 'C', continues: 'A' }).seen, ['3:D'], 'what continued A before its commit is another piece of work');
  assert.deepEqual(root({ id: 'B' }).seen, ['1:B']);
});

const A = { id: 'A' }, B = { id: 'B', continues: 'A' }, C = { id: 'C', continues: 'A' };

test('the halves of a split filed in one batch do not count each other, nor what continues the other', t => {
  const split = team(t, [[A], [B, C]]);
  for (const [half, seen] of [[B, ['0:A', '1:B']], [{ id: 'B' }, ['0:A', '1:B']], [C, ['0:A', '1:C']]]) {
    const found = split(half);
    assert.deepEqual([found.seen, found.count, found.every.map(run => run.ticket)], [seen, 2, ['A', half.id]]);
  }
  assert.deepEqual(split({ id: 'A' }).seen, ['0:A', '1:B', '1:C'], 'the ticket that was split counts both');

  const later = team(t, [[A], [B, C], [{ id: 'C2', continues: 'C' }], [C], [{ id: 'B2', continues: 'B' }]]);
  assert.deepEqual(later(B).seen, ['0:A', '1:B', '4:B2'], 'a later filing of the other half alone does not join them');
  assert.deepEqual(later({ id: 'B2' }).seen, ['0:A', '1:B', '4:B2'], 'what continues a half is apart from the other half too');
  assert.deepEqual(later({ id: 'C2' }).seen, ['0:A', '1:C', '2:C2', '3:C']);
  assert.deepEqual(later({ id: 'N', continues: 'B' }, patch(1, 'C')).seen, ['0:A', '1:B', '1:C', '2:C2', '3:C', '4:B2'], 'a ticket that takes up both halves counts both');
});

test('continuations filed in different batches share one count, and a ticket filed with neither half counts both', t => {
  assert.deepEqual(team(t, [[A], [B], [C]])(B).seen, ['0:A', '1:B', '2:C']);
  const mixed = team(t, [[A], [B], [B, C]]);
  assert.deepEqual(mixed({ id: 'D', continues: 'A' }).seen, ['0:A', '1:B', '2:B', '2:C']);
  assert.deepEqual(mixed(C).seen, ['0:A', '2:C'], 'one batch that filed both is enough to tell them apart');
  assert.deepEqual(team(t, [[A], [B, C], [{ id: 'D', continues: 'A' }]])(B).seen, ['0:A', '1:B', '2:D'], 'a third one filed later counts for each half');
});

test('two tickets that resume the same saved patch in one batch are halves too', t => {
  const from = (id, resume) => ({ id, resume });
  const split = team(t, [[A], [from('B', patch(0, 'A')), from('C', copy(0, 'A')), { id: 'D', continues: 'A' }]]);
  for (const id of ['B', 'C', 'D']) assert.deepEqual(split({ id }).seen, ['0:A', `1:${id}`]);
});

test('a ticket filed again beside one that takes it up is a half of that split, and so is what continues it', t => {
  for (const [what, again] of [['under its id alone', A], ['resuming its own patch', { id: 'A', resume: patch(0, 'A') }]]) {
    const split = team(t, [[A], [again, B]]);
    assert.deepEqual([split({ id: 'A' }).seen, split({ id: 'A' }).count], [['0:A', '1:A'], 2], what);
    assert.deepEqual(split({ id: 'B' }).seen, ['0:A', '1:A', '1:B'], 'the half under the new id counts the line it continues, as it did');
    assert.deepEqual(split({ id: 'D', continues: 'A' }).seen, ['0:A', '1:A'], 'what continues the half that kept the id is apart from the other half');
  }
  assert.deepEqual(team(t, [[A], [A, B], [B]])({ id: 'A' }).seen, ['0:A', '1:A'], 'a later filing of the other half alone does not join them');
});

test('halves whose split a commit closed are told apart by the filings since that commit only', t => {
  const found = team(t, [[A], [B, C], [{ ...B, committed: true }], [B]])(C);
  assert.deepEqual(found.seen, ['0:A', '1:C', '3:B']);
});

test('the replan, the origin and the runs a check-only ticket is judged by stay those of the ticket\'s own line', t => {
  const origin = { scan: 's', candidate: 'C-1' }, own = { cause: 'own', feasible: 'f', change: 'c' }, other = { ...own, cause: 'sibling' };
  const found = team(t, [[{ id: 'A' }], [{ id: 'B', continues: 'A', replan: own }], [{ id: 'D', continues: 'A', replan: other, origin }]])({ id: 'B' });
  assert.deepEqual(found.seen, ['0:A', '1:B', '2:D']);
  assert.deepEqual([found.line.map(run => run.ticket), found.replan, found.origin], [['A', 'B'], own, undefined]);
});

test('an unreadable saved patch does not stop the count of a ticket that needs no patch read', { skip: process.getuid?.() === 0 }, t => {
  const runsOf = team(t, [[{ id: 'A' }], [{ id: 'B', resume: patch(0, 'A') }], [{ id: 'X' }]]), other = join(runsOf({ id: 'N' }).instance, 'left/rw-2/X.patch');
  chmodSync(other, 0o000); t.after(() => { try { chmodSync(other, 0o600); } catch { /* the team was removed first */ } });
  assert.deepEqual(runsOf({ id: 'N' }).seen, []); assert.deepEqual(runsOf({ id: 'C', continues: 'A' }).seen, ['0:A', '1:B']);
});

test('the settlement of a run is read once however many filed tickets count it, and each ticket is charged its own spend', t => {
  const runsOf = team(t, [[{ id: 'A' }, { id: 'B' }], [{ id: 'A' }]]), filed = [{ id: 'C', continues: 'A' }, { id: 'D', continues: 'A' }, { id: 'E', continues: 'B' }], ran = filed.map(ticket => runsOf(ticket)), { instance } = ran[0];
  const settled = (id, tickets) => { const body = { stage: 'batch-settled', runId: id, tickets }; writeFileSync(join(instance, 'batches', id, 'settlement.json'), JSON.stringify({ ...body, digest: digest(body) })); };
  settled('rw-0', [{ ticket: 'A', spentTokens: 150 }, { ticket: 'B', spentTokens: 7 }]); settled('rw-1', [{ ticket: 'A', spentTokens: 151 }]);
  const real = fs.readFileSync, reads = []; let refused;
  fs.readFileSync = (path, ...rest) => { if (String(path).endsWith('settlement.json')) reads.push(String(path).split('/').at(-2)); return real(path, ...rest); }; syncBuiltinESMExports();
  try { checkRunsAgain(instance, filed, ran, { authorizationPerTicket: 150 }); } catch (error) { refused = error; } finally { fs.readFileSync = real; syncBuiltinESMExports(); }
  assert.match(refused?.message ?? '', /Ticket C spent 301 tokens .*Ticket D spent 301 tokens /); assert.doesNotMatch(refused.message, /Ticket E/);
  assert.deepEqual(reads.sort(), ['rw-0', 'rw-1']);
});
