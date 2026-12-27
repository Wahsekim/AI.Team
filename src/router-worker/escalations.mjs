import { readFileSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { overlap } from './path-grants.mjs';
import { plain } from './batch-files.mjs';
import { byPerson, AT_TERMINAL } from './switch.mjs';
import { savedOriginsIn, earlierRuns } from './earlier-runs.mjs';

// ADR 0011, decisions 16 and 17, with the owner's rules of 2026-11-20 and 2026-12-27: a ticket whose review was not obtained in a
// second batch goes to the owner; one of each counts too. Two rejections go when the author objected or a finding repeats, a third
// always. It is blocked, and so is every ticket related to it; the rest of the plan goes on. The owner lifts a block at an interactive terminal.
export const TICKETS = 'reviews/tickets.jsonl', ESCALATIONS = 'reviews/escalations.jsonl', ACKNOWLEDGED = 'reviews/acknowledged.jsonl';
const LEDGER = 'pm-decisions.md', KIND = { rejected: 'second-rejection', 'not-obtained': 'review-not-obtained-again', 'held-for-owner': 'held-for-owner-again' }, THIRD = 'third-rejection', MIXED = 'repeated-adverse', HELD = 'held-for-owner';
const SAID = { [KIND.rejected]: 'was rejected', [THIRD]: 'was rejected', [KIND['not-obtained']]: 'could not be reviewed', [KIND['held-for-owner']]: 'was held for the owner', [HELD]: 'was held for the owner', [MIXED]: 'was rejected or could not be reviewed' };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// A line that is not JSON is skipped: these files only grow, and one broken line must not hide the others.
export const linesOf = path => { let text; try { text = readFileSync(path, 'utf8'); } catch { return []; } return text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean); };
const append = (path, rows) => { if (rows.length) appendToLedger(path, rows.map(row => JSON.stringify(row) + '\n').join('')); };

const contested = finding => finding.contested !== undefined || ['withdrawn', 'lowered', 'escalated'].includes(finding.result);
const fileIn = (productRoot, file) => relative(productRoot, resolve(productRoot, String(file).replace(/:\d+$/, '')));
// Whether two rejections go to the owner. `own`: the finding lines of their tickets in the two batches. A rejection without one was
// written before findings were kept: it proves neither case, and escalates.
function secondCounts({ adverse, own, productRoot }) {
  if (own.some(contested) || adverse.some(line => !own.some(finding => finding.runId === line.runId && finding.reviewer === line.reviewer && same(finding.ticket, line.ticket)))) return true;
  const first = own.filter(finding => finding.runId === adverse[0].runId), second = own.filter(finding => finding.runId !== adverse[0].runId);
  return second.some(finding => first.some(earlier => same(earlier.rule, finding.rule) && fileIn(productRoot, earlier.file) === fileIn(productRoot, finding.file)));
}

