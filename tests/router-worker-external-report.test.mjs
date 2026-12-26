// ADR 0012 decisions 2, 8 and 18: the report an external reviewer returns, its JSON Schemas, and the validators a call
// passes its final message through before the kit accepts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EXTERNAL_REPORT, reportSchema, secondSchema, firstValidator, secondValidator, REASON_MAX } from '../src/router-worker/external-report.mjs';
import { BATCH_REPORT } from '../src/router-worker/review-brief.mjs';
import { REVIEW_FILE } from '../src/router-worker/batch-files.mjs';
import answer, { VARIANTS } from './support/route-answer.mjs';
import secondAnswer from './support/second-answer.mjs';

const BRIEF_DIGEST = `sha256:${'0'.repeat(64)}`, OBJECTION_DIGEST = `sha256:${'1'.repeat(64)}`, RULE = 'kit.sec.secret-in-code';
function productOf(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-report-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/store.js'), 'export const token = process.env.TOKEN;\n');
  return root;
}
const briefRecord = { reviewer: 'security', briefDigest: BRIEF_DIGEST, ruleIds: [RULE], tickets: [{ id: 'US-01', flaggedFiles: ['src/store.js'], content: { 'src/store.js': 'sha256:frozen' }, links: {} }] };
const finding = (ticket = 'US-01', n = 1) => ({ id: `S-${ticket}-${n}`, rule: RULE, ticket, file: 'src/store.js', line: 1, risk: 'a token leaks with the source', blastRadius: 'every deployment',
  cost: 'one line', gain: 'no leaked token', closure: 'no literal token in src/', fix: 'read it from the environment',
  control: { detects: 'a literal assigned to a token name', variation: 'the same literal in a fixture', toolCanDetect: true } });
const validReport = () => ({ schemaVersion: 2, reviewer: 'security', briefDigest: BRIEF_DIGEST, filesRead: [{ path: 'src/store.js', read: true }],
  rules: [{ rule: RULE, ticket: 'US-01', result: 'fail', file: 'src/store.js', line: 1, note: 'a literal token on line 1', findings: ['S-US-01-1'] }],
  items: [{ ticket: 'US-01', verdict: 'RED', finding: 'a token is written in code', low: [] }], findings: [finding()], residualRisk: 'none seen', readBeyondPrompt: ['src/config.js'] });

// Enough of JSON Schema to hold a value against the strict schemas the kit writes: every key named and required, no other key.
function conforms(schema, value, at = '$') {
  const types = [schema.type].flat(), type = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  assert.ok(types.includes(type) || (type === 'integer' && types.includes('number')), `${at}: ${type} is not ${types.join('|')}`);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${at}: ${value} is not one of ${schema.enum.join(', ')}`);
  if (type === 'array') value.forEach((item, i) => conforms(schema.items, item, `${at}[${i}]`));
  if (type !== 'object') return;
  assert.equal(schema.additionalProperties, false, `${at}: a strict schema allows no other key`);
  assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), `${at}: a strict schema requires every key it names`);
  assert.deepEqual(Object.keys(value).sort(), Object.keys(schema.properties).sort(), `${at}: the value has exactly the schema's keys`);
  for (const [key, inner] of Object.entries(schema.properties)) conforms(inner, value[key], `${at}.${key}`);
}

test('the first-answer validator accepts a schema 2 report with readBeyondPrompt and refuses a missing HIGH field, a foreign ticket or a missing readBeyondPrompt', t => {
  const product = productOf(t), valid = firstValidator(briefRecord, product);
  assert.deepEqual(EXTERNAL_REPORT('security', BRIEF_DIGEST), { ...BATCH_REPORT('security', BRIEF_DIGEST), readBeyondPrompt: EXTERNAL_REPORT('security', BRIEF_DIGEST).readBeyondPrompt });
  assert.ok(EXTERNAL_REPORT('security', BRIEF_DIGEST).readBeyondPrompt.every(item => typeof item === 'string'), 'the shape shows readBeyondPrompt as a list of paths');
  conforms(reportSchema, validReport());
  assert.equal(valid(validReport()), true);
  assert.equal(valid({ ...validReport(), readBeyondPrompt: [] }), true, 'an empty readBeyondPrompt says nothing was read beyond the prompt');
  const { closure, ...noClosure } = finding();
  const foreign = { ...validReport(), findings: [finding(), finding('US-99')] };
  for (const [what, report] of [['a missing HIGH field', { ...validReport(), findings: [noClosure] }], ['a foreign ticket', foreign],
    ['a missing readBeyondPrompt', (({ readBeyondPrompt, ...rest }) => rest)(validReport())], ['a readBeyondPrompt that is not a list of paths', { ...validReport(), readBeyondPrompt: [1] }],
    ['a schema 1 report', { ...validReport(), schemaVersion: 1 }], ['another brief', { ...validReport(), briefDigest: OBJECTION_DIGEST }], ['no object', null], ['a list', []]])
    assert.notEqual(valid(report), true, what);
});

