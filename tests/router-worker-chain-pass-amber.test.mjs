// `--pass-amber` of `rw-batch.mjs close` and `finish`: what it lets pass without a stop, what still stops, and the record of the concerns it passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ticket, edits, remark } from './fixtures/router-worker/review.mjs';
import { PAYMENTS, GATE, json, cli, wordsOf, close, returned, engineMetered, answered, finish, pastIn, pastsIn, said, bounded, ready, linesIn, pasted, finishLine, HIGH, AMBER } from './fixtures/router-worker/chain.mjs';
import { continueWith, answerOf } from './fixtures/router-worker/dialogue.mjs';
import { CONCERNS_FILE } from '../src/router-worker/amber-concerns.mjs';
import { digest } from '../src/loop/contracts.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', RESOLUTION = 'rw-batch-resolution.json', PASS = '--pass-amber';
const has = (f, file) => existsSync(join(f.root, file));
const rw = (f, ...words) => cli(f, [BATCH, ...words, '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base });
const well = run => { assert.equal(run.status, 0, said(run)); return run; };
const linesOf = f => has(f, CONCERNS_FILE) ? f.read(CONCERNS_FILE).trim().split('\n').map(line => JSON.parse(line)) : [];
const keysOf = f => linesOf(f).map(({ runId, reviewer, ticket: id, outcome }) => [runId, reviewer, id, outcome]);
const openIn = f => JSON.parse(well(rw(f, 'amber-decide', '--list')).stdout).open.map(({ reviewer, ticket: id }) => [reviewer, id]);
const decide = (f, runId, words = {}) => rw(f, 'amber-decide', ...Object.entries({ '--run': runId, '--reviewer': 'code', '--ticket': 'T-1', '--outcome': 'acted', '--reason': 'renamed in T-9', ...words }).flat());
const allAmber = (finding = id => `the name in ${id} is unclear`) => report => ({ ...report, items: report.items.map(item => ({ ...item, verdict: 'AMBER', finding: finding(item.ticket ?? item.id), low: [remark('a name is unclear')] })) });
// `change`, with one rule of ticket `id` not checked.
const unchecked = (id, change, seen = {}) => (report, made) => ({ ...change(report, made), rules: report.rules.map(row => seen.rule || row.ticket !== id ? row : (seen.rule = row.rule, { ...row, result: 'not-checked' })) });
// T-1 as an AMBER whose item holds `words` beside its LOW concerns.
const amberWith = (words, ...concerns) => report => ({ ...report, items: report.items.map(({ finding, ...item }, i) => i ? { ...item, finding } : { ...item, ...words, verdict: 'AMBER', low: concerns.map(remark) }) });
// The latest verdict as a kit that kept no text for such an AMBER sealed it.
function withoutText(f) {
  const file = 'rw-batch-reviews.json', kept = json(f, file), { digest: _, ...entry } = kept.entries.at(-1), body = { ...entry, tickets: entry.tickets.map(item => ({ ...item, finding: '' })) };
  writeFileSync(join(f.root, file), JSON.stringify({ ...kept, entries: [...kept.entries.slice(0, -1), { ...body, digest: digest(body) }] }));
}

test('with --pass-amber finish commits an AMBER with no stop, records its concern once, and names it until the PM decides', async t => {
  const { f, runId } = await ready(t), run = well(finish(f, runId, '--review', `code=${answered(f, AMBER)}`, PASS));
  assert.match(run.stdout, /^finish \S+: DONE/); bounded(run);
  assert.match(run.stdout, /yours now:[\s\S]*T-1 code: "a name is unclear"/); assert.match(run.stdout, /amber-decide/);
  const [line] = linesOf(f); assert.deepEqual(keysOf(f), [[runId, 'code', 'T-1', 'passed']]); assert.equal(line.finding, 'a name is unclear'); assert.ok(Date.parse(line.at));
  const step = json(f, `batches/${runId}/settlement.json`).upkeep.next.find(text => /undecided/.test(text));
  assert.match(step, /^1 AMBER concern\(s\).* undecided: \S+ T-1 \(code\)\. Decide each with: rw-batch\.mjs amber-decide /);
  assert.match(well(finish(f, runId, PASS)).stdout, /T-1 code: "a name is unclear"/); assert.equal(linesOf(f).length, 1, 'written once however often the command runs');
  assert.deepEqual(openIn(f), [['code', 'T-1']]);

  const decided = well(decide(f, runId)); assert.equal(JSON.parse(decided.stdout).outcome, 'acted');
  assert.deepEqual(keysOf(f).at(-1), [runId, 'code', 'T-1', 'acted']); assert.match(f.read('pm-decisions.md'), new RegExp(`AMBER CONCERN ${runId} T-1 \\(code\\) ACTED: renamed in T-9\\.`));
  assert.deepEqual(openIn(f), []); const again = well(finish(f, runId, PASS)).stdout; assert.doesNotMatch(again, /T-1 code:|undecided/); assert.equal(linesOf(f).length, 2, 'a decided concern is not opened again');
});

test('an AMBER the PM passed by hand is on no list, also when the flag is given after the commit', async t => {
  const { f, runId } = await ready(t), stop = finish(f, runId, '--review', `code=${answered(f, AMBER)}`);
  assert.equal(stop.status, 2); assert.match(stop.stdout, /STOPPED at review-code \(amber\)/); assert.doesNotMatch(stop.stdout, /pass-amber/);
  well(finish(f, runId, ...pastsIn(stop))); well(finish(f, runId, PASS));
  assert.deepEqual(linesOf(f), []); assert.deepEqual(openIn(f), []);
  const refused = decide(f, runId); assert.equal(refused.status, 2); assert.match(refused.stderr, /AMBER_DECISION_REFUSED/);
});

test('an AMBER ticket with a rule not checked still stops with the rule named, and only the other concern is listed', async t => {
  const seen = {}, { f, runId } = await ready(t), run = finish(f, runId, '--review', `code=${answered(f, unchecked('T-1', allAmber(), seen))}`, PASS);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-code \(amber\)/); assert.ok(seen.rule);
  assert.match(run.stdout, new RegExp(`^ +T-1 AMBER with rule\\(s\\) not checked: ${seen.rule}\\b`, 'm')); assert.doesNotMatch(run.stdout, /T-2 AMBER with/); assert.equal(has(f, RESOLUTION), false); assert.deepEqual(linesOf(f), []);
  const [line] = linesIn(run, ' finish '); assert.match(line, /--pass-amber/); well(pasted(f, line));
  assert.deepEqual(keysOf(f), [[runId, 'code', 'T-2', 'passed']]);
});

test('a HIGH finding and a failed verification command still stop with --pass-amber', async t => {
  const high = await ready(t), run = finish(high.f, high.runId, '--review', `code=${answered(high.f, (report, made) => AMBER(HIGH('T-2')(report, made)))}`, PASS);
  assert.equal(run.status, 2); assert.match(run.stdout, /STOPPED at review-code \(high-finding\)/); assert.match(linesIn(run, ' finish ')[0], /--pass-amber/); assert.deepEqual(linesOf(high.f), []);

  const { f, runId, engine } = await returned(t, { commands: GATE, after: true }), gate = join(f.base, 'gate-fails'); engineMetered(engine); writeFileSync(gate, '');
  well(close(f, '--past', pastIn(close(f)))); rmSync(gate);
  const failed = finish(f, runId, '--review', `code=${answered(f, AMBER)}`, PASS); assert.equal(failed.status, 2); assert.match(failed.stdout, /STOPPED at review-code \(verification-failed\)/); assert.equal(has(f, RESOLUTION), false);
});

test('an AMBER beside a HIGH passed with --past is recorded under --pass-amber, once that stop is passed', async t => {
  const { f, runId } = await ready(t), both = (report, made) => AMBER(HIGH('T-2')(report, made));
  well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, both))); assert.equal(close(f, PASS).status, 2); assert.deepEqual(linesOf(f), [], 'close asks for the HIGH and records nothing');
  const stop = finish(f, runId, PASS); assert.match(stop.stdout, /STOPPED at review-code \(high-finding\)/); assert.deepEqual(linesOf(f), []);
  const run = pasted(f, linesIn(stop, ' finish ')[0]); assert.match(run.stdout, /STOPPED at resolve \(held\)/, said(run)); assert.deepEqual(keysOf(f), [[runId, 'code', 'T-1', 'passed']]);
  assert.match(well(pasted(f, linesIn(run, ' finish ')[0])).stdout, /T-1 code: "a name is unclear"/); assert.deepEqual(openIn(f), [['code', 'T-1']]);
});

