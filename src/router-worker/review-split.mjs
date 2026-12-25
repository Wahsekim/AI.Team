import { digest } from '../loop/contracts.mjs';
import { externalPayload } from './external-payload.mjs';
import { internal, refusedFirst, STOPPED } from './external-call-shapes.mjs';
import { partValidator } from './external-report.mjs';

// ADR 0011 decision 4, amended 2026-12-25: a review of these roles whose whole payload is over maxPromptBytes is made in
// several external calls, each holding whole tickets, and their reports are merged into one. Nothing is sent here.
export const SPLIT_ROLES = Object.freeze(['code']);

// The input of one call: its tickets with the diffs of their paths, everything else whole, and the other tickets by name.
function partInput(input, ids) {
  const own = input.tickets.filter(ticket => ids.includes(ticket.id)), paths = new Set(own.flatMap(ticket => [...ticket.changedPaths, ...ticket.sharedPaths]));
  return { ...input, tickets: own, diffs: input.diffs.filter(item => paths.has(item.path)), otherTickets: input.tickets.filter(ticket => !ids.includes(ticket.id)) };
}

// `input`: payloadInput's, of a review whose one payload is over the limit. The calls, as { ids, payload }, in batch order by
// their first ticket; or the first ticket that cannot be sent alone, with the reasons. Tickets are placed from the largest
// payload down, each in the first call it fits, since batch order can need more calls.
export function splitPayloads(input) {
  const order = input.tickets.map(ticket => ticket.id), made = ids => externalPayload(partInput(input, ids));
  const alone = order.map(id => ({ ids: [id], payload: made([id]) })), refused = alone.find(part => part.payload.route !== 'external');
  if (refused) return { ticket: refused.ids[0], reasons: refused.payload.reasons };
  const placed = (parts, next) => {
    for (const [i, part] of parts.entries()) {
      const ids = order.filter(id => part.ids.includes(id) || next.ids.includes(id)), payload = made(ids);
      if (payload.route === 'external') return parts.with(i, { ids, payload });
    }
    return [...parts, next];
  };
  const parts = alone.toSorted((a, b) => b.payload.bytes - a.payload.bytes).reduce(placed, []);
  return { parts: parts.toSorted((a, b) => order.indexOf(a.ids[0]) - order.indexOf(b.ids[0])) };
}

export const wholeOf = manifest => (manifest?.required ?? []).filter(entry => entry.evidence === 'whole').map(entry => entry.path);
// One path required by several calls is one entry, the one that gives it whole when a call does.
function requiredOf(manifests) {
  const byPath = new Map();
  for (const entry of manifests.flatMap(manifest => manifest.required)) {
    const key = `${entry.source} ${entry.path}`;
    if (!byPath.has(key) || (entry.evidence === 'whole' && byPath.get(key).evidence !== 'whole')) byPath.set(key, entry);
  }
  return [...byPath.values()];
}
// The one sealed manifest of a split review: `parts` names each call's tickets, payload and whole paths.
export function splitManifest(parts) {
  const manifests = parts.map(part => part.payload.manifest), { digest: _seal, payload: _payload, required: _required, ...shared } = manifests[0];
  const body = { ...shared, required: requiredOf(manifests), parts: parts.map(({ ids }, i) => ({ tickets: ids, payload: manifests[i].payload, whole: wholeOf(manifests[i]) })) };
  return { ...body, digest: digest(body) };
}

// Each report passed its call's validator, so its rows, items and findings name that call's tickets alone.
export function mergeReports(reports) {
  const all = key => reports.flatMap(report => report[key]), read = new Map();
  for (const entry of all('filesRead')) if (typeof entry?.path === 'string' && read.get(entry.path)?.read !== true) read.set(entry.path, entry);
  const [{ schemaVersion, reviewer, briefDigest }] = reports;
  return { schemaVersion, reviewer, briefDigest, filesRead: [...read.values()], rules: all('rules'), items: all('items'), findings: all('findings'),
    residualRisk: all('residualRisk').filter(text => typeof text === 'string' && text.trim()).join('\n'), readBeyondPrompt: [...new Set(all('readBeyondPrompt'))] };
}

// Why the call recorded for `part` gives no answer to judge, as a failed first call; null when it gives one.
function failureOf(part, call, brief) {
  if (!call) return internal('timeout', 'no such call is recorded: the kit stopped between two calls, or the record was lost');
  const { result } = call;
  if (!result) return STOPPED.first.result;
  if (result.outcome !== 'answered') return result;
  if (call.briefDigest !== brief.briefDigest) return internal('final-message', 'the recorded call names another brief digest than the brief', result.usage);
  return refusedFirst(partValidator(brief, part)(result.message), result.usage);
}
// The only way to the one first answer of a split review, right after its calls and at any later time: `parts` and `calls` are
// splitIn's, `brief` the sealed brief record. Every call answered and its saved report passes for its own tickets, or the
// first failure with its class; `cause` is that call's alone.
export function splitAnswer({ parts, calls, brief }) {
  const failures = parts.map((part, i) => failureOf(part, calls[i], brief)), first = failures.findIndex(Boolean);
  if (first === -1) return { outcome: 'answered', message: mergeReports(calls.map(call => call.result.message)), parts: calls.map(call => call.result) };
  const answered = calls.filter(call => call?.result?.outcome === 'answered').length, cause = `call ${first + 1} of ${parts.length}: ${failures[first].detail}`;
  return { ...failures[first], cause, detail: `${cause}; ${answered} of the ${parts.length} calls of the split review had answered; no answer of them is used` };
}

export const splitContest = reviewer => `${reviewer}'s first answer was merged from several calls, and the kit does not continue their threads: no objection is recorded or sent. Its contested findings go to the owner: put each finding you contest to the owner, with your reason, before you run resolve, which finalizes the review and holds the tickets those findings reject`;
