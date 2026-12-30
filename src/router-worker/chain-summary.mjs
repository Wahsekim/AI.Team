import { ARCHIVE, VERDICTS_FILE } from './batch-files.mjs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellWord } from './batch-limits.mjs';

// The text of a chain's summary (chain-run.mjs). What the PM decides from is always whole; the rest fills the room left of LINES and CHARS.
export const SCRIPTS = fileURLToPath(new URL('../../scripts/', import.meta.url)), KIT = new URL('../../', import.meta.url).href, REASON = 1500, COMMAND = 600;
const LINES = 40, CHARS = 6000, PLACE = 1500;

export const clip = (text, size) => text.length > size ? `${text.slice(0, size)}...` : text;
export const shown = path => { const near = relative(process.cwd(), path) || '.'; return near.startsWith('..') ? path : near; };
export const whole = ([script, ...rest]) => ['node', join(SCRIPTS, script), ...rest].map(shellWord).join(' ');
// The reason of --not-verified is never repeated: it fits only the commits it was given for. `as`: words shown as the PM typed them.
export const typed = ([script, ...rest], as = {}) => ['node', shown(join(SCRIPTS, script)), ...rest].map((word, i, words) => words[i - 1] === '--not-verified' ? '"<reason>"'
  : shellWord(Object.hasOwn(as, word) ? as[word] : word.startsWith('/') ? shown(word) : word)).join(' ');
// A word of a command may hold line breaks: shown, not typed, they take no line.
const oneLine = text => text.replace(/\r\n|[\r\n]/g, '\\n');
export const flat = text => clip(oneLine(text), COMMAND);
export const short = digest => digest.replace(/^sha256:/, '').slice(0, 8);
// A path is cut in its middle: its end names the file.
export const ends = (text, size) => text.length > size ? `${text.slice(0, 100)}...${text.slice(103 - size)}` : text;
const listed = names => names.length ? clip(names.join(', '), 160) : 'none';
// Whole rules only, by ticket, and how many are left out.
function unchecked({ verdict: { tickets } }, record) {
  const rules = tickets.flatMap(({ id, notChecked = [] }) => notChecked.map(rule => ({ id, rule })));
  const named = list => tickets.map(({ id }) => [id, list.filter(entry => entry.id === id).map(entry => entry.rule)]).filter(([, own]) => own.length).map(([id, own]) => `${id} (${own.join(', ')})`).join(', ');
  let count = rules.length; while (count && named(rules.slice(0, count)).length > 160) count--;
  return rules.length ? [named(rules.slice(0, count)), ...(count < rules.length ? [`and ${rules.length - count} more rule(s) in ${record}`] : [])].filter(Boolean).join(' ') : 'none';
}

// What a step said on standard error: the reason of a refusal in its own words, any other line as it stands.
export const wordsOf = stderr => stderr.split('\n').filter(Boolean).flatMap(line => {
  let said; try { said = JSON.parse(line); } catch { return [line]; }
  return Array.isArray(said?.errors) ? [...said.errors.map(error => `${error.code}: ${error.reason}`), ...(said.ownerTodo ? [`ownerTodo: ${JSON.stringify(said.ownerTodo)}`] : [])] : [line];
}).flatMap(line => line.split('\n'));

