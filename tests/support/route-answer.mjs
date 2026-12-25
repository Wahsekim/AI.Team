// The final message the fake codex gives a routed review: the report a reviewer returns for the brief the kit made for
// that snapshot folder, as `variant` asks: a passing one, one with a HIGH finding, one with three, one the kit refuses, a
// passing one whose filesRead names the flagged files only and not every file the sealed manifest holds whole, a passing one
// after a search that reads every file of the folder and names the paths it read, or one with an item for a ticket of another call. A call of a split review answers for its own tickets.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { REVIEW_FILE } from '../../src/router-worker/batch-files.mjs';
import { EXTERNAL_FILE } from '../../src/router-worker/external-call-state.mjs';
import { reportOf, failing } from '../fixtures/router-worker/review.mjs';

export const VARIANTS = ['pass', 'high', 'highs', 'refused', 'unchecked', 'flagged-only', 'search', 'foreign'];
const stateIn = instance => { const path = join(instance, EXTERNAL_FILE); return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null; };
const wholeIn = manifest => (manifest?.required ?? []).filter(entry => entry.evidence === 'whole').map(entry => entry.path);
const running = (state, key, parts) => parts?.find((_, i) => { const call = state.calls[`${key}-first-p${i + 1}`]; return call && !call.result; });

export default function answer(dir, variant = 'pass', instance) {
  const [reviewer, attempt] = basename(dirname(dir)).split('-');
  const key = `${reviewer}-${attempt}`, state = stateIn(instance), manifest = state?.claims?.[key]?.at(-1)?.manifest, part = running(state, key, manifest?.parts);
  const brief = JSON.parse(readFileSync(join(instance, REVIEW_FILE(reviewer)), 'utf8')).entries[Number(attempt) - 1];
  const record = part ? { ...brief, tickets: brief.tickets.filter(ticket => part.tickets.includes(ticket.id)) } : brief;
  const searched = variant === 'search' ? readdirSync(dir, { recursive: true }).filter(path => statSync(join(dir, path)).isFile()).sort() : [];
  for (const path of searched) readFileSync(join(dir, path));
  const made = reportOf({ record }), flagged = made.filesRead.map(entry => entry.path);
  const read = variant === 'flagged-only' ? flagged : [...new Set([...flagged, ...(part?.whole ?? wholeIn(manifest))])];
  const report = { ...made, filesRead: read.map(path => ({ path, read: true })), rules: made.rules.map(row => ({ ...row, findings: [] })), readBeyondPrompt: searched };
  const high = { high: 1, highs: 3 }[variant] ?? 0;
  const other = brief.tickets.find(ticket => !record.tickets.includes(ticket));
  const given = variant === 'refused' ? { ...report, items: [] } : variant === 'foreign' ? { ...report, items: [...report.items, { ...report.items[0], ticket: other?.id ?? 'T-99' }] }
    : variant === 'unchecked' ? { ...report, rules: report.rules.map(row => row.ticket === record.tickets[0].id ? { ...row, result: 'not-checked' } : row) } : Array.from({ length: high }).reduce(acc => failing(acc, record.tickets[0].id, record.ruleIds[0]), report);
  return JSON.stringify(given);
}
