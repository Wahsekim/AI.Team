// Settle writes the batch's own problems into the findings register, found by the system (docs/findings.md, "Written by settle").
// Synthetic records only: the ids, paths, rules and texts below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { SETTLE_FILE } from '../src/router-worker/batch-files.mjs';
import { readFindings, updateFindings, addFinding } from '../src/findings/store.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, live, engineRun, edits, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';

// Exec and check of the two tickets, then the Guardian.
const ENGINE = [11000, 6000, 12000, 7000, 5000];
const PATHS = ['src/a.js', 'src/b.js'];
const at = '2026-12-01T10:00:00.000Z';
// The Guardian's audit with one flag that reports a problem without holding the commits, so the kit still runs the checks.
const flagged = () => ({ runawayDetected: false, missedHaltRisk: true, budgetGateCorrect: true, droppedFixRetest: false, verdict: 'main-session-action-required', findings: ['a halt was missed'], newPatternCandidates: [] });
// The kit's run of the confirmed commands at after: `pwd` fails, twice.
const failingPwd = args => args.commands.map(command => ({ command, exit: command === 'pwd' ? 1 : 0, timedOut: false, outputDigest: 'sha256:run', tail: 'output' }));

async function closed(t, { guardian, run } = {}) {
  const f = live(t), rules = loadRetryRules(f.common);
  const { open, result, guardianBrief } = await engineRun(f, PATHS.map((path, i) => ticket(`TK-${i + 1}`, [path])), edits(PATHS), {}, guardian ? { guardian } : {});
  const after = afterBatch({ ...f.common, result, ...(run ? { run } : {}) });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  // A batch a finding held is not reviewed.
  const meter = withRow(meterOf({ ...f, open, guardianBrief }, ENGINE), ...(after.holdAll ? [] : [codeReviewed(f)]));
  const done = record => { assert.equal(record.errors, undefined, JSON.stringify(record.errors)); return record; };
  const jsonl = (name, rows) => { mkdirSync(join(f.root, 'reviews'), { recursive: true }); appendFileSync(join(f.root, 'reviews', name), rows.map(row => JSON.stringify(row) + '\n').join('')); };
  return { f, open, jsonl, register: () => readFindings(f.root).items,
    settle: () => settleBatch({ ...f.common, meter, rules }), settled: () => done(settleBatch({ ...f.common, meter, rules })),
    mark: () => done(markNotMetered({ ...f.common, reason: 'transcripts gone' })) };
}
const finding = (runId, reviewer, ticketId, id, result, rule = 'no-secret-in-log') => ({ runId, reviewer, briefAttempt: 1, ticket: ticketId, id, rule, file: 'src/a.js', line: 3,
  summary: `${id} summary`, result, ...(result === 'escalated' ? { rationale: { summary: `${id} summary`, reason: 'it stands' } } : {}), at });
const outcome = (runId, reviewer, ticketId, kind) => ({ ticket: ticketId, runId, reviewer, outcome: kind, at });
// The review history of a batch: TK-1 rejected by security, TK-2 held for the owner by architect; a withdrawn finding and another batch's are no problem of this one.
const reviewed = (b, runId) => {
  b.jsonl('findings.jsonl', [finding(runId, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), finding(runId, 'architect', 'TK-2', 'A-TK-2-1', 'escalated'),
    finding(runId, 'security', 'TK-2', 'S-TK-2-1', 'withdrawn'), finding('rw-other', 'security', 'TK-9', 'S-TK-9-1', 'accepted-by-author')]);
  b.jsonl('tickets.jsonl', [outcome(runId, 'security', 'TK-1', 'rejected'), outcome(runId, 'architect', 'TK-2', 'held-for-owner')]);
};
const sources = items => items.map(item => item.firstSeen.ref).sort();
const shape = items => items.map(({ id: _id, recordedAt: _at, ...rest }) => rest).sort((a, b) => a.firstSeen.ref.localeCompare(b.firstSeen.ref));
const expected = runId => [`${runId} check pwd`, `${runId} guardian missedHaltRisk`, `${runId} review TK-1 security S-TK-1-1`, `${runId} review TK-2 architect A-TK-2-1`].sort();