function verdictLine({ verdict }, record) {
  const named = test => listed(verdict.tickets.filter(test).map(item => item.id));
  const findings = verdict.tickets.flatMap(item => item.findings ?? []).map(entry => `${entry.id} HIGH ${entry.rule} ${entry.file}:${entry.line}`);
  return `verdict ${verdict.outcome}, attempt ${verdict.attempt}${verdict.provisional ? ', provisional' : ''}: ${verdict.tickets.filter(item => item.verdict === 'passed').length} passed; rejected ${named(item => item.verdict === 'rejected')}; AMBER ${named(item => item.item === 'AMBER')}; low findings ${verdict.tickets.reduce((sum, item) => sum + (item.low ?? 0), 0)}; not checked ${unchecked({ verdict }, record)}`
    + (findings.length ? `; ${listed(findings)}` : '') + (verdict.refusals?.length ? `; refused for ${listed(verdict.refusals.map(item => item.code))}` : '');
}
const delivered = ({ delivery: { record: { state, ref, evidence } } }) => `${state}${ref ? ` (${ref})` : ''}, ${evidence.verified ? `verified by ${evidence.method}` : 'your statement'}`;
const SAID = {
  after: ({ after: { record } }) => `status ${record.status}, passed ${record.tickets.filter(item => item.status === 'passed').length} of ${record.tickets.length}; not passed ${listed(record.tickets.filter(item => item.status !== 'passed').map(item => item.id))}; ${record.commits.length} to commit; blockers ${listed(record.account.blockers)}`,
  attest: ({ attestations }, o) => attestations.length ? `on record: ${attestations.map(line => line.slice(line.indexOf(': ') + 2)).join(' and ')}`
    : `written for reconcile: observer ${clip(o.observer, 60)}, coverage ${o.coverage}, ${o.q3.length} hardware halt(s), ${o.q4.length} owner stop(s)`,
  reconcile: s => s.reconciled ? 'the ledgers hold the run and its attestation' : 'the ledgers do not show the run',
  resolve: ({ resolution: { record } }) => `held ${listed(record.removed.map(item => item.ticket))}; ${record.commits.length} to commit`
    + `${record.failedAtBrief?.length ? `; ${record.failedAtBrief.length} command(s) failed at a brief` : ''}`,
  abort: () => 'archived without a commit',
  left: () => 'no work of a ticket is left in the product work tree',
  commit: ({ commit: { record } }) => `${listed(record.commits.map(item => `${item.ticket} ${item.sha.slice(0, 8)}`))} on ${record.branch}`
    + `; committed tree ${record.verification.committedTree}; left in the work tree: ${record.left.length} path(s)`,
  measure: (s, o, ran) => ran ? `${ran.meter?.subagents?.length ?? 'unknown'} agent(s) measured` : 'its usage is in the settlement',
  settle: ({ settlement: { record } }) => record.stage === 'batch-not-metered' ? `marked not metered: ${record.reason}`
    : `status ${record.status}; ${listed(record.tickets.map(item => `${item.ticket} ${item.spentTokens} of ${item.authorizedTokens}`))}`
      + `; review ${record.reviewCost} token(s); findings ${listed(record.findings.map(item => item.code))}`,
  pushed: (s, o) => s.delivery.record.state === 'pipeline-failed' ? `${o.pushed} holds no new commit since the push that failed` : delivered(s),
  pipeline: delivered, merged: delivered,
};
export const said = (step, s, o, ran) => {
  if (!step.reviewer) return SAID[step.name](s, o, ran);
  const review = s.reviews[step.reviewer];
  if (review.state !== 'read') return 'the records of this review cannot be read';
  return review.verdict && (!review.brief || review.verdict.briefAttempt === review.brief.attempt) ? verdictLine(review, s.open ? VERDICTS_FILE : `${ARCHIVE}/${s.runId}/reviews.json`) : review.brief ? `brief ${review.brief.attempt} for ${review.brief.wrapper}, ${review.route}` : 'no brief';
};

// The lines of a stop's reasons, each entry of the record on one line; of the tickets, those that need a decision.
const REASONS = {
  tickets: ({ id, item, finding, findings = [] }) => findings.length
    ? findings.map(entry => `${entry.id} HIGH ${entry.rule} ${entry.file}:${entry.line} ${JSON.stringify(entry.summary)}`) : item === 'AMBER' ? [`${id} AMBER ${JSON.stringify(finding)}`] : [],
  unchecked: ({ id, notChecked }) => [`${id} AMBER with ${notChecked?.length ? `rule(s) not checked: ${notChecked.join(', ')}` : 'no text of its concern on record: read the report'}. --pass-amber does not pass it`],
  held: ({ ticket, reason, waitsOn, owners, escalations, patch }) => [`held ${ticket} (${reason}${waitsOn ? ` on ${waitsOn.map(id => owners[id] ? `${id} (${owners[id]}, no commit of its own)` : id).join(', ')}` : ''}${escalations.length ? `; escalated as ${escalations.join(', ')}` : ''}): ${patch}`],
  commits: () => [],
  gate: line => [line],
};
export const reasons = stop => Object.entries(stop.show)
  .flatMap(([name, list]) => (list ?? []).flatMap(REASONS[name] ?? (entry => [`${name}: ${JSON.stringify(entry)}`]))).map(line => `  ${clip(line, 280)}`);
