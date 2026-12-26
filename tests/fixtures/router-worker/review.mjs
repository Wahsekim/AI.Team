// A live Router/Worker team with a batch run by the real engine on mock agents, and reviewer transcripts as Claude Code
// writes them, for the tests of the batch review (ADR 0011).
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commitBatch } from '../../../src/router-worker/batch-commit.mjs';
import { reviewBrief } from '../../../src/router-worker/review-brief.mjs';
import { judgeReview, recordNoAnswer } from '../../../src/router-worker/review-judge.mjs';
import { resolveBatch } from '../../../src/router-worker/review-resolve.mjs';
import { readBoundary } from '../../../src/router-worker/write-boundary.mjs';
import { runWorkflow, makeAgentImpl } from '../../../scripts/lib/workflow-harness.mjs';
import { fixture, git, checksRan, beforeBatch, afterBatch, passing } from './standing-team.mjs';

export const refusal = result => result.errors?.[0];
export const ticket = (id, paths, extra = {}) => ({ id, title: `Ticket ${id}`, goal: `Goal of ${id}`, acceptance: [`${id} acceptance holds`], paths, estimate: { execTokens: 12000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 }, size: 'S', ...extra });
export const COMMANDS = ['echo verified-by-kit', 'pwd'];
export const batchOf = (...tickets) => ({ tickets, verificationCommands: COMMANDS, sensitivePaths: ['src/auth/**'] });
export const agentsOf = commands => ({ worker: () => ({ outcome: 'done', progress: true, filesTouched: [], decisionsCount: 1, selfReportTokens: 100, blocked: false, terminalStop: false, notes: 'done' }),
  verifier: () => ({ pass: true, staticPass: true, e2ePass: true, summary: 'ok', commandsRun: commands.map(command => ({ command, exitCode: 0 })), failures: [] }) });
const failedCheck = { pass: false, staticPass: false, e2ePass: false, summary: 'broken', commandsRun: COMMANDS.map(command => ({ command, exitCode: 1 })), failures: ['a test fails'] };
// The checker fails the checks named by their order, 1 being the first ticket's.
export const checker = (...failing) => { let n = 0; const pass = agentsOf(COMMANDS).verifier; return { verifier: () => failing.includes(++n) ? failedCheck : pass() }; };