test('the first-answer validator holds a LOW finding to the same shape as the internal review, and the schema sent asks for it', t => {
  const product = productOf(t), valid = firstValidator({ ...briefRecord, lowNamesRule: true }, product), earlier = firstValidator(briefRecord, product);
  const withLow = (...low) => ({ ...validReport(), items: [{ ...validReport().items[0], low }] }), about = (rule, stillPasses) => ({ concern: 'the token name is generic', rule, stillPasses });
  const good = withLow(about(RULE, 'this name alone leaks nothing'), about(null, null));
  conforms(reportSchema, good);
  assert.equal(valid(good), true);
  assert.match(valid(withLow(about(RULE, null))), /^REVIEW_RULE_NO_EVIDENCE: Ticket US-01: .*kit\.sec\.secret-in-code/);
  assert.match(valid(withLow(about('kit.sec.other', 'met'))), /^REVIEW_RULE_UNKNOWN: Ticket US-01: .*kit\.sec\.other/);
  assert.match(valid({ ...withLow(about(RULE, 'met')), findings: [], items: [{ ...withLow(about(RULE, 'met')).items[0], verdict: 'GREEN' }], rules: [{ ...validReport().rules[0], result: 'not-checked', findings: [] }] }), /REVIEW_RULE_CONFLICT: Ticket US-01: /);
  assert.match(valid(withLow('the token name is generic')), /^REVIEW_ITEM_MISSING: Ticket US-01: /);
  assert.equal(earlier(withLow('the token name is generic')), true, 'a brief the earlier kit made asked for lines of text');
});

test('the first-answer validator accepts one HIGH finding that two failed rules name, and names the id it cannot resolve', t => {
  const TESTS = 'kit.sec.tests', valid = firstValidator({ ...briefRecord, ruleIds: [RULE, TESTS] }, productOf(t)), row = validReport().rules[0];
  const naming = findings => ({ ...validReport(), rules: [row, { ...row, rule: TESTS, findings }] });
  assert.equal(valid(naming(['S-US-01-1'])), true);
  assert.match(valid(naming(['S-US-01-2'])), /^REVIEW_FINDING_UNLINKED: Ticket US-01: the failed rule kit\.sec\.tests names S-US-01-2, /);
  assert.match(valid(naming([])), /^REVIEW_FINDING_UNLINKED: Ticket US-01: the failed rule kit\.sec\.tests has no HIGH finding/);
});

const IDS = ['T-1', 'T-2'], RULES = Array.from({ length: 7 }, (_, i) => `kit.sec.rule-${i + 1}`);
const judgedBy = (t, { ids = IDS, rules = RULES } = {}) => firstValidator({ ...briefRecord, ruleIds: rules, tickets: ids.map(id => ({ ...briefRecord.tickets[0], id })) }, productOf(t));
const reportOn = (resultOf, { ids = IDS, rules = RULES } = {}) => ({ ...validReport(), findings: [], rules: ids.flatMap(ticket => rules.map((rule, i) => ({ rule, ticket, result: resultOf(ticket, i), file: null, line: null, note: 'looked for it', findings: [] }))),
  items: ids.map(ticket => ({ ticket, verdict: 'GREEN', finding: 'none', low: [] })) });
const half = (ticket, i) => i < 4 ? 'not-checked' : 'pass';

