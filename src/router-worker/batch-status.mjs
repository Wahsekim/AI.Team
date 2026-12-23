import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE, BATCH_FILE, AFTER_FILE, RETURN_FILE, SETTLE_FILE, plain } from './batch-files.mjs';
import { readArchive, trusted, committedOf, committedUnverified } from './measures.mjs';
import { deliveryOf, DELIVERY_FILE, STATES } from './batch-deliver.mjs';

// The status of one batch in four parts, read from its sealed records (batch-reference.md, "The status of a batch"). Reads only.
// { runId, open, tickets: { state: known, outcomes: [{ ticket, outcome, reason? }] }, tree: { state: verified | not-verified (reason, exception?) | nothing-committed | open },
//   metering: { state: metered | not-metered (reason) | not-settled }, delivery: { state: committed (committed, of, step) | aborted (commitsMade, step) | open } }; each part may be { state: unknown, reason }.
// `step` is the last line of the batch's delivery record: { state, ref?, recordedAt }, null with none, or { problem } when the record was changed.
const ARCHIVED = { batch: 'batch.json', after: 'after.json', result: 'return.json', settlement: 'settlement.json', commit: 'commit.json', abandoned: 'abandoned.json' };
// The batch still open in the instance root: its records under their names there; it has no commit or abandoned record yet.
const OPEN = { batch: BATCH_FILE, after: AFTER_FILE, result: RETURN_FILE, settlement: SETTLE_FILE };

const unknown = reason => ({ state: 'unknown', reason });
// A record can be sealed and still not be what the kit writes: its part then reads unknown, and status never stops on it.
const isText = value => typeof value === 'string', listOf = (list, fits) => Array.isArray(list) && list.every(fits), heldFits = record => record.held === undefined || listOf(record.held, entry => isText(entry?.ticket));
const SHAPES = { batch: record => listOf(record.tickets, ticket => isText(ticket?.id)), after: record => listOf(record.tickets, ticket => isText(ticket?.id) && isText(ticket?.status)),
  commit: record => listOf(record.commits, entry => isText(entry?.ticket)) && heldFits(record), abandoned: record => listOf(record.commitsMade, isText) && heldFits(record) };
const misshapen = kept => Object.keys(SHAPES).find(key => kept[key] && !SHAPES[key](kept[key]));
function absent(run, key) {
  const file = (run.open ? OPEN : ARCHIVED)[key], state = run.records[key]?.state;
  return state === 'missing' ? `${file} is missing` : state === 'unreadable' ? `${file} cannot be read` : `${file} is damaged: not intact or not bound to this batch`;
}
const noOutcome = run => run.records.commit.state !== 'missing' ? absent(run, 'commit') : run.records.abandoned.state !== 'missing' ? absent(run, 'abandoned')
  : 'commit.json and abandoned.json are both missing';

function ticketsOf(run, kept) {
  if (!kept.after) return unknown(absent(run, 'after'));
  const committed = new Set(committedOf(kept) ?? []), holds = (kept.commit ?? kept.abandoned)?.held;
  const held = new Map((holds ?? []).map(entry => [entry.ticket, entry.reason]));
  const outcomeOf = ({ id, status, workerStatus, verificationStatus }) => committed.has(id) ? { ticket: id, outcome: 'committed' }
    : held.has(id) ? { ticket: id, outcome: 'held', reason: held.get(id) }
      : status === 'not-passed' ? { ticket: id, outcome: status, reason: `worker ${workerStatus}, verification ${verificationStatus}` } : { ticket: id, outcome: status };
  return { state: 'known', outcomes: kept.after.tickets.map(outcomeOf) };
}

function treeOf(run, kept) {
  if (run.open) return { state: 'open' };
  if (kept.commit) {
    const { verification } = kept.commit;
    if (!kept.commit.commits.length) return { state: 'nothing-committed' };
    if (verification?.committedTree === 'verified') return { state: 'verified' };
    return committedUnverified(kept) ? { state: 'not-verified', reason: verification.reason, ...(typeof verification.exception === 'string' ? { exception: verification.exception } : {}) }
      : unknown('commit.json records no verification of the committed tree');
  }
  if (kept.abandoned) return committedOf(kept).length ? unknown('the batch was aborted after commits were made; only commit.json records whether a committed tree was verified') : { state: 'nothing-committed' };
  return unknown(noOutcome(run));
}

function meteringOf(run, kept) {
  if (kept.settlement) return kept.settlement.stage === 'batch-settled' ? { state: 'metered' } : { state: 'not-metered', reason: kept.settlement.reason };
  return run.records.settlement.state === 'missing' ? { state: 'not-settled' } : unknown(absent(run, 'settlement'));
}

const stepOf = ({ last, broken, unreadable }) => unreadable ? { problem: `${DELIVERY_FILE} cannot be read` } : broken || (last && !STATES.includes(last.state)) ? { problem: `${DELIVERY_FILE} was changed: a line is not intact or not of this batch` }
  : last ? { state: last.state, ...(last.ref ? { ref: last.ref } : {}), recordedAt: last.recordedAt } : null;
function deliveredOf(run, kept, log) {
  if (run.open) return { state: 'open' };
  if (kept.commit) return { state: 'committed', committed: kept.commit.commits.length, of: (kept.batch ?? kept.after)?.tickets.length ?? null, step: stepOf(log) };
  if (kept.abandoned) return { state: 'aborted', commitsMade: kept.abandoned.commitsMade, step: stepOf(log) };
  return unknown(noOutcome(run));
}