// `commands`: the verification commands the batch freezes and the owner confirms, or a function of the fixture's base folder.
export function live(t, { commands = COMMANDS, blank = false, specialist = false } = {}) {
  const f = fixture(t, { blank, specialist, switched: commands }), confirmed = typeof commands === 'function' ? commands(f.base) : commands;
  writeFileSync(join(f.root, 'profiles/review.json'), JSON.stringify({ schemaVersion: 1, triggers: [], rules: [], adrs: [] }));
  const common = { teamRoot: f.kit, instanceRoot: f.root }, projectsRoot = join(f.base, 'projects');
  return { ...f, common, projectsRoot, commands: confirmed,
    // The commands' run on the base tree is tested on its own, with the real runner (router-worker-batch-baseline.test.mjs).
    before: (batch, extra = {}) => beforeBatch({ ...common, batch, runner: passing, ...extra }),
    brief: (reviewer, tickets) => reviewBrief({ ...common, reviewer, ...(tickets ? { tickets } : {}) }),
    judge: (reviewer, transcript, report, accept) => judgeReview({ ...common, reviewer, transcript, projectsRoot, ...(report ? { report } : {}), ...(accept ? { accept } : {}) }),
    noAnswer: (reviewer, reason, accept) => recordNoAnswer({ ...common, reviewer, reason, projectsRoot, ...(accept ? { accept } : {}) }),
    resolve: () => resolveBatch(common),
    commit: (notVerified, extra = {}) => commitBatch({ ...common, notVerified, ...extra }), state: () => readBoundary(f.root)?.state, ledger: () => f.read('pm-decisions.md'),
    lines: file => existsSync(join(f.root, file)) ? f.read(file).split('\n').filter(Boolean).map(line => JSON.parse(line)) : [] };
}
// The commit the team answers for reviews from, as its mode profile records it; `undefined` makes a team that went live before
// the kit recorded it, whose earlier commits only --commit reaches.
export const setStart = (f, reviewsFrom) => { const path = 'profiles/team-mode.json'; writeFileSync(join(f.root, path), JSON.stringify({ ...JSON.parse(f.read(path)), reviewsFrom }, null, 2) + '\n'); return f; };
export const changed = f => git(f.product, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map(line => line.slice(3)).sort();
// A batch run by the real engine with mock agents and left for after; `edits` is what the workers leave in the product (a text,
// a Buffer of bytes, or { link } for a symbolic link), `fields` other batch fields, `agents` mock agents in the place of the default ones, `budgetImpl` the engine's output meter.
export async function engineRun(f, tickets, edits, fields = {}, agents = {}, budgetImpl) {
  const open = await f.before({ ...batchOf(...tickets), verificationCommands: f.commands, ...fields });
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  // The Guardian's brief names the run; settle reads it from the Guardian's transcript.
  let guardianBrief = null; const mock = makeAgentImpl({ ...agentsOf(f.commands), ...agents }), agentImpl = (prompt, opts, index) => { if (opts?.schema?.required?.includes('runawayDetected')) guardianBrief = prompt; return mock(prompt, opts, index); };
  const { result } = await runWorkflow({ scriptPath: join(f.root, '.claude/workflows/run-n-rounds.js'), args: open.args, agentImpl, budgetImpl });
  for (const [path, text] of Object.entries(edits)) { mkdirSync(join(f.product, path, '..'), { recursive: true }); if (typeof text === 'string' || Buffer.isBuffer(text)) writeFileSync(join(f.product, path), text); else symlinkSync(text.link, join(f.product, path)); }
  checksRan(f.root, open);
  return { open, result, guardianBrief };
}
// The same batch closed by after.
export async function runBatch(f, ...args) {
  const { open, result, guardianBrief } = await engineRun(f, ...args), after = afterBatch({ ...f.common, result });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  return { open, after, guardianBrief };
}
export const edits = paths => Object.fromEntries(paths.map(path => [path, `// ${path}\n`]));

// The report a reviewer returns when every flagged file was read and every rule passes: schema 2 for a batch brief, 1 for the others.
export function reportOf(made) {
  const r = made.record, batch = r.stage === 'review-brief';
  return { schemaVersion: batch ? 2 : 1, reviewer: r.reviewer, briefDigest: r.briefDigest,
    filesRead: r.tickets.flatMap(item => item.flaggedFiles.map(path => ({ path, read: true }))),
    rules: r.tickets.flatMap(item => r.ruleIds.map(rule => ({ rule, ticket: item.id, result: 'pass', file: item.flaggedFiles[0], line: 1, note: 'checked' }))),
    items: r.tickets.map(item => ({ ticket: item.id, verdict: 'GREEN', finding: 'nothing found', ...(batch ? { low: [] } : { fix: '', control: null }) })),
    ...(batch ? { findings: [] } : {}), residualRisk: 'none' };
}
// A LOW finding of a batch report that is about no rule.
export const remark = concern => ({ concern, rule: null, stillPasses: null });
export const CONTROL = { detects: 'a string literal assigned to a token variable', variation: 'the same literal in a test fixture', toolCanDetect: true };
// A HIGH finding of a schema 2 report on `rule` of ticket `id`, numbered `n`.
export const findingOf = (report, id, rule, n = 1) => ({ id: `${report.reviewer[0].toUpperCase()}-${id}-${n}`, rule, ticket: id,
  file: report.rules.find(row => row.ticket === id && row.rule === rule).file, line: 3, risk: 'the token leaks with the source', blastRadius: 'every deployment of the service',
  cost: 'one line to read the environment', gain: 'no secret in the repository', closure: 'no string literal is assigned to the token in the file', fix: 'read it from the environment', control: CONTROL });
// `item` overrides fields of the RED item in schema 1, of the HIGH finding in schema 2.
export const failing = (report, id, rule, item = {}) => report.schemaVersion !== 2 ? { ...report,
  rules: report.rules.map(row => row.ticket === id && row.rule === rule ? { ...row, result: 'fail', note: 'a token is written in code' } : row),
  items: report.items.map(entry => entry.ticket === id ? { ...entry, verdict: 'RED', finding: 'a token is written in code', fix: 'read it from the environment', control: CONTROL, ...item } : entry) }
  : (finding => ({ ...report,
    rules: report.rules.map(row => row.ticket === id && row.rule === rule ? { ...row, result: 'fail', note: 'a token is written in code', findings: [...(row.findings ?? []), finding.id] } : row),
    items: report.items.map(entry => entry.ticket === id ? { ...entry, verdict: 'RED', finding: 'a token is written in code' } : entry),
    findings: [...report.findings, finding] }))({ ...findingOf(report, id, rule, report.findings.filter(entry => entry.ticket === id).length + 1), ...item });

// What Claude Code's Read tool returns for `text` from line `offset`, `limit` lines: each line after its number and a tab,
// the empty line after a final newline included. As observed in 2.1.333, a byte order mark that starts the file and the
// carriage returns before a line end are dropped; one inside a line, or a mark later in the file, is kept.
export const readResult = (text, offset = 1, limit = 2000) => text.replace(/^﻿/, '').split('\n').map(line => line.replace(/\r+$/, ''))
  .slice(offset - 1, offset - 1 + limit).map((line, i) => `${offset + i}\t${line}`).join('\n');
// The Reads of a brief's file that return it whole, `limit` lines each.
export const briefReads = (made, limit = 2000) => Array.from({ length: Math.ceil(made.brief.split('\n').length / limit) }, (_, i) => 1 + i * limit)
  .map(offset => ({ path: made.file, input: offset === 1 && limit === 2000 ? {} : { offset, limit }, result: readResult(made.brief, offset, limit) }));
// The flagged files a transcript of `made` Reads by default.
export const flaggedReads = (f, made) => made.record.tickets.flatMap(item => item.flaggedFiles.filter(path => item.content[path] !== null).map(path => join(f.product, path)));

const readRows = (reads, id = 'msg_reads', call = 'toolu') => reads.map(read => typeof read === 'string' ? { path: read } : read).flatMap(({ path, input = {}, error = false, result = '1\tcode' }, i) => [
  { type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: `${call}_${i}`, name: 'Read', input: { file_path: path, ...input } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `${call}_${i}`, content: error ? 'File does not exist.' : result, ...(error ? { is_error: true } : {}) }] } }]);