test('beside a HIGH passed with --past, an AMBER is on no list without the flag, nor one with a rule not checked', async t => {
  for (const [flags, amber] of [[[], AMBER], [[PASS], unchecked('T-1', AMBER)]]) {
    const { f, runId } = await ready(t), stop = finish(f, runId, '--review', `code=${answered(f, (report, made) => amber(HIGH('T-2')(report, made), made))}`, ...flags);
    assert.match(stop.stdout, /STOPPED at review-code \(high-finding\)/); assert.match(pasted(f, linesIn(stop, ' finish ')[0]).stdout, /STOPPED at resolve \(held\)/); assert.deepEqual(linesOf(f), []);
  }
});

test('an AMBER with no finding text is recorded with its LOW concerns, in the order given', async t => {
  for (const [words, concerns, text] of [[{}, ['a name is unclear'], 'a name is unclear'], [{ finding: ' \t ' }, ['a name is unclear'], 'a name is unclear'], [{ finding: '' }, ['a name is unclear', 'a comment is stale'], 'a name is unclear; a comment is stale']]) {
    const { f, runId } = await ready(t), run = well(finish(f, runId, '--review', `code=${answered(f, amberWith(words, ...concerns))}`, PASS));
    assert.deepEqual(linesOf(f).map(line => line.finding), [text]); assert.ok(run.stdout.includes(`T-1 code: "${text}"`), said(run));
  }
});

