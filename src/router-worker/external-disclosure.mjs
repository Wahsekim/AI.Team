import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../loop/contracts.mjs';
import { causeOf } from './kit-error.mjs';

// ADR 0012 decision 20: the check of the exact bytes that would leave the machine for the external reviewer. A finding
// names its kind and line, never the text it matched, so no record or log repeats what it found.
export const SCANNER_TIMEOUT_MS = 60000;
const PROBE = 8000;

const luhn = digits => { let sum = 0; for (let i = 0; i < digits.length; i++) { let d = Number(digits[digits.length - 1 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; };
const ibanValid = text => {
  const iban = text.replace(/ /g, ''), moved = iban.slice(4) + iban.slice(0, 4);
  if (iban.length < 15 || iban.length > 34) return false;
  let rest = 0;
  for (const char of moved) for (const digit of /\d/.test(char) ? char : String(char.charCodeAt(0) - 55)) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1;
};
const digitsBetween = (min, max) => match => { const count = match.replace(/\D/g, '').length; return count >= min && count <= max; };
// Addresses kept for documentation (RFC 2606) or naming a service, not a person.
const NOT_PERSONAL = /^(?:git|noreply|no-reply)@|@(?:[\w-]+\.)*example\.(?:com|org|net)$|\.(?:test|example|invalid|localhost)$/i;
const CREDENTIAL = '(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credentials?)';

const PATTERNS = [
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ['access-token', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['access-token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g],
  ['access-token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['access-token', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['access-token', /\b[sr]k_live_[0-9A-Za-z]{16,}\b/g],
  ['access-token', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g],
  ['access-token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['access-token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['authorization-header', /\b(?:Proxy-)?Authorization\s*:\s*(?:Bearer|Basic|Token|Digest)\s+[A-Za-z0-9._~+/=-]{12,}/gi],
  ['cookie-header', /\b(?:Set-)?Cookie\s*:\s*[A-Za-z0-9_.-]+=[^;\s'"]{8,}/gi],
  ['credential-assignment', new RegExp(`[A-Za-z0-9_.-]*${CREDENTIAL}[A-Za-z0-9_.-]*["']?\\s*[:=]\\s*(["'])[^"'\\s]{8,}\\1`, 'gi')],
  ['credential-assignment', /\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?)[A-Z0-9_]*=[^\s'"$#{(][^\s'"]{7,}/g],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, match => !NOT_PERSONAL.test(match)],
  ['phone', /(?<![\w+])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,6}(?!\w)/g, digitsBetween(8, 15)],
  ['phone', /(?<![\w.-])(?:\(\d{3}\) ?|\d{3}[.-])\d{3}[ .-]\d{4}(?![\w.-])/g],
  ['postal-address', /\b\d{1,5} (?:[A-Z][a-z]+ ){1,3}(?:Street|Avenue|Road|Boulevard|Lane|Drive|Court|Square|Terrace)\b/g],
  ['postal-address', /\b\d{1,4}(?: ?(?:bis|ter))?,? (?:rue|avenue|boulevard|chemin|allée|impasse|quai) \p{L}/giu],
  ['identity-number', /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g],
  ['identity-number', /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g, ibanValid],
  ['payment-card', /\b(?:4\d{3}|5[1-5]\d{2}|2[2-7]\d{2}|3[47]\d{2}|6(?:011|5\d{2}))(?:[ -]?\d){9,15}\b/g, match => { const digits = match.replace(/\D/g, ''); return digits.length >= 13 && digits.length <= 19 && luhn(digits); }],
];

const lineAt = (text, index) => { let line = 1; for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) line++; return line; };
const textOf = buffer => buffer.toString(buffer.subarray(0, PROBE).includes(0) ? 'latin1' : 'utf8');

const matchesOf = text => PATTERNS.flatMap(([kind, pattern, accept = () => true]) => [...text.matchAll(pattern)].filter(match => accept(match[0])).map(match => ({ kind, index: match.index, text: match[0] })));

// Each finding of the built-in check in `text`, by line, then kind.
export function builtInFindings(text) {
  const found = new Map();
  for (const { kind, index } of matchesOf(text)) { const line = lineAt(text, index); found.set(`${line}\0${kind}`, { kind, line }); }
  return [...found.values()].sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind));
}

// The texts the built-in check matched in `buffer`, and the credential each carries alone, without its label. For memory
// only: no record, log, manifest or error detail may hold them.
const lineFrom = (text, index, length) => { const end = text.indexOf('\n', index + length); return text.slice(index, end === -1 ? text.length : end); };
const afterColon = text => text.slice(text.indexOf(':') + 1).trim();
// A kind whose match is the value itself (a token, an address, a number) has no entry. Set-Cookie's later pairs are attributes.
const ALONE = {
  'credential-assignment': ({ text }) => [/(["'])([^"']+)\1$/.exec(text)?.[2] ?? text.slice(text.indexOf('=') + 1)],
  'authorization-header': ({ text }) => [afterColon(text), afterColon(text).split(/\s+/).at(-1)],
  'cookie-header': ({ text, index }, all) => [...afterColon(/^set-/i.test(text) ? text : lineFrom(all, index, text.length)).matchAll(/[^\s;=]+=([^;\s'"]+)/g)].map(pair => pair[1]),
  'private-key': ({ text, index }, all) => { const end = all.indexOf('-----END', index); return end === -1 ? [] : all.slice(index + text.length, end).split(/\n|\\n/).map(line => line.trim()).filter(Boolean); },
};
export const matchedTexts = buffer => {
  const all = textOf(buffer);
  return [...new Set(matchesOf(all).flatMap(match => [match.text, ...(ALONE[match.kind]?.(match, all) ?? [])]))];
};

// The team's scanner on one file: exit 0 clean, 1 a finding; anything else, a timeout or no start is an error. Its output
// is not kept: it may repeat what it found.
export function runScanner({ command, timeoutMs = SCANNER_TIMEOUT_MS }, file) {
  const ran = spawnSync(command[0], [...command.slice(1), file], { timeout: timeoutMs, stdio: 'ignore' });
  if (ran.error) return { result: 'error', detail: ran.error.code === 'ETIMEDOUT' ? `timed out after ${timeoutMs} ms` : `could not run (${causeOf(ran.error)})` };
  if (ran.status === 0) return { result: 'clean' };
  if (ran.status === 1) return { result: 'finding' };
  return { result: 'error', detail: ran.status === null ? `stopped by ${ran.signal}` : `exited ${ran.status}` };
}

// Every check on `buffer` itself: its digest is taken first and the scanner reads a file holding exactly these bytes.
export function checkBytes(buffer, { scanner = null, scratch = tmpdir() } = {}) {
  const sha256 = bytesDigest(buffer), findings = builtInFindings(textOf(buffer));
  let scanned = { result: 'not-configured' };
  if (scanner) {
    const dir = mkdtempSync(join(scratch, 'rw-ext-scan-')), file = join(dir, 'outgoing');
    try { writeFileSync(file, buffer, { mode: 0o600 }); scanned = runScanner(scanner, file); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { sha256, bytes: buffer.length, findings, scanner: scanned, clean: !findings.length && ['clean', 'not-configured'].includes(scanned.result) };
}

// What the prompt may never hold beyond the checks above: an absolute path of a root or of the home folder, the value of
// a declared environment variable, and a text `matchedTexts` gave for a file the snapshot left out as flagged, `from`.
export const MIN_VALUE = 6;
const needlesOf = ({ paths = [], values = [], flagged = [] }) => [...[...new Set([...paths, homedir()])].filter(Boolean).map(text => ({ kind: 'absolute-path', text })),
  ...[...values.map(text => ({ kind: 'environment-value', text })), ...flagged.map(({ text, from }) => ({ kind: 'left-out-value', text, from }))].filter(({ text }) => typeof text === 'string' && text.length >= MIN_VALUE)];
const hitsOf = (text, needle) => { const hits = []; for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) hits.push(at); return hits; };
export function exposureOf(text, forbidden) {
  const found = needlesOf(forbidden).flatMap(({ kind, text: needle, from }) => hitsOf(text, needle).map(at => ({ kind, line: lineAt(text, at), ...(from === undefined ? {} : { from }) })));
  return [...new Map(found.map(item => [`${item.line}\0${item.kind}\0${item.from ?? ''}`, item])).values()].sort((a, b) => a.line - b.line);
}

// The texts `matchedTexts` gives for `name`, each with its kind.
const ownNeedles = name => matchesOf(name).flatMap(match => [match.text, ...(ALONE[match.kind]?.(match, name) ?? [])].map(text => ({ kind: match.kind, text })));

// What a refusal or a record names (a path, a command, a ticket, a system error), each text either check forbids in it
// replaced by its kind wherever it stands, a credential also without its label. `incomplete`: a text to look for is no
// longer known, so no name can be checked and none is shown.
const NOT_SHOWN = '[not shown]';
export function maskOf(forbidden) {
  if (forbidden.incomplete) return () => NOT_SHOWN;
  const needles = needlesOf(forbidden);
  return name => {
    const spans = [...ownNeedles(name), ...needles].flatMap(({ kind, text }) => hitsOf(name, text).map(start => ({ kind, start, end: start + text.length }))).sort((a, b) => a.start - b.start || b.end - a.end);
    let masked = '', at = 0;
    for (const { kind, start, end } of spans) { if (start >= at) masked += `${name.slice(at, start)}[${kind}]`; at = Math.max(at, end); }
    return masked + name.slice(at);
  };
}