// The lines kept from `lines` within a room, and how many were left out.
export function within(lines, count, size) {
  let used = 0; const kept = lines.filter((line, i) => i < count && (used += line.length + 1) <= size);
  return kept.length < lines.length ? [...kept, `  ...and ${lines.length - kept.length} more line(s) in the record and the logs`] : kept;
}

// The same for several lists that share the room: the first line of each is always kept, then they take turns. `where`: what holds the rest of a list.
export function shared(lists, count, size) {
  const room = count - (lists.length > 1 ? lists.length : 0), kept = lists.map(({ lines }) => lines.slice(0, 1));
  const fits = line => { const now = kept.flat(); return now.length < room && now.reduce((sum, entry) => sum + entry.length + 1, line.length + 1) <= size; };
  for (let turn = 1; lists.some(({ lines }, i) => kept[i].length === turn && turn < lines.length); turn++)
    lists.forEach(({ lines }, i) => { if (kept[i].length === turn && turn < lines.length && fits(lines[turn])) kept[i].push(lines[turn]); });
  return lists.flatMap(({ lines, where }, i) => [...kept[i], ...(kept[i].length < lines.length ? [`  ...and ${lines.length - kept[i].length} more line(s) of ${where}`] : [])]);
}

const rowsOf = lines => lines.flatMap(line => line.split('\n'));
const fitting = lines => lines.length <= LINES && lines.reduce((sum, line) => sum + line.length + 1, 0) <= CHARS;
// The blocks of lines kept from the start of `blocks`, beside `beside`.
const keptOf = (blocks, beside) => { let n = 0; while (n < blocks.length && fitting([...beside, ...blocks.slice(0, n + 1).flat()])) n++; return blocks.slice(0, n); };

// `text` over the bound: all of it goes to a file, by `keep`, which gives back the words that name it. Of what is shown, the lines to run next (`tail`) come first,
// then what the PM decides from, then the latest steps. `together`: the lines to run next accept all of `needs`, so they are shown only beside the whole of it.
function cut({ head, steps, extra, needs, tail, refusal, together }, keep) {
  const blocks = steps.map(rowsOf), all = rowsOf([head, ...steps.flat(), ...extra, ...needs, ...tail]), where = ends(oneLine(keep(`${all.join('\n')}\n`)), PLACE);
  const notice = (count, next) => `...and ${count} more line(s)${next ? '' : ', those that say what to run next among them'}, ${where}`;
  const beside = next => [...rowsOf([...refusal, head]), notice(all.length, next), ...(next ? rowsOf(tail) : tail.slice(-1))], whole = fitting([...beside(true), ...(together ? rowsOf(needs) : [])]), used = beside(whole);
  const read = keptOf(rowsOf(needs).map(line => [line]), used).flat(), latest = keptOf([...blocks].reverse(), [...used, ...read]).reverse().flat();
  const lines = [...rowsOf([head]), ...latest, ...read, ...(whole ? rowsOf(tail) : tail.slice(-1))];
  return [...lines, notice(all.length - lines.length, whole)].join('\n');
}

// `said`: the lines of a refusal, which go to standard error and count too. `marks` of an entry: what it left out, always shown.
export function summary({ head, entries, needs, tail, said: refusal, together = false }, keep) {
  const steps = entries.map(({ name, text, marks = [] }) => [` ${name.padEnd(15)} ${clip(text, 700)}`, ...marks]), fixed = [head, ...steps.flat(), ...needs, ...tail];
  const extra = [...entries.flatMap(entry => entry.warnings ?? []), ...entries.flatMap(entry => entry.notes ?? [])];
  const counted = [...refusal, ...fixed], used = counted.reduce((sum, line) => sum + line.length + 1, 0);
  const lines = [head, ...steps.flat(), ...within(extra, LINES - counted.length - 2, CHARS - used - 80), ...needs, ...tail];
  return fitting(rowsOf([...refusal, ...lines])) ? lines.join('\n') : cut({ head, steps, extra, needs, tail, refusal, together }, keep);
}
