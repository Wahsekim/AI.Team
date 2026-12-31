import { readFileSync, lstatSync, realpathSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, resolve, relative, dirname, basename, isAbsolute, sep } from 'node:path';
import { homedir } from 'node:os';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { readBoundary, stateOf } from './write-boundary.mjs';
import { AFTER_FILE, REVIEW_FILE, VERDICTS_FILE, plain } from './batch-files.mjs';
import { contentOf } from './product-state.mjs';
import { openBatch, intact, Refusal } from './batch-record.mjs';
import { HELD_FOR_OWNER } from './held-reasons.mjs';
import { recordOutcomes, outcomesOf, TICKETS } from './escalations.mjs';
import { keptOf, writeKept, entered, reviewStateOf, completeOpen, underLease } from './review-dialogue.mjs';
import { judgeSecondAnswer, noSecondAnswer } from './review-answer.mjs';
import { READ_RULE, rangeOf, uncovered, readingOf, linksOf } from './read-coverage.mjs';
import { currentClaim } from './external-call-state.mjs';
import { routedSetting } from './external-setting.mjs';
import { lockedIn } from './claim-lock.mjs';

// ADR 0011, decisions 13, 17 and 19: the kit judges a reviewer's report from the reviewer's own session transcript
// and derives the verdict itself. Each judgment is appended, sealed, to rw-batch-reviews.json; commit reads it.
// The kit checks where the transcript lies, its shape and that it carries the brief; it cannot prove who wrote it.
export { VERDICTS_FILE, lockedIn };
const LEDGER = 'pm-decisions.md', ATTEMPTS = 2, FINAL = ['accepted', 'not-obtained'], RESULTS = ['pass', 'fail', 'not-checked'], VERDICTS = ['GREEN', 'AMBER', 'RED'];
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const sealed = body => ({ ...body, digest: digest(body) });
export const same = (a, b) => typeof a === 'string' && a.toLowerCase() === String(b).toLowerCase();
export const said = (text, max = 300) => typeof text === 'string' ? plain(text.trim()).slice(0, max) : '';
const filled = text => Boolean(said(text)) && !/^<.*>$/.test(text.trim()), FINDING_TEXT = ['risk', 'blastRadius', 'cost', 'gain', 'closure'];
const refuse = error => ({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? error.message : `The review could not be judged: ${error?.code ?? error?.message}` }] });
export const projectsOf = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
export const AS_NEW = 'as a new agent, never by resuming or messaging the earlier one: a resumed reviewer\'s transcript begins with its first brief, so its report is refused REVIEW_BRIEF_NOT_FOUND';

// One judgment at a time in a team, from reading the verdicts to writing them back: two at once would each write back the
// list they read, and one verdict would be lost.
function judging({ teamRoot, instanceRoot }, judge) {
  let instance = null;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch { /* inReview refuses */ }
  return instance ? lockedIn(instance, judge) : judge();
}

// This reviewer's briefs for the run, each still as it was sealed.
export function briefsOf(instance, reviewer, runId) {
  const path = join(instance, REVIEW_FILE(reviewer));
  if (!exists(path)) return [];
  const kept = readJSON(path);
  need(kept?.runId === runId && kept.reviewer === reviewer && Array.isArray(kept.entries) && kept.entries.every((entry, i) => intact(entry, 'review-brief') && entry.attempt === i + 1),
    `${REVIEW_FILE(reviewer)} was changed, or belongs to another batch; nothing was appended`);
  return kept.entries;
}
export const verdictsOf = (instance, runId) => keptOf(instance, runId).entries;
// A first answer sealed as provisional (ADR 0012, decision 4) is not final: its finalization is.
export const finalOf = (verdicts, reviewer) => verdicts.find(entry => entry.reviewer === reviewer && FINAL.includes(entry.outcome) && entry.provisional !== true) ?? null;
export const headingOf = (reviewer, runId, attempt) => `# Batch review brief: ${reviewer}, run ${runId}, attempt ${attempt}`;
// Where the kit keeps a brief for the reviewer to Read: `id` is the run, or the period of a periodic review.
export const briefFileOf = (instance, id, reviewer, attempt) => join(instance, 'reviews', 'briefs', id, `${reviewer}-${attempt}.md`);
// A prompt carries a brief when it holds the brief's heading as a line, or names the file the kit kept it in.
const carries = (prompt, heading, briefFile) => prompt.split('\n').includes(heading) || prompt.includes(briefFile);
// The paths of a brief that no longer hold what it pinned: a file's content digest, a link's target.
export function changedSince(product, brief) {
  const content = Object.assign({}, ...brief.tickets.map(item => item.content)), links = Object.assign({}, ...brief.tickets.map(item => item.links ?? {}));
  const now = contentOf(product, Object.keys(content)), targets = linksOf(product, Object.keys(links));
  return [...new Set([...Object.keys(content).filter(path => now[path] !== content[path]), ...Object.keys(links).filter(path => targets[path] !== links[path])])];
}
// A brief the earlier kit made, which recorded no links and told the reviewer to read each file in one Read.
export const madeBefore = brief => brief.tickets.some(item => !Object.hasOwn(item, 'links'));

// The batch in review and this reviewer's latest brief, which no verdict has judged yet.
export function inReview({ teamRoot, instanceRoot, reviewer }) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  const boundary = instance ? readBoundary(instance) : null;
  need(boundary && stateOf(boundary) === 'review', 'No batch is in review in this team');
  const { batch } = openBatch(teamRoot, instanceRoot), after = readJSON(join(instance, AFTER_FILE));
  need(boundary.runId === batch.runId && intact(after, 'batch-closed') && after.batchDigest === batch.digest, `The review state, ${AFTER_FILE} and the open batch do not name the same run`);
  need(batch.review.reviewers.includes(reviewer), `${plain(reviewer)} is not a reviewer of the kit (${batch.review.reviewers.join(', ')})`);
  const kept = keptOf(instance, batch.runId), verdicts = kept.entries, final = finalOf(verdicts, reviewer), state = reviewStateOf(kept, reviewer);
  need(!final, `${reviewer}'s review of this batch is already ${final?.outcome === 'accepted' ? 'final' : final?.outcome}; it is judged once`);
  const brief = briefsOf(instance, reviewer, batch.runId).at(-1), mine = verdicts.filter(entry => entry.reviewer === reviewer);
  if (state !== 'briefed') return { instance, batch, after, brief, verdicts, mine, kept, state };
  need(brief, `${reviewer} has no brief for this batch; make one with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>`);
  need(brief.attempt > (mine.at(-1)?.briefAttempt ?? 0), `${reviewer}'s last brief was already judged; brief again with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>, which carries the reason, and dispatch the reviewer once more`);
  return { instance, batch, after, brief, verdicts, mine, kept, state };
}