test('settle adds each rejected or held review finding, each failed check and each Guardian flag of its batch, found by the system, and says how many', async t => {
  const b = await closed(t, { guardian: flagged, run: failingPwd });
  reviewed(b, b.open.runId);
  const record = b.settled();
  const items = b.register();
  assert.deepEqual(sources(items), expected(b.open.runId));
  assert.ok(items.every(item => item.foundBy === 'system' && item.firstSeen.kind === 'settlement' && item.detection === null && item.adoptions.length === 0), JSON.stringify(items));
  assert.match(items.find(item => item.firstSeen.ref.endsWith('S-TK-1-1')).title, new RegExp(`${b.open.runId}.*security rejected TK-1.*S-TK-1-1`));
  assert.match(items.find(item => item.firstSeen.ref.endsWith('A-TK-2-1')).title, new RegExp(`${b.open.runId}.*architect held TK-2 for the owner.*A-TK-2-1`));
  assert.match(items.find(item => item.firstSeen.ref.endsWith('check pwd')).title, /the check pwd failed at after \(exit 1\).*TK-1, TK-2/);
  assert.match(items.find(item => item.firstSeen.ref.endsWith('missedHaltRisk')).title, /the Guardian flagged missedHaltRisk/);
  assert.deepEqual(record.register, { found: 4, added: 4 });
});

test('a settle that runs again is refused and adds nothing; one resumed after a stop before its record was kept adds nothing either', async t => {
  const b = await closed(t, { guardian: flagged, run: failingPwd });
  reviewed(b, b.open.runId);
  b.settled();
  const first = b.register();
  assert.match(b.settle().errors[0].reason, /already settled/);
  assert.deepEqual(b.register(), first, 'a second settle is refused before it reads the register');
  rmSync(join(b.f.root, SETTLE_FILE));
  const resumed = b.settled();
  assert.deepEqual(b.register(), first, 'every source is already in the register by its firstSeen');
  assert.deepEqual(resumed.register, { found: 4, added: 0 });
});

test('without HIGH findings of the batch, each rejected or held outcome line is one finding; a review not obtained is none', async t => {
  const b = await closed(t);
  const runId = b.open.runId;
  b.jsonl('tickets.jsonl', [outcome(runId, 'security', 'TK-1', 'rejected'), outcome(runId, 'architect', 'TK-2', 'held-for-owner'), outcome(runId, 'architect', 'TK-1', 'not-obtained'),
    outcome('rw-other', 'security', 'TK-9', 'rejected')]);
  const record = b.settled();
  assert.deepEqual(sources(b.register()), [`${runId} review TK-1 security`, `${runId} review TK-2 architect`]);
  assert.deepEqual(record.register, { found: 2, added: 2 });
});

test('a clean batch adds nothing and leaves no register behind', async t => {
  const b = await closed(t);
  const record = b.settled();
  assert.deepEqual(record.register, { found: 0, added: 0 });
  assert.deepEqual(b.register(), []);
});

test('a batch marked not metered adds the same entries as one settled with its meter', async t => {
  const metered = await closed(t, { guardian: flagged, run: failingPwd }), marked = await closed(t, { guardian: flagged, run: failingPwd });
  reviewed(metered, metered.open.runId); reviewed(marked, marked.open.runId);
  metered.settled();
  const record = marked.mark();
  assert.deepEqual(sources(marked.register()), expected(marked.open.runId));
  const strip = (items, runId) => shape(items).map(item => JSON.parse(JSON.stringify(item).replaceAll(runId, 'RUN')));
  assert.deepEqual(strip(marked.register(), marked.open.runId), strip(metered.register(), metered.open.runId));
  assert.deepEqual(record.register, { found: 4, added: 4 });
});

