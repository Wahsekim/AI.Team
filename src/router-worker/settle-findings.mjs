import { join } from 'node:path';
import { updateLocked } from '../record-file.mjs';
import { FINDINGS_FILE, readFindings, addFinding, findingSeenAt } from '../findings/record.mjs';
import { TICKETS, linesOf } from './escalations.mjs';
import { FINDINGS } from './review-dialogue.mjs';
import { plain } from './batch-files.mjs';

// The batch's own problems, as settle writes them to the findings register (docs/findings.md, "Written by settle").
// Each is keyed on its source by firstSeen.ref, so a settle that runs again adds nothing twice.
const VERB = { 'accepted-by-author': 'rejected', rejected: 'rejected', escalated: 'held', 'held-for-owner': 'held' };
const said = (verb, ticket) => verb === 'held' ? `held ${ticket} for the owner` : `rejected ${ticket}`;

function reviewProblems(instance, runId) {
  const own = path => linesOf(join(instance, path)).filter(line => line.runId === runId);
  const findings = own(FINDINGS);
  // A finding id is per brief attempt and compares case-insensitively; a later attempt's names its attempt.
  const finding = line => `${line.ticket} ${line.reviewer} ${String(line.id).toLowerCase()}`, key = line => `${finding(line)} ${line.briefAttempt}`;
  const once = findings.filter(line => ['accepted-by-author', 'escalated'].includes(line.result)).filter((line, i, all) => all.findIndex(other => key(other) === key(line)) === i);
  const attempt = line => (Number.isSafeInteger(line.briefAttempt) && line.briefAttempt > 1 ? ` attempt ${line.briefAttempt}` : '');
  // An older kit registered a later attempt's finding without its attempt: that ref is the same finding when no other attempt shares the id.
  const alone = line => once.every(other => other === line || finding(other) !== finding(line));
  if (findings.length) return once.map(line => ({
    ref: `${runId} review ${line.ticket} ${line.reviewer}${attempt(line)} ${line.id}`,
    ...(attempt(line) && alone(line) ? { legacy: `${runId} review ${line.ticket} ${line.reviewer} ${line.id}` } : {}),
    title: `Batch ${runId}: ${line.reviewer} ${said(VERB[line.result], line.ticket)} on ${line.id}${attempt(line)} (${line.rule}): ${line.summary}` }));
  return own(TICKETS).filter(line => ['rejected', 'held-for-owner'].includes(line.outcome)).map(line => ({
    ref: `${runId} review ${line.ticket} ${line.reviewer}`, title: `Batch ${runId}: ${line.reviewer} ${said(VERB[line.outcome], line.ticket)}` }));
}

// The kit runs the passed tickets' commands on the whole tree and cannot tell which ticket broke it: one finding per command.
function checkProblems(runId, batch, after) {
  const failed = after?.findings?.find(finding => finding.code === 'VERIFICATION_FAILED')?.commands ?? [];
  const runs = command => (after.tickets ?? []).filter(entry => entry.status === 'passed' && (batch?.tickets?.find(own => own.id === entry.id)?.verificationCommands ?? batch?.verificationCommands ?? []).includes(command)).map(entry => entry.id);
  return failed.map(({ command, exit, timedOut }) => ({ ref: `${runId} check ${command}`,
    title: `Batch ${runId}: the check ${command} failed at after (${timedOut ? 'timed out' : `exit ${exit}`}), run for ${runs(command).join(', ') || 'no ticket on record'}` }));
}

const guardianProblems = (runId, after) => Object.entries(after?.runCheck?.guardian ?? {}).filter(([, raised]) => raised === true)
  .map(([flag]) => ({ ref: `${runId} guardian ${flag}`, title: `Batch ${runId}: the Guardian flagged ${flag}` }));

// `batch` and `after` are null when settle could not trust them. Never throws: a register that cannot be written is recorded as the problem.
export function registerAtSettle({ instance, runId, batch, after, now = new Date().toISOString() }) {
  const problems = [...reviewProblems(instance, runId), ...checkProblems(runId, batch, after), ...guardianProblems(runId, after)]
    .map(({ ref, title, legacy }) => ({ firstSeen: { kind: 'settlement', ref: plain(ref).trim() }, title: plain(title).trim(), legacy: legacy && { kind: 'settlement', ref: plain(legacy).trim() } }));
  if (!problems.length) return { found: 0, added: 0 };
  try {
    const added = updateLocked({ path: join(instance, FINDINGS_FILE), load: () => readFindings(instance), caller: 'settle' }, before => {
      const record = problems.reduce((record, { title, firstSeen, legacy }) => (findingSeenAt(record, firstSeen) || (legacy && findingSeenAt(record, legacy)) ? record : addFinding(record, { title, foundBy: 'system', firstSeen, detection: null }, now).record), before);
      return { record, said: record.items.length - before.items.length };
    });
    return { found: problems.length, added };
  } catch (error) { return { found: problems.length, added: null, problem: plain(`${FINDINGS_FILE}: ${error?.message ?? error}`) }; }
}
