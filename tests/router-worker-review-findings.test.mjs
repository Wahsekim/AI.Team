// ADR 0012, decisions 1, 2, 3, 9 and 12: a batch review report has schema version 2, each HIGH finding in the shape of
// decision 2; the kit records a result per HIGH finding and counts the LOW findings per reviewer and ticket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { VERDICTS_FILE } from '../src/router-worker/review-judge.mjs';
import { REVIEW_FILE } from '../src/router-worker/review-brief.mjs';
import { ticket, live, runBatch, edits, reportOf, remark, failing, findingOf, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';

const fresh = f => { for (const path of [join(f.root, VERDICTS_FILE), join(f.root, REVIEW_FILE('security')), f.projectsRoot]) rmSync(path, { recursive: true, force: true }); };
const SECRET = 'kit.sec.secret-in-code', ACCESS = 'kit.sec.access-check';

test('a HIGH finding of an accepted report is accepted by the author: its ticket is rejected and the verdict records the finding with its review key; LOW findings are counted', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/session.js'];
  const { open } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security');
  assert.match(made.brief, /"schemaVersion": 2/); assert.match(made.brief, /"blastRadius"/); assert.match(made.brief, /"closure"/);
  assert.doesNotMatch(made.brief, /backlog ticket/, 'the protocol leaves the LOW findings to the PM');
  const twice = failing(failing(reportOf(made), 'US-01', SECRET), 'US-01', SECRET);
  const report = { ...twice, items: twice.items.map(item => item.ticket === 'US-02' ? { ...item, verdict: 'AMBER', finding: 'the session lifetime is long', low: [{ concern: 'the session lifetime is long', rule: ACCESS, stillPasses: 'the access check runs on each request' }, remark('the cookie name is generic')] } : { ...item, low: [remark('a log line is verbose')] }) };
  const verdict = f.judge('security', transcriptOf(f, made, { report }));
  assert.equal(verdict.outcome, 'accepted', JSON.stringify(verdict.refusals));
  assert.deepEqual(verdict.tickets.map(item => [item.id, item.verdict, item.low]), [['US-01', 'rejected', 1], ['US-02', 'passed', 2]]);
  const key = { runId: open.runId, reviewer: 'security', briefAttempt: 1, ticket: 'US-01' };
  const sealed = [1, 2].map(n => ({ ...key, id: `S-US-01-${n}`, rule: SECRET, file: 'src/authz.js', line: 3, summary: 'the token leaks with the source', closure: 'no string literal is assigned to the token in the file' }));
  assert.deepEqual(verdict.tickets[0].findings, sealed, 'the first answer is provisional: its findings have no result yet');
  assert.deepEqual(verdict.tickets[1].findings, []);
  assert.deepEqual(f.lines('reviews/tickets.jsonl'), []);
  codePassed(f);
  assert.equal(f.resolve().errors, undefined);
  const kept = JSON.parse(readFileSync(join(f.root, VERDICTS_FILE), 'utf8')).entries.findLast(entry => entry.reviewer === 'security');
  assert.deepEqual(kept.tickets[0].findings, sealed.map(finding => ({ ...finding, result: 'accepted-by-author' })), 'resolve keeps the results in the final verdict');
  assert.deepEqual(kept.tickets.map(item => item.low), [1, 2]);
  assert.deepEqual(f.lines('reviews/tickets.jsonl').map(line => [line.ticket, line.outcome]), [['US-01', 'rejected']]);
  assert.deepEqual(f.commit().held.map(entry => [entry.ticket, entry.reason]), [['US-01', 'rejected']]);
});

