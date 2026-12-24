import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { flagPaths } from './review-triggers.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { readingOf } from './read-coverage.mjs';

// What an external review's payload will hold, as far as a draft shows it: the flagged files the tickets expect to change, at
// their size now. The payload gives each whole (external-evidence.mjs); the diff, new files and growth are not known yet.
const LARGEST = 5;

// 0 for a path the payload does not give whole, and for one that cannot be read: before judges the path itself.
function wholeBytes(productRoot, path) {
  try {
    if (!lstatSync(join(productRoot, path)).isFile()) return 0;
    const { kind, size } = readingOf(productRoot, { content: {} }, path);
    return kind === 'text' ? size : 0;
  } catch { return 0; }
}

const expectedOf = ticket => {
  const gone = [...(ticket.deletes ?? []), ...(ticket.moves ?? []).map(move => move.from)];
  return (ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**'))).filter(path => !gone.includes(path));
};

// For plan-check: one line per routed reviewer whose files alone are at 80% of maxPromptBytes or more. `setting`: the routed
// setting, or null when no review is external.
export function payloadWarnings({ productRoot, batch, review, setting }) {
  if (!setting) return [];
  const flagged = batch.tickets.flatMap(ticket => flagPaths(review, expectedOf(ticket), declaredOf(ticket, batch.sensitivePaths)).because), limit = setting.maxPromptBytes;
  return review.reviewers.filter(reviewer => setting.roles.includes(reviewer)).flatMap(reviewer => {
    const files = [...new Set(flagged.filter(entry => entry.reviewer === reviewer).map(entry => entry.path))]
      .map(path => ({ path, bytes: wholeBytes(productRoot, path) })).filter(file => file.bytes).sort((a, b) => b.bytes - a.bytes);
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    return 5 * bytes < 4 * limit ? [] : [`${reviewer} (external reviewer codex): the ${files.length} existing file(s) of its tickets hold ${bytes} bytes now, 80% or more of the maxPromptBytes of ${limit}. The payload gives each of them whole, with the diff and the new files on top, so it may pass the limit; the review then goes to the internal reviewer. Largest: ${files.slice(0, LARGEST).map(file => `${file.path} (${file.bytes})`).join(', ')}. To keep it external, split the batch: move some of these files to a later batch`];
  });
}
