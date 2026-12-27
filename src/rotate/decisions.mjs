import { Refusal } from '../router-worker/batch-record.mjs';
import { BINDING, SWITCHED } from '../router-worker/switch.mjs';
import { CONFIRMED, USED } from '../router-worker/setup.mjs';
import { DECISION_LINES } from '../pm-start/digest.mjs';
import { datedName } from './names.mjs';

// A batch writes 15 to 20 lines, so a count of lines alone would keep one batch.
const TAIL_BYTES = 30000;
const DATED = /^(\d{4}-\d{2}-\d{2}) /, ESCALATED = /^\d{4}-\d{2}-\d{2} ESCALATED (\S+): /, FINAL = /^\d{4}-\d{2}-\d{2} REVIEW (\S+) \S+ FINAL /, OUTSIDE = /^\d{4}-\d{2}-\d{2} OUTSIDE REVIEW (\S+) /;
const RECORD = /^Rotated \d{4}-\d{2}-\d{2}: \d+ lines moved to agents\/archive\/\S+\.\r?\n?$/;
const bare = line => line.replace(/\r?\n$/, '');

// A use takes up every earlier confirmation of its proposal, so a confirmation that stays never lacks its use line.
function unusedConfirmations(lines) {
  const open = new Map();
  lines.forEach((line, at) => {
    const confirmed = CONFIRMED.exec(line)?.[1], used = USED.exec(line)?.[1];
    if (confirmed) open.set(confirmed, [...(open.get(confirmed) ?? []), at]); else if (used) open.delete(used);
  });
  return [...open.values()].flat();
}
function tailStart(lines, from) {
  let at = lines.length, bytes = 0, filled = 0;
  while (at > from) {
    bytes += Buffer.byteLength(lines[at - 1]);
    if (bytes > TAIL_BYTES && filled >= DECISION_LINES) break;
    if (lines[--at].trim()) filled++;
  }
  return at;
}

// The lines of `text` a reader takes for more than history: [why, the places of the lines]. `state`: { live: whether the team is live, unfinished: Set of runs whose review is not finished, escalations: Set of the ids open or of such a run, outside: the open outside review or null }.
export function guardsOf(text, state) {
  const all = test => text.flatMap((line, at) => test(line) ? [at] : []);
  return [['the limits in force', all(line => BINDING.test(line)).slice(-1)], ['unused setup confirmations', unusedConfirmations(text)],
    ['the last switch of a team that is not live', state.live ? [] : all(line => SWITCHED.test(line)).slice(-1)],
    ['escalations open or of an unfinished review', all(line => state.escalations.has(ESCALATED.exec(line)?.[1]))],
    ['FINAL lines of an unfinished review', all(line => state.unfinished.has(FINAL.exec(line)?.[1]))],
    ['the open outside review', all(line => state.outside !== null && OUTSIDE.exec(line)?.[1] === state.outside)]];
}

export function cutDecisions(lines, state) {
  // The record of the last rotation stands first, above the lines that rotation left.
  const from = lines.findIndex(line => RECORD.test(line) || DATED.test(line));
  if (!lines.some(line => DATED.test(line))) throw new Refusal('no line starts with "YYYY-MM-DD ", so nothing tells the header from the decisions: write each decision as pm-decisions.template.md does, then run this command again');
  const first = lines.findIndex((line, at) => at >= from && !RECORD.test(line)), tail = tailStart(lines, first);
  const why = guardsOf(lines.map(bare), state).map(([name, found]) => [name, found.filter(at => at < tail)]).filter(([, found]) => found.length);
  const keeps = new Set([...why.flatMap(([, found]) => found), ...lines.keys().filter(at => at >= tail)]);
  // A record alone is no reason for a rotation, which would write the next one.
  if (lines.every((_, at) => at < first || keeps.has(at))) for (let at = from; at < first; at++) keeps.add(at);
  const said = [`the last ${lines.length - tail} lines`, ...why.map(([name, found]) => `${found.length} line(s) for ${name}`)];
  return { from, keeps, said, held: null, endsAt: () => true, check: () => {}, unit: moved => `${moved.filter(line => DATED.test(line)).length} dated lines`, archiveOf: moved => datedName('pm-decisions-archive-', moved, DATED),
    // No date first: every reader takes a line that starts with a date for a decision.
    record: (moved, archive) => `Rotated ${state.today}: ${moved.length} lines moved to ${archive}.\n` };
}
