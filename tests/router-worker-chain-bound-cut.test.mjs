// What a cut summary keeps for paths no command of a test can be given here: longer than the system takes, or with line breaks, which the kit refuses for a product.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reporterOf } from '../src/router-worker/chain-report.mjs';
import { stepsOf } from '../src/router-worker/chain-steps.mjs';
import { summary } from '../src/router-worker/chain-summary.mjs';
import { pastOf, walk } from '../src/router-worker/chain-walk.mjs';
import { bounded } from './fixtures/router-worker/chain.mjs';

const IDS = Array.from({ length: 10 }, (_, i) => `helper-${i}`), PAST = '--past measure:';
// The stop of `finish` at a meter that read `rows`; `named`: the name of the folder that takes the files of the chain.
async function stopped(t, rows, { root, named = 'logs' }) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'cut-'))), folder = join(top, named), printed = []; t.after(() => rmSync(top, { recursive: true, force: true })); mkdirSync(folder);
  const run = async (_, line, out) => { writeFileSync(out, JSON.stringify({ subagents: rows })); return { code: 0, stderr: '', out, err: join(folder, '01-measure.err') }; };
  const commands = { claim: () => folder, folder: () => folder, stopped: () => null, run }, o = { root, session: 'sess', past: [], moved: true };
  const s = { open: true, runId: 'run-1', reviewers: [], reviews: {}, after: { state: 'absent' }, settlement: { state: 'absent' } };
  const { enter, concluded } = reporterOf({ name: 'finish', runId: s.runId, o, commands, next: pasts => `finish ${pasts.map(past => `--past ${past}`).join(' ')}` });
  const log = t.mock.method(console, 'log', text => printed.push(text));
  try { assert.equal(concluded(await walk({ o, read: () => s, steps: () => stepsOf(s).filter(step => step.name === 'measure'), commands, enter, passes: () => true })), 2); } finally { log.mock.restore(); }
  const text = bounded({ stdout: printed.join('\n'), stderr: '' }), [, file] = /, in (.*SUMMARY\.txt)$/.exec(text) ?? [], summary = join(folder, 'SUMMARY.txt');
  return { text, summary, file: file?.replaceAll('\\n', '\n'), whole: file ? readFileSync(summary, 'utf8') : text };
}
const above = text => { const at = text.indexOf(PAST); return IDS.filter(id => text.slice(0, Math.max(at, 0)).includes(`"agent":"${id}"`)); };

for (const [kind, state] of [['still running', { finished: false, entries: 3 }], ['with no entry', { finished: true, entries: 0 }]])
  test(`a cut summary shows the line that accepts ten agents ${kind} only below each of them, and its file holds it there`, async t => {
    const rows = IDS.map(agentId => ({ agentId, agentType: 'helper', ...state }));
    let cut = 0;
    for (let size = 3000; size < 6500; size += 100) {
      const { text, file, whole } = await stopped(t, rows, { root: `/${'x'.repeat(size - 1)}` }), label = `a root of ${size}:\n${text}`; if (file) cut++;
      assert.match(text, /STOPPED at measure \(unfinished\)/); assert.deepEqual(above(whole), IDS, label);
      if (text.includes(PAST)) assert.deepEqual(above(text), IDS, label); else assert.match(text, /to run next among them/);
    }
    assert.ok(cut > 5 && cut < 35, `${cut} cut`);
  });

test('the line that names the file of a cut summary counts by the lines it takes', async t => {
  const { text, file, summary } = await stopped(t, IDS.map(agentId => ({ agentId, agentType: 'helper', finished: false, entries: 3 })), { root: '/team', named: `${'row\n'.repeat(38)}end` });
  assert.match(text, /STOPPED at measure \(unfinished\)/); assert.equal(file, summary);
});

// `finish` told to pass the unfinished agents of a meter that read `rows`, ended after the meter by `end`; `unread`: before it.
// `batch(folder)`: the batch on record; `passed(folder)`: what happens once the walk let the agents pass; `error`: the fault.
async function resumed(t, rows, { end, unread = false, batch = () => null, passed = () => {}, error = new Error('fixture') }) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'cut-'))), printed = { log: [], error: [] }; t.after(() => rmSync(folder, { recursive: true, force: true }));
  const run = async (_, line, out) => { writeFileSync(out, JSON.stringify({ subagents: rows.map(row => row.file ? { ...row, file: join(folder, row.file) } : row) })); return { code: 0, stderr: '', out, err: join(folder, '01-measure.err') }; };
  let signal = null; const commands = { claim: () => folder, folder: () => folder, stopped: () => signal, run }, o = { root: folder, session: 'sess', past: [], moved: false };
  const s = { open: true, runId: 'run-1', batch: batch(folder), reviewers: [], reviews: {}, after: { state: 'absent' }, settlement: { state: 'absent' } }, steps = () => stepsOf(s).filter(step => step.name === 'measure');
  const go = enter => walk({ o, read: () => s, steps, commands, enter, passes: () => true }), { stops: [{ step, stop }] } = await go(() => {}); o.past = [pastOf(step, stop)];
  const { enter, concluded, faulted } = reporterOf({ name: 'finish', runId: s.runId, o, commands, next: pasts => `finish ${pasts.map(past => `--past ${past}`).join(' ')}` });
  const logs = ['log', 'error'].map(name => t.mock.method(console, name, text => printed[name].push(text)));
  try {
    if (end === 'signal') signal = 'SIGTERM';
    const result = unread ? null : await go((...told) => { passed(folder); enter(...told); });
    if (end === 'signal') concluded(result); else faulted(error);
  } finally { logs.forEach(log => log.mock.restore()); }
  const [stdout, stderr] = [printed.log, printed.error].map(texts => texts.map(text => `${text}\n`).join('')); bounded({ stdout, stderr });
  return { text: stdout, stderr, listed: () => readFileSync(join(folder, 'UNFINISHED.txt'), 'utf8') };
}
const unfinished = count => Array.from({ length: count }, (_, i) => ({ agentId: `helper-${i}`, agentType: 'helper', finished: false, entries: 3 }));

