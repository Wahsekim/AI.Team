import { digest } from '../loop/contracts.mjs';
import { readFileSync, writeFileSync, renameSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { instanceOf } from './roots.mjs';
import { alive } from './lease.mjs';
import { KitError } from './kit-error.mjs';
import { toldOwner } from './owner-step.mjs';
import { BATCH_FILE, AFTER_FILE, RUN_ID, TICKET_ID, oneLine } from './batch-files.mjs';

// The open batch's record: how a command reads it, seals what it adds and refuses. A settlement is sealed the same way.

// A settlement, or a mark of not metered, of that run, sealed as settle writes it.
export const settles = (record, id) => ['batch-settled', 'batch-not-metered'].includes(record?.stage) && record.runId === id && (({ digest: sealed, ...body }) => sealed === digest(body))(record);
const LEDGER = 'pm-decisions.md';
export { alive };
export const LEFT_COMMAND = 'rw-batch.mjs left --instance <instance-root>';
export const ABANDON = `If the batch cannot be committed by the kit, archive it with: rw-batch.mjs abort --instance <instance-root>, which saves each ticket flagged for review that no review passed as a patch under reviews/held/<run id>/ and takes it out of the work tree; then save the work each other ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}, and commit or discard the rest by hand. On a batch after has not closed, abort refuses while a ticket's work is in the work tree and gives the ways on`;
// For a refusal of after itself: no after record exists, so left could never save this batch's work.
export const NOT_CLOSED = 'If after cannot close this batch, end it with: rw-batch.mjs abort --instance <instance-root> --not-closed "<reason>". The kit then saves nothing: the work stays in the work tree, named per ticket in the output, to save by hand. This run is then in no ledger of runs and is not metered; if an earlier after died and left its claim, the batch is archived and its settlement is still due';
// A changed batch record with no after record: abort removes it as it is.
const CHANGED = 'No command of the kit can now tell which ticket each changed path belongs to: save the work by hand before the work tree is cleaned, and end the batch with: rw-batch.mjs abort --instance <instance-root>';

// `detail`: the code and fields of a refusal that is not BATCH_REFUSED. `ownerStep`: as in refusals.mjs.
export class Refusal extends KitError { constructor(reason, detail = {}, ownerStep = null) { super(reason); this.detail = detail; this.ownerStep = ownerStep; } }
const need = (condition, reason, detail, ownerStep) => { if (!condition) throw new Refusal(reason, detail, ownerStep); };
const refuse = error => ({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: error instanceof Refusal ? error.message : `The batch could not be closed: ${error?.code ?? error?.message}`, ...(error instanceof Refusal ? error.detail : {}) }], ...toldOwner([error?.ownerStep]) });
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export const intact = (value, stage) => { if (!value || typeof value !== 'object') return false; const { digest: recorded, ...body } = value; return recorded === digest(body) && value.stage === stage; };
const sealed = body => ({ ...body, digest: digest(body) });
const replace = (path, record) => { writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };

// The open batch of this team. Its record is a file the PM can write: what reaches a path, the ledger or a
// commit message is checked again here, whatever its digest says.
export function openBatch(teamRoot, instanceRoot) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  need(exists(join(instance, BATCH_FILE)), 'No batch is open in this team');
  const batch = readJSON(join(instance, BATCH_FILE)), way = exists(join(instance, AFTER_FILE)) ? ABANDON : CHANGED;
  need(intact(batch, 'batch-open'), `${BATCH_FILE} was changed after the batch opened. ${way}`);
  need(typeof batch.runId === 'string' && RUN_ID.test(batch.runId) && Array.isArray(batch.tickets)
    && batch.tickets.every(ticket => typeof ticket?.id === 'string' && TICKET_ID.test(ticket.id) && oneLine(ticket.commitMessage) && Array.isArray(ticket.paths)),
  `${BATCH_FILE} does not hold a plain run id, ticket ids and one-line commit messages. ${way}`);
  return { instance, batch };
}

export { LEDGER, need, refuse, exists, readJSON, sealed, replace };
