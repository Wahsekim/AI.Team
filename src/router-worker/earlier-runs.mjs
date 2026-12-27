import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { ARCHIVE, RUN_ID, TICKET_ID } from './batch-files.mjs';
import { HELD } from './review-resolve.mjs';
import { LEFT } from './batch-left.mjs';

// ADR 0010, amendments of 2026-11-26 and 2026-11-27: the earlier runs of a ticket are the archived batches in which the engine
// ran a ticket of the same id, the ticket it names in `continues` or the ticket whose saved patch it resumes, followed through
// every such link the archives froze, and the kit did not commit it, since the kit last committed it. Tickets that only share a
// file are not one piece of work.
const RAN = ['passed', 'not-passed'];
const EARLIER_KEPT = 20;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// The ids of the tickets the kit committed in an archived batch.
export const committedIn = (instance, id) => new Set([readJSON(join(instance, ARCHIVE, id, 'commit.json'))?.commits, readJSON(join(instance, ARCHIVE, id, 'commits.json'))?.commits]
  .flatMap(list => Array.isArray(list) ? list.map(commit => commit?.ticket) : []));

const origin = (runId, file) => RUN_ID.test(runId) && file.endsWith('.patch') && TICKET_ID.test(file.slice(0, -'.patch'.length)) ? { runId, ticket: file.slice(0, -'.patch'.length) } : null;
// The saved patches a `resume` ({ patch, digest }) names: the one at its place, reviews/held/<run id>/<ticket>.patch or
// left/<run id>/<ticket>.patch, first, then each one with its bytes, whatever place or copy the resume names. Every saved
// patch is hashed once, at the first resume that needs it, for all the resumes looked up with the one returned function.
export function savedOriginsIn(instance) {
  // Read here, not at load: these modules import each other.
  const saved = [HELD, LEFT];
  const listed = dir => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
  let hashed = null;
  const all = () => (hashed ??= saved.flatMap(folder => listed(join(instance, folder)).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
    .flatMap(run => listed(join(instance, folder, run)).filter(entry => entry.isFile()).map(entry => entry.name).sort()
      .map(name => origin(run, name)).filter(Boolean).map(found => ({ found, digest: bytesDigest(readFileSync(join(instance, folder, found.runId, `${found.ticket}.patch`))) })))));
  return resume => {
    if (typeof resume?.patch !== 'string') return [];
    const named = saved.map(folder => resume.patch.startsWith(`${folder}/`) ? resume.patch.slice(folder.length + 1).split('/') : [])
      .map(rest => rest.length === 2 && origin(...rest)).find(Boolean);
    const twins = all().filter(entry => entry.digest === resume.digest).map(entry => entry.found);
    return named ? [named, ...twins.filter(found => found.runId !== named.runId || found.ticket !== named.ticket)] : twins;
  };
}

// `archived`: [{ id, record }], the archives' batch records as before read them. Each archive's after record and commits
// are read once and Git is not called, so the scan stays small however many batches a team archived. For a ticket and the
// resume it applies: `runs`, the newest EARLIER_KEPT, oldest first; `count`, how many there are; `every`, all of them with
// the findings of their batch; `work`, the ids whose work it takes up, its own first; `replan`, the one its latest run froze; `origin`, the scan candidate its latest run that had one
// froze; `stranger`, its `continues` when no archive holds that id.
export function earlierRuns(instance, archived) {
  const filed = archived.flatMap(({ record }) => Array.isArray(record?.tickets) ? record.tickets.filter(entry => typeof entry?.id === 'string') : []);
  const batches = archived.filter(({ id, record }) => RUN_ID.test(id) && typeof record?.openedAt === 'string' && Array.isArray(record.tickets))
    .sort((a, b) => a.record.openedAt.localeCompare(b.record.openedAt) || a.id.localeCompare(b.id))
    .map(({ id, record }) => {
      const after = readJSON(join(instance, ARCHIVE, id, 'after.json')), committed = committedIn(instance, id);
      const findings = (Array.isArray(after?.findings) ? after.findings : []).map(finding => finding?.code).filter(code => typeof code === 'string');
      return { committed: [...committed].filter(ticket => typeof ticket === 'string'), filed: record.tickets.filter(entry => typeof entry?.id === 'string'), ran: (Array.isArray(after?.tickets) ? after.tickets : []).filter(entry => RAN.includes(entry?.status) && typeof entry.id === 'string' && TICKET_ID.test(entry.id) && !committed.has(entry.id))
        .map(entry => ({ runId: id, ticket: entry.id, status: entry.status, ...(entry.ticketFiles === 'failed' ? { ticketFiles: 'failed' } : {}),
          ...(Array.isArray(entry.waitsOn) && entry.waitsOn.length && entry.waitsOn.every(on => typeof on === 'string' && TICKET_ID.test(on)) ? { waitsOn: entry.waitsOn } : {}), findings, replan: record.tickets.find(ticket => ticket?.id === entry.id)?.replan, origin: record.tickets.find(ticket => ticket?.id === entry.id)?.origin })) };
    });
  const originsOf = savedOriginsIn(instance);
  return (ticket, resume) => {
    const ids = [ticket.id], isMine = other => ids.some(id => same(id, other));
    const linked = (entry, patch) => [entry.continues, originsOf(patch)[0]?.ticket].filter(id => typeof id === 'string' && TICKET_ID.test(id) && !isMine(id));
    ids.push(...linked(ticket, resume));
    // Committed work is done: the id filed again is new work, and the runs before that commit are not its runs;
    // and so is a linked ticket the kit committed since: its runs before that commit are closed with it.
    const committedLast = id => batches.findLastIndex(batch => batch.committed.some(other => same(other, id))), since = committedLast(ticket.id);
    // The links an id froze since the kit last committed it are its own, this id's too: the ticket filed now need not repeat them.
    for (let i = 0; i < ids.length; i++) for (const entry of batches.slice(committedLast(ids[i]) + 1).flatMap(batch => batch.filed).filter(other => same(other.id, ids[i]))) ids.push(...linked(entry, entry.resume));
    const mine = batches.flatMap((batch, i) => i > since ? batch.ran.filter(run => isMine(run.ticket) && i > committedLast(run.ticket)) : []), plainRun = ({ runId, ticket: id, status }) => ({ runId, ticket: id, status });
    return { runs: mine.slice(-EARLIER_KEPT).map(plainRun), count: mine.length, every: mine.map(({ replan, origin, ...run }) => run), work: ids, replan: mine.at(-1)?.replan, origin: mine.findLast(run => run.origin)?.origin,
      stranger: typeof ticket.continues === 'string' && !filed.some(entry => same(entry.id, ticket.continues)) ? ticket.continues : null };
  };
}
