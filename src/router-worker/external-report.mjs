import { BATCH_REPORT } from './review-brief.mjs';
import { derive } from './review-judge.mjs';
import { invalidities } from './review-answer.mjs';
import { plain } from './batch-files.mjs';

// ADR 0012 decisions 2, 8 and 18: the report an external reviewer returns, the JSON Schemas its two answers are held to,
// and the validators the call passes each final message through before the kit accepts it.
export const EXTERNAL_REPORT = (reviewer, briefDigest) => ({ ...BATCH_REPORT(reviewer, briefDigest), readBeyondPrompt: ['<each snapshot path you read beyond this prompt>'] });

// Strict schemas: every key required, no other key, a key that may be empty typed with null.
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const list = items => ({ type: 'array', items });
const text = { type: 'string' }, texts = list(text), oneOf = values => ({ type: 'string', enum: values });
const control = object({ detects: text, variation: text, toolCanDetect: { type: 'boolean' } });
const finding = object({ id: text, rule: text, ticket: text, file: text, line: { type: 'integer' }, risk: text, blastRadius: text, cost: text, gain: text, closure: text, fix: text, control });

export const reportSchema = object({ schemaVersion: { type: 'integer', enum: [2] }, reviewer: text, briefDigest: text,
  filesRead: list(object({ path: text, read: { type: 'boolean' } })),
  rules: list(object({ rule: text, ticket: text, result: oneOf(['pass', 'fail', 'not-checked']), file: { type: ['string', 'null'] }, line: { type: ['integer', 'null'] }, note: text, findings: texts })),
  items: list(object({ ticket: text, verdict: oneOf(['GREEN', 'AMBER', 'RED']), finding: text, low: texts })),
  findings: list(finding), residualRisk: text, readBeyondPrompt: texts });

export const secondSchema = object({ schemaVersion: { type: 'integer', enum: [1] }, reviewer: text, objectionDigest: text,
  answers: list(object({ id: text, answer: oneOf(['withdrawn', 'lowered', 'kept']), reason: text })), findings: list(finding) });

// The final message is the provider's: any value, and a check that throws on it refuses it. JSON's 1e400 parses to
// Infinity, which the internal sealing throws on.
const finite = value => typeof value === 'number' ? Number.isFinite(value) : value === null || typeof value !== 'object' || Object.values(value).every(finite);
const holds = check => value => { try { return value !== null && typeof value === 'object' && !Array.isArray(value) && finite(value) && check(value); } catch { return false; } };

// `brief`: the sealed brief record; `product`: the product root the flagged files are read from; `whole`: the paths the
// payload holds whole, each of which the report must list as read (decision 21). A report that leaves one out gets the
// kit's own words naming them.
export const firstValidator = (brief, product, whole = []) => report => {
  if (!holds(value => Array.isArray(value.readBeyondPrompt) && value.readBeyondPrompt.every(path => typeof path === 'string')
    && derive(value, brief, brief.reviewer, product, 2).refusals.length === 0)(report)) return false;
  const read = new Set(Array.isArray(report.filesRead) ? report.filesRead.filter(entry => entry?.read === true && typeof entry.path === 'string').map(entry => entry.path) : []);
  const unread = whole.filter(path => !read.has(path));
  return unread.length ? `the report does not list as read ${unread.slice(0, 5).map(plain).join(', ')}, which the payload holds whole` : true;
};

// `context`: { reviewer, objection, seal, brief }, as the internal second answer is judged.
export const secondValidator = context => holds(answer => invalidities(answer, context).length === 0);
