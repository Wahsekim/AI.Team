import { createHash } from 'node:crypto';

// `<prefix><from>_<to>-<digest8>.md`: the dates are those the moved lines start with, and the digest keeps two rotations of one day apart.
export function datedName(prefix, moved, dateOf) {
  const dates = moved.map(line => dateOf.exec(line)?.[1]).filter(Boolean).sort();
  const digest = createHash('sha256').update(moved.join('')).digest('hex').slice(0, 8);
  return `${prefix}${dates.length ? `${dates[0]}_${dates.at(-1)}-` : ''}${digest}.md`;
}
