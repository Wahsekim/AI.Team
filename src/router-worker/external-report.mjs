import { BATCH_REPORT } from './review-brief.mjs';
import { derive, same } from './review-judge.mjs';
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
const low = object({ concern: text, rule: { type: ['string', 'null'] }, stillPasses: { type: ['string', 'null'] } });
const finding = object({ id: text, rule: text, ticket: text, file: text, line: { type: 'integer' }, risk: text, blastRadius: text, cost: text, gain: text, closure: text, fix: text, control });

export const reportSchema = object({ schemaVersion: { type: 'integer', enum: [2] }, reviewer: text, briefDigest: text,
  filesRead: list(object({ path: text, read: { type: 'boolean' } })),
  rules: list(object({ rule: text, ticket: text, result: oneOf(['pass', 'fail', 'not-checked']), file: { type: ['string', 'null'] }, line: { type: ['integer', 'null'] }, note: text, findings: texts })),
  items: list(object({ ticket: text, verdict: oneOf(['GREEN', 'AMBER', 'RED']), finding: text, low: list(low) })),
  findings: list(finding), residualRisk: text, readBeyondPrompt: texts });

export const secondSchema = object({ schemaVersion: { type: 'integer', enum: [1] }, reviewer: text, objectionDigest: text,
  answers: list(object({ id: text, answer: oneOf(['withdrawn', 'lowered', 'kept']), reason: text })), findings: list(finding) });

// The final message is the provider's: any value, and a check that throws on it refuses it. JSON's 1e400 parses to
// Infinity, which the internal sealing throws on.
const finite = value => typeof value === 'number' ? Number.isFinite(value) : value === null || typeof value !== 'object' || Object.values(value).every(finite);
export const REASON_MAX = 800;
const REFUSALS_SHOWN = 2, RULES_SHOWN = 5, NAME_MAX = 60;
const cut = (text, max) => text.length > max ? `${text.slice(0, max - 3)}...` : text;
// An even share each, so a long text cannot push the others out.
const fitted = (texts, separator, max) => { const room = Math.floor(max / texts.length) - separator.length; return texts.map(text => cut(plain(text), room)).join(separator); };
const more = (list, shown) => list.length > shown ? ` and ${list.length - shown} more` : '';
// The kit's own sentences for a refused report, then the rules it left unchecked, on one line of at most REASON_MAX characters.
function reasonOf({ refusals, tickets }) {
  const unchecked = tickets.flatMap(({ id, notChecked }) => notChecked.map(rule => `${rule} on ${id}`)), shown = refusals.slice(0, REFUSALS_SHOWN);
  const end = more(refusals, REFUSALS_SHOWN) + (unchecked.length ? `; not checked: ${unchecked.slice(0, RULES_SHOWN).map(name => cut(plain(name), NAME_MAX)).join(', ')}${more(unchecked, RULES_SHOWN)}` : '');
  return fitted(shown.map(({ code, detail }) => `${code}: ${detail}`), '; ', REASON_MAX - end.length) + end;
}
const holds = check => value => { try { return value !== null && typeof value === 'object' && !Array.isArray(value) && finite(value) && check(value); } catch { return false; } };

// `brief`: the sealed brief record; `product`: the product root the flagged files are read from; `whole`: the paths the
// payload holds whole, each of which the report must list as read (decision 21). A refused report, or one
// that leaves such a path out, gets the kit's own words saying why; one whose sole fault is a ticket with no rule checked
// gets them as `detail` beside its own `failure` class.
export const firstValidator = (brief, product, whole = []) => report => {
  const judged = holds(value => Array.isArray(value.readBeyondPrompt) && value.readBeyondPrompt.every(path => typeof path === 'string')
    && derive(value, brief, brief.reviewer, product, 2))(report);
  if (!judged) return false;
  if (judged.refusals.some(({ code }) => code !== 'REVIEW_ALL_NOT_CHECKED')) return reasonOf(judged);
  const read = new Set(Array.isArray(report.filesRead) ? report.filesRead.filter(entry => entry?.read === true && typeof entry.path === 'string').map(entry => entry.path) : []);
  const unread = whole.filter(path => !read.has(path));
  const start = 'the report does not list as read ', end = ', which the payload holds whole';
  if (unread.length) return start + fitted(unread.slice(0, 5), ', ', REASON_MAX - start.length - end.length) + end;
  return judged.refusals.length ? { failure: 'not-checked', detail: reasonOf(judged) } : true;
};

// The validator of one call of a split review, whose manifest entry is { tickets, whole }: firstValidator's for its own tickets, and
// no item for a ticket of another call. A saved report is validated with no `product`, since its files may have changed since:
// `whole` then stands for the flagged files, each of which the payload holds whole when it can be read as text.
export function partValidator(brief, { tickets, whole }, product = null) {
  const own = brief.tickets.filter(ticket => tickets.includes(ticket.id)), valid = firstValidator({ ...brief, tickets: product ? own : own.map(ticket => ({ ...ticket, flaggedFiles: [] })) }, product, whole);
  return report => {
    const judged = valid(report);
    if (judged !== true && !judged?.failure) return judged;
    const foreign = report.items.filter(item => !own.some(ticket => same(item?.ticket, ticket.id)));
    return foreign.length ? cut(`REVIEW_ITEM_UNKNOWN: an item names ${plain(String(foreign[0]?.ticket))}, which is no ticket of this call`, REASON_MAX) : judged;
  };
}

// `context`: { reviewer, objection, seal, brief }, as the internal second answer is judged.
export const secondValidator = context => holds(answer => invalidities(answer, context).length === 0);
// The validator of one continuation of a split review: `item` is partObjections', the contested findings and digest of its call,
// so an answer or a new finding for another call's ticket is refused.
export const partSecondValidator = ({ tickets, contested, objectionDigest }, { reviewer, seal, brief }) =>
  secondValidator({ reviewer, seal, objection: { contested, objectionDigest }, brief: { ...brief, tickets: brief.tickets.filter(ticket => tickets.includes(ticket.id)) } });