// The text of a transcript entry's content, whether a string or a list of blocks.
export const textOf = content => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n') : '';
// Claude Code (observed in 2.1.333) returns a subagent's final report as the `message` input of a SubagentHandback call, not as
// text. When the final message holds that call, its input is the report and any text beside it is not: the caller receives the hand-back.
const HANDBACK = 'SubagentHandback';
const reportTextOf = blocks => {
  const handbacks = blocks.filter(block => block?.type === 'tool_use' && block.name === HANDBACK);
  return handbacks.length ? handbacks.map(block => typeof block.input?.message === 'string' ? block.input.message : '').join('\n') : textOf(blocks);
};
// What a final message is made of, so that a runtime that returns the report some other way is named in the refusal.
const blocksOf = blocks => blocks.map(block => block?.type === 'tool_use' ? `tool_use ${plain(String(block.name))}` : plain(String(block?.type))).join(', ') || 'none';
// The flagged files a reviewer must Read: text and media. A link, a deleted path and a binary file are not read.
const flaggedOf = (brief, product) => brief.tickets.flatMap(item => item.flaggedFiles.map(path => ({ ticket: item.id, ...readingOf(product, item, path) }))).filter(file => file.kind === 'text' || file.kind === 'media');
const SUBAGENT = /^agent-[A-Za-z0-9_-]+\.jsonl$/;
const agentTypeOf = file => { const meta = readJSON(join(dirname(file), basename(file).replace(/\.jsonl$/, '.meta.json'))); return typeof meta?.agentType === 'string' ? meta.agentType : null; };
const entryOf = line => { try { const entry = JSON.parse(line); return entry && typeof entry === 'object' ? entry : null; } catch { return null; } };
export const entriesOf = text => text.split('\n').filter(Boolean).map(entryOf).filter(Boolean);
const assistantOf = entries => entries.filter(entry => entry.type === 'assistant' && entry.message && Array.isArray(entry.message.content));
// A transcript's first user entry, read no further than its line: a reviewer's transcript runs to megabytes.
function firstUserOf(file) {
  const fd = openSync(file, 'r'), chunk = Buffer.allocUnsafe(1 << 20);
  let pending = Buffer.alloc(0), end;
  try {
    for (;;) {
      const size = readSync(fd, chunk, 0, chunk.length, null);
      pending = Buffer.concat([pending, chunk.subarray(0, size)]);
      while ((end = pending.indexOf(10)) !== -1) {
        const entry = entryOf(pending.subarray(0, end).toString('utf8'));
        if (entry?.type === 'user') return entry;
        pending = pending.subarray(end + 1);
      }
      if (!size) { const entry = entryOf(pending.toString('utf8')); return entry?.type === 'user' ? entry : null; }
    }
  } finally { closeSync(fd); }
}
// When a dispatch began, and whether it carries the brief whose first line is `heading`, kept in `briefFile`.
export const dispatchOf = (file, heading, briefFile) => { const first = firstUserOf(file); return { file, at: typeof first?.timestamp === 'string' ? first.timestamp : '', carries: carries(textOf(first?.message?.content), heading, briefFile) }; };
const earlier = (a, b) => a.at < b.at || (a.at === b.at && a.file < b.file);
const foldersOf = dir => { try { return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name)); } catch { return []; } };
// A file clock coarser than the brief's (FAT keeps two seconds) must not hide a transcript written just after the brief.
const CLOCK_MS = 2000;

// ADR 0011, decisions 3 and 4: a dispatch with the latest brief is judged before another transcript, and instead of no answer.
// Refuses while a subagent transcript of `wrapper`, in any session under `projectsRoot`, carries the brief `heading` (kept in `briefFile`) and was
// dispatched before the transcript `file` (when that carries it too), or at all when there is no transcript or `file` does not
// carry it. Only the files written since the brief was made can carry it, so only those are opened. `command`: review or periodic.
// `reportless`: a transcript that holds no report refuses nothing; the first of those, with its digest, is returned.
export function judgeFirst({ projectsRoot, wrapper, heading, briefFile, since, file, reviewer, command, reportless = false }) {
  const given = file ? dispatchOf(file, heading, briefFile) : null, own = given?.carries ? given : null, from = Date.parse(since) - CLOCK_MS;
  let root; try { root = realpathSync(projectsRoot); } catch { return null; }
  const found = foldersOf(root).flatMap(foldersOf).flatMap(session => {
    const folder = join(session, 'subagents');
    let names; try { names = readdirSync(folder).filter(name => SUBAGENT.test(name)); } catch { return []; }
    return names.map(name => join(folder, name)).flatMap(path => { try { return statSync(path).mtimeMs >= from && agentTypeOf(path) === wrapper ? [dispatchOf(path, heading, briefFile)] : []; } catch { return []; } });
  }).filter(other => other.carries && (!own || (other.file !== own.file && earlier(other, own)))).sort((a, b) => earlier(a, b) ? -1 : 1);
  const read = reportless ? found.map(item => { const text = readFileSync(item.file, 'utf8'); return { file: realpathSync(item.file), digest: bytesDigest(text), report: holdsReport(assistantOf(entriesOf(text))) }; }) : [];
  const waiting = reportless ? found.filter((_, i) => read[i].report) : found, them = waiting.length > 1 ? 'them' : 'it';
  need(!waiting.length, `${waiting.map(item => plain(item.file)).join(', ')} ${waiting.length > 1 ? 'carry' : 'carries'} ${reviewer}'s latest brief${own ? ' and began before this transcript' : given ? ', which the transcript given does not carry' : ''}${reportless ? ` and ${waiting.length > 1 ? 'hold' : 'holds'} a report` : ''}, and no record judged ${them}. Judge ${waiting[0] !== found[0] ? `${plain(found[0].file)}, dispatched before ${them},` : waiting.length > 1 ? 'the first' : 'it'} with: rw-batch.mjs ${command} --reviewer ${reviewer} --transcript <that file> --instance <instance-root>; that uses the attempt, and a reviewer that stopped without a report is judged REVIEW_NO_REPORT. --no-answer is for a dispatch that left no transcript${command === 'review' ? '' : ', or one that holds no report'}. Nothing was recorded`);
  return read.length ? { file: read[0].file, digest: read[0].digest } : null;
}

