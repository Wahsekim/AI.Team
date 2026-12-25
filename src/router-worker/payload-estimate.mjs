import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flagPaths } from './review-triggers.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { readingOf } from './read-coverage.mjs';
import { inside } from './packages.mjs';
import { plannedPaths } from './batch-admission.mjs';
import { plain } from './batch-files.mjs';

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

const expectedOf = ticket => {
  const gone = [...(ticket.deletes ?? []), ...(ticket.moves ?? []).map(move => move.from)];
  return (ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**'))).filter(path => !gone.includes(path));
};

// For plan-check: one line per routed reviewer whose files alone are at 80% of maxPromptBytes or more. `setting`: the routed
// setting, or null when no review is external.
export function payloadWarnings({ productRoot, batch, review, setting }) {
  if (!setting) return [];
  const flaggedOf = ticket => { const expected = expectedOf(ticket); return flagPaths(review, plannedPaths(ticket), declaredOf(ticket, batch.sensitivePaths)).because.filter(entry => expected.includes(entry.path)); };
  const flagged = batch.tickets.flatMap(flaggedOf), limit = setting.maxPromptBytes;
  const sizes = new Map(), sizeOf = path => { if (!sizes.has(path)) sizes.set(path, wholeBytes(productRoot, path)); return sizes.get(path); };
  return review.reviewers.filter(reviewer => setting.roles.includes(reviewer)).flatMap(reviewer => {
    const files = [...new Set(flagged.filter(entry => entry.reviewer === reviewer).map(entry => entry.path))]
      .map(path => ({ path, bytes: sizeOf(path) })).filter(file => file.bytes).sort((a, b) => b.bytes - a.bytes);
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    return 5 * bytes < 4 * limit ? [] : [`${reviewer} (external reviewer codex): the ${files.length} existing file(s) of its tickets hold ${bytes} bytes now, 80% or more of the maxPromptBytes of ${limit}. The payload gives each of them whole, with the diff and the new files on top, so it may pass the limit; the review then goes to the internal reviewer. Largest: ${files.slice(0, LARGEST).map(file => `${plain(file.path)} (${file.bytes})`).join(', ')}. To keep it external, split the batch: move some of these files to a later batch`];
  });
}
