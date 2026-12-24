import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellWord } from './batch-limits.mjs';

// The text of a chain's summary (chain-run.mjs). What the PM decides from is always whole; the rest fills the room left of LINES and CHARS.
export const SCRIPTS = fileURLToPath(new URL('../../scripts/', import.meta.url)), REASON = 1500, COMMAND = 600;
const LINES = 40, CHARS = 6000;

export const clip = (text, size) => text.length > size ? `${text.slice(0, size)}...` : text;
export const shown = path => { const near = relative(process.cwd(), path) || '.'; return near.startsWith('..') ? path : near; };
export const typed = ([script, ...rest]) => ['node', shown(join(SCRIPTS, script)), ...rest.map(word => word.startsWith('/') ? shown(word) : word)].map(shellWord).join(' ');
// A word of a command may hold line breaks: shown, not typed, they take no line.
export const flat = text => clip(text.replace(/\r\n|[\r\n]/g, '\\n'), COMMAND);
export const short = digest => digest.replace(/^sha256:/, '').slice(0, 8);
const listed = names => names.length ? clip(names.join(', '), 160) : 'none';

// What a step said on standard error: the reason of a refusal in its own words, any other line as it stands.
export const wordsOf = stderr => stderr.split('\n').filter(Boolean).flatMap(line => {
  let said; try { said = JSON.parse(line); } catch { return [line]; }
  return Array.isArray(said?.errors) ? [...said.errors.map(error => `${error.code}: ${error.reason}`), ...(said.ownerTodo ? [`ownerTodo: ${JSON.stringify(said.ownerTodo)}`] : [])] : [line];
}).flatMap(line => line.split('\n'));

function verdictLine({ verdict }) {
  const named = test => listed(verdict.tickets.filter(test).map(item => item.id));
  const findings = verdict.tickets.flatMap(item => item.findings ?? []).map(entry => `${entry.id} HIGH ${entry.rule} ${entry.file}:${entry.line}`);
  return `verdict ${verdict.outcome}, attempt ${verdict.attempt}${verdict.provisional ? ', provisional' : ''}: ${verdict.tickets.filter(item => item.verdict === 'passed').length} passed; rejected ${named(item => item.verdict === 'rejected')}; AMBER ${named(item => item.item === 'AMBER')}; low findings ${verdict.tickets.reduce((sum, item) => sum + (item.low ?? 0), 0)}; not checked ${named(item => item.notChecked?.length)}`
    + (findings.length ? `; ${listed(findings)}` : '') + (verdict.refusals?.length ? `; refused for ${listed(verdict.refusals.map(item => item.code))}` : '');
}
const SAID = {
  after: ({ after: { record } }) => `status ${record.status}, passed ${record.tickets.filter(item => item.status === 'passed').length} of ${record.tickets.length}; not passed ${listed(record.tickets.filter(item => item.status !== 'passed').map(item => item.id))}; ${record.commits.length} to commit; blockers ${listed(record.account.blockers)}`,
  attest: ({ attestations }, o) => attestations.length ? `on record: ${attestations.map(line => line.slice(line.indexOf(': ') + 2)).join(' and ')}`
    : `written for reconcile: observer ${clip(o.observer, 60)}, coverage ${o.coverage}, ${o.q3.length} hardware halt(s), ${o.q4.length} owner stop(s)`,
  reconcile: s => s.reconciled ? 'the ledgers hold the run and its attestation' : 'the ledgers do not show the run',
};
export const said = (step, s, o) => {
  if (!step.reviewer) return SAID[step.name](s, o);
  const review = s.reviews[step.reviewer];
  if (review.state !== 'read') return 'the records of this review cannot be read';
  return review.verdict && (!review.brief || review.verdict.briefAttempt === review.brief.attempt) ? verdictLine(review) : review.brief ? `brief ${review.brief.attempt} for ${review.brief.wrapper}, ${review.route}` : 'no brief';
};

// The lines of a stop's reasons, each entry of the record on one line.
export const reasons = stop => Object.entries(stop.show).flatMap(([name, list]) => (list ?? []).map(entry => `  ${name}: ${clip(JSON.stringify(entry), 280)}`));
// The lines kept from `lines` within a room, and how many were left out.
export function within(lines, count, size) {
  let used = 0; const kept = lines.filter((line, i) => i < count && (used += line.length + 1) <= size);
  return kept.length < lines.length ? [...kept, `  ...and ${lines.length - kept.length} more line(s) in the record and the logs`] : kept;
}

// `said`: the lines of a refusal, which go to standard error and count too. `marks` of an entry: what it left out, always shown.
export function summary({ head, entries, needs, tail, said: refusal }) {
  const steps = entries.flatMap(({ name, text, marks = [] }) => [` ${name.padEnd(15)} ${clip(text, 420)}`, ...marks]), fixed = [head, ...steps, ...needs, ...tail];
  const extra = [...entries.flatMap(entry => entry.warnings ?? []), ...entries.flatMap(entry => entry.notes ?? [])];
  const counted = [...refusal, ...fixed], used = counted.reduce((sum, line) => sum + line.length + 1, 0);
  return [head, ...steps, ...within(extra, LINES - counted.length - 2, CHARS - used - 80), ...needs, ...tail].join('\n');
}
