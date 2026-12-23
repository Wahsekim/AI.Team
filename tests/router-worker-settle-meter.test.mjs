// The settlement keeps, beside each call's tokens, what the meter read of its cache reads, its turns and its first turn.
// None of it enters the kit unit: every figure set against an authorization is the one it was before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, live, runBatch, edits, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';

const ENGINE = [11000, 6000, 12000, 7000, 5000];
// The calls' fields as settlements held them before this record, in their order, for each call of the run.
const ARCHIVED_CALLS = '[{"ticket":"TK-1","duty":"exec","attempt":1,"agentId":"wf_1-exec0","tokens":11010,"finished":true},'
  + '{"ticket":"TK-1","duty":"check","attempt":1,"agentId":"wf_1-check0","tokens":6010,"finished":true},'
  + '{"ticket":"TK-2","duty":"exec","attempt":1,"agentId":"wf_1-exec1","tokens":12010,"finished":true},'
  + '{"ticket":"TK-2","duty":"check","attempt":1,"agentId":"wf_1-check1","tokens":7010,"finished":true},'
  + '{"ticket":null,"duty":"guard","attempt":null,"agentId":"wf_1-guard","tokens":5010,"finished":true}]';
const OLD_KEYS = ['ticket', 'duty', 'attempt', 'agentId', 'tokens', 'finished'];
const archivedPart = settled => JSON.stringify(settled.calls.map(call => Object.fromEntries(OLD_KEYS.map(key => [key, call[key]]))));
// The figures of two runs of the same batch: their digests differ, since each run has an id of its own.
const figures = ({ tickets, run, ticketRecords }) => JSON.stringify({ tickets, run: [run.authorizedTokens, run.ticketTokens, run.guardianTokens, run.totalTokens, run.runGate],
  ledgers: ticketRecords.map(entry => entry.ledger.events.map(event => [event.type, event.harnessTokens, event.uniqueMessages, event.finished])) });

async function settled(t, change = meter => meter) {
  const f = live(t), paths = ['src/a.js', 'src/b.js'];
  const { open, guardianBrief } = await runBatch(f, paths.map((path, i) => ticket(`TK-${i + 1}`, [path])), edits(paths));
  const record = settleBatch({ ...f.common, meter: change(withRow(meterOf({ ...f, open, guardianBrief }, ENGINE), codeReviewed(f))), rules: loadRetryRules(f.common) });
  assert.equal(record.errors, undefined, JSON.stringify(record.errors));
  return record;
}

test('a meter that reads the first turn settles each call with its cache reads, turns and first turn apart from its tokens', async t => {
  const record = await settled(t);
  assert.equal(archivedPart(record), ARCHIVED_CALLS, 'the fields settlements held before keep their values, byte for byte');
  assert.deepEqual(record.calls.map(call => [call.cacheReadTokens, call.turns, call.firstTurn]),
    ENGINE.map(create => [0, 1, { input: 10, cacheCreate: create, cacheRead: 0, output: 100 }]));
  assert.deepEqual(record.tickets.map(entry => [entry.ticket, entry.spentTokens]), [['TK-1', 17020], ['TK-2', 19020]], 'the authorization is compared in the kit unit only');
});

test('a meter from before the first turn was read still settles: the first turn is null, never 0, and the figures are the same', async t => {
  const strip = meter => ({ ...meter, subagents: meter.subagents.map(({ firstTurn, toolCalls, ...row }) => row) });
  const [older, newer] = [await settled(t, strip), await settled(t)];
  assert.equal(archivedPart(older), ARCHIVED_CALLS);
  assert.deepEqual(older.calls.map(call => call.firstTurn), ENGINE.map(() => null));
  assert.deepEqual(older.calls.map(call => [call.cacheReadTokens, call.turns]), ENGINE.map(() => [0, 1]), 'cache reads and turns were in every meter row');
  assert.equal(figures(older), figures(newer), 'tickets, run and ledgers settle alike whatever the meter adds');
  const heavy = await settled(t, meter => ({ ...meter, subagents: meter.subagents.map(row => ({ ...row, cacheRead: 1_000_000, firstTurn: { ...row.firstTurn, cacheRead: 400_000 } })) }));
  assert.deepEqual(heavy.calls.map(call => [call.cacheReadTokens, call.firstTurn.cacheRead]), ENGINE.map(() => [1_000_000, 400_000]));
  assert.equal(figures(heavy), figures(newer), 'a million cache reads a call change no ticket, run or ledger figure');
  const noReads = await settled(t, meter => ({ ...meter, subagents: meter.subagents.map(({ cacheRead, firstTurn, ...row }) => row) }));
  assert.deepEqual(noReads.calls.map(call => call.cacheReadTokens), ENGINE.map(() => null), 'a row without cache reads leaves them unknown');
});