test('a schema 2 report whose HIGH findings miss a field, repeat an id, name another ticket or do not match a failed rule, or whose rows repeat or leave the brief, is refused', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js']), ticket('US-02', ['src/session.js'])], edits(['src/authz.js', 'src/session.js']));
  const check = (why, code, shape) => {
    fresh(f);
    const made = f.brief('security'), verdict = f.judge('security', transcriptOf(f, made, { report: shape(made) }));
    assert.equal(verdict.outcome, 'refused', why); assert.ok(verdict.refusals.some(item => item.code === code), `${why}: ${JSON.stringify(verdict.refusals)}`);
  };
  const red = made => failing(reportOf(made), 'US-01', SECRET);
  check('a schema 1 report to a batch brief', 'REVIEW_REPORT_SHAPE', made => ({ ...reportOf(made), schemaVersion: 1 }));
  check('no list of findings', 'REVIEW_REPORT_SHAPE', made => { const { findings, ...rest } = reportOf(made); return rest; });
  for (const field of ['risk', 'blastRadius', 'cost', 'gain', 'closure', 'file'])
    check(`a finding with no ${field}`, 'REVIEW_FINDING_FIELD', made => failing(reportOf(made), 'US-01', SECRET, { [field]: '' }));
  check('a finding with the template placeholder', 'REVIEW_FINDING_FIELD', made => failing(reportOf(made), 'US-01', SECRET, { risk: '<risk>' }));
  check('a finding with no line', 'REVIEW_FINDING_FIELD', made => failing(reportOf(made), 'US-01', SECRET, { line: null }));
  check('a finding with no fix or control', 'REVIEW_CONTROL_MISSING', made => failing(reportOf(made), 'US-01', SECRET, { control: null }));
  check('an item with no list of LOW findings', 'REVIEW_ITEM_MISSING', made => ({ ...reportOf(made), items: reportOf(made).items.map(({ low, ...item }) => item) }));
  check('AMBER with no LOW finding', 'REVIEW_VERDICT_MISMATCH', made => ({ ...reportOf(made), items: reportOf(made).items.map(item => ({ ...item, verdict: 'AMBER' })) }));
  check('two findings with one id', 'REVIEW_FINDING_DUPLICATE', made => { const report = red(made); return failing(report, 'US-01', SECRET, { id: report.findings[0].id }); });
  check('an id naming another ticket', 'REVIEW_FINDING_TICKET', made => failing(reportOf(made), 'US-01', SECRET, { id: 'S-US-02-1' }));
  check('an id with another reviewer\'s initial', 'REVIEW_FINDING_TICKET', made => failing(reportOf(made), 'US-01', SECRET, { id: 'A-US-01-1' }));
  check('a failed rule that names no finding', 'REVIEW_FINDING_UNLINKED', made => { const report = red(made); return { ...report, findings: [], rules: report.rules.map(({ findings, ...row }) => row) }; });
  check('a failed rule that names an unknown finding', 'REVIEW_FINDING_UNLINKED', made => { const report = red(made); return { ...report, rules: report.rules.map(row => row.findings ? { ...row, findings: ['S-US-01-9'] } : row) }; });
  check('a finding on a rule that passed', 'REVIEW_FINDING_UNLINKED', made => { const report = red(made); return { ...report, findings: [...report.findings, findingOf(report, 'US-01', ACCESS, 2)] }; });
  check('a failed row on a rule the brief does not hold', 'REVIEW_RULE_UNKNOWN', made => { const report = reportOf(made); return { ...report, rules: [...report.rules, { ticket: 'US-01', rule: 'kit.sec.access-chek', result: 'fail', note: 'Missing authorization' }] }; });
  check('a failed rule reported twice, the second row naming another finding', 'REVIEW_RULE_DUPLICATE', made => { const report = red(made); return { ...report, rules: [...report.rules, { ...report.rules.find(row => row.findings), findings: ['S-US-01-9'] }] }; });
  const TEMPLATE = { detects: '<what a control would detect>', variation: '<one nearby variation it must also catch>' };
  for (const field of ['detects', 'variation'])
    check(`a control whose ${field} is left as the template, with no tool to detect it`, 'REVIEW_CONTROL_MISSING', made => { const report = red(made); return { ...report, findings: report.findings.map(entry => ({ ...entry, control: { ...entry.control, toolCanDetect: false, [field]: TEMPLATE[field] } })) }; });
  check('a measure on two lines', 'REVIEW_FINDING_FIELD', made => failing(reportOf(made), 'US-01', SECRET, { risk: 'one\ntwo' }));
  check('a finding reference that is no string', 'REVIEW_FINDING_UNLINKED', made => { const report = red(made); return { ...report, rules: report.rules.map(row => row.findings ? { ...row, findings: [row.findings] } : row) }; });
  check('two items for one ticket', 'REVIEW_ITEM_CONFLICT', made => { const report = reportOf(made); return { ...report, items: [...report.items, report.items[0]] }; });
});

