// ADR 0012, decisions 1, 2, 3, 9 and 12: a batch review report has schema version 2, each HIGH finding in the shape of
// decision 2; the kit records a result per HIGH finding and counts the LOW findings per reviewer and ticket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VERDICTS_FILE } from '../src/router-worker/review-judge.mjs';
import { REVIEW_FILE } from '../src/router-worker/review-brief.mjs';
import { ticket, live, runBatch, edits, reportOf, failing, findingOf, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';

const fresh = f => { for (const path of [join(f.root, VERDICTS_FILE), join(f.root, REVIEW_FILE('security')), f.projectsRoot]) rmSync(path, { recursive: true, force: true }); };
const SECRET = 'kit.sec.secret-in-code', ACCESS = 'kit.sec.access-check';

test('a HIGH finding of an accepted report is accepted by the author: its ticket is rejected and the verdict records the finding with its review key; LOW findings are counted', async t => {
  const f = live(t), paths = ['src/authz.js', 'src/session.js'];
  const { open } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  const made = f.brief('security');
  assert.match(made.brief, /"schemaVersion": 2/); assert.match(made.brief, /"blastRadius"/); assert.match(made.brief, /"closure"/);
  assert.doesNotMatch(made.brief, /backlog ticket/, 'the protocol leaves the LOW findings to the PM');
  const twice = failing(failing(reportOf(made), 'US-01', SECRET), 'US-01', SECRET);
  const report = { ...twice, items: twice.items.map(item => item.ticket === 'US-02' ? { ...item, verdict: 'AMBER', finding: 'the session lifetime is long', low: ['the session lifetime is long', 'the cookie name is generic'] } : { ...item, low: ['a log line is verbose'] }) };
  const verdict = f.judge('security', transcriptOf(f, made, { report }));
  assert.equal(verdict.outcome, 'accepted', JSON.stringify(verdict.refusals));
  assert.deepEqual(verdict.tickets.map(item => [item.id, item.verdict, item.low]), [['US-01', 'rejected', 1], ['US-02', 'passed', 2]]);
  const key = { runId: open.runId, reviewer: 'security', briefAttempt: 1, ticket: 'US-01' };
  const sealed = [1, 2].map(n => ({ ...key, id: `S-US-01-${n}`, rule: SECRET, file: 'src/authz.js', line: 3, summary: 'the token leaks with the source' }));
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