// Appends a reviewer's final outcome for each ticket of a run, with the saved work it resumed, and returns the escalations it
// raised. A line already there is not written again, so a judgment that died half-way is judged again without counting twice.
// ADR 0012, decision 11: a ticket held for the owner is escalated at its first hold; the owner's acknowledgement lifts it. An
// acknowledgement covers the findings its escalation named: a hold by a reviewer the escalation does not name writes it again
// under its id, and only an acknowledgement of it as it then stands lifts it. Any other outcome is added to one still open, and never opens a lifted one.
// `outcomes`: [{ ticket, outcome: 'rejected'|'held-for-owner'|'not-obtained', finding }]; `tickets`: [{ id, paths, resume }], the paths each
// changed and the resume its batch record froze; `findings`: the finding lines of every batch, this review's included.
export function recordOutcomes({ instance, runId, reviewer, outcomes, tickets, findings = [], productRoot, at }) {
  mkdirSync(join(instance, 'reviews'), { recursive: true });
  const seen = linesOf(join(instance, TICKETS)), entryOf = ticket => tickets.find(entry => same(entry.id, ticket)), originsOf = savedOriginsIn(instance);
  const fresh = outcomes.filter(entry => !seen.some(line => same(line.ticket, entry.ticket) && line.runId === runId && line.reviewer === reviewer))
    .map(({ ticket, outcome, finding }) => { const from = originsOf(entryOf(ticket)?.resume)[0] ?? null; return { ticket, runId, reviewer, outcome, finding, ...(from ? { resumedFrom: from } : {}), at }; });
  append(join(instance, TICKETS), fresh);
  const all = [...seen, ...fresh], known = linesOf(join(instance, ESCALATIONS)), lifted = liftedIn(instance), raised = [];
  const names = (entry, by) => entry?.findings?.some(item => item.runId === runId && item.reviewer === by);
  // An objection can be finalized after another reviewer's rejection of the ticket, which it then makes count.
  const late = findings.filter(line => line.runId === runId && line.reviewer === reviewer && contested(line) && !outcomes.some(entry => same(entry.ticket, line.ticket)))
    .map(finding => all.findLast(line => line.runId === runId && same(line.ticket, finding.ticket))).filter(Boolean);
  const judged = [...outcomes.map(entry => ({ ...entry, reviewer })), ...late];
  for (const { ticket, outcome, reviewer: by } of judged) {
    const ids = chainOf(all, ticket);
    // A second time is a second batch: two reviewers rejecting the same ticket in one batch is one rejection.
    const adverse = all.filter(line => ids.some(id => same(line.ticket, id))), runIds = [...new Set(adverse.map(line => line.runId))], kinds = new Set(adverse.map(line => line.outcome));
    const id = escalationId(ticket, runId), standing = [...known, ...raised].findLast(entry => same(entry.id, id));
    const evidence = adverse.map(line => ({ ticket: line.ticket, runId: line.runId, reviewer: line.reviewer, outcome: line.outcome, finding: line.finding }));
    if (names(standing, by)) continue;
    if (standing && outcome !== HELD) { if (!lifted(standing)) raised.push({ ...standing, findings: evidence, at }); continue; }
    if (runIds.length < 2 && outcome !== HELD) continue;
    const rejections = kinds.size === 1 && kinds.has('rejected') ? runIds.length : 0;
    if (rejections === 2 && !secondCounts({ adverse, productRoot, own: findings.filter(line => runIds.includes(line.runId) && ids.some(id => same(line.ticket, id))) })) continue;
    raised.push({ id, kind: runIds.length < 2 ? HELD : kinds.size > 1 ? MIXED : rejections > 2 ? THIRD : KIND[[...kinds][0]], ticket, reviewer: by, runIds, paths: entryOf(ticket)?.paths ?? [],
      findings: evidence, at });
  }
  append(join(instance, ESCALATIONS), raised);
  // A line lost to a stop after the escalation was written is written by the next run of the same finalization.
  const ledger = exists(join(instance, LEDGER)) ? readFileSync(join(instance, LEDGER), 'utf8') : '';
  const owed = standingOf([...known, ...raised]).filter(entry => judged.some(item => same(item.ticket, entry.ticket) && names(entry, item.reviewer))).map(escalatedLine).filter(line => !ledger.includes(line));
  if (owed.length) appendToLedger(join(instance, LEDGER), owed.join(''));
  return raised;
}

// A ticket's lines are those under its id and under every id whose saved work it resumed, followed down the chain.
export function chainOf(lines, ticket) {
  const ids = [ticket];
  for (let i = 0; i < ids.length; i++) for (const line of lines) {
    const from = line.resumedFrom?.ticket;
    if (same(line.ticket, ids[i]) && typeof from === 'string' && !ids.some(id => same(id, from))) ids.push(from);
  }
  return ids;
}
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
// An escalation written again under its id stands as its last line.
const standingOf = lines => lines.filter((entry, at) => !lines.slice(at + 1).some(later => same(later.id, entry.id)));
const escalatedLine = entry => {
  const before = [...new Set(entry.findings.map(item => item.ticket).filter(other => !same(other, entry.ticket)).map(other => plain(String(other))))];
  const named = [...new Set(entry.findings.map(item => `${item.reviewer} in ${item.runId}`))].map(plain).join(', ');
  return `${entry.at.slice(0, 10)} ESCALATED ${entry.id}: ticket ${entry.ticket}${before.length ? ` (resuming the work of ${before.join(', ')})` : ''} ${SAID[entry.kind]} in batch${entry.runIds.length > 1 ? 'es' : ''} ${entry.runIds.join(' and ')}; it and every ticket related to it are blocked until the owner reviews it and runs: team-mode.mjs acknowledge ${entry.id} --instance <instance-root>. Unrelated tickets are replanned and go on. Findings named: ${named}.\n`;
};

export const escalationId = (ticket, runId) => `ESC-${ticket}-${runId}`;
export const outcomesOf = (instance, runId) => linesOf(join(instance, TICKETS)).filter(line => line.runId === runId);
export const escalationsOf = (instance, runId) => standingOf(linesOf(join(instance, ESCALATIONS))).filter(entry => entry.runIds?.includes(runId));
// Only a line written at a terminal for the escalation as it stands lifts it; the kit cannot tell such a line from a forged one.
const liftedIn = instance => {
  const acks = linesOf(join(instance, ACKNOWLEDGED)).filter(ack => ack.atTerminal === true);
  return entry => acks.some(ack => same(ack.id, entry.id) && ack.escalationDigest === digest(entry));
};
const openEscalations = instance => { const lifted = liftedIn(instance); return standingOf(linesOf(join(instance, ESCALATIONS))).filter(entry => !lifted(entry)); };
// Every escalation with its place in the file, which stays the same because the file only grows, and whether it is still open:
// a line written again under its id is not.
export const numberedEscalations = instance => { const lifted = liftedIn(instance), lines = linesOf(join(instance, ESCALATIONS)), standing = standingOf(lines); return lines.map((entry, at) => ({ number: at + 1, entry, open: standing.includes(entry) && !lifted(entry) })); };

