import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE, RUN_ID } from './batch.mjs';
import { intact } from './batch-close.mjs';
import { linesByKind } from './review-periodic.mjs';

// The validator's match of the reviewer calls the kit sealed against the lifecycle log (agents/lifecycle.template.md, Review
// entries): a call is an archived batch verdict, or a line of a review between batches that had a brief. An entry names its
// call with `- Review: <run or period id> <reviewer> attempt <n>`, as the pm-decisions.md line prints it. Nothing is written.
const LIFECYCLE = 'agents/lifecycle.md', LIFECYCLE_ARCHIVE = 'agents/archive', SHOWN = 10;
const MARKER = /^Review entries required from: [*"'`]{0,2}(\d{4}-\d{2}-\d{2})/m, LINK = /^- Review: (\S+) (\S+) attempt (\d+)\b/gm;
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const keyOf = call => `${call.id} ${call.reviewer} ${call.attempt}`;
const saidOf = call => `${call.id} ${call.reviewer} attempt ${call.attempt} (${call.date})`;

function batchCalls(instance) {
  let ids; try { ids = readdirSync(join(instance, ARCHIVE)).filter(id => RUN_ID.test(id)).sort(); } catch { ids = []; }
  return ids.map(id => {
    const file = `${ARCHIVE}/${id}/reviews.json`, text = readText(join(instance, file));
    if (!text) return { calls: [] };
    let kept; try { kept = JSON.parse(text); } catch { kept = null; }
    if (!(kept?.runId === id && Array.isArray(kept.entries) && kept.entries.every(entry => intact(entry, 'review-verdict') && entry.runId === id)))
      return { problem: `${file} was changed: its reviewer calls were not matched` };
    return { calls: kept.entries.map(entry => ({ id, reviewer: entry.reviewer, attempt: entry.attempt, date: entry.judgedAt.slice(0, 10) })) };
  });
}
// A line with no brief (nothing to review, not triggered) dispatched no reviewer.
const betweenCalls = instance => linesByKind(instance).map(found => found.problem ? { problem: found.problem }
  : { calls: found.lines.filter(line => line.briefAttempt !== null).map(line => ({ id: line.id, reviewer: line.reviewer, attempt: line.attempt, date: line.at.slice(0, 10) })) });

function linkedKeys(instance) {
  let archives; try { archives = readdirSync(join(instance, LIFECYCLE_ARCHIVE)).filter(name => /^lifecycle-.*\.md$/.test(name)).map(name => join(LIFECYCLE_ARCHIVE, name)); } catch { archives = []; }
  return new Set([LIFECYCLE, ...archives].flatMap(path => [...readText(join(instance, path)).matchAll(LINK)].map(found => `${found[1]} ${found[2]} ${Number(found[3])}`)));
}

// The validator's lines, each starting PASS or WARN; none when the kit recorded no reviewer call.
export function reviewEntryReport(instance) {
  const found = [...batchCalls(instance), ...betweenCalls(instance)], problems = found.filter(item => item.problem).map(item => `WARN ${item.problem}`);
  const calls = found.flatMap(item => item.calls ?? []);
  if (!calls.length) return problems;
  const from = MARKER.exec(readText(join(instance, LIFECYCLE)))?.[1];
  if (!from) return [...problems, `WARN ${LIFECYCLE} has no 'Review entries required from: <YYYY-MM-DD>' line, so the ${calls.length} reviewer call(s) the kit recorded are not matched to lifecycle entries: add the line with today's date (agents/lifecycle.template.md)`];
  const due = calls.filter(call => call.date >= from), before = calls.length - due.length, linked = linkedKeys(instance);
  const missing = due.filter(call => !linked.has(keyOf(call)));
  if (!missing.length) return [...problems, `PASS each of the ${due.length} reviewer call(s) from ${from} on has its lifecycle entry${before ? ` (${before} recorded before)` : ''}`];
  return [...problems, `WARN ${missing.length} of ${due.length} reviewer call(s) from ${from} on have no lifecycle entry: ${missing.slice(0, SHOWN).map(saidOf).join(', ')}${missing.length > SHOWN ? `, ... (${missing.length} in all)` : ''}; add one entry for each, with the line "- Review: <run or period id> <reviewer> attempt <n>", its estimate, the Agent-tool tokens (or measure-spawn.mjs harness_eq) and its outcome`];
}
