// ADR 0010, amendment of 2026-12-09: a resumed ticket whose work already passed its check in an archived batch, on this
// HEAD and with this text, runs again with no exec call. All of it is read from the records that batch sealed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { ARCHIVE, RUN_ID, plain } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { DEPENDENCY_HELD } from './held-reasons.mjs';
import { attributable, heldAt, HELD } from './review-resolve.mjs';
import { leftAt, LEFT } from './batch-left.mjs';

const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
// What a later run of the same ticket carries by construction, and readFirst, which only an exec call reads. `methods` is in the records
// of an earlier kit alone. `size` sets an allowance. The rest of a sealed ticket is its text.
const NOT_TEXT = ['earlierRuns', 'continues', 'replan', 'resume', 'checkOnly', 'readFirst', 'methods', 'size'];
const textOf = sealed => Object.fromEntries(Object.entries(sealed).filter(([key]) => !NOT_TEXT.includes(key)));
// The exec worker runs a ticket's moves, deletes and setup commands; a patch carries none of them.
export const needsExec = ticket => Boolean(ticket.moves?.length || ticket.deletes?.length || ticket.setupCommands?.length);

export function checkOnlyFieldProblem(ticket) {
  if (ticket.checkOnly === undefined) return null;
  if (ticket.checkOnly !== true) return `Ticket ${ticket.id}: checkOnly is given as true or left out`;
  if (ticket.resume === undefined) return `Ticket ${ticket.id}: checkOnly needs the resume it checks again`;
  if (needsExec(ticket)) return `Ticket ${ticket.id}: checkOnly is not for a ticket with moves, deletes or setupCommands, which the exec worker runs. Leave checkOnly out`;
  return null;
}

// The run a kit-saved patch path names, { runId, held }; null when the path is not the one the kit saves this ticket's work at.
function savedAt(ticketId, patch) {
  const folder = [LEFT, HELD].find(name => patch.startsWith(`${name}/`)), runId = folder && patch.slice(folder.length + 1).split('/')[0];
  return folder && RUN_ID.test(runId) && patch === (folder === LEFT ? leftAt : heldAt)(runId, ticketId) ? { runId, held: folder === HELD } : null;
}
const notSaved = ticketId => `its resume is not the patch the kit saved for it (${LEFT}/<run id>/${plain(ticketId)}.patch or ${HELD}/<run id>/${plain(ticketId)}.patch)`;
const cannotRun = (ticket, why) => `Ticket ${ticket.id} cannot run check-only: ${why}. Leave checkOnly out and the exec worker takes up the resumed work`;
// The refusal of a check-only ticket the draft alone shows, or null.
export const checkOnlyResumeProblem = ticket => ticket.checkOnly && !savedAt(ticket.id, ticket.resume) ? cannotRun(ticket, notSaved(ticket.id)) : null;

// The archived batch a kit-saved patch path names, with its sealed records; null when the path is not such a patch.
function archiveOf(instance, ticketId, patch) {
  const saved = savedAt(ticketId, patch);
  if (!saved) return null;
  const { runId } = saved, at = name => readJSON(join(instance, ARCHIVE, runId, name));
  return { ...saved, batch: at('batch.json'), after: at('after.json'), abandoned: at('abandoned.json') };
}

// Whether that batch gives the ticket's saved work as passed, judged by no reviewer and not run since: {problem} or
// {runId, batch, after, frozen, earlier}. `runs`: the runs of the ticket's own line the kit did not commit, oldest first (earlier-runs.mjs).
export function passedIn(instance, ticketId, patch, runs) {
  const archive = archiveOf(instance, ticketId, patch);
  if (!archive) return { problem: notSaved(ticketId) };
  const { runId, batch, after, abandoned } = archive;
  if (!attributable(batch, after) || batch.runId !== runId) return { problem: `the records of batch ${runId} are not the ones before and after wrote` };
  const earlier = after.tickets.find(entry => entry?.id === ticketId), frozen = batch.tickets.find(entry => entry?.id === ticketId);
  if (earlier?.status !== 'passed' || !frozen || !Array.isArray(earlier.changedPaths) || !earlier.entries) return { problem: `batch ${runId} does not give it as passed` };
  // Only abort archives passed work with no commit, and its record names each ticket no review passed, taken out of the tree or not.
  if (!intact(abandoned, 'batch-archived-without-commit') || !Array.isArray(abandoned.held)) return { problem: `batch ${runId} was not archived by abort, or the record abort wrote was changed` };
  const hold = abandoned.held.find(entry => entry?.ticket === ticketId);
  // With these reasons no reviewer judged the ticket; the review runs again in the new batch.
  if (hold && !['not-reviewed', DEPENDENCY_HELD].includes(hold.reason)) return { problem: `its work was held on a review of batch ${runId} (${plain(String(hold.reason))}); only work no reviewer judged is checked again alone` };
  if (archive.held && !(hold?.state === 'patch' && hold.patch === patch && hold.by === 'abort')) return { problem: `its resume is not the patch abort held for it in batch ${runId}` };
  const last = runs.at(-1);
  if (last?.runId !== runId) return { problem: last ? `it ran again since batch ${runId}, in batch ${last.runId} (${last.status})` : `batch ${runId} is not a run of it the kit left uncommitted` };
  return { runId, batch, after, frozen, earlier };
}

// {problem} or {source, paths, entries}. `sealed`: the ticket as this batch seals it; `commands`: this batch's verification commands.
export function checkOnlySource({ instance, head, ticket, plan, sealed, commands, runs }) {
  const refuse = why => ({ problem: cannotRun(ticket, why) });
  const found = passedIn(instance, ticket.id, ticket.resume, runs);
  if (found.problem) return refuse(found.problem);
  const { runId, batch, after, frozen, earlier } = found;
  if (batch.productHead !== head) return refuse(`the product HEAD moved since batch ${runId} (${String(batch.productHead).slice(0, 8)} then, ${head.slice(0, 8)} now), so the earlier check judged another tree`);
  const now = textOf(sealed), then = textOf(frozen);
  const changed = [...new Set([...Object.keys(now), ...Object.keys(then)])].filter(key => digest(now[key] ?? null) !== digest(then[key] ?? null)).sort();
  if (changed.length) return refuse(`its ${changed.join(', ')} changed since batch ${runId}`);
  if (digest(commands) !== digest(batch.verificationCommands)) return refuse(`the verification commands changed since batch ${runId}`);
  if (digest([...plan.paths].sort()) !== digest([...earlier.changedPaths].sort())) return refuse(`its patch does not change the paths that passed in batch ${runId}`);
  return { source: { runId, batchDigest: batch.digest, afterDigest: after.digest }, paths: earlier.changedPaths, entries: earlier.entries };
}
