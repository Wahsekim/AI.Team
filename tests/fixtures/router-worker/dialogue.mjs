// A batch whose Security review is sealed with HIGH findings, and the reviewer's conversation continued after an objection,
// for the tests of the objection round (ADR 0012, Part A).
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { objectReview } from '../../../src/router-worker/review-objection.mjs';
import { live, ticket, runBatch, edits, reportOf, failing, transcriptOf, codePassed } from './review.mjs';

export const SECRET = 'kit.sec.secret-in-code', BOUNDARIES = 'kit.arch.boundaries';
export const PATHS = ['src/authz.js', 'src/session.js'];

// `high`: the HIGH findings of the first answer, as [ticket, rule] pairs; each is numbered on its ticket in order.
// `code`: whether the code reviewer has passed the batch; `shape`: a change to the first answer's report.
export async function sealedReview(t, { high = [['US-01', SECRET]], code = true, shape = report => report } = {}) {
  const f = live(t), { open } = await runBatch(f, PATHS.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(PATHS));
  const made = f.brief('security'), report = shape(high.reduce((report, [id, rule]) => failing(report, id, rule), reportOf(made)));
  const transcript = transcriptOf(f, made, { report }), first = f.judge('security', transcript);
  if (code) codePassed(f);
  return { f, open, made, transcript, first,
    object: (objection, reviewer = 'security') => objectReview({ ...f.common, reviewer, objection }),
    answer: (accept, reviewer = 'security', file = transcript) => f.judge(reviewer, file, undefined, accept),
    findings: () => f.lines('reviews/findings.jsonl'),
    todos: () => existsSync(join(f.root, 'owner-todo.json')) ? JSON.parse(f.read('owner-todo.json')).items : [] };
}

export const contest = (id, extra = {}) => ({ id, reason: 'The literal is a placeholder the tests use, not a token.', evidence: [{ path: 'src/authz.js', lines: [1, 1] }], ...extra });
export const answerOf = (objected, answers, findings = []) => ({ schemaVersion: 1, reviewer: objected.reviewer, objectionDigest: objected.objectionDigest, answers, findings });

// The reviewer's conversation continued as Claude Code continues a subagent: the PM's message as a user turn, a Read and its
// result, then the final answer. `message`: what reached the reviewer; `answer`: undefined when it has not answered yet;
// `before`/`between`: entries written before the message, or between the Read and the answer.
export function continueWith(file, message, answer, { before = [], between = [] } = {}) {
  const rows = [...before, { type: 'user', message: { role: 'user', content: message } },
    { type: 'assistant', message: { id: 'msg_again', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_again', name: 'Read', input: { file_path: '/product/src/authz.js' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_again', content: '1\t// src/authz.js' }] } },
    ...between,
    ...(answer === undefined ? [] : [{ type: 'assistant', message: { id: 'msg_answer', role: 'assistant', content: [{ type: 'text', text: `My answer.\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\`\n` }] } }])];
  appendFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}
