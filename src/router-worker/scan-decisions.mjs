import { readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { ARCHIVE, plain, readJSON } from './batch-files.mjs';
import { intact, Refusal } from './batch-record.mjs';
import { said } from './review-judge.mjs';
import { countedOf, scanLines, SCAN_FILE } from './review-periodic.mjs';
import { deliveryOf } from './batch-deliver.mjs';
import { ORIGIN } from './review-triggers.mjs';

// ADR 0011, amendment of 2026-12-15: the PM's decision on each candidate of an accepted deepening scan, and the tickets a queued
// one becomes. A decision is one sealed line; the latest on a candidate is its decision. A ticket names its candidate in `origin`,
// declares `origin:<scan>/<candidate>`, which sends it to the Architect, and a scan gives at most TICKETS_PER_SCAN ticket ids.
export const DECISIONS_FILE = 'reviews/scan-decisions.jsonl', TICKETS_PER_SCAN = 3;
const STAGE = 'scan-decision', LEDGER = 'pm-decisions.md', OUTCOMES = ['queued', 'rejected', 'shelved'], REASON = 300, SHOWN = 10;
const SCAN_ID = /^scan-[0-9A-Za-z-]{1,64}$/, CANDIDATE_ID = /^C-[1-9][0-9]?$/;
const DECIDE = 'rw-batch.mjs scan-decide --instance <instance-root> --scan <scan id> --candidate C-<n> --outcome queued|rejected|shelved --reason "<why>"';
// What every ticket from a candidate is held to, after the candidate's own structural condition.
export const ACCEPTANCE = ['The verification commands pass.', 'The diff of the batch shows no test deleted, newly skipped or loosened, and none left with fewer cases; where the diff is unavailable or does not show the tests, this clause is unproven.',
  'A test tied to the old structure may be rewritten; the diff shows, for each rewrite, the observable behaviour it keeps and the assertion that replaces the old one.',
  'Where the behaviour is not certain, a characterisation test comes first.', 'If the change would alter what the product does, the worker stops and reports.'];

const need = (condition, reason, code) => { if (!condition) throw new Refusal(reason, { code }); };
const key = (scan, candidate) => `${scan} ${candidate}`;
const accepted = (scans, id) => scans.find(line => line.id === id && line.outcome === 'accepted');
const ids = line => line.candidates.map(item => item.id).join(', ');

export function decisionLines(instance) {
  let text; try { text = readFileSync(join(instance, DECISIONS_FILE), 'utf8'); } catch (error) { need(error?.code === 'ENOENT', `${DECISIONS_FILE} could not be read (${error?.code})`); return []; }
  const kept = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  // A number JSON reads and the seal cannot write (1e999) is a changed line like any other.
  const whole = line => { try { return intact(line, STAGE); } catch { return false; } };
  need(kept.at(-1) !== null || kept.slice(0, -1).some(line => !whole(line)), `The last line of ${DECISIONS_FILE} is incomplete, a write that did not finish; remove that line and decide again`);
  need(!text || text.endsWith('\n'), `The last line of ${DECISIONS_FILE} has no line end; add it, so that the next decision starts a line of its own`);
  need(kept.every(whole), `${DECISIONS_FILE} was changed; restore it`);
  return kept;
}
// The current decision on each candidate, by scan and candidate id.
export const decisionsOf = instance => new Map(decisionLines(instance).map(line => [key(line.scan, line.candidate), line]));
export const decisionOf = (decided, scan, candidate) => decided.get(key(scan, candidate));
export const ticketsOf = (delivered, scan, candidate) => delivered.get(key(scan, candidate));
export const ticketOf = (scan, item) => ({ title: item.title, goal: `${item.problem} The change: ${item.change}`, acceptance: [item.acceptance, ...ACCEPTANCE], origin: { scan, candidate: item.id } });

// The queued candidates no committed ticket took up: [{ scan, candidate, title, queuedAt }]. `queuedAt` is when the candidate was last
// queued from another outcome, so a second `queued` on a queued one is the same queueing.
export function waitingCandidates(instance) {
  const last = decisionLines(instance).reduce((found, line) => { const at = key(line.scan, line.candidate), before = found.get(at);
    return new Map(found).set(at, { ...line, queuedAt: line.outcome === 'queued' && before?.outcome === 'queued' ? before.queuedAt : line.at }); }, new Map());
  const queued = [...last.values()].filter(line => line.outcome === 'queued');
  if (!queued.length) return [];
  const delivered = deliveredOf(instance);
  return queued.filter(line => !ticketsOf(delivered, line.scan, line.candidate)).map(({ scan, candidate, title, queuedAt }) => ({ scan, candidate, title, queuedAt }));
}

export function decideCandidate({ teamRoot, instanceRoot, scan, candidate, outcome, reason }) {
  try {
    let instance;
    try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
    need(instance, 'An instance root is required');
    need(typeof scan === 'string' && SCAN_ID.test(scan), `${plain(scan)} is not a scan id ("scan-<time>", as ${SCAN_FILE} names it)`);
    need(typeof candidate === 'string' && CANDIDATE_ID.test(candidate), `${plain(candidate)} is not a candidate id ("C-<n>")`);
    need(OUTCOMES.includes(outcome), `The outcome must be queued, rejected or shelved, not ${plain(outcome)}`);
    const why = said(reason, REASON);
    need(why, 'Give the reason for the decision with --reason "<why>"');
    const scans = scanLines(instance), line = accepted(scans, scan);
    need(scans.some(entry => entry.id === scan), `${scan} names no deepening scan of ${SCAN_FILE}`);
    need(line, `The deepening scan ${scan} was not accepted; only an accepted scan's candidates are decided`);
    const item = line.candidates.find(entry => entry.id === candidate);
    need(item, `${candidate} is not a candidate of ${scan} (${ids(line)})`);
    // A changed or cut file is refused before a line is added after it.
    decisionLines(instance);
    const at = new Date().toISOString(), body = { schemaVersion: 1, stage: STAGE, scan, candidate, title: item.title, outcome, reason: why, at }, record = { ...body, digest: digest(body) };
    mkdirSync(join(instance, 'reviews'), { recursive: true });
    appendToLedger(join(instance, DECISIONS_FILE), JSON.stringify(record) + '\n');
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} DEEPENING SCAN ${scan} DECISION ${candidate} (${item.title}) ${outcome.toUpperCase()}: ${why}.\n`);
    return outcome === 'queued' ? { ...record, ticket: ticketOf(scan, item), next: `Complete the ticket with its id, paths, estimate, methods and any riskFlags, keep its origin, and put it in a batch. At most ${TICKETS_PER_SCAN} tickets come from one scan; a ticket split in two counts twice` } : record;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { errors: [{ code: 'SCAN_DECISION_REFUSED', field: 'scan', reason: error.message }] };
  }
}

const wellFormed = origin => Boolean(origin) && typeof origin === 'object' && !Array.isArray(origin) && Object.keys(origin).sort().join() === 'candidate,scan'
  && typeof origin.scan === 'string' && SCAN_ID.test(origin.scan) && typeof origin.candidate === 'string' && CANDIDATE_ID.test(origin.candidate);
// The committed tickets the archive holds for each candidate, by their origin; those of a batch
// whose delivery was recorded abandoned are none, nor those of one whose delivery log is damaged, since it may say so.
export function deliveredOf(instance) {
  const found = countedOf(instance).filter(entry => entry.runId && !deliveryOf(instance, entry.runId).broken).flatMap(({ ticket, runId }) => {
    const record = readJSON(join(instance, ARCHIVE, runId, 'batch.json')), origin = intact(record, 'batch-open') && record.runId === runId ? record.tickets.find(item => item.id === ticket)?.origin : null;
    return wellFormed(origin) ? [{ at: key(origin.scan, origin.candidate), ticket }] : [];
  });
  return new Map(found.map(({ at }) => [at, [...new Set(found.filter(entry => entry.at === at).map(entry => entry.ticket))]]));
}
export const originReason = origin => `${ORIGIN}${origin.scan}/${origin.candidate}`;

// The refusal of a ticket whose origin is not of the shape scan-decide prints, { reason, code }, or null.
export function originFormProblem(tickets) {
  const bad = tickets.find(ticket => ticket.origin !== undefined && !wellFormed(ticket.origin));
  return bad ? { reason: `Ticket ${bad.id}: origin must carry exactly scan and candidate, as scan-decide printed them ({"scan": "scan-<time>", "candidate": "C-<n>"}), or be left out`, code: 'ORIGIN_INVALID' } : null;
}

// The refusal of the first scan that gives more tickets than it may, { reason, code }, or null. `archived`: the tickets earlier batches ran, counted too; an id counts once.
export function scanTicketsProblem(tickets, archived = []) {
  const from = scan => [...new Map([...archived, ...tickets].filter(ticket => ticket.origin?.scan === scan).map(ticket => [ticket.id.toLowerCase(), ticket.id])).values()];
  const over = [...new Set(tickets.filter(ticket => wellFormed(ticket.origin)).map(ticket => ticket.origin.scan))].map(scan => ({ scan, ids: from(scan) })).find(({ ids }) => ids.length > TICKETS_PER_SCAN);
  return over ? { reason: `${over.ids.length} tickets name ${over.scan} as origin (${over.ids.slice(0, SHOWN).join(', ')}): at most ${TICKETS_PER_SCAN} come from one scan, a ticket split in two counting twice, a ticket run again once. Leave the others out, or reject or shelve their candidates`, code: 'SCAN_TICKETS_OVER' } : null;
}

// The refusal of a batch whose tickets name a scan candidate as origin, { reason, code }, or null. `archives`: [{ id, record }],
// the archives' batch records as before read them; a ticket id counts once per scan, however often it ran.
export function originProblem({ instance, tickets, archives }) {
  const named = tickets.filter(ticket => ticket.origin !== undefined);
  if (!named.length) return null;
  const form = originFormProblem(named);
  if (form) return form;
  try {
    // The count below is over the archive: with a record missing from it, a scan could give more tickets than it may.
    const sound = archives.filter(({ id, record }) => { try { return intact(record, 'batch-open') && record.runId === id; } catch { return false; } }), archived = sound.flatMap(({ record }) => record.tickets), unsound = archives.filter(entry => !sound.includes(entry));
    need(!unsound.length, `${unsound.slice(0, SHOWN).map(({ id }) => `batches/${plain(id)}/batch.json`).join(', ')} is not the record the kit sealed, so the tickets a scan already gave cannot be counted. Restore it (a folder under batches/ that is no batch does not belong there); until then no ticket with an origin opens`, 'SCAN_TICKETS_UNCOUNTED');
    const scans = scanLines(instance), decided = decisionsOf(instance);
    for (const { id, origin: { scan, candidate } } of named) {
      const line = accepted(scans, scan);
      need(line, `Ticket ${id}: origin names ${scan}, no accepted deepening scan of ${SCAN_FILE}. Copy the origin scan-decide printed, or leave the field out`, 'ORIGIN_SCAN_UNKNOWN');
      need(line.candidates.some(item => item.id === candidate), `Ticket ${id}: ${candidate} is not a candidate of ${scan} (${ids(line)}). Copy the origin scan-decide printed`, 'ORIGIN_CANDIDATE_UNKNOWN');
      const now = decisionOf(decided, scan, candidate)?.outcome ?? 'undecided';
      need(now === 'queued', `Ticket ${id}: ${candidate} of ${scan} is ${now}, not queued. Queue it first with: rw-batch.mjs scan-decide --instance <instance-root> --scan ${scan} --candidate ${candidate} --outcome queued --reason "<why>"`, 'ORIGIN_NOT_QUEUED');
    }
    return scanTicketsProblem(tickets, archived);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { reason: error.message, code: error.detail.code ?? 'BATCH_REFUSED' };
  }
}

// A guard against a forgotten field, not a guarantee (the origin is the PM's declaration, as a risk flag is): work that ran as a
// candidate's ticket keeps its origin where its earlier runs can be followed (earlier-runs.mjs; they end at the kit's commit).
export function originDropped(tickets, ran) {
  const dropped = tickets.map((ticket, i) => ({ id: ticket.id, now: ticket.origin, was: ran[i].origin })).find(({ now, was }) => wellFormed(was) && (now?.scan !== was.scan || now?.candidate !== was.candidate));
  return dropped ? { code: 'ORIGIN_DROPPED', reason: `Ticket ${dropped.id} continues work that ran as a ticket of ${dropped.was.scan} ${dropped.was.candidate}; keep that origin on it: "origin": ${JSON.stringify(dropped.was)}` } : null;
}

// The step settle names while a candidate of an accepted scan has no decision.
export function undecidedStep(instance) {
  let open;
  try { const decided = decisionsOf(instance); open = scanLines(instance).filter(line => line.outcome === 'accepted').flatMap(line => line.candidates.filter(item => !decisionOf(decided, line.id, item.id)).map(item => `${line.id} ${item.id} (${item.title})`)); }
  // Whatever the files hold, settle goes on.
  catch (error) { return `The deepening scan's candidates could not be read (${error.message}); the next settle reads them again`; }
  return open.length ? `${open.length} candidate(s) of accepted deepening scans are undecided: ${open.slice(0, SHOWN).join(', ')}${open.length > SHOWN ? ', ...' : ''}. Decide each with: ${DECIDE}` : null;
}