// `run`: one run as readArchive yields it, or as readOpenBatch reads the batch still open. `log`: its delivery record, as deliveryOf reads it.
export function batchStatus(run, log = { last: null }) {
  const kept = trusted(run), odd = misshapen(kept);
  if (odd) { const part = unknown(`${(run.open ? OPEN : ARCHIVED)[odd]} does not have the shape the kit writes`); return { runId: run.runId, open: run.open === true, tickets: part, tree: part, metering: meteringOf(run, kept), delivery: part }; }
  return { runId: run.runId, open: run.open === true, tickets: ticketsOf(run, kept), tree: treeOf(run, kept), metering: meteringOf(run, kept), delivery: deliveredOf(run, kept, log) };
}

const load = path => {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (error) { return { state: error?.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  try { return { state: 'read', value: JSON.parse(text) }; } catch { return { state: 'unreadable' }; }
};
// The batch still open in the instance root, in readArchive's shape; null when none is.
export function readOpenBatch(instance) {
  const records = { ...Object.fromEntries(Object.entries(OPEN).map(([key, file]) => [key, load(join(instance, file))])), commit: { state: 'missing' }, abandoned: { state: 'missing' } };
  return records.batch.state === 'missing' ? null : { runId: records.batch.value?.runId ?? null, open: true, records };
}

// deliveryOf reads a record it cannot open as empty, and stops on a line no digest can be taken of.
function logOf(instance, runId) {
  try { readFileSync(join(instance, ARCHIVE, runId, DELIVERY_FILE)); } catch (error) { return error?.code === 'ENOENT' ? { last: null } : { unreadable: true }; }
  try { return deliveryOf(instance, runId); } catch { return { broken: true }; }
}

// The run named, or the latest: the batch still open, else the archived batch opened last. The records a close leaves in the root until
// its cleanup do not make an archived batch open.
export function runOf(instance, runId) {
  const archived = readArchive(instance), left = readOpenBatch(instance), open = left && archived.some(run => run.runId === left.runId) ? null : left;
  // A batch whose records cannot be read sorts first, so it stops only itself.
  const openedAt = run => { try { const at = trusted(run).batch?.openedAt; return isText(at) ? at : ''; } catch { return ''; } };
  const latest = () => open ?? [...archived].sort((a, b) => openedAt(a).localeCompare(openedAt(b)) || a.runId.localeCompare(b.runId)).at(-1);
  const run = runId === undefined ? latest() : [...archived, ...(open ? [open] : [])].find(entry => entry.runId === runId);
  return run ? { run, log: run.open ? { last: null } : logOf(instance, run.runId) } : { problem: `No batch${runId === undefined ? '' : ` ${plain(runId)}`} is archived in ${ARCHIVE}/ or open in the instance root` };
}

const unknownLine = part => `unknown (${plain(part.reason)})`;
const stepLine = step => step === null ? 'no delivery step recorded' : step.problem ? `unknown (${step.problem})` : `${plain(step.state)}${step.ref ? ` on ${plain(step.ref)}` : ''} at ${plain(step.recordedAt)}`;
const LINES = {
  tree: { verified: () => 'verified', 'nothing-committed': () => 'nothing committed', open: () => 'not committed yet', unknown: unknownLine,
    'not-verified': part => `not verified (${plain(part.reason)}), ${part.exception === undefined ? 'no exception' : `exception: ${plain(part.exception)}`}` },
  metering: { metered: () => 'settled and metered', 'not-metered': part => `settled as not metered (${plain(part.reason)})`, 'not-settled': () => 'not settled yet', unknown: unknownLine },
  delivery: { committed: part => `committed ${part.committed} of ${part.of ?? '?'} tickets; ${stepLine(part.step)}`, open: () => 'still open', unknown: unknownLine,
    aborted: part => `aborted, ${part.commitsMade.length ? `commits made: ${part.commitsMade.map(plain).join(', ')}` : 'no commit made'}; ${stepLine(part.step)}` },
};
// The tickets grouped by outcome, in the order the records give them.
function ticketLine(part) {
  if (part.state === 'unknown') return unknownLine(part);
  if (!part.outcomes.length) return 'none';
  const groups = Map.groupBy(part.outcomes, entry => entry.outcome);
  return [...groups].map(([outcome, entries]) => `${plain(outcome)} ${entries.map(entry => `${plain(entry.ticket)}${entry.reason === undefined ? '' : ` (${plain(entry.reason)})`}`).join(', ')}`).join('; ');
}

// The status as the lines a person reads.
export const statusLines = status => [`run ${plain(status.runId)}${status.open ? ' (open)' : ''}`, `tickets: ${ticketLine(status.tickets)}`,
  ...['tree', 'metering', 'delivery'].map(part => `${part}: ${LINES[part][status[part].state](status[part])}`)];

// What the command prints. The kit's readers take a sealed record to have the shape the kit writes; one that does not is said so here, in one line.
export function readStatus(instance, runId) {
  try {
    const found = runOf(instance, runId);
    if (found.problem) return found;
    const status = batchStatus(found.run, found.log);
    return { status, lines: statusLines(status) };
  } catch (error) {
    if (typeof error?.syscall === 'string') return { problem: `The batches of this instance cannot be read: ${error.code}` };
    return { problem: `A sealed record of ${runId === undefined ? 'the latest batch' : `batch ${plain(runId)}`} does not have the shape the kit writes, so its status cannot be read` };
  }
}
