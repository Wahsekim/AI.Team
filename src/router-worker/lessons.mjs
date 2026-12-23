import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE, RUN_ID } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { archivedCommits } from './review-periodic.mjs';

// The lessons a ticket names are planning data: they cite the index, as a lifecycle `- Lessons:` line does, and grant nothing.
// The id and index-line forms are the ones scripts/lessons-stats.sh reads.
export const LESSONS_FILE = 'agents/lessons.md', MAX_LESSONS = 10;
const LESSON_ID = /^L[0-9]{2,4}$/, INDEX_LINE = /^- (L[0-9]{2,4}) - [A-Za-z0-9<>_-]+ - /;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

export const lessonsWellFormed = lessons => Array.isArray(lessons) && lessons.length >= 1 && lessons.length <= MAX_LESSONS
  && lessons.every(id => typeof id === 'string' && LESSON_ID.test(id)) && new Set(lessons).size === lessons.length;

// "<ticket>: <ids>" for each ticket naming a lesson the instance's index does not hold; a missing index holds none.
export function unindexedLessons(instance, tickets) {
  let text = '';
  try { text = readFileSync(join(instance, LESSONS_FILE), 'utf8'); } catch { /* no index: every named lesson is unknown */ }
  const held = new Set(text.split('\n').map(line => line.match(INDEX_LINE)?.[1]).filter(Boolean));
  return tickets.flatMap(ticket => { const unknown = (ticket.lessons ?? []).filter(id => !held.has(id)); return unknown.length ? [`${ticket.id}: ${unknown.join(', ')}`] : []; });
}

// The lessons of each ticket the kit committed, and when, from archives whose batch record is intact, with the commits
// archivedCommits trusts (sealed commit record, or the commits a sealed abandon note names); oldest batch first.
export function batchCitations(instance) {
  let ids;
  try { ids = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory() && RUN_ID.test(entry.name)).map(entry => entry.name); } catch { return []; }
  return ids.map(id => ({ id, batch: readJSON(join(instance, ARCHIVE, id, 'batch.json')), commit: readJSON(join(instance, ARCHIVE, id, 'commit.json')) }))
    .filter(({ id, batch, commit }) => intact(batch, 'batch-open') && batch.runId === id && typeof batch.openedAt === 'string' && Array.isArray(batch.tickets)
      && (commit === null || commit.batchDigest === batch.digest))
    .map(record => ({ ...record, made: archivedCommits(instance, record.id) })).filter(({ made }) => made)
    .sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt) || a.id.localeCompare(b.id))
    .flatMap(({ id, batch, made }) => {
      const committed = new Set(made.commits.map(commit => commit?.ticket));
      return batch.tickets.filter(ticket => committed.has(ticket?.id) && lessonsWellFormed(ticket.lessons)).map(ticket => ({ runId: id, ticket: ticket.id, lessons: ticket.lessons, at: made.at }));
    });
}
