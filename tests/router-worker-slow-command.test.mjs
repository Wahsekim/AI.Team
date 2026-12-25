// The plan check slow-command (docs/design/router-worker/reference/packages-checks-and-gaps.md, "Plan checks"): how long a
// verification command took in the checker's last recorded run of it. Synthetic teams only: ids, paths and commands are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runPlanChecks, loadPlanChecks } from '../src/router-worker/plan-checks.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { LOG_FILE } from '../src/router-worker/write-boundary.mjs';
import { live, ticket, batchOf } from './fixtures/router-worker/review.mjs';
import { stayAwake, AS_SESSION } from './support/awake.mjs';

stayAwake();
const RULE = 'slow-command', SUITE = 'npm run test:suite', LINT = 'npm run lint';
const at = seconds => new Date(Date.UTC(2030, 0, 1) + seconds * 1000).toISOString();
const started = (id, seconds, command = SUITE, extra = {}) => ({ at: at(seconds), tool: 'Bash', agentType: 'demo-check', agentId: 'agent-1', toolUseId: id, judged: true, decision: 'approve', command, ...extra });
const returned = (id, seconds, exit = 0, extra = {}) => ({ at: at(seconds), tool: 'Bash', agentType: 'demo-check', agentId: 'agent-1', toolUseId: id, event: 'exit', exit, ...extra });
const text = lines => lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join('');
function team(t, lines) {
  const root = mkdtempSync(join(tmpdir(), 'rw-slow-command-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.claude')); mkdirSync(join(root, 'profiles'));
  if (lines) writeFileSync(join(root, LOG_FILE), text(lines));
  return root;
}
const drafted = (id, extra = {}) => ({ id, goal: 'Sort the list.', acceptance: ['src/a.js sorts.'], paths: [`src/${id}.js`], ...extra });
const checked = (root, { tickets = [drafted('T-01')], commands = [SUITE], rules } = {}) => runPlanChecks(tickets, { schemaVersion: 1, ...(rules ? { rules } : {}) }, undefined, root, commands)[RULE];
const texts = (t, lines) => checked(team(t, lines))?.findings.map(found => found.text);
const SPLIT = 'A worker\'s call ends at 600 s, and a command that has not ended by then cannot pass: split it into several commands, or narrow it';
const TOOK = seconds => `the checker's last recorded run of "${SUITE}" took ${seconds} s. ${SPLIT}`;
const NOT_ENDED = `the checker's last recorded run of "${SUITE}" has no exit code recorded: it may not have ended inside the worker's call. ${SPLIT}`;

test('a command whose last recorded run took 300 s gets the hint, one of 299 s none', t => {
  assert.deepEqual(checked(team(t, [started('a', 0), returned('a', 300)])), { mode: 'hint', applied: true, findings: [{ ticket: 'T-01', text: TOOK(300) }] });
  assert.deepEqual(checked(team(t, [started('a', 0), returned('a', 299)])), { mode: 'hint', applied: true, findings: [] });
  assert.deepEqual(texts(t, [started('a', 0), returned('a', 316, 2)]), [TOOK(316)], 'a run that failed took its time too');
});

test('a run that did not end in the worker\'s call gets the hint: a call that returned with no exit, or none while a later call returned', t => {
  assert.deepEqual(texts(t, [started('a', 0), returned('a', 600, null)]), [`the checker's last recorded run of "${SUITE}" returned after 600 s with no exit code recorded. ${SPLIT}`]);
  assert.deepEqual(texts(t, [started('a', 0), returned('a', 180, null)]), [NOT_ENDED], 'moved to the background before its timeout');
  assert.deepEqual(texts(t, [started('a', 0), started('b', 610, LINT), returned('b', 620)]), [NOT_ENDED]);
  assert.deepEqual(texts(t, [started('a', 0)]), [], 'it may still run');
  assert.deepEqual(texts(t, [started('a', 0), started('b', 5, LINT)]), [], 'no later exit: the hook may record none');
  assert.deepEqual(texts(t, [started('a', 0), returned('a', 20, null, { interrupted: true })]), [], 'a person stopped it');
});

test('the last run decides, by whichever agent', t => {
  const slow = [started('a', 0), returned('a', 400)], quick = [started('b', 1000, SUITE, { agentId: 'agent-2' }), returned('b', 1010, 0, { agentId: 'agent-2' })];
  assert.deepEqual(texts(t, [...slow, ...quick]), []);
  assert.deepEqual(texts(t, [...quick, ...slow]), [TOOK(400)]);
  assert.deepEqual(texts(t, [started('a', 0), started('b', 10), returned('b', 20), returned('a', 400)]), [], 'the run started last');
});

