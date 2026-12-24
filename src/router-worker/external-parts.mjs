import { fenced } from './review-brief.mjs';
import { patchPaths } from './external-evidence.mjs';

// The parts an outgoing message is joined from, so that a refusal can name the part a line lies in, in words already
// masked: one known by its name alone, one the PM can open (row `first` of the part is its line 1), or the diff section.
const SEPARATOR = '\n\n';
export const named = (name, text) => ({ name, text });
export const wholeFile = (name, path, body, info) => ({ name, first: 2, text: `### ${path}\n${fenced(body, info)}` });
export const joined = parts => `${parts.map(part => part.text).join(SEPARATOR)}\n`;

// A row of a diff's body starts with a space, + or -, so a bare header or fence is never quoted content.
function inDiff(rows, row, mask) {
  let hunk = false;
  for (let at = row; at >= 0 && !/^`{4}/.test(rows[at]); at--) {
    if (rows[at].startsWith('@@')) hunk = true;
    if (rows[at].startsWith('diff --git ')) return `${hunk && rows[row].startsWith('-') ? 'a removed line in ' : ''}the diff of ${mask(patchPaths(rows[at]).at(-1))}`;
  }
  return 'the diff section';
}

// Where line `line` of the joined message lies.
export function placeOf(parts, line, mask) {
  let row = line - 1, at = 0;
  for (let size; at < parts.length - 1 && row >= (size = parts[at].text.split('\n').length + 1); at++) row -= size;
  const { name, text, first, diff } = parts[at];
  if (diff) return inDiff(text.split('\n'), row, mask);
  return first !== undefined && row >= first ? `${name} line ${row - first + 1}` : name;
}