// The lines a Read result returns, each after its number and a tab, numbered one after another.
const numberedOf = result => { const rows = []; for (const row of result.split('\n')) { const at = /^(\d+)\t/.exec(row); if (!at || (rows.length && Number(at[1]) !== rows.at(-1)[0] + 1)) break; rows.push([Number(at[1]), row.slice(at[0].length)]); } return rows; };
// Whether `lines` hold a kept brief from line 1 through its briefDigest line, with that digest.
function wholeBrief(lines, heading, briefDigest) {
  const body = lines.slice(0, Math.max(0, lines.indexOf(`briefDigest: ${briefDigest}`)));
  return body[0] === heading && digest(body.join('\n')) === briefDigest;
}
// Whether the text of a brief's file is the brief that was sealed, with nothing after it.
export function isSealedBrief(text, { reviewer, runId, attempt, briefDigest }) {
  const end = `\nbriefDigest: ${briefDigest}\n`;
  return text.endsWith(end) && text.indexOf(end) === text.length - end.length && wholeBrief(text.split('\n'), headingOf(reviewer, runId, attempt), briefDigest);
}
// Whether the Read results of the brief file, together, return its body from line 1 through the line before its briefDigest
// line, with that digest. Two results that give one line differently prove nothing.
function readBack(results, heading, briefDigest) {
  const read = new Map();
  for (const [n, line] of results.flatMap(numberedOf)) { if (read.has(n) && read.get(n) !== line) return false; read.set(n, line); }
  const lines = [];
  for (let n = 1; read.has(n); n++) lines.push(read.get(n));
  return wholeBrief(lines, heading, briefDigest);
}

