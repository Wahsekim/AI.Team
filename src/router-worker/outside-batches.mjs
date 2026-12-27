import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_FILE, plain } from './batch-files.mjs';
import { lifecycleTexts } from './dispatch-reading.mjs';
import { NOT_KIT_TOKENS } from './lifecycle-entry.mjs';
import { committedOf, trusted } from './measures.mjs';

// The tokens of the lifecycle entries no batch owns (docs/kit-measures.md, "Outside batches"). A batch owns the entries right under
// its `### BATCH` header and the entry of each call of its reviewers, which the `- Review:` line names by run id.
const UNIT = 'tokens (input+cache_creation) of the entries no batch owns per committed ticket';
export const BATCH_RUN = /^### BATCH \d{4}-\d{2}-\d{2} (\S+) /gm;
const HEADER = /^## \[([^\]\s]*)/, TEMPLATE_NUMBER = 'NNN', ROLE_MAX = 60;

// Each `## [NNN]` header of one log with the fields under it; `engine` when it stands right under a BATCH header.
function blocksOf(text) {
  const blocks = [];
  let engine = false, open = null;
  for (const line of text.split(/\r?\n/)) {
    const written = HEADER.exec(line)?.[1];
    if (written !== undefined) {
      const number = /^\d+$/.test(written) ? Number(written) : written;
      open = { number, header: line, engine, fields: [] };
      if (number !== TEMPLATE_NUMBER) blocks.push(open);
      continue;
    }
    engine = line.startsWith('### BATCH ');
    if (line.startsWith('#')) open = null;
    else if (open && line.startsWith('- ')) open.fields.push(line);
  }
  return blocks;
}
const fieldOf = (block, name) => block.fields.find(line => line.startsWith(`- ${name}:`))?.slice(name.length + 3).trim();
const reviewOf = block => fieldOf(block, 'Review')?.split(/\s+/)[0];
const roleOf = header => { const role = /.*\(([^()]+)\) - /.exec(header)?.[1].trim(); return role ? plain(role).slice(0, ROLE_MAX) : null; };

// What the blocks under one number say: rotation leaves one line in the active log of an entry the archive holds whole.
function judged(blocks, batchIds) {
  const held = blocks.filter(block => block.fields.length), whole = [...new Map(held.map(block => [[block.header, ...block.fields].join('\n'), block])).values()];
  const engine = blocks.some(block => block.engine);
  if (engine && held.every(block => block.engine)) return { kind: 'owned' };
  if (!whole.length) return { kind: 'unreadable', reason: 'it has no fields' };
  if (engine || whole.length > 1) return { kind: 'unreadable', reason: 'more than one entry has its number' };
  const [block] = whole, tokens = fieldOf(block, 'Tokens'), amount = /^(\d+)(?:\s|$)/.exec(tokens ?? '')?.[1];
  if (batchIds.has(reviewOf(block))) return { kind: 'owned' };
  if (amount !== undefined && Number.isSafeInteger(Number(amount))) return { kind: 'counted', role: roleOf(block.header), tokens: Number(amount) };
  if (tokens?.startsWith(NOT_KIT_TOKENS)) return { kind: 'external' };
  if (tokens) return { kind: 'unreadable', reason: `its Tokens line is ${JSON.stringify(plain(tokens).slice(0, 60))}` };
  return /^(spawned|running)\b/.test(fieldOf(block, 'Status') ?? '') ? { kind: 'open' } : { kind: 'unreadable', reason: 'it is not open and has no Tokens line' };
}

const openBatchId = instance => { try { return JSON.parse(readFileSync(join(instance, BATCH_FILE), 'utf8'))?.runId; } catch { return undefined; } };
const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const groupsOf = counted => [...new Set(counted.map(entry => entry.role))].map(role => { const own = counted.filter(entry => entry.role === role);
  return { role, entries: own.length, tokens: sum(own, entry => entry.tokens) }; }).sort((a, b) => b.tokens - a.tokens);