// decisions/0008: a ticket runs at most three times, the initial run and two retries.
const MAX_UNCOMMITTED_RUNS = 3, SPENT = ['attempts-exhausted', 'tokens-exhausted'];
// ADR 0011, amendment of 2026-12-27: how many times its authorization a ticket's runs without a commit may spend in all.
const TOKEN_FACTOR = 2;
// Why a run was not committed, as far as its archive tells: the ticket's own check, or the findings of its batch.
const notPassed = run => run.ticketFiles === 'failed' ? 'its check passed; the kit\'s check of its files failed' : run.waitsOn ? `its check passed; it builds on ${run.waitsOn.join(', ')}, which was not delivered` : 'did not pass its check';
export const runSaid = run => `${run.runId}${same(run.ticket, run.as ?? run.ticket) ? '' : ` as ${run.ticket}`} (${run.status === 'passed' ? `passed${run.findings?.length ? `; batch findings: ${run.findings.join(', ')}` : ', not committed'}` : notPassed(run)})`;
// ADR 0010, amendment of 2026-11-27: a ticket whose runs without a commit reach the cap goes to the owner, whatever kept each
// from being committed. The escalation is told by the latest run and the ticket's id in it, so a new id that continues or
// resumes that work meets the same one. It names no paths: a ticket that only shares a file is not blocked. The owner's
// acknowledgement lets the ticket run again; its next run without a commit escalates it again.
// `runs`: the ticket's earlier runs, oldest first. Returns the open escalation, written once, or null.
export function exhaustion({ instance, runs, at }) {
  if (runs.length < MAX_UNCOMMITTED_RUNS) return null;
  return raiseSpent({ instance, runs, at, kind: 'attempts-exhausted', mark: 'exhausted', said: ticket => `ran ${runs.length} times by the engine without a commit: ${runs.map(run => runSaid({ ...run, as: ticket })).join(', ')}. The initial run and two retries are spent` });
}
// As `exhaustion`, for the tokens the settlements of those runs hold. `runs`: each with its `spentTokens`, null when it was not
// metered; `authorization`: the authorizationPerTicket in force. Returns the open escalation, or null.
export function overspending({ instance, runs, authorization, at }) {
  const spentTokens = runs.reduce((sum, run) => sum + (run.spentTokens ?? 0), 0), boundTokens = TOKEN_FACTOR * authorization;
  if (spentTokens <= boundTokens) return null;
  return raiseSpent({ instance, runs, at, kind: 'tokens-exhausted', mark: 'tokens', more: { spentTokens, boundTokens }, said: ticket => spendSaid({ runs, ticket, spentTokens, boundTokens }) });
}
export const spendSaid = ({ runs, ticket, spentTokens, boundTokens }) => `spent ${spentTokens} tokens in ${runs.length} run(s) by the engine without a commit, over the bound of ${boundTokens} (${TOKEN_FACTOR} times authorizationPerTicket): ${runs.map(run => `${run.runId}${same(run.ticket, ticket) ? '' : ` as ${run.ticket}`} (${run.spentTokens ?? 'not metered'})`).join(', ')}`;
function raiseSpent({ instance, runs, at, kind, mark, said, more = {} }) {
  const last = runs.at(-1), runIds = runs.map(run => run.runId);
  const known = linesOf(join(instance, ESCALATIONS)), id = `ESC-${last.ticket}-${mark}-${last.runId}`, raised = known.find(entry => same(entry.id, id));
  if (raised) return liftedIn(instance)(raised) ? null : raised;
  const entry = { id, kind, ticket: last.ticket, tickets: [...new Set(runs.map(run => run.ticket))], runIds, ...more, paths: [], at };
  mkdirSync(join(instance, 'reviews'), { recursive: true });
  append(join(instance, ESCALATIONS), [entry]);
  appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} ESCALATED ${id}: ticket ${entry.ticket} ${said(entry.ticket)}; it, a ticket that continues or resumes its work and every ticket that depends on it are blocked until the owner reviews it and runs: team-mode.mjs acknowledge ${id} --instance <instance-root>. Then it may be filed again with a replan, and a further run without a commit escalates it again. Other tickets go on.\n`);
  return entry;
}

// The tickets of a batch an open escalation blocks: the escalated ticket itself, a ticket whose paths overlap its
// paths, a ticket that depends on a blocked one, directly or through others, here or in an archived batch, and a ticket that
// resumes the saved patch of a blocked one, or a copy of the bytes of one (ADR 0012, decision 11). A batch file names its resume by path; a batch record
// froze it with its digest. An escalation of spent runs also blocks a ticket that continues their work, as earlierRuns links it over
// `records`, the archives' batch records. `open`: the blocks to apply, the open escalations unless given.
export function blockedTickets({ instance, tickets, archived, records = [], open = openEscalations(instance) }) {
  const blocked = new Map();
  // An exhausted ticket is blocked under every id its runs were filed under.
  const idsOf = entry => [entry.ticket, ...(Array.isArray(entry.tickets) ? entry.tickets : [])];
  for (const entry of open) for (const id of idsOf(entry)) if (!blocked.has(String(id).toLowerCase())) blocked.set(String(id).toLowerCase(), entry);
  for (const ticket of tickets) {
    const entry = open.find(item => ticket.paths.some(path => item.paths.some(other => overlap(path, other))));
    if (entry && !blocked.has(ticket.id.toLowerCase())) blocked.set(ticket.id.toLowerCase(), entry);
  }
  // Only a regular file inside the team folder is read: no link is followed out of it, and no FIFO is waited on.
  const fileDigest = path => {
    if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) return null;
    try { const file = join(instance, path); return lstatSync(file).isFile() && realpathSync(file).startsWith(realpathSync(instance) + sep) ? bytesDigest(readFileSync(file)) : null; } catch { return null; }
  };
  const resumeOf = ticket => typeof ticket.resume === 'string' ? { patch: ticket.resume, digest: fileDigest(ticket.resume) } : ticket.resume;
  const originsOf = savedOriginsIn(instance), graph = [...archived, ...tickets].map(ticket => ({ ...ticket, from: originsOf(resumeOf(ticket)).map(found => found.ticket) }));
  const spent = open.filter(entry => SPENT.includes(entry.kind));
  if (spent.length) {
    const runsOf = earlierRuns(instance, records);
    // An archived ticket is asked by its id alone: a link it froze before the kit committed it is closed.
    for (const [ticket, resume] of [...archived.map(({ id }) => [{ id }]), ...tickets.map(ticket => [ticket, resumeOf(ticket)])]) {
      const { work } = runsOf(ticket, resume), entry = spent.find(item => idsOf(item).some(id => work.some(other => same(id, other))));
      if (entry && !blocked.has(ticket.id.toLowerCase())) blocked.set(ticket.id.toLowerCase(), entry);
    }
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const ticket of graph) {
      const on = [...(ticket.dependsOn ?? []), ...ticket.from].find(id => blocked.has(String(id).toLowerCase()));
      if (on && !blocked.has(ticket.id.toLowerCase())) { blocked.set(ticket.id.toLowerCase(), blocked.get(String(on).toLowerCase())); grew = true; }
    }
  }
  return tickets.filter(ticket => blocked.has(ticket.id.toLowerCase())).map(ticket => ({ ticket: ticket.id, escalation: blocked.get(ticket.id.toLowerCase()).id }));
}

class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const refuse = error => ({ errors: [{ code: 'ACKNOWLEDGE_REFUSED', field: 'escalation', reason: error instanceof Refusal ? error.message : `The escalation could not be acknowledged: ${error?.code ?? error?.message}` }] });
function proposal({ teamRoot, instanceRoot, id }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  const escalation = openEscalations(instance).find(entry => same(entry.id, id));
  need(escalation, `No open escalation is named ${plain(id)}; the open ones are in ${ESCALATIONS}, less those in ${ACKNOWLEDGED}`);
  const body = { schemaVersion: 1, stage: 'escalation-acknowledgement', escalation, escalationDigest: digest(escalation) };
  return { instance, body: { ...body, digest: digest(body) } };
}
export function proposeAcknowledge(options) { try { return proposal(options).body; } catch (error) { return refuse(error); } }

// The owner has read the escalation: its ticket and the tickets related to it may be planned again.
export function acknowledgeEscalation({ confirm, atTerminal, ...options }) {
  try {
    const { instance, body } = proposal(options);
    need(confirm === body.digest, 'The code does not confirm this escalation; nothing was changed');
    need(byPerson(atTerminal), 'An escalation is lifted only when the owner types its code at an interactive terminal, with: node kit/scripts/team-mode.mjs acknowledge; nothing was changed');
    const at = new Date().toISOString(), line = { id: body.escalation.id, escalationDigest: body.escalationDigest, acknowledgedAt: at, atTerminal: true };
    append(join(instance, ACKNOWLEDGED), [line]);
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} ESCALATION ${body.escalation.id} ACKNOWLEDGED: ticket ${body.escalation.ticket} may be planned again; confirmed ${AT_TERMINAL}.\n`);
    return { ...line, stage: 'escalation-acknowledged', digest: digest(line) };
  } catch (error) { return refuse(error); }
}