test('an AMBER whose verdict holds no text stops with --pass-amber and says why, and is on no list once passed by hand', async t => {
  const { f, runId } = await ready(t); well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, amberWith({}, 'a name is unclear')))); withoutText(f);
  const why = /^ +T-1 AMBER with no text of its concern on record\b.*--pass-amber does not pass it/m, closed = close(f, PASS); assert.equal(closed.status, 2, said(closed)); assert.match(closed.stdout, why);
  const run = finish(f, runId, PASS); assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-code \(amber\)/); assert.match(run.stdout, why); assert.equal(has(f, RESOLUTION), false);
  well(pasted(f, linesIn(run, ' finish ')[0])); assert.deepEqual(linesOf(f), []);
});

test('the flag passes the AMBER beside a HIGH the second answer took back', async t => {
  const { f, runId } = await ready(t); finish(f, runId, '--review', `code=${answered(f, (report, made) => AMBER(HIGH('T-2')(report, made)))}`, PASS);
  const entry = json(f, 'rw-batch-reviews.json').entries.at(-1), [finding] = entry.tickets.flatMap(item => item.findings), file = join(f.base, 'OBJECTION.json');
  writeFileSync(file, JSON.stringify({ contested: [{ id: finding.id, reason: 'The value is a placeholder.', evidence: [{ path: finding.file, lines: [1, 1] }] }] }));
  const made = JSON.parse(well(rw(f, 'review', '--object', file, '--reviewer', 'code')).stdout); continueWith(entry.transcript.file, made.message, answerOf(made, [{ id: finding.id, answer: 'withdrawn', reason: 'the value is a placeholder' }]));
  well(rw(f, 'review', '--reviewer', 'code', '--transcript', entry.transcript.file));
  const run = finish(f, runId, PASS); assert.doesNotMatch(run.stdout, /STOPPED at review-code/); assert.match(run.stdout, /commit +done now: T-1 [0-9a-f]{8}, T-2 [0-9a-f]{8} on/, said(run)); assert.deepEqual(keysOf(f), [[runId, 'code', 'T-1', 'passed']]);
});

test('close with --pass-amber asks for no decision on an AMBER, and records and names it', async t => {
  const { f, runId } = await ready(t); well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, AMBER)));
  assert.equal(close(f).status, 2); assert.deepEqual(linesOf(f), []);
  const run = well(close(f, PASS)); assert.doesNotMatch(run.stdout, /decide on review-code/); assert.match(run.stdout, /T-1 code: "a name is unclear"/); assert.deepEqual(keysOf(f), [[runId, 'code', 'T-1', 'passed']]);
  well(finish(f, runId, PASS)); assert.equal(linesOf(f).length, 1);
});

test('close with --pass-amber still asks for a decision on an AMBER with a rule not checked, and names the rule', async t => {
  const seen = {}, { f } = await ready(t); well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, unchecked('T-1', AMBER, seen))));
  const run = close(f, PASS); assert.equal(run.status, 2); assert.match(run.stdout, new RegExp(`before resolve, decide on review-code \\(amber\\):\\n +T-1 AMBER with rule\\(s\\) not checked: ${seen.rule}\\b`)); assert.deepEqual(linesOf(f), []);
});

