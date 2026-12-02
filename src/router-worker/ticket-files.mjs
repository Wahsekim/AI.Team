import { readFileSync, lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { within } from './write-boundary.mjs';

// after's check of a passed ticket, run with no product command, so it needs no confirmation: a document ticket has no
// verification command that reads what it wrote.
const MARKDOWN = /\.(md|markdown)$/i;
export const READ_LIMIT = 1024 * 1024;
// Any error (a path through a file, a NUL byte, a name too long) means there is nothing there.
const statOf = path => { try { return lstatSync(path, { throwIfNoEntry: false }) ?? null; } catch { return null; } };
const FENCE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm;

// What a link names in the product: null for an anchor, a URL with a scheme, or a protocol-relative one.
function linkPath(target) {
  const bare = target.replace(/^<(.*)>$/, '$1');
  if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(bare)) return null;
  const path = bare.replace(/[?#].*$/, '');
  try { return decodeURIComponent(path); } catch { return path; }
}

// A run of backticks opens a code span that the next run of the same length closes; with no such run it is text. Each
// length's cursor only moves forward, so the scan stays linear however many backticks a file holds.
function withoutSpans(text) {
  const runs = [...text.matchAll(/`+/g)].map(match => ({ start: match.index, end: match.index + match[0].length, size: match[0].length }));
  const bySize = new Map(), cursor = new Map();
  runs.forEach((run, i) => { if (!bySize.has(run.size)) bySize.set(run.size, []); bySize.get(run.size).push(i); });
  let out = '', from = 0;
  runs.forEach((run, i) => {
    if (run.start < from) return;
    const same = bySize.get(run.size); let k = cursor.get(run.size) ?? 0;
    while (k < same.length && same[k] <= i) k++;
    cursor.set(run.size, k + 1);
    if (k < same.length) { out += text.slice(from, run.start); from = runs[same[k]].end; }
  });
  return out + text.slice(from);
}

// A destination in angle brackets ends at the bracket; a bare one at a space or at the parenthesis that closes the link.
function destination(text, at) {
  if (text[at] === '<') {
    for (let i = at + 1; i < text.length && text[i] !== '\n'; i++) if (text[i] === '>') return i > at + 1 ? text.slice(at, i + 1) : null;
    return null;
  }
  let depth = 0, i = at;
  for (; i < text.length && !/\s/.test(text[i]); i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && depth-- === 0) break;
  }
  return i > at ? text.slice(at, i) : null;
}

// Inline links and images, and reference definitions (not footnotes); code blocks and code spans are examples, not links.
export function linksOf(markdown) {
  const prose = withoutSpans(markdown.replace(FENCE, ''));
  return [...[...prose.matchAll(/\]\(\s*/g)].map(match => destination(prose, match.index + match[0].length)).filter(Boolean),
    ...[...prose.matchAll(/^ {0,3}\[(?!\^)[^\]\n]+\]:\s*(<[^>\n]+>|\S+)/gm)].map(match => match[1])];
}

// The files and folders the product holds once the committed tickets are committed: HEAD's, less those a committed ticket
// deleted, plus those it wrote. A path beyond a symbolic link is in neither, as the forges render it.
function committedTree(productRoot, head, changed, committed) {
  const ours = new Set(changed.filter(path => !path.endsWith('/') && committed.some(ticket => within(path, ticket.paths))));
  const files = new Set(head.filter(path => !ours.has(path))), dirs = new Set();
  for (const path of ours) if (statOf(join(productRoot, path))) files.add(path);
  for (const path of files) for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) dirs.add(path.slice(0, i));
  return { files, dirs };
}

// A link that starts with / names a path from the product root, as the forges render it; one that ends with / names a folder.
function resolves(tree, file, target) {
  const path = linkPath(target);
  if (path === null || path === '') return true;
  const full = posix.normalize(path.startsWith('/') ? `.${path}` : posix.join(posix.dirname(file), path)), name = full.replace(/\/+$/, '');
  if (name === '..' || name.startsWith('../')) return false;
  if (name === '.' || name === '') return true;
  return tree.dirs.has(name) || (!full.endsWith('/') && tree.files.has(name));
}

// Only a planned file the batch did not change and the commits do not hold is missing: it was never written. One that is
// absent and shows as changed was deleted or moved away, which a ticket may do.
function verdictOf(productRoot, ticket, changed, tree) {
  const planned = ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**'));
  const missing = planned.filter(path => !tree.files.has(path) && !changed.includes(path));
  const documents = changed.filter(path => MARKDOWN.test(path) && within(path, ticket.paths) && statOf(join(productRoot, path))?.isFile());
  const tooLarge = documents.filter(file => statOf(join(productRoot, file)).size > READ_LIMIT);
  const brokenLinks = documents.filter(file => !tooLarge.includes(file)).flatMap(file => [...new Set(linksOf(readFileSync(join(productRoot, file), 'utf8')))]
    .filter(link => !resolves(tree, file, link)).map(link => ({ file, link })));
  return missing.length || brokenLinks.length || tooLarge.length ? [{ ticket: ticket.id, missing, brokenLinks, ...(tooLarge.length ? { tooLarge } : {}) }] : [];
}

// `changed`: the paths the batch changed; `head`: the files of the product's commit; `passed`: the ids the engine passed;
// `dependents(ids)`: the ids of the tickets that build on them. A ticket that changed nothing is not committed, so it is not
// checked. A failed ticket is not committed, so a link to its files breaks: the check runs again on what is left until no
// ticket fails, and each failed ticket is told against that tree with its own files. Returns { ticket, missing, brokenLinks,
// tooLarge? } for each that fails.
export function ticketFiles({ productRoot, tickets, passed, changed, head, dependents }) {
  const checked = tickets.filter(ticket => passed.includes(ticket.id) && changed.some(path => within(path, ticket.paths)));
  const failed = new Set();
  for (;;) {
    const out = new Set([...failed, ...dependents([...failed])]), committed = checked.filter(ticket => !out.has(ticket.id));
    const tree = committedTree(productRoot, head, changed, committed), more = committed.filter(ticket => verdictOf(productRoot, ticket, changed, tree).length);
    if (!more.length) return checked.filter(ticket => failed.has(ticket.id)).flatMap(ticket => verdictOf(productRoot, ticket, changed, committedTree(productRoot, head, changed, [...committed, ticket])));
    for (const ticket of more) failed.add(ticket.id);
  }
}