for (const end of ['signal', 'fault'])
  test(`after a ${end} the line that goes on passes the unfinished agents again only below each of them`, async t => {
    const few = await resumed(t, unfinished(10), { end }); assert.deepEqual(above(few.text), IDS, few.text);
    const many = await resumed(t, unfinished(50), { end }); assert.ok(!many.text.includes(PAST), many.text); assert.match(many.text, /^ {2}finish *$/m); assert.match(many.text, /UNFINISHED\.txt/);
    for (const { agentId } of unfinished(50)) assert.match(many.listed(), new RegExp(`^${agentId} `, 'm'));
  });

// A Guardian in each of two workflows, `helper-0` in the first and `helper-1` in the second, which ran before the batch was opened.
const guarded = ['wf_1', 'wf_2'].flatMap((workflowRunId, i) => [{ agentId: `guard-${i}`, agentType: 'guard', file: `guard-${i}.jsonl`, finished: true, entries: 1 }, { agentId: `helper-${i}`, agentType: 'helper', finished: false, entries: 3 }]
  .map(row => ({ ...row, workflowRunId, startedAt: '2026-01-01T00:00:00.000Z' })));
const guard = (folder, i, runId) => writeFileSync(join(folder, `guard-${i}.jsonl`), JSON.stringify({ type: 'user', message: { content: `Loop config: runId=${runId}, rounds=1` } }));
for (const [change, passed] of [
  ['one of two workflows no longer names the run', folder => guard(folder, 1, 'run-2')],
  ['the transcript of a Guardian disappears', folder => rmSync(join(folder, 'guard-1.jsonl'))],
]) test(`when ${change} after the agents were passed, the line that passes them again still stands below each of them`, async t => {
  const batch = folder => { guard(folder, 0, 'run-1'); guard(folder, 1, 'run-1'); return { openedAt: '2026-01-02T00:00:00.000Z', args: { guardianAgentType: 'guard', plan: [{ agentType: 'worker', verifierAgentType: 'verifier' }] } }; };
  for (const end of ['signal', 'fault']) { const { text } = await resumed(t, guarded, { end, batch, passed }); assert.deepEqual(above(text), ['helper-0', 'helper-1'], text); }
});

test('the file that lists the unfinished agents says which a usage limit refused', async t => {
  const { listed } = await resumed(t, unfinished(50).map((row, i) => i === 49 ? { ...row, refused: { error: 'rate_limit', status: 429 } } : row), { end: 'signal' });
  assert.deepEqual(listed().split('\n').filter(line => line.includes('refused')), ['helper-49  helper  refused by a usage limit, no work done']);
});

test('an agent id that two workflows hold counts as shown only when both of its rows are', async t => {
  const twice = count => [...unfinished(count), unfinished(count).at(-1)].map((row, i) => ({ ...row, workflowRunId: `wf_${i}` }));
  const few = await resumed(t, twice(3), { end: 'signal' }); for (const at of [2, 3]) assert.ok(few.text.slice(0, Math.max(few.text.indexOf(PAST), 0)).includes(`"agent":"helper-2","type":"helper","workflow":"wf_${at}"`), few.text);
  const { text, listed } = await resumed(t, twice(10), { end: 'signal' }); assert.ok(!text.includes(PAST), text);
  for (const at of [9, 10]) assert.match(listed(), new RegExp(`^helper-9 .*workflow wf_${at}$`, 'm'));
});

test('a fault whose text looks like frames of the stack stays in the bound, and a real frame keeps its line', async t => {
  for (const [count, size] of [[1, 7000], [3, 7000], [10, 1200]]) {
    const error = new Error(`no such file: /team/${`row\n    at ${'x'.repeat(size)}`.repeat(count)}`), { text, stderr } = await resumed(t, unfinished(10), { end: 'fault', error });
    assert.match(text, /FAILED on a fault of its own/); assert.match(stderr, /failed on a fault, not on a refusal/); assert.match(text, /^exit 1$/m);
    if (count < 6) assert.match(stderr, /^ +at .*router-worker-chain-bound-cut\.test\.mjs:\d+:\d+\)?$/m);
  }
});

test('after a fault before the meter ran, the line that goes on passes no unfinished agent, and says so', async t => {
  const { text } = await resumed(t, unfinished(3), { end: 'fault', unread: true });
  assert.ok(!text.includes(PAST), text); assert.match(text, /^ {2}finish *$/m); assert.match(text, /stops at measure.*lists/);
});

test('a cut summary stays in its bound when the path of its file holds thousands of line breaks, and still ends with the file', () => {
  const refusal = ['r'.repeat(1500)], tail = ['logs: here', 'continue:', '  finish', 'exit 2'];
  for (const breaks of [1000, 4000]) for (const said of [[], refusal]) {
    const text = summary({ head: 'finish run-1: FAILED', entries: [], needs: Array(60).fill('a need'), tail, said }, () => `in /${'\n'.repeat(breaks)}/.rw-chain/run-1/1/SUMMARY.txt`);
    bounded({ stdout: `${text}\n`, stderr: said.join('\n') }); assert.match(text, /^ {2}finish$/m); assert.match(text, /more line\(s\), in .*\.rw-chain\/run-1\/1\/SUMMARY\.txt$/);
  }
});