test('concerns that do not fit the summary are counted, with the command that lists them all', async t => {
  const tickets = Array.from({ length: 12 }, (_, i) => ticket(`T-${i + 1}`, [`src/part-${i + 1}/file.js`]));
  const { f, runId } = await ready(t, { tickets, files: edits(tickets.map(item => item.paths[0])), limits: { authorizationPerReviewerCall: 9000000 } }), run = well(finish(f, runId, '--review', `code=${answered(f, allAmber(id => `${id} ${'z'.repeat(250)}`))}`, PASS));
  bounded(run); const shown = run.stdout.match(/^ +T-\d+ code: /gm)?.length ?? 0, [, more] = /\.\.\.and (\d+) more concern\(s\)/.exec(run.stdout) ?? [];
  assert.equal(shown + Number(more), 12); assert.equal(JSON.parse(well(pasted(f, linesIn(run, '--list')[0])).stdout).open.length, 12);
});

test('two reviewers with an AMBER on one ticket are two concerns, each decided on its own; a later decision replaces the first', async t => {
  const { f, runId } = await ready(t, { tickets: PAYMENTS });
  well(finish(f, runId, '--review', `code=${answered(f, AMBER)}`, '--review', `security=${answered(f, AMBER, { reviewer: 'security' })}`, PASS));
  assert.deepEqual(openIn(f).sort(), [['code', 'T-1'], ['security', 'T-1']]);
  well(decide(f, runId, { '--reviewer': 'security', '--outcome': 'declined' })); assert.deepEqual(openIn(f), [['code', 'T-1']]);
  well(decide(f, runId, { '--reviewer': 'security' })); assert.equal(linesOf(f).at(-1).outcome, 'acted');
  const before = f.read(CONCERNS_FILE);
  for (const wrong of [{ '--ticket': 'T-2' }, { '--reviewer': 'architect' }, { '--run': 'rw-none' }, { '--outcome': 'passed' }, { '--reason': ' ' }]) { const run = decide(f, runId, wrong); assert.equal(run.status, 2, JSON.stringify(wrong)); assert.match(run.stderr, /AMBER_DECISION_REFUSED/); }
  assert.equal(f.read(CONCERNS_FILE), before);
});

test('a changed record of concerns stops finish before resolve: no concern passes unrecorded', async t => {
  const { f, runId } = await ready(t); well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, AMBER))); writeFileSync(join(f.root, CONCERNS_FILE), '{"stage":"amber-concern"}\n');
  const run = finish(f, runId, PASS); assert.equal(run.status, 2, said(run)); assert.match(run.stderr, /amber-concerns\.jsonl was changed/); assert.equal(has(f, RESOLUTION), false);
});

test('--pass-amber is taken once and without a value', async t => {
  const { f, runId } = await ready(t);
  for (const run of [finish(f, runId, PASS, PASS), finish(f, runId, PASS, 'yes'), close(f, PASS, PASS)]) assert.equal(run.status, 1, said(run));
});

test('--pass-amber stands at any place among the options of finish and close', async t => {
  const { f, runId } = await ready(t), finishing = ['kit/scripts/rw-batch.mjs', 'finish'], run = ['--run', runId], root = ['--instance', '.'], session = finishLine(f, runId).slice(-2);
  const at = words => cli(f, [...finishing, ...words], { CLAUDE_CONFIG_DIR: f.base });
  well(at([...run, ...root, ...session, '--review', `code=${answered(f, AMBER)}`, PASS, '--pipeline', 'passed'])); assert.deepEqual(keysOf(f), [[runId, 'code', 'T-1', 'passed']]);
  for (const words of [[PASS, ...run, ...root, ...session], [...run, PASS, ...root, '--pipeline', 'passed', ...session], [...run, ...root, ...session, '--pipeline', 'passed', PASS]]) well(at(words));
  assert.equal(at([...run, PASS, ...root, ...session, '--pipeline', 'passed', PASS]).status, 1, 'given twice');
  assert.equal(cli(f, wordsOf(f, ['--observer', 'Fixture PM', PASS, '--coverage', 'attended'])).status, 0, 'close');
});
