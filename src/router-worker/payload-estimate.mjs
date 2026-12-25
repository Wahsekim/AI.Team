import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flagPaths } from './review-triggers.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { readingOf } from './read-coverage.mjs';
import { inside } from './packages.mjs';
import { plannedPaths } from './batch-admission.mjs';
import { plain } from './batch-files.mjs';
import { SPLIT_ROLES } from './review-split.mjs';

// What an external review's payload will hold, as far as a draft shows it: the flagged files the tickets expect to change, at
// their size now. The payload gives each whole (external-evidence.mjs); the diff, new files and growth are not known yet.
const LARGEST = 5;

// 0 for a path the payload does not give whole, and for one that cannot be read: before judges the path itself.
function wholeBytes(productRoot, path) {
  try {
    const file = join(productRoot, path);
    if (!inside(productRoot, path) || !lstatSync(file).isFile()) return 0;
    const bytes = readFileSync(file), { kind, size } = readingOf(productRoot, { content: {} }, path, bytes);
    return kind === 'text' && isUtf8(bytes) ? size : 0;
  } catch { return 0; }
}

// An ADR of the review list, a path in the team; before and the payload judge the path itself.
function adrBytes(instance, path) {
  try { const file = lstatSync(join(instance, path)); return file.isFile() ? file.size : 0; } catch { return 0; }
}

const expectedOf = ticket => {
  const gone = [...(ticket.deletes ?? []), ...(ticket.moves ?? []).map(move => move.from)];
  return (ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**'))).filter(path => !gone.includes(path));
};

// For plan-check: one line per routed reviewer whose files alone are at 80% of maxPromptBytes or more: those of all its
// tickets, or of its largest ticket with the ADRs and rules each call carries when its review can be split by ticket. `setting`: the routed setting, or null when no
// review is external.
export function payloadWarnings({ instance, productRoot, batch, review, setting }) {
  if (!setting) return [];
  const flaggedOf = ticket => { const expected = expectedOf(ticket); return flagPaths(review, plannedPaths(ticket), declaredOf(ticket, batch.sensitivePaths)).because.filter(entry => expected.includes(entry.path)); };
  const flagged = batch.tickets.map(ticket => ({ id: ticket.id, entries: flaggedOf(ticket) })), limit = setting.maxPromptBytes;
  const sizes = new Map(), sizeOf = path => { if (!sizes.has(path)) sizes.set(path, wholeBytes(productRoot, path)); return sizes.get(path); };
  return review.reviewers.filter(reviewer => setting.roles.includes(reviewer)).flatMap(reviewer => {
    const held = entries => {
      const files = [...new Set(entries.filter(entry => entry.reviewer === reviewer).map(entry => entry.path))].map(path => ({ path, bytes: sizeOf(path) })).filter(file => file.bytes).sort((a, b) => b.bytes - a.bytes);
      return { files, bytes: files.reduce((sum, file) => sum + file.bytes, 0) };
    };
    const largest = files => files.slice(0, LARGEST).map(file => `${plain(file.path)} (${file.bytes})`).join(', ');
    if (SPLIT_ROLES.includes(reviewer)) {
      const { id, files, bytes } = flagged.map(({ id, entries }) => ({ id, ...held(entries) })).reduce((most, next) => next.bytes > most.bytes ? next : most);
      const shared = review.adrs.reduce((sum, path) => sum + adrBytes(instance, path), 0) + review.rules.filter(rule => rule.reviewer === reviewer).reduce((sum, rule) => sum + Buffer.byteLength(rule.text), 0);
      return 5 * (bytes + shared) < 4 * limit ? [] : [`${reviewer} (external reviewer codex): the ${files.length} existing file(s) of ticket ${plain(id)} hold ${bytes} bytes now, and the ADRs and rules each call carries hold ${shared} bytes: together 80% or more of the maxPromptBytes of ${limit}. A review over the limit is made in several calls, each with whole tickets, and each call gives these files whole, with the diff and the new files on top. When a ticket alone passes the limit, the review goes to the internal reviewer. Largest: ${largest(files)}. To keep it external, split the ticket: move some of these files to another ticket`];
    }
    const { files, bytes } = held(flagged.flatMap(ticket => ticket.entries));
    return 5 * bytes < 4 * limit ? [] : [`${reviewer} (external reviewer codex): the ${files.length} existing file(s) of its tickets hold ${bytes} bytes now, 80% or more of the maxPromptBytes of ${limit}. The payload gives each of them whole, with the diff and the new files on top, so it may pass the limit; the review then goes to the internal reviewer. Largest: ${largest(files)}. To keep it external, split the batch: move some of these files to a later batch`];
  });
}