// Reads the reviewer makes once its report is in the transcript, in the message `id`; `report`: a new report after them.
export function readLater(file, reads, { id = 'msg_later', report } = {}) {
  const rows = [...readRows(reads, id, 'toolu_later'), ...(report ? [{ type: 'assistant', message: { id: 'msg_again', role: 'assistant', content: [{ type: 'text', text: `\`\`\`json\n${JSON.stringify(report)}\n\`\`\`` }] } }] : [])];
  appendFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''));
  return file;
}

let agentSeq = 0;
// A reviewer's transcript as Claude Code writes it for an Agent-tool subagent: the brief as the prompt, one Read per
// flagged file and its result, the report as the last fenced json block of the final message, and the meta file naming
// the wrapper. A read is a path, or { path, input, error, result } for a partial or failed Read or one returning `result`; `report: null` is a reviewer that
// stopped without one. Each transcript is dispatched after the one made before it. `handback` (a string) ends it as Claude Code
// 2.1.333 does instead: the final message is a SubagentHandback call with that `message`, after the text `beside` when given.
export function transcriptOf(f, made, { report = reportOf(made), reads, agentType = made.record.wrapper, workflow = false, prompt = `Review this batch.\n\n${made.brief}`, session = 'session-1', handback, beside } = {}) {
  const folder = join(f.projectsRoot, '-fixture-team', session, 'subagents', ...(workflow ? ['workflows', 'wf_1'] : [])), id = `agent-a${++agentSeq}`;
  const opened = reads ?? flaggedReads(f, made);
  const rows = [{ type: 'user', isSidechain: true, timestamp: new Date(Date.now() + agentSeq).toISOString(), message: { role: 'user', content: prompt } },
    { type: 'attachment', attachment: {} },
    ...readRows(opened),
    ...(handback === undefined ? [{ type: 'assistant', message: { id: 'msg_report', role: 'assistant', content: [{ type: 'text', text: report === null ? 'Out of turns before the report.' : `Review done.\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n` }] } }] : [
      { type: 'assistant', message: { id: 'msg_report', role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig' }] } },
      ...(beside === undefined ? [] : [{ type: 'assistant', message: { id: 'msg_report', role: 'assistant', content: [{ type: 'text', text: beside }] } }]),
      { type: 'assistant', message: { id: 'msg_report', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_handback', name: 'SubagentHandback', input: { message: handback }, caller: { type: 'direct' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_handback', content: [{ type: 'text', text: '{"success":true,"message":"Report delivered to your caller."}' }] }] }, toolUseResult: { success: true, message: 'Report delivered to your caller.' } }])];
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(folder, `${id}.meta.json`), JSON.stringify({ agentType, description: 'review' }));
  return join(folder, `${id}.jsonl`);
}