test('a register that cannot be written costs no settlement: the problem is recorded in its place', async t => {
  const b = await closed(t, { guardian: flagged, run: failingPwd });
  writeFileSync(join(b.f.root, 'findings.json'), '{ not json');
  const record = b.settled();
  assert.equal(record.stage, 'batch-settled');
  assert.equal(record.register.added, null);
  assert.equal(record.register.found, 2);
  assert.match(record.register.problem, /findings\.json/);
  const line = b.f.ledger().split('\n').find(entry => entry.includes(` BATCH ${b.open.runId} SETTLED `));
  assert.match(line, /; findings register not written \(2 found\): findings\.json/);
});

test('a batch marked not metered whose register cannot be written names the failed write in its ledger line', async t => {
  const b = await closed(t, { guardian: flagged, run: failingPwd });
  writeFileSync(join(b.f.root, 'findings.json'), '{ not json');
  const record = b.mark();
  assert.equal(record.register.added, null);
  const line = b.f.ledger().split('\n').find(entry => entry.includes(` BATCH ${b.open.runId} NOT METERED `));
  assert.match(line, /; findings register not written \(2 found\): findings\.json/);
});

test('a written register is not named in the ledger line', async t => {
  const b = await closed(t, { guardian: flagged, run: failingPwd });
  b.settled();
  assert.doesNotMatch(b.f.ledger(), /findings register/);
});

test('the same finding id in two brief attempts is two findings, each with its own ref', async t => {
  const b = await closed(t), runId = b.open.runId;
  b.jsonl('findings.jsonl', [finding(runId, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), { ...finding(runId, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), briefAttempt: 2 }]);
  const record = b.settled();
  assert.deepEqual(record.register, { found: 2, added: 2 });
  const refs = sources(b.register());
  assert.equal(new Set(refs).size, 2, JSON.stringify(refs));
  assert.ok(refs.includes(`${runId} review TK-1 security S-TK-1-1`), 'the first attempt keeps the ref it had');
});

test('one finding written twice, its id in another case, and an outcome written twice are each one finding', async t => {
  const b = await closed(t), runId = b.open.runId;
  b.jsonl('findings.jsonl', [finding(runId, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), finding(runId, 'security', 'TK-1', 's-tk-1-1', 'accepted-by-author')]);
  assert.deepEqual(b.settled().register, { found: 1, added: 1 });
  assert.deepEqual(sources(b.register()), [`${runId} review TK-1 security S-TK-1-1`]);
  const c = await closed(t), other = c.open.runId;
  c.jsonl('tickets.jsonl', [outcome(other, 'security', 'TK-1', 'rejected'), outcome(other, 'security', 'TK-1', 'rejected')]);
  assert.deepEqual(c.settled().register, { found: 2, added: 1 });
  assert.deepEqual(sources(c.register()), [`${other} review TK-1 security`]);
});

test('a later attempt\'s finding an older kit registered without its attempt is not registered again; with two attempts of one id the new refs are used', async t => {
  const legacy = (b, runId) => updateFindings(b.f.root, before => ({ record: addFinding(before, { title: `Batch ${runId}: security rejected TK-1 on S-TK-1-1 (no-secret-in-log): S-TK-1-1 summary`,
    foundBy: 'system', firstSeen: { kind: 'settlement', ref: `${runId} review TK-1 security S-TK-1-1` }, detection: null }, at).record, said: null }));
  const second = runId => ({ ...finding(runId, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), briefAttempt: 2 });
  const b = await closed(t), runId = b.open.runId;
  legacy(b, runId);
  b.jsonl('findings.jsonl', [second(runId)]);
  assert.deepEqual(b.settled().register, { found: 1, added: 0 });
  assert.deepEqual(sources(b.register()), [`${runId} review TK-1 security S-TK-1-1`]);
  const c = await closed(t), other = c.open.runId;
  legacy(c, other);
  c.jsonl('findings.jsonl', [finding(other, 'security', 'TK-1', 'S-TK-1-1', 'accepted-by-author'), second(other)]);
  assert.deepEqual(c.settled().register, { found: 2, added: 1 });
  assert.deepEqual(sources(c.register()), [`${other} review TK-1 security S-TK-1-1`, `${other} review TK-1 security attempt 2 S-TK-1-1`]);
});