test('a refused report gives the cause in the words of the kit, then the rules it left unchecked, at most five', t => {
  const valid = judgedBy(t), report = reportOn(half);
  assert.equal(valid(report), true, 'a ticket with some rules checked is accepted as before');
  assert.equal(valid({ ...report, items: report.items.slice(1) }), 'REVIEW_ITEM_MISSING: Ticket T-1: no GREEN, AMBER or RED verdict; '
    + 'not checked: kit.sec.rule-1 on T-1, kit.sec.rule-2 on T-1, kit.sec.rule-3 on T-1, kit.sec.rule-4 on T-1, kit.sec.rule-1 on T-2 and 3 more');
  const checked = reportOn(() => 'pass');
  assert.equal(valid({ ...checked, items: checked.items.slice(1) }), 'REVIEW_ITEM_MISSING: Ticket T-1: no GREEN, AMBER or RED verdict');
});

test('a whole report refused only because every rule of a ticket is not checked is its own failure, with the same reason', t => {
  const valid = judgedBy(t);
  const { failure, detail } = valid(reportOn(ticket => ticket === 'T-2' ? 'not-checked' : 'pass'));
  assert.equal(failure, 'not-checked');
  assert.match(detail, /^REVIEW_ALL_NOT_CHECKED: Ticket T-2: every rule is not-checked; not checked: kit\.sec\.rule-1 on T-2, .* and 2 more$/);
  assert.equal(valid(reportOn(() => 'not-checked')).failure, 'not-checked', 'also when it holds for every ticket');
});

test('a ticket with no rule checked beside any other fault is refused in the words of the kit, as any faulty report', t => {
  const report = reportOn(ticket => ticket === 'T-2' ? 'not-checked' : 'pass'), bare = { ...report, rules: report.rules.map(row => ({ ...row, note: '' })) };
  assert.match(judgedBy(t)({ ...report, items: report.items.slice(1) }), /^REVIEW_ITEM_MISSING: .*; REVIEW_ALL_NOT_CHECKED: /);
  assert.match(judgedBy(t)(bare), /^REVIEW_RULE_NO_EVIDENCE: /);
  assert.equal(firstValidator({ ...briefRecord, ruleIds: RULES, tickets: IDS.map(id => ({ ...briefRecord.tickets[0], id })) }, productOf(t), ['src/a.js'])(report), 'the report does not list as read src/a.js, which the payload holds whole');
});

test('three refusals show the first two and how many more', t => {
  const ids = ['T-1', 'T-2', 'T-3'], reason = judgedBy(t, { ids })({ ...reportOn(() => 'pass', { ids }), items: [] });
  assert.equal(reason, 'REVIEW_ITEM_MISSING: Ticket T-1: no GREEN, AMBER or RED verdict; REVIEW_ITEM_MISSING: Ticket T-2: no GREEN, AMBER or RED verdict and 1 more');
});

test('the reason is one line within its bound whatever the ids are, and still says what it leaves out', t => {
  const long = { ids: ['A', 'B', 'C'].map(id => id + 'x'.repeat(2000)), rules: RULES.map(rule => rule + 'y'.repeat(2000)) };
  const reason = judgedBy(t, long)({ ...reportOn(half, long), items: [] });
  assert.ok(reason.length <= REASON_MAX, `${reason.length}`);
  assert.match(reason, /^REVIEW_ITEM_MISSING: .*; REVIEW_ITEM_MISSING: .* and 1 more; not checked: .* and 7 more$/);
  const stray = judgedBy(t)({ ...reportOn(() => 'pass'), rules: [...reportOn(() => 'pass').rules, { rule: 'kit\nforged\u001b[2J', ticket: 'T-9', result: 'pass', note: 'n', findings: [] }] });
  assert.match(stray, /^REVIEW_RULE_UNKNOWN: /);
  assert.doesNotMatch(stray, /[\u0000-\u001f\u007f]/, 'the words of the provider cannot break the line');
});

