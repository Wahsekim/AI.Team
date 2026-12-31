import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE, RUN_ID } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { linesByKind } from './review-periodic.mjs';

// The validator's match of the reviewer calls the kit sealed against the lifecycle log (agents/lifecycle.template.md, Review
// entries): a call is an archived batch verdict, or a line of a review between batches that had a brief. An entry names its
// call with `- Review: <run or period id> <reviewer> attempt <n>`, as the pm-decisions.md line prints it. Nothing is written.
const LIFECYCLE = 'agents/lifecycle.md', LIFECYCLE_ARCHIVE = 'agents/archive', SHOWN = 10;
export const MARKER = /^Review entries required from:[ \t]*[*"'`]{0,2}([^*"'`\s]*)/m;
const ENTRY = /^## \[/m;
const LINK = /^- Review:[ \t]+(\S+)[ \t]+(\S+)[ \t]+attempt[ \t]+(\d+)(?:[ \t]+#.*)?[ \t]*$/m;
const isDate = text => { const time = Date.parse(`${text}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text; };
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const keyOf = call => `${call.id} ${call.reviewer} ${call.attempt}`;
const saidOf = call => `${call.id} ${call.reviewer} attempt ${call.attempt}${call.provider ? ` (${call.provider})` : ''} (${call.date})`;

function batchCalls(instance) {
  let ids; try { ids = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory() && RUN_ID.test(entry.name)).map(entry => entry.name).sort(); } catch { ids = []; }
  return ids.map(id => {
    const file = `${ARCHIVE}/${id}/reviews.json`, text = readText(join(instance, file));
    if (!text) return lstatSync(join(instance, file), { throwIfNoEntry: false }) ? { problem: `${file} is empty or cannot be read: its reviewer calls were not matched` } : { calls: [] };
    let kept; try { kept = JSON.parse(text); } catch { kept = null; }
    if (!(kept?.runId === id && Array.isArray(kept.entries) && kept.entries.every(entry => intact(entry, 'review-verdict') && entry.runId === id)))
      return { problem: `${file} was changed: its reviewer calls were not matched` };
    // A finalization entry (ADR 0012, decision 5) closes the call of the first answer it names; it is no call of its own.
    return { calls: kept.entries.filter(entry => !entry.finalizes).map(entry => ({ id, reviewer: entry.reviewer, attempt: entry.attempt, date: entry.judgedAt.slice(0, 10), ...(entry.provider ? { provider: entry.provider } : {}) })) };
  });
}
// Attempts at a part are counted per part, so a part's call is named by its brief's number, as its pm-decisions.md line prints it.
// A line with no brief (nothing to review, not triggered) dispatched no reviewer.
const unread = (instance, file) => { try { readFileSync(join(instance, file)); return false; } catch (error) { return error.code !== 'ENOENT'; } };
const betweenCalls = instance => linesByKind(instance).map(found => found.problem ? { problem: found.problem }
  : unread(instance, found.file) ? { problem: `${found.file} cannot be read: its reviewer calls were not matched` }
  : { calls: found.lines.filter(line => line.briefAttempt !== null).map(line => ({ id: line.id, reviewer: line.reviewer, attempt: line.part ? line.briefAttempt : line.attempt, date: line.at.slice(0, 10) })) });

// Each entry that names a call, the archives included: an entry is the text under one `## [NNN]` header, and its first Review line is its call.
export function linkedEntries(instance) {
  let archives; try { archives = readdirSync(join(instance, LIFECYCLE_ARCHIVE)).filter(name => /^lifecycle-.*\.md$/.test(name)).map(name => join(LIFECYCLE_ARCHIVE, name)); } catch { archives = []; }
  return [LIFECYCLE, ...archives].flatMap(path => readText(join(instance, path)).split(ENTRY).slice(1).map(text => ({ path, text }))).flatMap(({ path, text }) => {
    const found = LINK.exec(text);
    return found ? [{ id: found[1], reviewer: found[2], attempt: Number(found[3]), path, text }] : [];
  });
}
function linkedCounts(instance) {
  const counts = new Map();
  for (const entry of linkedEntries(instance)) counts.set(keyOf(entry), (counts.get(keyOf(entry)) ?? 0) + 1);
  return counts;
}

// The validator's lines, each starting PASS or WARN; none when the kit recorded no reviewer call.
export function reviewEntryReport(instance) {
  const found = [...batchCalls(instance), ...betweenCalls(instance)], problems = found.filter(item => item.problem).map(item => `WARN ${item.problem}`);
  const calls = found.flatMap(item => item.calls ?? []);
  if (!calls.length) return problems;
  const from = MARKER.exec(readText(join(instance, LIFECYCLE)))?.[1];
  if (from !== undefined && !isDate(from)) return [...problems, `WARN ${LIFECYCLE}: 'Review entries required from: ${from}' is not a date, so no reviewer call is matched: write it as YYYY-MM-DD (UTC)`];
  if (!from) return [...problems, `WARN ${LIFECYCLE} has no 'Review entries required from: <YYYY-MM-DD>' line, so the ${calls.length} reviewer call(s) the kit recorded are not matched to lifecycle entries: add the line with today's date (agents/lifecycle.template.md)`];
  const due = calls.filter(call => call.date >= from), before = calls.length - due.length, linked = linkedCounts(instance);
  const missing = due.filter(call => { const left = linked.get(keyOf(call)) ?? 0; linked.set(keyOf(call), left - 1); return left < 1; });
  if (!missing.length) return [...problems, `PASS each of the ${due.length} reviewer call(s) from ${from} on has its lifecycle entry${before ? ` (${before} recorded before)` : ''}`];
  return [...problems, `WARN ${missing.length} of ${due.length} reviewer call(s) from ${from} on have no lifecycle entry: ${missing.slice(0, SHOWN).map(saidOf).join(', ')}${missing.length > SHOWN ? `, ... (${missing.length} in all)` : ''}; add one entry for each, with the line "- Review: <run or period id> <reviewer> attempt <n>", its estimate, the Agent-tool tokens (or measure-spawn.mjs harness_eq) and its outcome${missing.some(call => call.provider) ? '; for each call answered by the external reviewer (codex) the kit writes the entry: node kit/scripts/lifecycle-entry.mjs external --instance . --review "<run id> <reviewer> attempt <n>"' : ''}`];
}
