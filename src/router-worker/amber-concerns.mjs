import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { plain } from './batch-files.mjs';
import { Refusal } from './batch-record.mjs';
import { said } from './review-judge.mjs';
import { sealedLines } from './sealed-lines.mjs';

// ADR 0012, note of 2026-12-27: the AMBER concerns `--pass-amber` let pass, and the PM's decision on each. One sealed line for each;
// the latest on a run, reviewer and ticket counts, and the concern is open while that is `passed`.
export const CONCERNS_FILE = 'reviews/amber-concerns.jsonl';
const STAGE = 'amber-concern', LEDGER = 'pm-decisions.md', PASSED = 'passed', OUTCOMES = ['acted', 'declined'], REASON = 300, SHOWN = 10, UNREAD = 'The AMBER concerns could not be read', UNDECIDED = 'AMBER concern(s) passed with --pass-amber are undecided';
const DECIDE = 'rw-batch.mjs amber-decide --instance <instance-root> --run <run id> --reviewer <reviewer> --ticket <id> --outcome acted|declined --reason "<why>"';

const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const key = ({ runId, reviewer, ticket }) => JSON.stringify([runId, reviewer, ticket]);
const latest = instance => new Map(sealedLines(instance, CONCERNS_FILE, STAGE).map(line => [key(line), line]));
const append = (instance, bodies) => {
  const records = bodies.map(body => ({ ...body, digest: digest(body) }));
  mkdirSync(join(instance, 'reviews'), { recursive: true });
  appendToLedger(join(instance, CONCERNS_FILE), records.map(record => `${JSON.stringify(record)}\n`).join(''));
  return records;
};

// The concerns with no decision, of one batch or of all.
export const openConcerns = (instance, runId) => [...latest(instance).values()].filter(line => line.outcome === PASSED && (runId === undefined || line.runId === runId));

// `concerns`: [{ reviewer, ticket, finding }]. One already on record, decided or not, is not written again.
export function recordPassed(instance, runId, concerns) {
  if (!concerns.length) return;
  const known = latest(instance), at = new Date().toISOString();
  const added = concerns.filter(concern => !known.has(key({ ...concern, runId }))).map(({ reviewer, ticket, finding }) => ({ schemaVersion: 1, stage: STAGE, runId, reviewer, ticket, finding, outcome: PASSED, at }));
  if (added.length) append(instance, added);
}

function refusable(act) {
  try { return act(); } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { errors: [{ code: 'AMBER_DECISION_REFUSED', field: 'concern', reason: error.message }] };
  }
}
function instanceAt({ teamRoot, instanceRoot }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  return instance;
}
export const listConcerns = roots => refusable(() => ({ open: openConcerns(instanceAt(roots)).map(({ runId, reviewer, ticket, finding, at }) => ({ runId, reviewer, ticket, finding, at })) }));

export const decideConcern = ({ runId, reviewer, ticket, outcome, reason, ...roots }) => refusable(() => {
  const instance = instanceAt(roots);
  need(OUTCOMES.includes(outcome), `The outcome must be acted or declined, not ${plain(outcome)}`);
  const why = said(reason, REASON);
  need(why, 'Give the reason for the decision with --reason "<why>"');
  const concern = latest(instance).get(key({ runId, reviewer, ticket }));
  need(concern, `${CONCERNS_FILE} lists no concern of ${plain(reviewer)} on ${plain(ticket)} in ${plain(runId)}: only one that --pass-amber passed is decided here. List them with: rw-batch.mjs amber-decide --instance <instance-root> --list`);
  const at = new Date().toISOString(), [record] = append(instance, [{ schemaVersion: 1, stage: STAGE, runId, reviewer, ticket, finding: concern.finding, outcome, reason: why, at }]);
  appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} AMBER CONCERN ${runId} ${ticket} (${reviewer}) ${outcome.toUpperCase()}: ${why}.\n`);
  return record;
});

// The step settle names while a passed concern has no decision.
export function undecidedConcernStep(instance) {
  let open;
  try { open = openConcerns(instance).map(({ runId, reviewer, ticket }) => `${runId} ${ticket} (${reviewer})`); }
  // Whatever the file holds, settle goes on.
  catch (error) { return `${UNREAD} (${error.message}); the next settle reads them again`; }
  return open.length ? `${open.length} ${UNDECIDED}: ${open.slice(0, SHOWN).join(', ')}${open.length > SHOWN ? ', ...' : ''}. Decide each with: ${DECIDE}` : null;
}
// The steps of a kept settlement, with the one on these concerns as the record is now.
export const withConcernsNow = (instance, steps) => steps.flatMap(text => text.startsWith(UNREAD) || /^\d+ /.test(text) && text.includes(UNDECIDED) ? undecidedConcernStep(instance) ?? [] : text);
