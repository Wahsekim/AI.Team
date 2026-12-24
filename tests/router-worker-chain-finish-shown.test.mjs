// What the summary of `rw-batch.mjs finish` may leave out, and what it says when it does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ticket, edits } from './fixtures/router-worker/review.mjs';
import { cli, returned, close, engineMetered, answered, running, finish, sessionOf, pastIn, pastsIn, said, bounded, ready, linesIn, pasted, HIGH } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs';
const has = (f, file) => existsSync(join(f.root, file));

test('with more unfinished agents than the summary holds, the line that accepts them stands only in the file that names each', async t => {
  for (const silent of [false, true]) {
    const { f, runId } = await ready(t), ids = Array.from({ length: 50 }, (_, i) => `helper-${i + 1}`), code = answered(f);
    for (const id of ids) {
      running(f, id);
      if (silent) { const file = join(sessionOf(f), 'subagents', `agent-${id}`); writeFileSync(`${file}.jsonl`, ''); writeFileSync(`${file}.meta.json`, JSON.stringify({ agentType: 'helper', finished: true })); }
    }
    const run = finish(f, runId, '--review', `code=${code}`);
    assert.equal(run.status, 2, said(run)); assert.match(bounded(run), /STOPPED at measure \(unfinished\)/); assert.equal(pastIn(run), undefined, said(run));
    const [file] = /\.rw-chain\/\S+\.txt/.exec(run.stdout) ?? []; assert.ok(file, said(run)); const text = f.read(file);
    for (const id of ids) assert.match(text, new RegExp(`^${id}\\b.*helper`, 'm'));
    const [line] = linesIn({ stdout: text }, ' finish '); assert.match(line, /--past measure:[0-9a-f]{8}$/); assert.equal(has(f, `batches/${runId}/settlement.json`), false);
    const again = finish(f, runId, '--past', 'measure:00000000'); assert.match(bounded(again), /passed nothing/); assert.equal(pastIn(again), undefined);
    pasted(f, line); assert.equal(has(f, `batches/${runId}/settlement.json`), true);
  }
});

test('the rules cut from a list of what was not checked are counted, with the record that names them', async t => {
  const tickets = ['src/list/a.js', 'src/list/b.js'].map((path, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [path]), riskFlags: ['payments'] })), { f, runId } = await ready(t, { tickets }); let rules = 0;
  const skipped = report => { const kept = new Set(); return { ...report, rules: report.rules.map(row => { if (!kept.has(row.ticket)) { kept.add(row.ticket); return row; } rules++; return { ...row, result: 'not-checked' }; }) }; };
  const run = finish(f, runId, '--review', `security=${answered(f, skipped, { reviewer: 'security' })}`, '--review', `code=${answered(f)}`);
  const line = /not checked (.*)/.exec(run.stdout)?.[1] ?? '', shown = (line.match(/kit\.[a-z.-]+/g) ?? []).length;
  assert.ok(shown > 0 && shown < rules, `${shown} of ${rules} shown\n${said(run)}`); assert.match(line, new RegExp(`and ${rules - shown} more rule\\(s\\) in (rw-batch-reviews\\.json|batches/${runId}/reviews\\.json)`));
});

test('the session is printed as it was typed', async t => {
  const { f, runId } = await ready(t), typed = relative(f.root, sessionOf(f)), run = cli(f, [BATCH, 'finish', '--run', runId, '--instance', '.', '--session', typed], { CLAUDE_CONFIG_DIR: f.base });
  assert.ok(linesIn(run, ' finish ')[0].includes(` --session ${typed} `), said(run)); assert.ok(!run.stdout.includes(sessionOf(f)));
  const empty = relative(f.root, join(f.base, 'empty')); mkdirSync(join(f.base, 'empty'));
  const failed = cli(f, [BATCH, 'finish', '--run', runId, '--instance', '.', '--session', empty, '--review', `code=${answered(f)}`], { CLAUDE_CONFIG_DIR: f.base });
  assert.match(failed.stdout, /FAILED at measure/); assert.ok(failed.stdout.includes(`command: node kit/scripts/measure-spawn.mjs ${empty} --json`), said(failed));
});

test('with 50 tickets close, and finish at a stop and at a refusal, stay in their bound', async t => {
  const tickets = Array.from({ length: 50 }, (_, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [`src/part-${i + 1}/file.js`]), riskFlags: ['payments'] })), names = ['security', 'code'];
  const { f, runId, engine } = await returned(t, { tickets, files: edits(tickets.map(item => item.paths[0])), limits: { authorizationPerReviewerCall: 9000000 }, after: true }); engineMetered(engine, { tickets: 50 });
  const closed = close(f); assert.equal(closed.status, 0, said(closed)); bounded({ ...closed, stdout: closed.stdout.replace(/^--- prompt for [\s\S]*?^--- end of the prompt\n/gm, '') });
  const high = finish(f, runId, ...names.flatMap(reviewer => ['--review', `${reviewer}=${answered(f, HIGH(...tickets.slice(1).map(item => item.id)), { reviewer })}`])); assert.match(bounded(high), /review-security \(high-finding\), review-code \(high-finding\)/); assert.equal(pastsIn(high).length, 4);
  const held = finish(f, runId, ...pastsIn(high)); assert.match(bounded(held), /STOPPED at resolve \(held\)/); assert.match(bounded(finish(f, runId, ...pastsIn(held))), /FAILED at commit/);
});
