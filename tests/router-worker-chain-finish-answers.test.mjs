// Which record ends a stop of `rw-batch.mjs finish`: the PM's own answer to it, and nothing a later or a parallel command wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { PAYMENTS, json, cli, answered, finish, finishLine, sessionOf, pastIn, pastsIn, said, ready, linesIn, pasted, HIGH, AMBER } from './fixtures/router-worker/chain.mjs';
import { continueWith, answerOf } from './fixtures/router-worker/dialogue.mjs';
import { until } from './support/codex-harness.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', RESOLUTION = 'rw-batch-resolution.json';
const has = (f, file) => existsSync(join(f.root, file));
const rw = (f, ...words) => cli(f, [BATCH, ...words, '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base });
const well = run => { assert.equal(run.status, 0, said(run)); return run; };
const unmetered = f => well(rw(f, 'settle', '--not-metered', 'the transcripts are gone'));
const lastOf = (f, reviewer) => json(f, 'rw-batch-reviews.json').entries.filter(entry => entry.reviewer === reviewer).at(-1);
function objected(f, reviewer = 'code') {
  const file = join(f.base, 'OBJECTION.json'), finding = lastOf(f, reviewer).tickets.flatMap(item => item.findings)[0];
  writeFileSync(file, JSON.stringify({ contested: [{ id: finding.id, reason: 'The value is a placeholder.', evidence: [{ path: finding.file, lines: [1, 1] }] }] }));
  return { finding, made: JSON.parse(well(rw(f, 'review', '--object', file, '--reviewer', reviewer)).stdout) };
}
// The PM's objection and the second answer of the reviewer to it.
function withdrawn(f, reviewer = 'code', answer = 'withdrawn') {
  const { finding, made } = objected(f, reviewer), transcript = lastOf(f, reviewer).transcript.file;
  continueWith(transcript, made.message, answerOf(made, [{ id: finding.id, answer, reason: 'the value is a placeholder' }])); well(rw(f, 'review', '--reviewer', reviewer, '--transcript', transcript));
}

test('finish stops for the PM\'s choice while a second answer that keeps a finding waits, accepts nothing itself, and goes on once the PM accepted it', async t => {
  const { f, runId } = await ready(t); well(rw(f, 'review', '--reviewer', 'code', '--agent', answered(f, HIGH('T-2'))));
  const { finding, made } = objected(f), transcript = lastOf(f, 'code').transcript.file;
  continueWith(transcript, made.message, answerOf(made, [{ id: finding.id, answer: 'kept', reason: 'the value is live' }]));
  for (let again = 0; again < 2; again++) {
    const run = finish(f, runId); assert.equal(run.status, 2, said(run));
    assert.match(run.stdout, /STOPPED at review-code \(objected\)[\s\S]*--accept <id>/); assert.equal(pastIn(run), undefined);
    assert.equal(json(f, 'rw-batch-reviews.json').reviews.code.state, 'objected'); assert.equal(has(f, 'reviews/findings.jsonl'), false);
  }
  well(rw(f, 'review', '--reviewer', 'code', '--transcript', transcript, '--accept', finding.id));
  const run = finish(f, runId); assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at resolve \(held\)/); assert.equal(has(f, 'owner-todo.json') && json(f, 'owner-todo.json').items.some(item => item.title.includes(finding.id)), false);
});

test('a batch settled early still stops at a HIGH and at an AMBER before resolve, and the objection is still accepted', async t => {
  for (const [why, change] of [['high-finding', HIGH('T-2')], ['amber', AMBER]]) {
    const { f, runId } = await ready(t); unmetered(f);
    const run = finish(f, runId, '--review', `code=${answered(f, change)}`);
    assert.equal(run.status, 2, said(run)); assert.match(run.stdout, new RegExp(`STOPPED at review-code \\(${why}\\)`)); assert.equal(has(f, RESOLUTION), false);
    assert.equal(finish(f, runId).status, 2, 'the stop stays until it is passed'); assert.equal(has(f, RESOLUTION), false);
    if (why === 'amber') well(pasted(f, linesIn(run, ' finish ')[0])); else objected(f);
  }
});

test('a batch settled early still stops where resolve held every commit, or one of them', async t => {
  const none = await ready(t); unmetered(none.f); rw(none.f, 'review', '--reviewer', 'code', '--agent', answered(none.f, HIGH('T-1', 'T-2'))); rw(none.f, 'resolve'); assert.equal(has(none.f, RESOLUTION), true);
  const run = finish(none.f, none.runId); assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at resolve \(none-left\)/); assert.equal(has(none.f, `batches/${none.runId}`), false);
  well(pasted(none.f, linesIn(run, ' finish ')[0])); assert.equal(has(none.f, `batches/${none.runId}`), true);

  const { f, runId } = await ready(t), meter = join(f.base, 'METER.json'), agent = answered(f, HIGH('T-2'));
  writeFileSync(meter, well(cli(f, ['kit/scripts/measure-spawn.mjs', sessionOf(f), '--json'])).stdout);
  const early = rw(f, 'settle', meter); assert.equal(early.status, 2); assert.match(early.stderr, /is in review/);
  well(rw(f, 'review', '--reviewer', 'code', '--agent', agent)); assert.match(rw(f, 'settle', meter).stderr, /is in review/); rw(f, 'resolve'); assert.equal(has(f, RESOLUTION), true);
  rw(f, 'settle', meter); assert.equal(has(f, 'rw-batch-settlement.json'), true);
  const held = finish(f, runId); assert.equal(held.status, 2, said(held)); assert.match(held.stdout, /STOPPED at resolve \(held\)/); assert.equal(has(f, `batches/${runId}`), false);
});

