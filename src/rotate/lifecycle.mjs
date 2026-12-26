import { Refusal } from '../router-worker/batch-record.mjs';
import { HEADER, OPEN_STATUSES, fieldOf } from '../router-worker/lifecycle-entry.mjs';
import { namesCounter } from '../router-worker/lifecycle-counter.mjs';
import { BATCH_RUN } from '../router-worker/outside-batches.mjs';
import { MARKER } from '../router-worker/review-entries.mjs';
import { LIFECYCLE_ENTRIES } from '../pm-start/digest.mjs';

const METHOD_FROM = 'Method required from', METHOD_MARKER = new RegExp(`^${METHOD_FROM}: [*"'\`]{0,2}\\[?(\\d+)`);
const isBatch = line => line.startsWith('### BATCH'), isEntry = line => line.startsWith('## [');
const NNN = n => String(n).padStart(3, '0'), numberIn = line => Number(HEADER.exec(line)[1]);
// The letter sorts after the archives a team named by hand, which start with a date or a bare number.
const archiveName = numbers => `lifecycle-n${[numbers[0], numbers.at(-1)].map(n => String(n).padStart(6, '0')).join('_')}.md`;

// Each entry, or each BATCH header with the entries directly under it: { start, end, run, numbers, open }. No cut falls inside one.
function itemsOf(lines) {
  const items = [], refuse = (at, why) => { throw new Refusal(`line ${at + 1} ${why}. Nothing was moved`); };
  const numbered = at => HEADER.test(lines[at]) ? numberIn(lines[at]) : refuse(at, 'starts like an entry header and has no number: write it as "## [NNN] <name>"');
  let at = lines.findIndex(line => isBatch(line) || HEADER.test(line));
  if (at < 0) refuse(0, 'and the rest hold no "## [NNN]" entry: the log is over its cap for another reason, look at it by hand');
  while (at < lines.length) {
    const start = at, run = isBatch(lines[at]) ? [...lines[at].matchAll(BATCH_RUN)][0]?.[1] ?? refuse(at, 'is a BATCH header with no date and run id: write it as reconcile-run.mjs does') : null, numbers = [];
    if (run === null) numbers.push(numbered(at++)); else for (at++; at < lines.length && isEntry(lines[at]); at++) numbers.push(numbered(at));
    while (at < lines.length && !isBatch(lines[at]) && !isEntry(lines[at])) at++;
    items.push({ start, end: at - 1, run, numbers, open: OPEN_STATUSES.includes(fieldOf(lines, { start, end: at - 1 }, 'Status')?.split(/\s/)[0]) });
  }
  return items;
}

const entriesIn = items => items.reduce((total, item) => total + item.numbers.length, 0);
// The item that holds the entry `count` from the end.
function lastEntries(items, count) {
  let at = items.length, seen = 0; while (at > 0 && seen < count) seen += items[--at].numbers.length;
  return at;
}

// `state`: { archives, finished(run): whether the run is attested and reconciled, entries: the entry numbers in the log and its archives, counters: [{ name, n }] of memory/pm.md }.
export function cutLifecycle(lines, state) {
  const items = itemsOf(lines), lastBatch = items.findLastIndex(item => item.run !== null), tenth = lastEntries(items, LIFECYCLE_ENTRIES);
  const usual = lastBatch < 0 ? tenth : Math.min(tenth, lastBatch);
  const open = items.findIndex(item => item.open), unfinished = items.findIndex(item => item.run !== null && !state.finished(item.run));
  const holds = [[open, item => `entry [${NNN(item.numbers.at(-1))}] is open and`], [unfinished, item => `run ${item.run} has no attestation or is not reconciled, and`]].filter(([at]) => at >= 0 && at < usual).sort((a, b) => a[0] - b[0]);
  const cut = holds[0]?.[0] ?? usual;
  const held = holds.length ? `${holds[0][1](items[cut])} holds back ${entriesIn(items.slice(cut, usual))} entries` : null;
  const from = items[0].start, first = items[cut].start, kept = items.slice(cut), numbersIn = moved => moved.filter(line => HEADER.test(line)).map(numberIn);
  return { from, keeps: new Set(Array.from({ length: lines.length - first }, (_, i) => first + i)), held,
    said: [`${entriesIn(kept)} entries, from ${kept[0].run === null ? `[${NNN(kept[0].numbers[0])}]` : `the BATCH block of ${kept[0].run}`} on`],
    unit: moved => `${numbersIn(moved).length} entries`,
    archiveOf: moved => archiveName(numbersIn(moved)),
    check: moved => check(moved, numbersIn(moved), state.archives),
    notices: moved => named(lines.slice(0, from), numbersIn(moved), numbersIn(lines.slice(first)), state) };
}

function check(moved, numbers, archives) {
  const refuse = why => { throw new Refusal(why); };
  const at = numbers.findIndex((n, i) => i > 0 && n <= numbers[i - 1]);
  if (at > 0) refuse(`entry [${NNN(numbers[at])}] stands after [${NNN(numbers[at - 1])}]: repair the numbering (validate-team.sh, lifecycle-continuity), then run this command again`);
  const standing = moved.find(line => namesCounter(line) || MARKER.test(line) || METHOD_MARKER.test(line));
  if (standing) refuse(`"${standing.trim().slice(0, 80)}" stands below the first entry and would move: put it above the first entry, then run this command again`);
  const heading = moved.find(line => /^##? /.test(line) && !HEADER.test(line));
  if (heading) refuse(`the heading "${heading.trim().slice(0, 80)}" stands between entries and would move: put it above the first entry, then run this command again`);
  const name = archiveName(numbers);
  // Readers sort by code unit; the glob of lessons-stats.sh follows the locale.
  const after = archives.filter(file => file.name.startsWith('lifecycle-') && file.name !== name && file.text !== moved.join('')).find(file => file.name > name || file.name.localeCompare(name, 'en') > 0);
  if (after) refuse(`the archive ${name} would not sort after agents/archive/${after.name}, and readers take archives in the order of their names: rename that file so that it sorts first, then run this command again`);
}

// The readers follow the archives, so a counter that names a moved entry is only said.
function named(header, moved, live, { counters, entries }) {
  const marker = header.map(line => METHOD_MARKER.exec(line)?.[1]).find(Boolean), away = new Set([...entries, ...moved]);
  return [...counters.map(counter => ({ ...counter, then: 'its readers look there too' })), ...(marker ? [{ name: METHOD_FROM, n: Number(marker), then: 'every live entry comes after it' }] : [])]
    .filter(({ n }) => away.has(n) && !live.includes(n)).map(({ name, n, then }) => `${name} names [${NNN(n)}], now only in an archive; ${then}`);
}