const rowOf = (report, rule, change) => ({ ...report, rules: report.rules.map(row => row.ticket === 'US-01' && row.rule === rule ? { ...row, ...change } : row) });
const ACCESS_FAILS = { result: 'fail', note: 'the check compares with the token written in code' };
// US-01 fails SECRET and ACCESS for one defect: one HIGH finding, filed under SECRET. `names`: what the row of ACCESS names.
const oneDefect = (report, names) => rowOf(failing(report, 'US-01', SECRET), ACCESS, { ...ACCESS_FAILS, findings: names });

test('the kit links the failed rules of a ticket and its HIGH findings from both sides: what a row names and the rule a finding gives', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const accepted = (why, fails, ids, shape) => {
    fresh(f);
    const made = f.brief('security'), verdict = f.judge('security', transcriptOf(f, made, { report: shape(reportOf(made)) })), [item] = verdict.tickets;
    assert.equal(verdict.outcome, 'accepted', `${why}: ${JSON.stringify(verdict.refusals)}`);
    assert.deepEqual([item.verdict, [...item.fails].sort(), item.findings.map(entry => entry.id)], ['rejected', [...fails].sort(), ids], why);
  };
  const one = report => failing(report, 'US-01', SECRET), two = report => failing(one(report), 'US-01', SECRET);
  accepted('a failed rule names the finding filed under another failed rule', [SECRET, ACCESS], ['S-US-01-1'], report => oneDefect(report, ['S-US-01-1']));
  accepted('a failed rule names nothing and a finding gives it', [SECRET], ['S-US-01-1'], report => rowOf(one(report), SECRET, { findings: [] }));
  accepted('a failed rule has no list and a finding gives it', [SECRET], ['S-US-01-1'], report => rowOf(one(report), SECRET, { findings: undefined }));
  accepted('a finding of a failed rule that no row names', [SECRET], ['S-US-01-1', 'S-US-01-2'], report => rowOf(two(report), SECRET, { findings: ['S-US-01-1'] }));
});

test('a link the kit cannot resolve is refused, and the sentence names the ticket, the rule and the ids at fault', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js']), ticket('US-02', ['src/session.js'])], edits(['src/authz.js', 'src/session.js']));
  const refused = (why, sentence, shape) => {
    fresh(f);
    const made = f.brief('security'), verdict = f.judge('security', transcriptOf(f, made, { report: shape(reportOf(made)) }));
    assert.equal(verdict.outcome, 'refused', why); assert.deepEqual(verdict.refusals.filter(item => item.code === 'REVIEW_FINDING_UNLINKED').map(item => item.detail), [sentence], why);
  };
  const one = report => failing(report, 'US-01', SECRET);
  refused('an id the report does not hold, beside a good one', `Ticket US-01: the failed rule ${SECRET} names S-US-01-9, no HIGH finding of this ticket in the report; add the finding or correct the id`,
    report => rowOf(one(report), SECRET, { findings: ['S-US-01-1', 'S-US-01-9'] }));
  refused('an id of another ticket', `Ticket US-01: the failed rule ${ACCESS} names S-US-02-1, no HIGH finding of this ticket in the report; add the finding or correct the id`,
    report => failing(oneDefect(report, ['S-US-02-1']), 'US-02', SECRET));
  refused('a failed rule with no finding', `Ticket US-01: the failed rule ${ACCESS} has no HIGH finding; report one with this rule, or name in the rule's findings the id of the finding that also fails it`,
    report => oneDefect(report, []));
  refused('a finding whose rule passed', `Ticket US-01: the HIGH finding S-US-01-2 is filed under ${ACCESS}, which the report does not give as fail for this ticket; report the rule as fail, or file the finding under a failed rule`,
    report => { const red = one(report); return { ...red, findings: [...red.findings, findingOf(red, 'US-01', ACCESS, 2)] }; });
  refused('a finding whose rule passed, named by a failed rule', `Ticket US-01: the HIGH finding S-US-01-1 is filed under ${ACCESS}, which the report does not give as fail for this ticket; report the rule as fail, or file the finding under a failed rule`,
    report => { const red = one(report); return { ...red, findings: [{ ...red.findings[0], rule: ACCESS }] }; });
});