// The base code review of a batch in review, for a test about something else: every ticket it covers passes. No verification
// command is started again (`passing`). Returns the reviewer's row as scripts/measure-spawn.mjs writes it.
export function codePassed(f, tokens = 40000) {
  const projectsRoot = f.projectsRoot ?? join(f.base, 'projects'), common = { teamRoot: f.kit, instanceRoot: f.root, reviewer: 'code' };
  const made = reviewBrief({ ...common, run: passing }); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const file = transcriptOf({ ...f, projectsRoot }, made), judged = judgeReview({ ...common, transcript: file, projectsRoot }); assert.equal(judged.outcome, 'accepted', JSON.stringify(judged));
  return { agentId: 'a-code-review', workflowRunId: null, agentType: made.record.wrapper, file, harnessEq: tokens, finished: true };
}
// The same, resolved: the batch is ready for commit when no other reviewer is required.
export function codeReviewed(f, tokens) {
  const row = codePassed(f, tokens), resolved = resolveBatch({ teamRoot: f.kit, instanceRoot: f.root, run: passing }); assert.equal(resolved.errors, undefined, JSON.stringify(resolved.errors));
  return row;
}
export const withRow = (meter, ...rows) => ({ ...meter, subagents: [...meter.subagents, ...rows] });
// What a `clean` batch with no ticket to commit shows, for one that commits: the code review is all that is asked of the PM.
export const nothingButCode = after => assert.deepEqual([after.status, after.findings, after.account?.blockers, Object.keys(after.reviews ?? {})], ['review', [], [], ['code']], JSON.stringify(after.errors ?? after.findings));
// The kit of the team as it was before its list named the code reviewer; its own `before` opens the batches.
export function withoutCode(f) {
  const file = join(f.kit, 'config/router-worker/review.json'), list = JSON.parse(readFileSync(file, 'utf8')), kept = item => !(item.reviewers ?? [item.reviewer]).includes('code');
  writeFileSync(file, JSON.stringify({ ...list, reviewers: list.reviewers.filter(name => name !== 'code'), triggers: list.triggers.filter(kept), rules: list.rules.filter(kept) }, null, 2) + '\n');
  // Bootstrap's setting names the code reviewer, which such a kit refuses; without the file the defaults hold.
  rmSync(join(f.root, 'profiles/external-reviewer.json'), { force: true });
  return { ...f, before: async (batch, extra = {}) => (await import(pathToFileURL(join(f.kit, 'src/router-worker/batch.mjs')).href)).beforeBatch({ ...f.common, batch, runner: passing, testOnlyPlatform: 'linux', ...extra }) };
}