// The window opens with the first business run, at the first lifecycle number it was given, as the upkeep share's does.
// A run that does not say when it opened has no place in it.
function windowOf(business) {
  const runs = business.filter(run => typeof run.batch.openedAt === 'string').sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt) || a.batch.runId.localeCompare(b.batch.runId)), [first] = runs;
  if (!first) return { reason: 'no business run that says when it opened' };
  const firstEntry = first.batch.args?.nextLifecycleNumber;
  return Number.isSafeInteger(firstEntry) ? { runs, period: { from: first.batch.runId, firstEntry } } : { reason: `${first.batch.runId}, the first business run, records no first lifecycle entry` };
}

// The first kits wrote no `- Review:` line, so a batch reviewer's entry of that time looks like outside work: the measure starts at the
// first entry that has the line, when that is later than the window's. The run that entry names had its commit still to come.
function stretchOf({ runs, period }, blocks, entries) {
  const readable = new Set(entries.filter(entry => entry.kind !== 'unreadable').map(entry => entry.number));
  const first = blocks.filter(block => readable.has(block.number) && !block.engine && reviewOf(block)).sort((a, b) => a.number - b.number)[0];
  if (!first || first.number <= period.firstEntry) return { runs, period, left: 0 };
  const at = runs.findIndex(run => run.batch.runId === reviewOf(first) || run.batch.args?.nextLifecycleNumber >= first.number), kept = at === -1 ? [] : runs.slice(at);
  return { runs: kept, period: { from: kept[0]?.batch.runId ?? null, firstEntry: first.number }, left: runs.length - kept.length, windowEntry: period.firstEntry };
}
const talliedOf = found => {
  const of = kind => found.filter(entry => entry.kind === kind), counted = of('counted');
  return { counted, tokens: sum(counted, entry => entry.tokens), entries: { counted: counted.length, open: of('open').length, external: of('external').length, unreadable: of('unreadable').map(({ entry, reason }) => ({ entry, reason })) } };
};

export function outsideBatches(instance, archive) {
  const business = archive.map(trusted).filter(run => run.kind === 'business'), log = lifecycleTexts(instance), window = windowOf(business);
  const reason = log.problem ?? window.reason;
  if (reason) return { perCommittedTicket: { value: null, unit: UNIT, numerator: null, denominator: null, coverage: { known: 0, total: business.length }, reason }, tokens: null, groups: [], entries: null, beforeReviewEntries: null };
  const named = log.texts.flatMap(text => [...text.matchAll(BATCH_RUN)].map(match => match[1]));
  const batchIds = new Set([...archive.map(run => run.runId), openBatchId(instance), ...named].filter(Boolean));
  const blocks = log.texts.flatMap(blocksOf), read = [...Map.groupBy(blocks, block => block.number)]
    .map(([number, own]) => typeof number === 'string' ? { entry: plain(number), kind: 'unreadable', reason: 'its number is not a number' } : { number, entry: String(number).padStart(3, '0'), ...judged(own, batchIds) });
  const { runs, period, left, windowEntry } = stretchOf(window, blocks, read);
  // A number that cannot be read cannot be placed before the stretch: it is named.
  const { counted, tokens, entries } = talliedOf(read.filter(({ number }) => number === undefined || number >= period.firstEntry));
  const before = windowEntry === undefined ? null : talliedOf(read.filter(({ number }) => number >= windowEntry && number < period.firstEntry));
  const committed = runs.map(committedOf).filter(Boolean), tickets = sum(committed, list => list.length);
  return {
    perCommittedTicket: { value: tickets ? Math.round(tokens * 100 / tickets) / 100 : null, unit: UNIT, numerator: tokens, denominator: tickets, coverage: { known: committed.length, total: business.length - left },
      ...(tickets ? {} : { reason: 'no committed ticket in a business run of the measured stretch' }) },
    tokens, period, groups: groupsOf(counted), entries,
    beforeReviewEntries: before && { tokens: before.tokens, entries: before.entries },
  };
}