test('an AMBER beside a HIGH the second answer took back stops before resolve, with a digest of its own', async t => {
  for (const answer of ['withdrawn', 'lowered']) {
    const { f, runId } = await ready(t), agent = answered(f, (report, made) => AMBER(HIGH('T-2')(report, made)));
    const first = finish(f, runId, '--review', `code=${agent}`); assert.match(first.stdout, /high-finding/);
    withdrawn(f, 'code', answer);
    const run = finish(f, runId); assert.equal(run.status, 2, `${answer}: ${said(run)}`); assert.match(run.stdout, /STOPPED at review-code \(amber\)/); assert.match(run.stdout, /T-1 AMBER "a name is unclear"/); assert.equal(has(f, RESOLUTION), false);
    assert.notEqual(pastIn(run), pastIn(first)); const old = finish(f, runId, ...pastsIn(first)); assert.deepEqual([old.status, old.stdout], [2, '']);
    const done = pasted(f, linesIn(run, ' finish ')[0]); assert.match(done.stdout, /commit +done now: T-1 [0-9a-f]{8}, T-2 [0-9a-f]{8} on/, said(done));
  }
});

// `finish` held at the end of its `review` command for code, while `between` runs.
async function meanwhile(f, runId, between, ...more) {
  const reached = join(f.base, 'reached'), go = join(f.base, 'go'), hook = join(f.base, 'hold.mjs');
  writeFileSync(hook, `import { existsSync, writeFileSync } from 'node:fs';\nif (process.argv[2] === 'review' && process.argv.includes('code')) process.on('exit', () => { writeFileSync(${JSON.stringify(reached)}, ''); while (!existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); });\n`);
  const child = spawn(process.execPath, finishLine(f, runId, ...more), { cwd: f.root, env: { ...process.env, CLAUDE_CONFIG_DIR: f.base, NODE_OPTIONS: `--import=${pathToFileURL(hook)}` } }), closed = once(child, 'close');
  let stdout = ''; child.stdout.on('data', text => { stdout += text; });
  try { await until(assert, () => existsSync(reached), 'the review of code ended', 30000); between(); } finally { writeFileSync(go, ''); }
  const [status] = await closed; return { status, stdout, stderr: '' };
}

test('the verdict of a reviewer briefed while finish runs is met before resolve', async t => {
  for (const reviewer of ['security', 'architect']) {
    const { f, runId } = await ready(t), run = await meanwhile(f, runId, () => {
      well(rw(f, 'review-brief', '--reviewer', reviewer, '--ticket', 'T-1')); well(rw(f, 'review', '--reviewer', reviewer, '--agent', answered(f, HIGH('T-1'), { reviewer })));
    }, '--review', `code=${answered(f)}`);
    assert.equal(run.status, 2, said(run)); assert.match(run.stdout, new RegExp(`STOPPED at review-${reviewer} \\(high-finding\\)`)); assert.equal(run.stdout.match(/^ review-code /gm).length, 1); assert.equal(has(f, RESOLUTION), false);
  }
});

