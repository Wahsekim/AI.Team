import { FINAL, need } from './review-periodic-records.mjs';

// ADR 0011, decision 7: a periodic review whose material is over one reviewer call's room is made in parts, planned once and
// sealed in reviews/periodic.jsonl. Pure: the caller reads the files, renders the brief and writes the lines.
// The two constants and where they come from: docs/design/router-worker/reference/other-reviews.md, "A review in parts".
export const CONTEXT_TOKENS = 150000, MEDIA_TOKENS = 5000;
const TOKENS_PER_MB = 300000, BRIEF_BYTES_PER_TOKEN = 4;
export const PLANNED = 'planned';

export const capOf = authorization => authorization === null ? CONTEXT_TOKENS : Math.min(Math.floor(authorization / 2), CONTEXT_TOKENS);
const tokensOf = ({ kind, size }) => kind === 'text' ? size * TOKENS_PER_MB / 1e6 : kind === 'media' ? MEDIA_TOKENS : 0;
const sum = list => list.reduce((total, value) => total + value, 0);

// `tickets`: { id, files }, where `files` is what readingOf says of each changed path; `briefBytes`: the bytes of the brief that
// holds them.
export function estimateOf(tickets, briefBytes) {
  const files = [...new Map(tickets.flatMap(ticket => ticket.files.map(file => [file.path, file]))).values()];
  return Math.ceil(sum(files.map(tokensOf)) + briefBytes / BRIEF_BYTES_PER_TOKEN);
}
// `partBytes(tickets, { number, of })`: the bytes of the brief of that part with those tickets. While packing, `of` is the most
// parts there can be, so that no part grows past the cap when their number is known.
export function partition({ tickets, partBytes, authorization }) {
  const cap = capOf(authorization), sizeOf = (part, i, of) => estimateOf(part, partBytes(part, { number: i + 1, of }));
  const parts = tickets.reduce((open, ticket) => {
    const fits = open.map(({ held, estimate }, i) => { const after = sizeOf([...held, ticket], i, tickets.length); return { i, after, adds: after - estimate }; })
      .filter(({ after }) => after <= cap).sort((a, b) => a.adds - b.adds || a.i - b.i)[0];
    return fits ? open.map((part, i) => i === fits.i ? { held: [...part.held, ticket], estimate: fits.after } : part) : [...open, { held: [ticket], estimate: sizeOf([ticket], open.length, tickets.length) }];
  }, []).map(({ held }) => held);
  return { cap, parts: parts.map((part, i) => { const estimate = sizeOf(part, i, parts.length); return { number: i + 1, tickets: part.map(ticket => ticket.id), estimate, ...(estimate > cap ? { oversized: true } : {}) }; }) };
}

// What a plan's line says of the lines after it. A plan is named by the digest of its line, whatever period id its parts are
// briefed under.
const isPart = (line, plan, number) => line.part?.plan === plan.digest && line.part.number === number;
export const partsOf = (kept, plan) => plan.parts.map(part => ({ ...part, outcome: kept.find(line => isPart(line, plan, part.number) && FINAL.includes(line.outcome))?.outcome ?? null }));
export const leftOf = (kept, plan) => partsOf(kept, plan).filter(part => !part.outcome);
const plansOf = (kept, reviewer) => kept.filter(line => line.reviewer === reviewer && line.outcome === PLANNED);
export const unfinishedPlan = (kept, reviewer) => plansOf(kept, reviewer).find(plan => leftOf(kept, plan).length) ?? null;
// The commits this reviewer's reviews that are over counted: a whole review's, and a plan's once each of its parts has an outcome.
export const countedBy = (kept, reviewer) => new Set([...kept.filter(line => line.reviewer === reviewer && FINAL.includes(line.outcome) && !line.part).flatMap(line => line.counted),
  ...plansOf(kept, reviewer).filter(plan => !leftOf(kept, plan).length).flatMap(plan => [...plan.parts.flatMap(part => part.counted), ...plan.excluded])]);
// The line that ended this reviewer's review under this id: of a review in parts, one of a plan with no part left.
export const overIn = (kept, reviewer, id) => kept.filter(line => line.id === id && line.reviewer === reviewer && FINAL.includes(line.outcome))
  .find(line => { const plan = line.part && kept.find(other => other.digest === line.part.plan); return !line.part || (plan && !leftOf(kept, plan).length); });