test('no log, a damaged line, a time that cannot be read or a command never run gives no hint and no error', t => {
  assert.equal(checked(team(t)), undefined);
  assert.equal(checked(undefined), undefined, 'no team folder');
  assert.equal(checked(team(t, [started('a', 0, LINT), returned('a', 400)])), undefined, 'another command');
  assert.equal(checked(team(t, [started('a', 0, SUITE, { decision: 'deny' }), returned('a', 400)])), undefined, 'a refused call never ran');
  assert.deepEqual(texts(t, ['{ not json', 'null', '7', '[]', '', '{"at":5}', started('a', 0), returned('a', 301), '{"at":"20']), [TOOK(301)]);
  assert.deepEqual(texts(t, [started('a', 0, SUITE, { at: 'soon' }), returned('a', 400)]), []);
  assert.deepEqual(texts(t, [started('a', 0, SUITE, { toolUseId: undefined }), returned('b', 400)]), [], 'a run no exit can be paired with');
  assert.equal(checked(team(t, [started('a', 0), returned('a', 400)]), { commands: null }), undefined, 'a draft that names no commands');
  assert.equal(checked(team(t, [started('a', 0), returned('a', 400)]), { tickets: [drafted('T-01', { verificationCommands: 'all' })], commands: [7] }), undefined, 'a draft is not validated yet');
});

test('a log line that cannot be trusted says nothing: a time that is no text, a clock that went back, a call id used twice, an exit line of another run', t => {
  for (const bad of [{ toString: null }, 5, null, [], {}]) {
    assert.deepEqual(texts(t, [started('a', 0, SUITE, { at: bad }), returned('a', 400)]), [], JSON.stringify(bad));
    assert.deepEqual(texts(t, [started('a', 0), returned('a', 400, 0, { at: bad })]), [], JSON.stringify(bad));
    assert.deepEqual(texts(t, [started('a', 0, LINT, { at: bad }), started('b', 0), returned('b', 301)]), [TOOK(301)], 'a line of another command');
  }
  assert.deepEqual(texts(t, [started('a', 500), returned('a', 100)]), [], 'the clock went back');
  assert.deepEqual(texts(t, [started('a', 0, LINT), returned('a', 5), started('a', 895), returned('a', 901)]), [], 'one id, two runs');
  assert.deepEqual(texts(t, [started('a', 0), returned('a', 5), returned('a', 901)]), [], 'one id, two exits');
  assert.deepEqual(texts(t, [started('a', 0, SUITE, { agentId: 'agent-2' }), returned('a', 400)]), [], 'the same id under another agent');
  assert.deepEqual(texts(t, [started('a', 0), { event: 'exit' }]), [], 'an exit line that names no run');
  assert.deepEqual(texts(t, [started('a', 0), started('b', 610, LINT, { agentId: 'agent-2' }), returned('b', 620, 0, { agentId: 'agent-2' })]), [], 'a later exit of another agent');
});

test('only the end of a long log is read', t => {
  const filler = Array.from({ length: 60000 }, (_, i) => started(`f${i}`, i, LINT));
  assert.ok(text(filler).length > 5 * 1024 * 1024);
  assert.equal(checked(team(t, [started('a', 0), returned('a', 400), ...filler])), undefined, 'the run stands before the part read');
  assert.deepEqual(texts(t, [...filler, started('a', 70000), returned('a', 70400)]), [TOOK(400)]);
});

test('a ticket is judged by its own commands, and a command several tickets run gives one hint that names them', t => {
  const root = team(t, [started('a', 0), returned('a', 400), started('b', 500, LINT), returned('b', 501)]);
  const tickets = [drafted('T-01', { verificationCommands: [LINT] }), drafted('T-02'), drafted('T-03', { verificationCommands: [SUITE] })];
  assert.deepEqual(checked(root, { tickets, commands: [SUITE, LINT] }).findings, [{ ticket: 'T-02', text: `${TOOK(400)}. T-03 runs it too` }]);
  assert.deepEqual(checked(root, { tickets: tickets.slice(0, 1), commands: [SUITE, LINT] }).findings, []);
});

test('a team may set slow-command to off or hint, and not to refuse', t => {
  const root = team(t, [started('a', 0), returned('a', 400)]), set = mode => writeFileSync(join(root, 'profiles/plan-checks.json'), JSON.stringify({ schemaVersion: 1, rules: { [RULE]: mode } }));
  assert.deepEqual(checked(root, { rules: { [RULE]: 'off' } }), { mode: 'off', applied: false, findings: [] });
  set('off'); assert.equal(loadPlanChecks(root).problem, undefined);
  set('refuse'); assert.match(loadPlanChecks(root).problem, /slow-command takes off or hint/);
});

test('CLI: plan-check and before print the same hint, and neither refuses', t => {
  const f = live(t), draft = join(f.base, 'draft.json'), batch = batchOf(ticket('T-01', ['src/a.js'])), [command] = batch.verificationCommands;
  mkdirSync(join(f.root, '.claude'), { recursive: true });
  appendFileSync(join(f.root, LOG_FILE), text([started('a', 0, command), returned('a', 316)]));
  writeFileSync(draft, JSON.stringify(batch));
  const run = (...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv], { ...AS_SESSION, encoding: 'utf8' });
  const planned = run('plan-check', draft, '--instance', f.root);
  assert.equal(planned.status, 0, planned.stderr);
  const said = JSON.parse(planned.stdout).planChecks[RULE];
  assert.match(said.findings[0].text, /took 316 s/);
  const opening = run('before', draft, '--instance', f.root, '--receipt');
  assert.equal(opening.status, 0, opening.stdout + opening.stderr);
  assert.deepEqual(JSON.parse(opening.stdout).planHints, [`${RULE} T-01: ${said.findings[0].text}`]);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).planChecks[RULE], said);
});