const withLow = (report, ...low) => ({ ...report, items: report.items.map(item => item.ticket === 'US-01' ? { ...item, low } : item) });
const refusedAs = (verdict, code) => verdict.refusals.filter(item => item.code === code).map(item => item.detail).join('; ');

test('a LOW finding about a rule says why it does not fail the rule, and names a rule of the brief that the ticket reports as checked', async t => {
  const f = live(t);
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const judged = shape => { fresh(f); const made = f.brief('security'); return f.judge('security', transcriptOf(f, made, { report: shape(reportOf(made)) })); };
  const about = (rule, stillPasses) => ({ concern: 'the token name is generic', rule, ...(stillPasses === undefined ? {} : { stillPasses }) }), MET = 'its value comes from the environment';
  const refused = (why, code, words, shape) => { const verdict = judged(shape); assert.equal(verdict.outcome, 'refused', why); for (const word of words) assert.ok(refusedAs(verdict, code).includes(word), `${why}: ${word}: ${JSON.stringify(verdict.refusals)}`); };

  for (const [why, reason] of [['no reason', undefined], ['a null reason', null], ['an empty reason', ' '], ['the template placeholder', '<why>'], ['a reason on two lines', 'one\ntwo']])
    refused(why, 'REVIEW_RULE_NO_EVIDENCE', ['US-01', SECRET, 'stillPasses'], report => withLow(report, about(SECRET, reason)));
  refused('a rule the brief does not hold', 'REVIEW_RULE_UNKNOWN', ['US-01', 'kit.sec.access-chek'], report => withLow(report, about('kit.sec.access-chek', MET)));
  refused('a rule reported as not checked', 'REVIEW_RULE_CONFLICT', ['US-01', SECRET, 'not-checked'],
    report => withLow({ ...report, rules: report.rules.map(row => row.rule === SECRET ? { ...row, result: 'not-checked' } : row) }, about(SECRET, MET)));
  for (const [why, entry] of [['a line of text', 'the token name is generic'], ['no concern', { rule: null, stillPasses: null }], ['a concern on two lines', remark('one\ntwo')], ['no word on the rule', { concern: 'the token name is generic' }],
    ['a rule that is no text', about(3, MET)], ['a reason with no rule', about(null, MET)], ['null', null]])
    refused(why, 'REVIEW_ITEM_MISSING', ['US-01', 'concern', 'stillPasses'], report => withLow(report, entry));

  const both = report => withLow(report, about(SECRET, MET), null, about(SECRET, null));
  refused('an entry out of shape is named by its place', 'REVIEW_ITEM_MISSING', ['entry 2'], both);
  refused('and the fault of another entry is still told', 'REVIEW_RULE_NO_EVIDENCE', [SECRET, 'stillPasses'], both);
  const accepted = judged(report => withLow(report, about(SECRET, MET), { concern: 'a comment is long', rule: null }));
  assert.equal(accepted.outcome, 'accepted', JSON.stringify(accepted.refusals)); assert.equal(accepted.tickets[0].low, 2); assert.equal(accepted.tickets[0].verdict, 'passed');
  const beside = judged(report => withLow(failing(report, 'US-01', SECRET), about(SECRET, 'this name alone leaks nothing')));
  assert.equal(beside.outcome, 'accepted', JSON.stringify(beside.refusals)); assert.deepEqual([beside.tickets[0].verdict, beside.tickets[0].low], ['rejected', 1]);
});

test('LOW findings as lines of text are accepted for a brief the earlier kit made, which asked for them', async t => {
  const f = live(t), path = join(f.root, REVIEW_FILE('security'));
  await runBatch(f, [ticket('US-01', ['src/authz.js'])], edits(['src/authz.js']));
  const made = f.brief('security'), kept = JSON.parse(readFileSync(path, 'utf8')), { digest: sealedAs, lowNamesRule, ...earlier } = kept.entries[0];
  writeFileSync(path, JSON.stringify({ ...kept, entries: [{ ...earlier, digest: digest(earlier) }] }));
  const verdict = f.judge('security', transcriptOf(f, made, { report: withLow(reportOf(made), 'the token name is generic', 'a comment is long') }));
  assert.equal(verdict.outcome, 'accepted', JSON.stringify(verdict.refusals)); assert.equal(verdict.tickets[0].low, 2);
});
