import { homedir } from 'node:os';

// ADR 0012 decision 20: what no message to the external reviewer may hold, and no refusal or record may show, is an
// absolute path of one of `paths` or of the home folder. A finding names its line, never the text it matched.
const KIND = 'absolute-path';
const needlesOf = paths => [...new Set([...paths, homedir()])].filter(Boolean);
const lineAt = (text, index) => { let line = 1; for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) line++; return line; };
const hitsOf = (text, needle) => { const hits = []; for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) hits.push(at); return hits; };

export function exposureOf(text, paths) {
  const found = new Set(needlesOf(paths).flatMap(needle => hitsOf(text, needle).map(at => lineAt(text, at))));
  return [...found].sort((a, b) => a - b).map(line => ({ kind: KIND, line }));
}

// What a refusal or a record names (a path, a command, a ticket, a system error), each such path in it replaced by its kind.
export function maskOf(paths = []) {
  const needles = needlesOf(paths);
  return name => {
    const spans = needles.flatMap(needle => hitsOf(name, needle).map(start => ({ start, end: start + needle.length }))).sort((a, b) => a.start - b.start || b.end - a.end);
    let masked = '', at = 0;
    for (const { start, end } of spans) { if (start >= at) masked += `${name.slice(at, start)}[${KIND}]`; at = Math.max(at, end); }
    return masked + name.slice(at);
  };
}
