import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_FILE, AFTER_FILE, ARCHIVE, RUN_ID, plain } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { attestationLine } from '../loop/monitoring-attestation.mjs';

const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const refused = reason => ({ errors: [{ code: 'ATTESTATION_REFUSED', field: 'attestation', reason }] });

// Writes `file`, the attestation reconcile-run.mjs --monitoring takes: the run id and the interval from the batch's records
// (opened by before, closed by after), the rest the PM's word. The open batch, or the archived batch `runId`.
export function writeAttestation({ instanceRoot, runId, file, observer, coverage, q3Events = [], q4Events = [], notes }) {
  if (runId !== undefined && !RUN_ID.test(runId)) return refused(`${plain(runId)} is not a run id`);
  const [batchPath, afterPath] = runId === undefined ? [join(instanceRoot, BATCH_FILE), join(instanceRoot, AFTER_FILE)]
    : [join(instanceRoot, ARCHIVE, runId, 'batch.json'), join(instanceRoot, ARCHIVE, runId, 'after.json')];
  if (!existsSync(batchPath)) return refused(runId === undefined ? `No batch is open in ${instanceRoot}: name an archived one with --run <run id>` : `No batch ${runId} is archived under ${join(instanceRoot, ARCHIVE)}`);
  const batch = readJSON(batchPath), after = readJSON(afterPath);
  if (!intact(batch, 'batch-open')) return refused(`${batchPath} cannot be read, or was changed since before wrote it`);
  if (runId !== undefined && batch.runId !== runId) return refused(`${batchPath} is the record of run ${plain(String(batch.runId))}, not ${runId}`);
  if (!existsSync(afterPath) || after?.stage === 'batch-closing') return refused(`The batch ${batch.runId} has not been closed: the interval ends when after closes the run. Run rw-batch.mjs after first`);
  if (!intact(after, 'batch-closed') || after.batchDigest !== batch.digest) return refused(`${afterPath} cannot be read, was changed, or belongs to another batch`);
  const attestation = { runId: batch.runId, observer, intervalStartUtc: batch.openedAt, intervalEndUtc: after.closedAt, coverage, q3Events, q4Events, ...(notes === undefined ? {} : { notes }) };
  const checked = attestationLine(attestation, batch.runId);
  if (checked.problem) return refused(`${checked.problem}. reconcile-run.mjs would refuse it; nothing was written${existsSync(file) ? `, and ${file} is unchanged` : ''}. Correct the value and run attest again before reconciling`);
  writeFileSync(file, `${JSON.stringify(attestation, null, 2)}\n`);
  return { file, attestation, line: checked.line, next: `node kit/scripts/reconcile-run.mjs RESULT.json . --monitoring ${file}` };
}
