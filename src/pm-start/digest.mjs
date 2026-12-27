// The start state of a team, as the PM's load order names it (agents/pm.md, "Pre-Cycle Load Order"): the slices of
// the append-only logs a cold session reads, never the logs whole. Pure: text and the dashboard's collection in, text out.
import { listedReasons, openCount } from '../dashboard/model.mjs';

export const LIFECYCLE_ENTRIES = 10, DECISION_LINES = 20, MEMORY_BLOCKS = 2, BATCHES = 3;
// What shows a failure, an abort, a variance, a retry or an open need; a field that says "none" is left out.
const KEPT = ['Ticket', 'Status', 'Tokens', 'Variance', 'Outcome', 'Progress', 'Handoffs', 'Retry-of', 'Diverged-from', 'Round-trip', 'Notes'];
const NONE = /^none(\s+-.*|\s*\(.*)?$/i;
const sized = text => `${Buffer.byteLength(text)} bytes, ${text.split('\n').length} lines`;

// Each `## [NNN]` entry on one line, with the indented lines that continue a kept field. The template pads a comment after
// two spaces or more: that padding is cut, a `#` in a value is not.
export function lifecycleSlice(text, count = LIFECYCLE_ENTRIES) {
  const entries = []; let open = null, gap = false;
  for (const line of text.split('\n')) {
    if (/^## \[\d+\]/.test(line)) { entries.push({ head: line.slice(3).trim(), fields: [] }); open = null; continue; }
    const entry = entries.at(-1), field = /^- ([A-Za-z][\w -]*):(.*)$/.exec(line);
    if (!entry) continue;
    if (field) { const said = field[2].replace(/\s{2,}#.*$/, '').trim();
      open = KEPT.includes(field[1]) ? { name: field[1], parts: said && !NONE.test(said) ? [said] : [] } : null;
      if (open) entry.fields.push(open);
      gap = false; }
    else if (!line.trim()) gap = true;
    // After a blank line only a list item still belongs to the field.
    else if (open && /^\s+\S/.test(line) && (!gap || /^\s+[-*+] /.test(line))) { open.parts.push(line.trim().replace(/^[-*+] /, '')); gap = false; }
    else open = null;
  }
  const counter = /^Next NNN to assign[^\d\n]*(\d+)/m.exec(text)?.[1] ?? null;
  return { counter, total: entries.length, entries: entries.slice(-count).map(({ head, fields }) => [head, ...fields.filter(field => field.parts.length).map(field => `${field.name}: ${field.parts.join('; ')}`)].join(' | ')) };
}

export const lastLines = (text, count = DECISION_LINES) => text.split('\n').filter(line => line.trim()).slice(-count);

export const DATED_BLOCK = /^## \d{4}-\d{2}-\d{2}/;
// The counters block as written, and the last dated blocks whole.
export function memorySlice(text, count = MEMORY_BLOCKS) {
  const sections = text.split(/^(?=## )/m);
  const counters = sections.find(section => /^## Counters\b/.test(section))?.split(/^---\s*$/m)[0].trim() ?? null;
  const dated = sections.filter(section => DATED_BLOCK.test(section));
  return { counters, total: dated.length, blocks: dated.slice(-count).map(block => block.trim()) };
}

// The `## Index` section of the lessons file; null when it has none.
export const indexOf = text => text.split(/^(?=## )/m).find(section => /^## Index\b/.test(section))?.replace(/^## Index.*\n/, '').trim() ?? null;

const blocked = block => block.note ?? [block.ticket, block.step].filter(Boolean).join(' ');
const batchLine = row => `${row.runId}: ${row.phase}${row.halt ? `, halted (${row.halt})` : ''}, ${row.passed ?? '?'} of ${row.tickets} ticket(s) passed, ${row.commits} commit(s), ${row.tokens.state === 'counting' ? 'not settled' : 'settled'}`;
const todoLine = todo => `${todo.id} ${todo.kind}: ${todo.title}${todo.blocks?.length ? ` (blocks: ${todo.blocks.map(blocked).join('; ')})` : ''}`;

export function startDigest({ collected, files, handbacks = [] }) {
  const out = [], section = (title, lines) => out.push(`## ${title}`, ...(lines.length ? lines : ['none']), '');
  const value = field => field?.value ?? null;
  // What could not be read is said, never shown as an empty list.
  const unread = fields => fields.flatMap(field => (field.state === 'unavailable' ? [field.reason] : listedReasons(field.leftOut ?? []))).map(reason => `not read: ${reason}`);
  out.push(`# Start state: ${value(collected.project.name) ?? 'unnamed team'} (${value(collected.project.mode)}), ${collected.collectedAt}`, '');
  if (files.missing.length) section('Missing files (bootstrap incomplete)', files.missing);

  const batch = value(collected.batch), history = collected.history.slice(-BATCHES);
  section(`Batches (${collected.history.length} on record, the last ${history.length} shown)`, [...history.map(batchLine),
    ...(batch ? [`delivery of ${batch.runId}: ${value(batch.delivery) ?? batch.delivery.reason}`] : [])]);
  // Without a batch header in the log every entry is attended work: the lifecycle slice below is that work.
  const attended = value(collected.attended);
  if (attended?.afterBatch) { const shown = attended.entries.slice(-LIFECYCLE_ENTRIES);
    section(`Attended work since the last batch (${attended.entries.length}${shown.length < attended.entries.length ? `, the last ${shown.length} shown` : ''})`, shown.map(entry => `[${entry.number}] ${entry.title} | ${entry.ticket ?? 'no ticket'} | ${entry.status ?? 'no status'}`)); }
  const sources = [collected.escalations, collected.todos], todos = sources.flatMap(field => value(field) ?? []);
  section(`Owner to-dos and escalations open (${openCount(sources).label})`, [...unread(sources), ...todos.map(todoLine)]);
  if (handbacks.length) section(`Helper hand-backs not read (${handbacks.length})`, ['The PM reads each one now with helper.mjs --read-handback <id> and acts on it (agents/pm.md, "Helper Session").',
    ...handbacks.map(({ id, date, bytes }) => `${id} ${date}, ${bytes} bytes`)]);

  if (files.lifecycle !== null) { const slice = lifecycleSlice(files.lifecycle);
    section(`agents/lifecycle.md (${sized(files.lifecycle)}): next entry ${slice.counter ?? 'not found'}, the last ${slice.entries.length} of ${slice.total} entries`, slice.entries); }
  if (files.decisions !== null) { const lines = lastLines(files.decisions);
    section(`pm-decisions.md (${sized(files.decisions)}): the last ${lines.length} lines that are not blank`, lines); }
  if (files.memory !== null) { const slice = memorySlice(files.memory);
    section(`memory/pm.md (${sized(files.memory)}): counters and the last ${slice.blocks.length} of ${slice.total} dated blocks`, [slice.counters ?? 'no "## Counters" block found', '',
      ...(slice.total ? slice.blocks : ['no dated block found: a block starts with "## YYYY-MM-DD"'])]); }
  if (files.lessons !== null) section(`agents/lessons.md (${sized(files.lessons)}): the index`, [indexOf(files.lessons) ?? 'no "## Index" section found: read the index lines of the file, never an archive whole']);
  return out.join('\n');
}