// The refused attempts at one part, whatever period id an abort gave them.
export const refusedOf = (kept, { plan, number }) => kept.filter(line => line.outcome === 'refused' && line.part?.plan === plan && line.part.number === number);
// Each part under the open review `id`: its outcome, its latest brief there, and whether that brief waits for a judgment.
export const partStates = (plan, { kept, briefs, id }) => partsOf(kept, plan).map(part => {
  const latest = briefs.filter(brief => isPart(brief, plan, part.number)).at(-1);
  const waiting = !part.outcome && Boolean(latest) && !kept.some(line => line.id === id && line.reviewer === plan.reviewer && line.briefAttempt === latest.attempt);
  return { ...part, latest, waiting, said: part.outcome ?? (waiting ? 'briefed, not judged' : 'no brief waiting') };
});
// What waitingText takes: each part to judge, then the parts to brief, which one command does.
export function partWaits(states, reviewer, flag) {
  const named = parts => `${reviewer}, part ${parts.map(part => part.number).join(', ')} of ${states.length}`, briefed = states.filter(part => part.waiting), bare = states.filter(part => !part.outcome && !part.waiting);
  return [...briefed.map(part => ({ reviewer: named([part]), flag: `${flag} --part ${part.number}`, briefed: true })), ...(bare.length ? [{ reviewer: named(bare), flag, briefed: false }] : [])];
}
// Refuses a transcript that carries the brief of another part and not the one to judge. `carried`: whether it carries a brief.
export function refuseSibling({ briefs, brief, file, carried, command }) {
  const siblings = briefs.filter(entry => entry.part?.plan === brief.part.plan && entry.part.number !== brief.part.number), other = carried(brief) ? null : siblings.find(carried);
  if (!other) return;
  const { number } = other.part, latest = siblings.filter(entry => entry.part.number === number).at(-1);
  need(false, `${file} is the dispatch of part ${number}, under its brief ${other.attempt}, and not of part ${brief.part.number}. ${latest === other ? `Judge it with: ${command(number)} --transcript ${file} --instance <instance-root>`
    : `Part ${number} was briefed again since: only a dispatch with its brief ${latest.attempt} is judged, with: ${command(number)} --transcript <that file> --instance <instance-root>`}. Nothing was recorded`);
}
// The tickets of the parts that ended without an accepted report.
export const uncoveredOf = (kept, plan) => partsOf(kept, plan).filter(part => part.outcome && part.outcome !== 'accepted').flatMap(part => part.scope.map(item => item.ticket));

// The part a judgment names, which must have no outcome yet. `states`: each part with `said`, its state in words.
export function namedPart(states, asked, whose) {
  const list = states.map(part => `part ${part.number} (${part.said})`).join(', ');
  need(asked !== undefined, `${whose} is made in ${partsSaid(states.length)}, each judged apart: name one with --part <k>. Its parts: ${list}. Nothing was recorded`);
  const found = states.find(part => String(part.number) === String(asked));
  need(found, `${whose} has no part ${asked}. Its parts: ${list}. Nothing was recorded`);
  need(!found.outcome, `Part ${found.number} of ${whose} is over (${found.outcome}). Its parts: ${list}. Nothing was recorded`);
  return found;
}

export const sizeSaid = ({ estimate, oversized }) => `about ${estimate} tokens${oversized ? ', OVERSIZED: over the cap, and one reviewer reads it whole all the same' : ''}`;
export const partsSaid = count => `${count} part${count === 1 ? '' : 's'}`;
const plannedWords = ({ parts, excluded, cap }) => `PLANNED IN ${partsSaid(parts.length).toUpperCase()} of at most about ${cap} tokens each: ${parts.map(part => `part ${part.number}, ${part.scope.length} ticket(s), ${sizeSaid(part)}`).join('; ')}; ${excluded.length} counted commit(s) with nothing for this reviewer to read; the count moves once each part has an outcome`;

// What periodic-brief prints for a review in parts: the list, then the prompt of each part to dispatch.
export function listingOf({ reviewer, id, parts, waiting, command }) {
  const of = parts[0].of;
  return [`The periodic review ${id} by ${reviewer} is made in ${partsSaid(of)}. Dispatch one new reviewer for each part below, with that part's prompt only; they may run together. Judge each with: ${command} --part <k> --transcript <agent-*.jsonl> --instance <instance-root>`,
    [...parts.map(part => `- part ${part.number} of ${of}: ${part.record.tickets.map(item => item.id).join(', ')}; ${sizeSaid(part)}`),
      ...waiting.map(part => `- part ${part.number} of ${of}: briefed before and not judged; its brief is ${part.file}`)].join('\n'),
    ...parts.map(part => `--- prompt of part ${part.number} of ${of} ---\n${part.prompt}`)].join('\n\n');
}
// The line that seals a plan, and its words. It counts nothing by itself (countedBy).
export function planLine(kind, { id, reviewer, at }, { counted, tickets, interval, intervalSource, authorization, cap, parts }) {
  const planned = parts.map(({ number, tickets: ids, ...size }) => { const own = tickets.filter(item => ids.includes(item.id));
    return { number, counted: own.flatMap(item => item.shas), scope: own.map(({ id: ticket, runs, shas, changedPaths }) => ({ ticket, runs, shas, changedPaths })), ...size }; });
  const read = new Set(planned.flatMap(part => part.counted)), excluded = counted.filter(sha => !read.has(sha));
  return [{ schemaVersion: 1, stage: kind.line, id, reviewer, attempt: null, briefAttempt: null, briefDigest: null, interval, intervalSource, outcome: PLANNED, authorization, cap, parts: planned, excluded, counted: [], scope: [],
    refusals: [], transcript: null, reportDigest: null, tokens: null, authorizedTokens: null, overrun: null, findings: [], at }, plannedWords({ parts: planned, excluded, cap })];
}