// What the transcript shows, and the last report it holds. Each gap is a refusal of the report.
// `heading`: the first line of the brief, as the kit printed it; `briefFile`: where the kit kept it.
export function evidenceOf({ transcript, text, projectsRoot, wrapper, reviewer, heading, briefFile, brief, product }) {
  const refusals = [], gap = (code, detail) => refusals.push({ code, detail });
  let real = null, root = null;
  try { real = realpathSync(transcript); root = realpathSync(projectsRoot); } catch { /* judged below */ }
  const parts = real && root ? relative(root, real).split(sep) : [];
  // An Agent-tool subagent's file: <projects>/<project>/<session>/subagents/agent-<id>.jsonl. An engine run's lies under workflows/.
  if (!(parts.length === 4 && parts[0] !== '..' && !isAbsolute(parts[0]) && parts[2] === 'subagents' && SUBAGENT.test(parts[3])))
    gap('REVIEW_TRANSCRIPT_PLACE', `The transcript is not a subagent transcript of a session under ${projectsRoot}/<project>/<session>/subagents/; an engine workflow's agent is not a reviewer`);
  const agentType = real ? agentTypeOf(real) : null;
  if (agentType !== wrapper) gap('REVIEW_NOT_REVIEWER', `The transcript's agent is ${plain(agentType ?? 'not named')}, not ${reviewer}'s wrapper ${wrapper}`);
  const entries = entriesOf(text);
  const prompt = textOf(entries.find(entry => entry.type === 'user')?.message?.content);
  if (prompt.trimStart().startsWith('[Workflow harness')) gap('REVIEW_WORKFLOW_AGENT', 'The transcript starts with a task relayed by the workflow harness: the reviewer was not dispatched by the PM');
  const assistant = assistantOf(entries), { report, said: none, id } = heldReportOf(assistant);
  // What the transcript holds from the report's message on was not read when the report was written.
  const before = report ? entries.slice(0, entries.findIndex(entry => entry.type === 'assistant' && entry.message?.id === id)) : entries;
  // A Read counts when its result is not an error: once for media, and together the Reads of a text file cover each of its lines.
  const succeeded = new Map(before.filter(entry => entry.type === 'user' && Array.isArray(entry.message?.content))
    .flatMap(entry => entry.message.content.filter(block => block?.type === 'tool_result' && block.is_error !== true).map(block => [block.tool_use_id, textOf(block.content)])));
  const reads = assistantOf(before).flatMap(entry => entry.message.content.filter(block => block?.type === 'tool_use' && block.name === 'Read' && typeof block.input?.file_path === 'string' && succeeded.has(block.id))
    .map(block => ({ path: block.input.file_path, range: rangeOf(block.input), result: succeeded.get(block.id) })));
  // The brief is in the prompt as it was printed, or the prompt names its file and the Reads of that file return it as the kit
  // wrote it; either way its body has the digest the brief record holds. Read results are taken from the transcript, never the file.
  // Either way the prompt passes `carries`, so that the waiting-dispatch rule sees every transcript the judging can accept.
  const start = prompt.indexOf(`${heading}\n`), end = start === -1 ? -1 : prompt.indexOf(`\nbriefDigest: ${brief.briefDigest}`, start);
  const inPrompt = end !== -1 && digest(prompt.slice(start, end)) === brief.briefDigest;
  if (!(carries(prompt, heading, briefFile) && (inPrompt || readBack(reads.filter(read => read.path === briefFile).map(read => read.result), heading, brief.briefDigest))))
    gap('REVIEW_BRIEF_NOT_FOUND', `The transcript's prompt does not carry brief attempt ${brief.attempt} (${brief.briefDigest}) unchanged, and its Reads of ${plain(briefFile)} do not return that brief through its briefDigest line`);
  const short = flaggedOf(brief, product).map(file => { const mine = reads.filter(read => read.path === file.absolute); return { ...file, from: file.kind === 'media' ? (mine.length ? null : 1) : uncovered(mine.map(read => read.range).filter(Boolean), file.lines) }; })
    .filter(file => file.from !== null);
  if (short.length) gap('REVIEW_TRANSCRIPT_NO_OPEN', `The Reads in the transcript${report ? " before the report's message, the only ones that count," : ''} do not cover ${short.map(file => file.kind === 'media' ? `${plain(file.absolute)}, which no Read opened` : `${plain(file.absolute)} from line ${file.from} of ${file.lines}`).join(', ')}. ${READ_RULE}`);
  if (!report) gap('REVIEW_NO_REPORT', none);
  return { refusals, agentType, report, file: real ?? resolve(transcript) };
}
// A message streamed in several entries shares one id; the report is the last fenced json block of the last one.
const lastMessageOf = assistant => { const lastId = assistant.at(-1)?.message.id; return assistant.filter(entry => lastId !== undefined && entry.message.id === lastId).flatMap(entry => entry.message.content); };
const fencedIn = blocks => [...reportTextOf(blocks).matchAll(/(`{3,})json[ \t]*\n([\s\S]*?)\n\1[ \t]*(?=\n|$)/g)].map(match => match[2]);
export function lastReportOf(assistant) {
  const final = lastMessageOf(assistant), blocks = fencedIn(final);
  let report = null; try { report = blocks.length ? JSON.parse(blocks.at(-1)) : null; } catch { /* named below */ }
  return report && typeof report === 'object' && !Array.isArray(report) ? { report } : { report: null, said: `The last message of the transcript holds no fenced json block that is a report. Its blocks: ${blocksOf(final)}. The kit reads the message input of a ${HANDBACK} call, or the text blocks when there is no such call; a runtime that returns the report another way needs a kit change in review-judge.mjs` };
}
// The messages of a transcript, the last first, each as its entries.
const messagesOf = assistant => [...new Set(assistant.map(entry => entry.message.id).reverse())].map(id => ({ id, entries: assistant.filter(entry => entry.message.id === id) }));
// The report of the last message that holds one: a message sent to the reviewer after its report does not take the report away.
function heldReportOf(assistant) {
  for (const { id, entries } of messagesOf(assistant)) {
    const read = lastReportOf(entries);
    if (read.report) return { ...read, id };
  }
  return lastReportOf(assistant);
}
// Whether a message holds a block lastReportOf would parse, valid or not: --no-answer may not drop one.
const holdsReport = assistant => messagesOf(assistant).some(({ entries }) => fencedIn(lastMessageOf(entries)).length > 0);

// ADR 0012, decision 2: each HIGH finding of a schema 2 report is whole, with an id unique in the report that names its ticket.
export function checkFindings(report, reviewer, gap) {
  const initial = reviewer[0].toUpperCase(), seen = new Set();
  for (const [i, finding] of report.findings.entries()) {
    const name = typeof finding?.id === 'string' ? plain(finding.id) : `Finding ${i + 1}`;
    if (!(typeof finding?.id === 'string' && typeof finding.rule === 'string' && typeof finding.ticket === 'string' && filled(finding.file) && Number.isInteger(finding.line) && finding.line > 0 && FINDING_TEXT.every(key => filled(finding[key]) && !/[\r\n]/.test(finding[key]))))
      gap('REVIEW_FINDING_FIELD', `${name}: a HIGH finding needs id, rule, ticket, file, line, and one line each for ${FINDING_TEXT.join(', ')}`);
    if (!(filled(finding?.fix) && filled(finding?.control?.detects) && filled(finding?.control?.variation) && typeof finding?.control?.toolCanDetect === 'boolean'))
      gap('REVIEW_CONTROL_MISSING', `${name}: a HIGH finding needs a fix and a proposed control (detects, variation, toolCanDetect)`);
    if (typeof finding?.id !== 'string') continue;
    if (seen.has(finding.id.toLowerCase())) gap('REVIEW_FINDING_DUPLICATE', `${name} is the id of more than one finding`);
    seen.add(finding.id.toLowerCase());
    const prefix = `${initial}-${finding.ticket}-`;
    if (!(finding.id.toLowerCase().startsWith(prefix.toLowerCase()) && /^[1-9]\d*$/.test(finding.id.slice(prefix.length))))
      gap('REVIEW_FINDING_TICKET', `${name}: a finding of ${reviewer} on ${plain(String(finding.ticket))} has the id ${plain(prefix)}<n>`);
  }
}
// ADR 0012, decision 2: a failed rule rests on the HIGH findings of the ticket filed under it and on those its row names; a finding
// is filed under a failed rule. The ticket's final verdict is by finding, so the rows' links are checked here and not recorded.
function linkFindings(id, brief, rows, mine, gap) {
  const failed = brief.ruleIds.filter((_, i) => rows[i]?.result === 'fail');
  for (const rule of failed) {
    const names = [rows[brief.ruleIds.indexOf(rule)].findings ?? []].flat(), stray = names.filter(name => !(typeof name === 'string' && mine.some(entry => same(entry?.id, name))));
    if (stray.length) gap('REVIEW_FINDING_UNLINKED', `Ticket ${id}: the failed rule ${rule} names ${stray.map(name => plain(typeof name === 'string' ? name : JSON.stringify(name))).join(', ')}, no HIGH finding of this ticket in the report; add the finding or correct the id`);
    else if (!names.length && !mine.some(entry => entry?.rule === rule)) gap('REVIEW_FINDING_UNLINKED', `Ticket ${id}: the failed rule ${rule} has no HIGH finding; report one with this rule, or name in the rule's findings the id of the finding that also fails it`);
  }
  for (const entry of mine) if (!failed.includes(entry?.rule)) gap('REVIEW_FINDING_UNLINKED', `Ticket ${id}: the HIGH finding ${plain(String(entry?.id))} is filed under ${plain(String(entry?.rule))}, which the report does not give as fail for this ticket; report the rule as fail, or file the finding under a failed rule`);
}

const oneLine = text => filled(text) && !/[\r\n]/.test(text.trim());
const isLow = entry => oneLine(entry?.concern) && (entry.rule === null ? (entry.stillPasses ?? null) === null : typeof entry.rule === 'string');
// A ticket's LOW findings, or null when the list is not in the shape its brief asked for. One about a rule says why it does not
// fail the rule. A brief without `lowNamesRule` was made by an earlier kit, which asked for one line of text each.
function lowOf(id, brief, rows, { low }, gap) {
  const byRule = brief.lowNamesRule === true, shaped = byRule ? isLow : filled;
  const off = Array.isArray(low) ? low.flatMap((entry, at) => shaped(entry) ? [] : [at + 1]) : null;
  if (!off || off.length) gap('REVIEW_ITEM_MISSING', `Ticket ${id}: the item lists its LOW findings in low, ${byRule ? 'each an object with concern (one line), rule (the id of the rule it is about, or null) and stillPasses (null when rule is null)' : 'one line each'} (an empty list when there is none)${off?.length ? `; not so: entry ${off.join(', ')}` : ''}`);
  for (const { rule, stillPasses } of byRule && off ? low.filter(entry => isLow(entry) && entry.rule !== null) : []) {
    const at = brief.ruleIds.indexOf(rule), named = `Ticket ${id}: a LOW finding is about ${plain(rule)}`;
    if (at === -1) { gap('REVIEW_RULE_UNKNOWN', `${named}, which is no rule of the brief; name a rule of the brief, or null when it is about none`); continue; }
    if (!oneLine(stillPasses)) gap('REVIEW_RULE_NO_EVIDENCE', `${named} and has no stillPasses: say in one line why the concern does not fail the rule, or, if it does, report the rule as fail with a HIGH finding`);
    if (rows[at]?.result === 'not-checked') gap('REVIEW_RULE_CONFLICT', `${named}, which the report gives as not-checked: check the rule, or put the concern in the note of its rule row`);
  }
  return off?.length === 0 ? low : null;
}

// What the reviewer says of a ticket: its finding, or for an AMBER without one, its LOW concerns. An earlier kit's brief asked for them as text.
const sayingOf = (item, low) => said(item?.finding) || (item?.verdict === 'AMBER' ? (low ?? []).map(entry => said(entry.concern ?? entry)).join('; ') : '');

// A HIGH finding's identity (ADR 0012, decision 12), where it points, its one-line summary and what would close it.
export const findingKey = (brief, reviewer, ticket, entry) => ({ runId: brief.runId, reviewer, briefAttempt: brief.attempt, ticket, id: entry?.id, rule: entry?.rule, file: said(entry?.file, Infinity), line: entry?.line, summary: said(entry?.risk), ...(said(entry?.closure) ? { closure: said(entry.closure) } : {}) });
// ADR 0011, decision 13, with the owner's answer of 2026-11-20: only a failed rule rejects a ticket, a RED verdict
// must coincide with one, and decision 19: each failed rule comes with a fix and a proposed control. A batch review reports
// in schema 2 (ADR 0012, decisions 2 and 3): the fix and control go with each HIGH finding, and each item lists its LOW findings.
export function derive(report, brief, reviewer, product, schema = 1) {
  const refusals = [], gap = (code, detail) => refusals.push({ code, detail }), lists = schema === 2 ? ['filesRead', 'rules', 'items', 'findings'] : ['filesRead', 'rules', 'items'];
  if (report.schemaVersion !== schema || report.reviewer !== reviewer || report.briefDigest !== brief.briefDigest || !lists.every(key => Array.isArray(report[key])))
    return { refusals: [{ code: 'REVIEW_REPORT_SHAPE', detail: `The report must be schemaVersion ${schema}, reviewer ${reviewer}, briefDigest ${brief.briefDigest}, with the lists ${lists.join(', ')}` }], tickets: [] };
  if (schema === 2) {
    checkFindings(report, reviewer, gap);
    const astray = report.findings.filter(entry => !brief.tickets.some(item => same(entry?.ticket, item.id)));
    if (astray.length) gap('REVIEW_FINDING_UNLINKED', `${astray.map(entry => plain(String(entry?.id))).join(', ')} name no ticket of the brief`);
    const stray = report.rules.filter(row => !(brief.tickets.some(item => same(row?.ticket, item.id)) && brief.ruleIds.includes(row?.rule)));
    if (stray.length) gap('REVIEW_RULE_UNKNOWN', `${stray.length} rule row(s) name a ticket or rule the brief does not hold, the first ${plain(String(stray[0]?.ticket))} ${plain(String(stray[0]?.rule))}`);
  }
  const read = new Set(report.filesRead.filter(entry => entry?.read === true && typeof entry.path === 'string').map(entry => entry.path));
  const unread = flaggedOf(brief, product).filter(item => !read.has(item.path) && !read.has(item.absolute));
  if (unread.length) gap('REVIEW_FILE_NOT_READ', `The report does not list as read: ${unread.slice(0, 5).map(item => plain(item.path)).join(', ')}`);
  const tickets = brief.tickets.map(({ id }) => {
    const conflicts = brief.ruleIds.filter(rule => new Set(report.rules.filter(row => row?.rule === rule && same(row.ticket, id)).map(row => row.result)).size > 1);
    if (conflicts.length) gap('REVIEW_RULE_CONFLICT', `Ticket ${id}: ${conflicts.join(', ')} reported more than once with different results`);
    const rows = brief.ruleIds.map(rule => report.rules.find(row => row?.rule === rule && same(row.ticket, id) && RESULTS.includes(row.result)));
    const missing = brief.ruleIds.filter((_, i) => !rows[i]);
    if (missing.length) gap('REVIEW_RULE_MISSING', `Ticket ${id}: no pass, fail or not-checked for ${missing.join(', ')}`);
    // A result alone is not evidence: each row says what was checked, or why it was not (review finding R23-03).
    const bare = brief.ruleIds.filter((_, i) => rows[i] && !(typeof rows[i].note === 'string' && rows[i].note.trim() && !/^<.*>$/.test(rows[i].note.trim())));
    if (bare.length) gap('REVIEW_RULE_NO_EVIDENCE', `Ticket ${id}: ${bare.join(', ')} carry no note; each rule row says what was checked (file and line when there is one), or why it was not checked`);
    const fails = brief.ruleIds.filter((_, i) => rows[i]?.result === 'fail'), notChecked = brief.ruleIds.filter((_, i) => rows[i]?.result === 'not-checked');
    if (brief.ruleIds.length && notChecked.length === brief.ruleIds.length) gap('REVIEW_ALL_NOT_CHECKED', `Ticket ${id}: every rule is not-checked`);
    if (new Set(report.items.filter(entry => same(entry?.ticket, id)).map(entry => entry.verdict)).size > 1) gap('REVIEW_ITEM_CONFLICT', `Ticket ${id}: listed more than once with different verdicts`);
    const item = report.items.find(entry => same(entry?.ticket, id) && VERDICTS.includes(entry.verdict));
    if (!item) gap('REVIEW_ITEM_MISSING', `Ticket ${id}: no GREEN, AMBER or RED verdict`);
    else if ((item.verdict === 'RED') !== (fails.length > 0)) gap('REVIEW_VERDICT_MISMATCH', `Ticket ${id}: ${item.verdict} with ${fails.length ? `the failed rule(s) ${fails.join(', ')}` : 'no failed rule'}; RED goes with a failed rule and only with one`);
    if (schema === 2) {
      const twice = brief.ruleIds.filter(rule => report.rules.filter(row => row?.rule === rule && same(row.ticket, id)).length > 1);
      if (twice.length) gap('REVIEW_RULE_DUPLICATE', `Ticket ${id}: ${twice.join(', ')} reported in more than one row; one row for each rule`);
      if (report.items.filter(entry => same(entry?.ticket, id)).length > 1) gap('REVIEW_ITEM_CONFLICT', `Ticket ${id}: listed in more than one item; one item for each ticket`);
      const low = item ? lowOf(id, brief, rows, item, gap) : null, mine = report.findings.filter(entry => same(entry?.ticket, id));
      if (item?.verdict === 'AMBER' && low?.length === 0) gap('REVIEW_VERDICT_MISMATCH', `Ticket ${id}: AMBER with no LOW finding in low`);
      linkFindings(id, brief, rows, mine, gap);
      // ADR 0012, decision 4: the verdict is provisional; each HIGH finding gets its result when the review is finalized.
      return { id, verdict: fails.length ? 'rejected' : 'passed', item: item?.verdict ?? null, fails, notChecked, finding: sayingOf(item, low), low: low?.length ?? 0,
        findings: mine.map(entry => findingKey(brief, reviewer, id, entry)) };
    }
    const control = item?.control;
    if (fails.length && !(said(item?.fix) && said(control?.detects) && said(control?.variation) && typeof control?.toolCanDetect === 'boolean'))
      gap('REVIEW_CONTROL_MISSING', `Ticket ${id}: a failed rule needs a fix and a proposed control (detects, variation, toolCanDetect)`);
    return { id, verdict: fails.length ? 'rejected' : 'passed', item: item?.verdict ?? null, fails, notChecked, finding: said(item?.finding),
      ...(fails.length ? { fix: said(item?.fix), control: { detects: said(control?.detects), variation: said(control?.variation), toolCanDetect: control?.toolCanDetect === true } } : {}) };
  });
  return { refusals, tickets };
}

// Records one judgment. The second failed attempt is final: the review was not obtained.
export function record({ instance, batch, after, brief, kept, mine }, reviewer, judged) {
  const outcome = !judged.refusals.length ? 'accepted' : mine.length + 1 >= ATTEMPTS ? 'not-obtained' : 'refused', at = new Date().toISOString();
  const reason = judged.refusals.map(item => `${item.code}: ${item.detail}`).join('; ');
  const tickets = outcome === 'accepted' ? judged.tickets : outcome === 'not-obtained' ? brief.tickets.map(item => ({ id: item.id, verdict: 'not-obtained' })) : [];
  const entry = sealed({ schemaVersion: 1, stage: 'review-verdict', runId: batch.runId, reviewer, attempt: mine.length + 1, briefAttempt: brief.attempt, briefDigest: brief.briefDigest,
    outcome, ...(outcome === 'accepted' ? { provisional: true } : {}), ...(judged.provider ? { provider: judged.provider } : {}), refusals: judged.refusals, transcript: judged.transcript ?? null, reportDigest: judged.reportDigest ?? null, tickets, judgedAt: at });
  // The lines across batches go first: they are written once, so a judgment that died before its verdict is judged again.
  // ADR 0012, decision 4: an accepted report is sealed as provisional and writes none; its finalization does.
  const outcomes = outcome === 'accepted' ? [] : tickets.filter(item => item.verdict !== 'passed').map(item => ({ ticket: item.id, outcome: item.verdict, finding: item.verdict === 'rejected' ? item.finding : said(reason) }));
  // An escalation carries the paths the ticket changed, which are the paths of its held patch, not its grants.
  const changed = batch.tickets.map(ticket => ({ id: ticket.id, paths: after.tickets.find(entry => entry.id === ticket.id)?.changedPaths ?? ticket.paths, resume: ticket.resume }));
  const escalated = outcomes.length ? recordOutcomes({ instance, runId: batch.runId, reviewer, outcomes, tickets: changed, at }) : [];
  const withEntry = { ...kept, entries: [...kept.entries, entry] }, high = tickets.flatMap(item => (item.findings ?? []).map(finding => finding.id));
  writeKept(instance, outcome === 'accepted' ? entered(withEntry, reviewer, 'seal', { briefAttempt: brief.attempt, seal: { attempt: entry.attempt, reportDigest: entry.reportDigest, transcript: judged.transcript, high } }) : withEntry);
  const passed = tickets.filter(item => item.verdict === 'passed').map(item => item.id), rejected = tickets.filter(item => item.verdict === 'rejected');
  const unchecked = tickets.flatMap(item => (item.notChecked ?? []).map(rule => `${rule} on ${item.id}`));
  const words = { accepted: 'ACCEPTED', refused: 'REFUSED', 'not-obtained': 'NOT OBTAINED' }[outcome] + (outcome === 'accepted' ? ', PROVISIONAL' : '');
  appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} REVIEW ${batch.runId} ${reviewer} ${words} (attempt ${entry.attempt})${outcome === 'accepted'
    ? `: passed ${passed.join(', ') || 'none'}; rejected ${rejected.map(item => `${item.id} (${item.fails.join(', ')})`).join(', ') || 'none'}${unchecked.length ? `; not checked: ${unchecked.join(', ')}` : ''}`
    : `: ${judged.refusals.map(item => item.code).join(', ')}${outcome === 'not-obtained' ? `; held: ${tickets.map(item => item.id).join(', ')}` : ''}`}.\n`);
  const next = outcome === 'refused' ? `The report was refused (${reason}). Brief ${reviewer} again with: rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>, and dispatch it once more with that brief ${AS_NEW}`
    : outcome === 'not-obtained' ? `The review by ${reviewer} was not obtained; its tickets are not committed. Once every reviewer is judged, run: rw-batch.mjs resolve --instance <instance-root>, then rw-batch.mjs commit --instance <instance-root>`
    : `The verdict is provisional${high.length ? ` with the HIGH findings ${high.join(', ')}. To contest any of them, object once with: rw-batch.mjs review --object OBJECTION.json --reviewer ${reviewer} --instance <instance-root>. Otherwise` : '.'} once every reviewer is judged, run: rw-batch.mjs resolve --instance <instance-root>, which finalizes it, then rw-batch.mjs commit --instance <instance-root>`;
  return { ...entry, escalated, next };
}

// ADR 0012, decisions 4 and 5: a sealed first answer is not judged again; a finalization under way is finished first.
const sealedSaid = reviewer => `${reviewer}'s first answer is sealed as provisional and is not judged again. To contest a HIGH finding, object once with: rw-batch.mjs review --object OBJECTION.json --reviewer ${reviewer} --instance <instance-root>; otherwise run resolve, which finalizes it`;
// One command on a reviewer's review, under the judging claim and the product's command lease, from check to last write.
// `options.leaseHeld`: the caller already holds that lease. `options.sameBrief`: the command speaks of the dispatch as it stood
// when it was asked, and names none, so another brief or state after the wait is a refusal.
export function underReview(options, run) {
  const askedOf = ({ batch, brief, state }) => JSON.stringify([batch.digest, brief?.digest ?? null, state]);
  // Read under the lease: resolve holds it while it closes the review.
  const step = asked => judging(options, () => {
    const context = inReview(options);
    need(!options.sameBrief || asked === undefined || askedOf(context) === asked, `${options.reviewer}'s brief or review changed while this command waited; nothing was recorded. Look at the review as it is now, then run it again if it still holds`);
    return run(context, completeOpen({ ...context, reviewer: options.reviewer }));
  });
  if (options.leaseHeld) return step();
  const context = inReview(options);
  return underLease(context.instance, context.batch.productRoot, () => step(askedOf(context)));
}
// ADR 0012 decision 17: a brief reaches the internal reviewer only through an internal claim while routing is on.
const routedAway = ({ instance, batch, brief }) => routedSetting(batch.externalReviewer) !== null && currentClaim(instance, { runId: batch.runId, reviewer: brief.reviewer, attempt: brief.attempt }, brief.briefDigest)?.route !== 'internal';
const routedSaid = ({ brief }) => `${brief.reviewer}'s brief ${brief.attempt} is routed to the external reviewer, or not claimed: review-brief judges its answer or records its fallback. Run: rw-batch.mjs review-brief --reviewer ${brief.reviewer} --instance <instance-root>`;
const dialogue = (options, objected, first) => underReview(options, (context, finished) => finished
  ?? (context.state === 'objected' ? objected(context) : (need(context.state === 'briefed', sealedSaid(options.reviewer)), need(!routedAway(context), routedSaid(context)), first(context))));

const NO_OBJECTION = '--accept names HIGH findings after a second answer; this review has no objection';
export function judgeReview({ teamRoot, instanceRoot, reviewer, transcript, report: given, accept = [], projectsRoot = projectsOf() }) {
  try {
    return dialogue({ teamRoot, instanceRoot, reviewer }, context => judgeSecondAnswer({ ...context, reviewer, transcript, accept }), context => {
      const { batch, brief, verdicts } = context, product = batch.productRoot;
      need(!accept.length, NO_OBJECTION);
      let text, file; try { text = readFileSync(transcript, 'utf8'); file = realpathSync(transcript); } catch { need(false, `${plain(transcript)} cannot be read; nothing was recorded`); }
      const fileDigest = bytesDigest(text), heading = headingOf(reviewer, batch.runId, brief.attempt), briefFile = briefFileOf(context.instance, batch.runId, reviewer, brief.attempt);
      need(!verdicts.some(entry => entry.transcript?.digest === fileDigest), 'This transcript was already judged; nothing was recorded');
      judgeFirst({ projectsRoot, wrapper: brief.wrapper, heading, briefFile, since: brief.madeAt, file, reviewer, command: 'review' });
      // What the reviewer read must still be what is committed; a change since the brief is the PM's to undo, not the reviewer's attempt.
      const moved = changedSince(product, brief);
      need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since the brief; the review would not judge what is committed. Restore it, or abort the batch`);
      const evidence = evidenceOf({ transcript, text, projectsRoot, wrapper: brief.wrapper, reviewer, heading, briefFile, brief, product });
      const refusals = [...evidence.refusals];
      if (evidence.report && given !== undefined && digest(given) !== digest(evidence.report)) refusals.push({ code: 'REVIEW_REPORT_MISMATCH', detail: 'The report file given is not the last report the transcript holds' });
      const derived = evidence.report ? derive(evidence.report, brief, reviewer, product, 2) : { refusals: [], tickets: [] };
      return record(context, reviewer, { refusals: [...refusals, ...derived.refusals], tickets: derived.tickets,
        transcript: { file: evidence.file, bytes: Buffer.byteLength(text), digest: fileDigest, agentType: evidence.agentType }, reportDigest: evidence.report ? digest(evidence.report) : null });
    });
  } catch (error) { return refuse(error); }
}

// The dispatch left no transcript: an attempt with no report.
export function recordNoAnswer({ teamRoot, instanceRoot, reviewer, reason, accept = [], projectsRoot = projectsOf() }) {
  try {
    need(said(reason), 'Give the reason there is no answer');
    return dialogue({ teamRoot, instanceRoot, reviewer, sameBrief: true }, context => noSecondAnswer({ ...context, reviewer, reason: said(reason), accept }), context => {
      const { batch, brief } = context;
      need(!accept.length, NO_OBJECTION);
      judgeFirst({ projectsRoot, wrapper: brief.wrapper, heading: headingOf(reviewer, batch.runId, brief.attempt), briefFile: briefFileOf(context.instance, batch.runId, reviewer, brief.attempt), since: brief.madeAt, reviewer, command: 'review' });
      return record(context, reviewer, { refusals: [{ code: 'REVIEW_NO_ANSWER', detail: said(reason) }], tickets: [] });
    });
  } catch (error) { return refuse(error); }
}

// Each flagged ticket, by a trigger or an elective brief, with the reviewers it needs.
function needsOf(instance, batch, after) {
  const needs = new Map((after.tickets ?? []).filter(ticket => ticket.review?.required.length).map(ticket => [ticket.id, new Set(ticket.review.required)]));
  for (const reviewer of batch.review.reviewers) for (const brief of briefsOf(instance, reviewer, batch.runId))
    for (const item of brief.tickets.filter(entry => entry.elective)) needs.set(item.id, new Set([...(needs.get(item.id) ?? []), reviewer]));
  return needs;
}
// Refuses while a reviewer a flagged ticket needs has no verdict, final or provisional: resolve checks it before it finalizes any.
export function requireJudged(instance, batch, after, verdicts = verdictsOf(instance, batch.runId)) {
  const unjudged = [...new Set([...needsOf(instance, batch, after).values()].flatMap(reviewers => [...reviewers]))]
    .filter(reviewer => !finalOf(verdicts, reviewer) && !verdicts.some(entry => entry.reviewer === reviewer && entry.provisional === true));
  need(!unjudged.length, `The review of this batch is not over: ${unjudged.join(', ')} ${unjudged.length > 1 ? 'have' : 'has'} no verdict. Brief, dispatch and judge with: rw-batch.mjs review-brief --reviewer <reviewer> --instance <instance-root>, then rw-batch.mjs review --reviewer <reviewer> --transcript <agent-*.jsonl> --instance <instance-root> (or review --no-answer "<reason>"), or abort the batch`);
}

// Why a review holds each planned commit once the reviews are over: null, "held-for-owner", "rejected" or "review-not-obtained";
// held for the owner comes before rejected (ADR 0012, decision 11). A
// flagged ticket, by a trigger or an elective brief, needs a passed verdict from each of its reviewers. `heldWithoutCommit`: the
// flagged tickets with no commit that a review holds, an owner whose only change is the shared file its follower commits.
export function reviewGate(instance, batch, after, verdicts = verdictsOf(instance, batch.runId)) {
  const needs = needsOf(instance, batch, after);
  // The lines across batches are written before the verdict: one the verdicts do not show is a judgment lost before its
  // verdict was kept, or verdicts changed or removed. Judging the same transcript again writes no second line.
  const lost = outcomesOf(instance, batch.runId).filter(line => finalOf(verdicts, line.reviewer)?.tickets.find(item => same(item.id, line.ticket))?.verdict !== line.outcome);
  need(!lost.length, `${lost.slice(0, 5).map(line => `${plain(String(line.ticket))} (${plain(String(line.outcome))} by ${plain(String(line.reviewer))})`).join(', ')} ${lost.length > 1 ? 'are' : 'is'} recorded in ${TICKETS} for this batch, but ${VERDICTS_FILE} does not show it: a judgment was lost, or the verdicts were changed. Judge that reviewer's transcript again with: rw-batch.mjs review --reviewer <reviewer> --transcript <agent-*.jsonl> --instance <instance-root> (or review --no-answer "<reason>" if it gave none), or abort the batch`);
  const open = new Set(), reasonOf = id => {
    const outcomes = [...(needs.get(id) ?? [])].map(reviewer => {
      const final = finalOf(verdicts, reviewer);
      if (!final) { open.add(reviewer); return null; }
      const verdict = final.tickets.find(item => item.id === id)?.verdict;
      return verdict === 'passed' ? null : ['rejected', HELD_FOR_OWNER].includes(verdict) ? verdict : 'review-not-obtained';
    });
    return outcomes.find(reason => reason === HELD_FOR_OWNER) ?? outcomes.find(reason => reason === 'rejected') ?? outcomes.find(Boolean) ?? null;
  };
  const reasons = after.commits.map(commit => reasonOf(commit.ticket)), heldWithoutCommit = [...needs.keys()].filter(id => !after.commits.some(commit => commit.ticket === id) && reasonOf(id));
  const provisional = [...open].filter(reviewer => verdicts.some(entry => entry.reviewer === reviewer && entry.provisional === true));
  requireJudged(instance, batch, after, verdicts);
  need(!provisional.length, `${provisional.join(' and ')}'s verdict is provisional: resolve it first with: rw-batch.mjs resolve --instance <instance-root>, which finalizes it`);
  return { reasons, flagged: needs.size > 0, heldWithoutCommit };
}
