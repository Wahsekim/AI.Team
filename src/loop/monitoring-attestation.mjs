// The Q3/Q4 monitoring attestation (docs/engine.md): its fields, its checks, and the one ledger line reconcile-run.mjs appends.
// rw-batch.mjs attest runs the same checks before it writes the file.
import { namesCounter } from '../router-worker/lifecycle-counter.mjs';
export const ATTESTATION_FIELDS = ['runId', 'observer', 'intervalStartUtc', 'intervalEndUtc', 'coverage', 'q3Events', 'q4Events', 'notes'];
export const COVERAGES = ['attended', 'partial', 'unknown'];
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
// U+2028 and U+2029 start a line for a `^` in a multiline pattern, as the ledger's readers use it.
const noCtrl = s => typeof s === 'string' && !/[\x00-\x1F\x7F\u2028\u2029]/.test(s);

// The line for `runId`, or the problem that refuses the attestation `m`.
export function attestationLine(m, runId) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { problem: 'monitoring attestation must be a JSON object' };
  for (const k of Object.keys(m)) if (!ATTESTATION_FIELDS.includes(k)) return { problem: `monitoring attestation: unknown field '${k}'` };
  if (m.runId !== runId) return { problem: `monitoring attestation is for runId '${m.runId}' but the result is '${runId}'` };
  if (!noCtrl(m.observer) || m.observer.trim().length === 0 || m.observer.length > 120) return { problem: 'monitoring attestation: observer must be a non-empty string <= 120 chars without control characters or line separators' };
  if (!ISO_UTC.test(m.intervalStartUtc) || !ISO_UTC.test(m.intervalEndUtc)) return { problem: "monitoring attestation: intervalStartUtc/intervalEndUtc must be ISO-8601 UTC instants ending in 'Z' (use scripts/now-utc.sh)" };
  if (Date.parse(m.intervalEndUtc) < Date.parse(m.intervalStartUtc)) return { problem: 'monitoring attestation: intervalEndUtc precedes intervalStartUtc' };
  if (!COVERAGES.includes(m.coverage)) return { problem: "monitoring attestation: coverage must be 'attended' | 'partial' | 'unknown'" };
  for (const k of ['q3Events', 'q4Events']) {
    if (!Array.isArray(m[k]) || m[k].length > 50 || !m[k].every(e => noCtrl(e) && e.trim().length > 0 && e.length <= 200)) return { problem: `monitoring attestation: ${k} must be an array (<= 50) of non-empty strings <= 200 chars without control characters or line separators` };
  }
  if (m.notes !== undefined && (!noCtrl(m.notes) || m.notes.length > 500)) return { problem: 'monitoring attestation: notes must be a string <= 500 chars without control characters or line separators' };
  const events = [...m.q3Events.map(e => `Q3:${e}`), ...m.q4Events.map(e => `Q4:${e}`)];
  const judged = `- Monitoring attestation ${runId}: observer=${m.observer.trim()}; interval=${m.intervalStartUtc}/${m.intervalEndUtc}; coverage=${m.coverage}; q3Events=${m.q3Events.length}; q4Events=${m.q4Events.length}`
    + (events.length ? `; events: ${events.join(' | ')}` : '');
  if (/#/.test(judged)) return { problem: "monitoring attestation: '#' is not allowed in the observer or an event (it would forge markdown headings in the ledger): write a ticket id that holds one in the notes" };
  const line = judged + (m.notes ? `; notes: ${m.notes.trim()}` : '');
  if (namesCounter(line)) return { problem: "monitoring attestation: 'Next NNN to assign' is not allowed (the ledger would read it as a second counter line)" };
  return { line };
}
