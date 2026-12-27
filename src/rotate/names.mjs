import { createHash } from 'node:crypto';

// The line a finished rotation leaves in its log. No date first: every reader takes a line that starts with a date for a decision.
export const RECORD = /^Rotated \d{4}-\d{2}-\d{2}: \d+ lines moved to agents\/archive\/(\S+)\.\r?\n?$/;
export const recordLine = (today, moved, archive) => `Rotated ${today}: ${moved.length} lines moved to ${archive}.\n`;

export const DECISIONS_ARCHIVE = 'pm-decisions-archive-';

// `<prefix><from>_<to>-<digest8>.md`: the dates are those the moved lines start with, and the digest keeps two rotations of one day apart.
export function datedName(prefix, moved, dateOf) {
  const dates = moved.map(line => dateOf.exec(line)?.[1]).filter(Boolean).sort();
  const digest = createHash('sha256').update(moved.join('')).digest('hex').slice(0, 8);
  return `${prefix}${dates.length ? `${dates[0]}_${dates.at(-1)}-` : ''}${digest}.md`;
}