test('the reason that names whole files left unread is within the bound too, and keeps its end', t => {
  const product = productOf(t), paths = Array.from({ length: 5 }, (_, i) => `src/${i}${'z'.repeat(400)}.js`);
  const reason = firstValidator(briefRecord, product, paths)(validReport());
  assert.ok(reason.length <= REASON_MAX, `${reason.length}`);
  assert.match(reason, /^the report does not list as read src\/0z+\.\.\., .*src\/4z+\.\.\., which the payload holds whole$/);
  assert.equal(firstValidator(briefRecord, product, ['src/a.js', 'src/b.js'])(validReport()), 'the report does not list as read src/a.js, src/b.js, which the payload holds whole');
});

const context = { reviewer: 'security', objection: { objectionDigest: OBJECTION_DIGEST, contested: ['S-US-01-1', 'S-US-01-2'] }, seal: { high: ['S-US-01-1', 'S-US-01-2'] }, brief: briefRecord };
const validAnswer = () => ({ schemaVersion: 1, reviewer: 'security', objectionDigest: OBJECTION_DIGEST,
  answers: [{ id: 'S-US-01-1', answer: 'withdrawn', reason: 'the literal is a placeholder' }, { id: 'S-US-01-2', answer: 'kept', reason: 'the literal matches a live token format' }], findings: [] });

test('the second-answer validator refuses a missing, duplicate or foreign contested id', () => {
  const valid = secondValidator(context), [first, second] = validAnswer().answers;
  conforms(secondSchema, { ...validAnswer(), findings: [finding('US-01', 3)] });
  assert.equal(valid(validAnswer()), true);
  assert.equal(valid({ ...validAnswer(), findings: [finding('US-01', 3)] }), true, 'a new HIGH finding in the shape of decision 2 is valid');
  for (const [what, answer] of [['a missing id', { ...validAnswer(), answers: [first] }], ['a duplicate id', { ...validAnswer(), answers: [first, second, first] }],
    ['a foreign id', { ...validAnswer(), answers: [first, second, { ...first, id: 'S-US-01-9' }] }], ['another objection', { ...validAnswer(), objectionDigest: BRIEF_DIGEST }],
    ['a new finding reusing a first-answer id', { ...validAnswer(), findings: [finding('US-01', 1)] }], ['no object', null]])
    assert.equal(valid(answer), false, what);
});

test('both validators refuse a report holding a number that is not finite, which the internal sealing would throw on', t => {
  const first = firstValidator(briefRecord, productOf(t)), second = secondValidator(context);
  const report = JSON.parse(JSON.stringify(validReport()).replace('"line":1,"note"', '"line":1e400,"note"'));
  assert.equal(report.rules[0].line, Infinity);
  assert.equal(first(report), false);
  assert.equal(first(validReport()), true);
  const answer = JSON.parse(JSON.stringify({ ...validAnswer(), findings: [finding('US-01', 3)] }).replace('"line":1,', '"line":-1e400,'));
  assert.equal(answer.findings[0].line, -Infinity);
  assert.equal(second(answer), false);
});

test('every answer the routing stand-in gives conforms to the schema the kit sends', t => {
  const instance = productOf(t), dir = join(instance, 'reviews/external/run-1/security-1/snapshot');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(instance, REVIEW_FILE('security')), JSON.stringify({ entries: [{ ...briefRecord, stage: 'review-brief', attempt: 1 }] }));
  for (const variant of VARIANTS) conforms(reportSchema, JSON.parse(answer(dir, variant, instance)), variant);
});

test('every second answer the continuation stand-in gives conforms to the second schema the kit sends', t => {
  const instance = productOf(t), dir = join(instance, 'reviews/external/run-1/security-1/snapshot');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(instance, REVIEW_FILE('security')), JSON.stringify({ entries: [{ ...briefRecord, stage: 'review-brief', attempt: 1 }] }));
  const sent = `# Objection\n\n\`\`\`\`json\n${JSON.stringify({ answers: ['S-US-01-1', 'S-US-01-2', 'S-US-01-3'].map(id => ({ id })) })}\n\`\`\`\`\n\nobjectionDigest: ${OBJECTION_DIGEST}\n`;
  for (const variant of [{ answers: ['withdrawn', 'lowered', 'kept'] }, { answers: ['kept'], fresh: true }, { answers: [] }])
    conforms(secondSchema, JSON.parse(secondAnswer(dir, variant, instance, sent)), JSON.stringify(variant));
});
