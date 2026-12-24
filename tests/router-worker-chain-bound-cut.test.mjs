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
async function resumed(t, rows, { end, unread = false }) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'cut-'))), printed = []; t.after(() => rmSync(folder, { recursive: true, force: true }));
  const run = async (_, line, out) => { writeFileSync(out, JSON.stringify({ subagents: rows })); return { code: 0, stderr: '', out, err: join(folder, '01-measure.err') }; };
  let signal = null; const commands = { claim: () => folder, folder: () => folder, stopped: () => signal, run }, o = { root: folder, session: 'sess', past: [], moved: false };
  const s = { open: true, runId: 'run-1', reviewers: [], reviews: {}, after: { state: 'absent' }, settlement: { state: 'absent' } }, steps = () => stepsOf(s).filter(step => step.name === 'measure');
  const go = enter => walk({ o, read: () => s, steps, commands, enter, passes: () => true }), { stops: [{ step, stop }] } = await go(() => {}); o.past = [pastOf(step, stop)];
  const { enter, concluded, faulted } = reporterOf({ name: 'finish', runId: s.runId, o, commands, next: pasts => `finish ${pasts.map(past => `--past ${past}`).join(' ')}` });
  const logs = ['log', 'error'].map(name => t.mock.method(console, name, text => name === 'log' && printed.push(text)));
  try {
    if (end === 'signal') signal = 'SIGTERM';
    const result = unread ? null : await go(enter);
    if (end === 'signal') concluded(result); else faulted(new Error('fixture'));
  } finally { logs.forEach(log => log.mock.restore()); }
  return { text: bounded({ stdout: printed.join('\n'), stderr: '' }), listed: () => readFileSync(join(folder, 'UNFINISHED.txt'), 'utf8') };
}
const unfinished = count => Array.from({ length: count }, (_, i) => ({ agentId: `helper-${i}`, agentType: 'helper', finished: false, entries: 3 }));

for (const end of ['signal', 'fault'])
  test(`after a ${end} the line that goes on passes the unfinished agents again only below each of them`, async t => {
    const few = await resumed(t, unfinished(10), { end }); assert.deepEqual(above(few.text), IDS, few.text);
    const many = await resumed(t, unfinished(50), { end }); assert.ok(!many.text.includes(PAST), many.text); assert.match(many.text, /^ {2}finish *$/m); assert.match(many.text, /UNFINISHED\.txt/);
    for (const { agentId } of unfinished(50)) assert.match(many.listed(), new RegExp(`^${agentId} `, 'm'));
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
