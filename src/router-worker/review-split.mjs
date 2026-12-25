import { digest } from '../loop/contracts.mjs';
import { externalPayload } from './external-payload.mjs';
import { internal } from './external-call-shapes.mjs';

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

// The one first answer of the brief from the results of its calls so far, in order; `total`: how many calls the manifest names.
export function joinedAnswer(results, total) {
  const answered = results.filter(result => result.outcome === 'answered').length, failed = results.findIndex(result => result.outcome !== 'answered');
  const unused = `${answered} of the ${total} calls of the split review had answered; no answer of them is used`;
  if (failed !== -1) return { ...results[failed], detail: `call ${failed + 1} of ${total}: ${results[failed].detail}; ${unused}` };
  if (answered < total) return internal('timeout', `the kit stopped between two calls; ${unused}`);
  return { outcome: 'answered', message: mergeReports(results.map(result => result.message)), parts: results };
}

export const splitContest = reviewer => `${reviewer}'s first answer was merged from several calls, and the kit does not continue their threads: no objection is recorded or sent. Its contested findings go to the owner: put each finding you contest to the owner, with your reason, before you run resolve, which finalizes the review and holds the tickets those findings reject`;
