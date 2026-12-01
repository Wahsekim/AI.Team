import { readFileSync, lstatSync } from 'node:fs';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { within } from './write-boundary.mjs';

// after's check of a passed ticket, run with no product command, so it needs no confirmation: a document ticket has no
// verification command that reads what it wrote.
const MARKDOWN = /\.(md|markdown)$/i;
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const isFile = path => Boolean(lstatSync(path, { throwIfNoEntry: false })?.isFile());

// What a link names in the product: null for an anchor, a URL with a scheme, or a protocol-relative one.
function linkPath(target) {
  const bare = target.replace(/^<(.*)>$/, '$1');
  if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(bare)) return null;
  const path = bare.replace(/[?#].*$/, '');
  try { return decodeURIComponent(path); } catch { return path; }
}

// Inline links and images, and reference definitions (not footnotes); code blocks and code spans are examples, not links.
export function linksOf(markdown) {
  const prose = markdown.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, '').replace(/(`+)[^`\n][\s\S]*?\1/g, '');
  return [...prose.matchAll(/\]\(\s*(<[^>\n]+>|[^\s)]+)/g), ...prose.matchAll(/^ {0,3}\[(?!\^)[^\]\n]+\]:\s*(<[^>\n]+>|\S+)/gm)].map(match => match[1]);
}

// A link that starts with / names a path from the product root, as the forges render it.
function resolves(productRoot, file, target) {
  const path = linkPath(target);
  if (path === null || path === '') return true;
  const full = path.startsWith('/') ? join(productRoot, path) : join(productRoot, dirname(file), path), inside = relative(productRoot, full);
  return inside !== '..' && !inside.startsWith('../') && !isAbsolute(inside) && exists(full);
}

// `changed`: the paths the batch changed. Returns { ticket, missing, brokenLinks } for each ticket that fails. A ticket that
// changed nothing is not committed, so it is not checked.
export function ticketFiles(productRoot, tickets, changed) {
  return tickets.filter(ticket => changed.some(path => within(path, ticket.paths))).flatMap(ticket => {
    // A planned file that is absent and shows as changed was deleted, or moved away, which a ticket may do.
    const planned = ticket.expectedPaths ?? ticket.paths.filter(path => !path.endsWith('/**'));
    const missing = planned.filter(path => !changed.includes(path) && !exists(join(productRoot, path)));
    const documents = changed.filter(path => MARKDOWN.test(path) && within(path, ticket.paths) && isFile(join(productRoot, path)));
    const brokenLinks = documents.flatMap(file => [...new Set(linksOf(readFileSync(join(productRoot, file), 'utf8')))].filter(link => !resolves(productRoot, file, link)).map(link => ({ file, link })));
    return missing.length || brokenLinks.length ? [{ ticket: ticket.id, missing, brokenLinks }] : [];
  });
}