test('a verdict that was missing when finish looked, and comes while it runs, is judged as it is', async t => {
  for (const [change, status, end] of [[report => report, 0, /^finish \S+: DONE/], [HIGH('T-1'), 2, /STOPPED at review-security \(high-finding\)/]]) {
    const { f, runId } = await ready(t, { tickets: PAYMENTS }), code = answered(f);
    const run = await meanwhile(f, runId, () => well(rw(f, 'review', '--reviewer', 'security', '--agent', answered(f, change, { reviewer: 'security' }))), '--review', `code=${code}`);
    assert.equal(run.status, status, said(run)); assert.match(run.stdout, end); assert.doesNotMatch(run.stdout, /no-verdict/); assert.match(run.stdout, /^ review-security +done earlier.*: verdict accepted/m); assert.equal(run.stdout.match(/^ review-security /gm).length, 1); assert.equal(has(f, RESOLUTION), false);
  }
});

test('a verdict passed with --past that changes while finish runs is met again before resolve', async t => {
  const { f, runId } = await ready(t, { tickets: PAYMENTS.map(item => ({ ...item, riskFlags: ['payments'] })) }), code = answered(f);
  const first = finish(f, runId, '--review', `security=${answered(f, (report, made) => AMBER(HIGH('T-2')(report, made)), { reviewer: 'security' })}`), pasts = pastsIn(first); assert.match(first.stdout, /review-security \(high-finding\)/);
  const run = await meanwhile(f, runId, () => withdrawn(f, 'security'), ...pasts, '--review', `code=${code}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-security \(amber\)/); assert.notDeepEqual(pastsIn(run), pasts); assert.equal(has(f, RESOLUTION), false);
});

test('a HIGH that becomes an AMBER while finish runs is shown from the record as it is, passed before or read by this command', async t => {
  for (const passed of [true, false]) {
    const { f, runId } = await ready(t, { tickets: PAYMENTS.map(item => ({ ...item, riskFlags: ['payments'] })) }), code = answered(f);
    const review = ['--review', `security=${answered(f, (report, made) => AMBER(HIGH('T-2')(report, made)), { reviewer: 'security' })}`], given = passed ? pastsIn(finish(f, runId, ...review)) : review;
    const run = await meanwhile(f, runId, () => withdrawn(f, 'security'), ...given, '--review', `code=${code}`);
    assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-security \(amber\)/); assert.match(run.stdout, /T-1 AMBER "a name is unclear"/);
    const again = finish(f, runId), judged = ({ stdout }) => stdout.split('\n').filter(line => /^ {1,3}\S.*(HIGH|AMBER|high-finding|verdict)/.test(line) && !/^ review-code/.test(line));
    assert.deepEqual(judged(run), judged(again)); assert.match(judged(run)[0], /^ review-security +done earlier, not passed yet: verdict accepted/); assert.doesNotMatch(run.stdout, /full output/);
  }
});

test('the printed line keeps each --past that is still needed: pasted in turn, the lines of two reviewers come to the end', async t => {
  const { f, runId } = await ready(t, { tickets: PAYMENTS });
  const both = finish(f, runId, '--review', `code=${answered(f, AMBER)}`, '--review', `security=${answered(f, AMBER, { reviewer: 'security' })}`), pasts = pastsIn(both); assert.equal(pasts.length, 4);
  let run = finish(f, runId, ...pasts.slice(0, 2)), turns = 0; assert.match(run.stdout, /STOPPED at review-code \(amber\)/); assert.deepEqual(pastsIn(run), pasts);
  while (run.status && ++turns < 4) run = pasted(f, linesIn(run, ' finish ')[0]);
  assert.equal(run.status, 0, said(run)); assert.equal(turns, 1); assert.equal(readFileSync(join(f.root, `batches/${runId}/settlement.json`), 'utf8').includes('batch-settled'), true);
});
