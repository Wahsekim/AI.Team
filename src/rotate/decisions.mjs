import { Refusal } from '../router-worker/batch-record.mjs';
import { BINDING, SWITCHED } from '../router-worker/switch.mjs';
import { CONFIRMED, USED } from '../router-worker/setup.mjs';
import { DECISION_LINES } from '../pm-start/digest.mjs';
import { datedName } from './names.mjs';

// A batch writes 15 to 20 lines, so a count of lines alone would keep one batch.
const TAIL_BYTES = 30000;
const DATED = /^(\d{4}-\d{2}-\d{2}) /, ESCALATED = /^\d{4}-\d{2}-\d{2} ESCALATED (\S+): /, FINAL = /^\d{4}-\d{2}-\d{2} REVIEW (\S+) \S+ FINAL /, OUTSIDE = /^\d{4}-\d{2}-\d{2} OUTSIDE REVIEW (\S+) /;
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

// `state`: { live: whether the team is live, unfinished: Set of runs whose review is not finished, escalations: Set of the ids open or of such a run, outside: the open outside review or null }.
export function cutDecisions(lines, state) {
  const from = lines.findIndex(line => DATED.test(line));
  if (from < 0) throw new Refusal('no line starts with "YYYY-MM-DD ", so nothing tells the header from the decisions: write each decision as pm-decisions.template.md does, then run this command again');
  const text = lines.map(bare), all = test => text.flatMap((line, at) => test(line) ? [at] : []), tail = tailStart(lines, from);
  const why = [['the limits in force', all(line => BINDING.test(line)).slice(-1)], ['unused setup confirmations', unusedConfirmations(text)],
    ['the last switch of a team that is not live', state.live ? [] : all(line => SWITCHED.test(line)).slice(-1)],
    ['escalations open or of an unfinished review', all(line => state.escalations.has(ESCALATED.exec(line)?.[1]))],
    ['FINAL lines of an unfinished review', all(line => state.unfinished.has(FINAL.exec(line)?.[1]))],
    ['the open outside review', all(line => state.outside !== null && OUTSIDE.exec(line)?.[1] === state.outside)]]
    .map(([name, found]) => [name, found.filter(at => at < tail)]).filter(([, found]) => found.length);
  const keeps = new Set([...why.flatMap(([, found]) => found), ...lines.keys().filter(at => at >= tail)]);
  const said = [`the last ${lines.length - tail} lines`, ...why.map(([name, found]) => `${found.length} line(s) for ${name}`)];
  return { from, keeps, said, held: null, check: () => {}, unit: moved => `${moved.filter(line => DATED.test(line)).length} dated lines`, archiveOf: moved => datedName('pm-decisions-archive-', moved, DATED),
    // No date first: every reader takes a line that starts with a date for a decision.
    record: (moved, archive) => `Rotated ${state.today}: ${moved.length} lines moved to ${archive}.\n` };
}
