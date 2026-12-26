// A batch the real engine ran, and `rw-batch.mjs close` on it as the PM types it, for the tests of the chained commands.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest } from '../../../src/loop/contracts.mjs';
import { DEFAULT_SETTING } from '../../../src/router-worker/external-setting.mjs';
import { changeLimits, proposeLimits } from '../../../src/router-worker/switch.mjs';
import { afterBatch } from './standing-team.mjs';
import { live, ticket, edits, engineRun, transcriptOf, reportOf, remark, failing } from './review.mjs';
import { meterOf } from './meter.mjs';

export const TWO = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js'])], FILES = edits(['src/list/a.js', 'src/list/b.js']);
export const PAYMENTS = [{ ...TWO[0], riskFlags: ['payments'] }, TWO[1]], STRAY = { ...FILES, 'src/other.js': '// stray\n' };
export const GATE = base => [`test ! -f "${base}/gate-fails"`];
export const json = (f, file) => JSON.parse(f.read(file));
export const reseal = (f, file, change) => {
  const { digest: _, ...body } = change(json(f, file)), record = { ...body, digest: digest(body) };
  writeFileSync(join(f.root, file), JSON.stringify(record)); return record;
};
export const cli = (f, args, env = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: f.root, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status, stdout, stderr };
};
export const wordsOf = (f, words, ...more) => ['kit/scripts/rw-batch.mjs', 'close', join(f.base, 'RESULT.json'), '--instance', '.', ...words, ...more];
export const lineOf = (f, ...more) => wordsOf(f, ['--observer', 'Fixture PM', '--coverage', 'attended'], ...more);
export const close = (f, ...more) => cli(f, lineOf(f, ...more));
export const keep = (f, { result }) => writeFileSync(join(f.base, 'RESULT.json'), JSON.stringify(result));
// The log `name` of the latest close that made one.
const logOf = (f, runId, name) => {
  const folder = join(f.root, '.rw-chain', runId), runs = readdirSync(folder).sort((a, b) => b - a).map(run => join(folder, run, name));
  return readFileSync(runs.find(existsSync), 'utf8');
};
// A batch the engine ran, its return in RESULT.json; `after`: closed already, by a command before this one.
export async function returned(t, { tickets = TWO, files = FILES, commands, agents, after = false, limits } = {}) {
  const f = live(t, commands ? { commands } : {}), wider = { ...f.common, limits };
  if (limits) assert.equal(changeLimits({ ...wider, confirm: proposeLimits(wider).digest, atTerminal: true }).errors, undefined);
  const ran = await engineRun(f, tickets, files, {}, agents), { runId } = ran.open; keep(f, ran);
  if (after) assert.equal(afterBatch({ ...f.common, result: ran.result }).errors, undefined);
  return { f, runId, log: name => logOf(f, runId, name), result: ran.result, engine: { ...f, open: ran.open, guardianBrief: ran.guardianBrief } };
}
// The latest brief of a reviewer as one made when a command of the batch was no longer confirmed. Its limits cannot change in review, so the record is edited.
export function dropping(f, reviewer) {
  const file = `rw-batch-review-${reviewer}.json`, { entries, ...rest } = json(f, file), { digest: _, ...body } = entries.at(-1), partial = { ...body, dropped: ['a command no longer confirmed'] };
  writeFileSync(join(f.root, file), JSON.stringify({ ...rest, entries: [...entries.slice(0, -1), { ...partial, digest: digest(partial) }] }));
}
// The batch as one opened with the external reviewer on.
export function routed(f, setting = { ...DEFAULT_SETTING, released: true, profiled: true }) {
  const { digest: batchDigest } = reseal(f, 'rw-batch.json', batch => ({ ...batch, externalReviewer: { setting, digest: digest(setting) } }));
  reseal(f, 'rw-batch-after.json', after => ({ ...after, batchDigest }));
}
export const pastIn = run => /--past ([a-z-]+:[0-9a-f]{8})\b/.exec(run.stdout)?.[1];
export const pastsIn = run => [...run.stdout.matchAll(/--past ([a-z-]+:[0-9a-f]{8})\b/g)].flatMap(found => ['--past', found[1]]);
export const attestationIn = f => f.read('agents/lifecycle.md').split('\n').filter(line => line.startsWith('- Monitoring attestation '));
export const briefsMade = (f, reviewer = 'code') => existsSync(join(f.root, `rw-batch-review-${reviewer}.json`)) ? json(f, `rw-batch-review-${reviewer}.json`).entries.length : 0;
// The latest brief of a reviewer, as `transcriptOf` takes it.
export function briefOf(f, reviewer = 'code') {
  const record = json(f, `rw-batch-review-${reviewer}.json`).entries.at(-1), file = join(f.root, `reviews/briefs/${record.runId}/${reviewer}-${record.attempt}.md`);
  return { record, file, brief: readFileSync(file, 'utf8') };
}

// The session that ran the engine and the reviewers, as `finish` is told of it.
const SESSION = '-fixture-team/sess';
export const sessionOf = f => join(f.projectsRoot, SESSION);
export const finishLine = (f, runId, ...more) => ['kit/scripts/rw-batch.mjs', 'finish', '--run', runId, '--instance', '.', '--session', sessionOf(f), ...more];
export const finish = (f, runId, ...more) => cli(f, finishLine(f, runId, ...more), { CLAUDE_CONFIG_DIR: f.base });
export const engineMetered = (engine, { tickets = 2, first = 5000 } = {}) => meterOf(engine, [first, ...Array.from({ length: 2 * tickets }, (_, i) => 6000 + 1000 * (i % 7))], { session: SESSION });
// A batch taken to the prompts by `close`, its engine's agents in the session. `more`: words for close.
export async function briefed(t, options = {}, ...more) {
  const batch = await returned(t, options); engineMetered(batch.engine, { tickets: (options.tickets ?? TWO).length });
  const run = close(batch.f, ...more); return { ...batch, closed: run };
}
const USAGE = { input_tokens: 10, cache_creation_input_tokens: 4000, cache_read_input_tokens: 0, output_tokens: 100 };
// The dispatched reviewer's own work, in that session: its agent id, as the Agent tool returns it. `finished`: what the runtime says of it.
export function answered(f, change = report => report, { reviewer = 'code', finished = true } = {}) {
  const made = briefOf(f, reviewer), file = transcriptOf(f, made, { report: change(reportOf(made), made), session: 'sess' });
  writeFileSync(file, readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)).map(row => `${JSON.stringify(row.type === 'assistant' ? { ...row, message: { ...row.message, model: 'm', usage: USAGE } } : row)}\n`).join(''));
  const meta = file.replace(/\.jsonl$/, '.meta.json'); writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, 'utf8')), finished }));
  return /agent-(.+)\.jsonl$/.exec(file)[1];
}
// Another agent of the session, still running. `workflow`: the one it is of, whose journal then says that it only started. `at`: when it started.
export function running(f, id, workflow, agentType = 'helper', at) {
  const folder = join(sessionOf(f), 'subagents', ...(workflow ? ['workflows', workflow] : [])), file = join(folder, `agent-${id}.jsonl`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: at, message: { id: `msg_${id}`, model: 'm', role: 'assistant', content: [], usage: USAGE } })}\n`);
  writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType, ...(workflow ? {} : { finished: false }) }));
  if (workflow) appendFileSync(join(folder, 'journal.jsonl'), `${JSON.stringify({ type: 'started', agentId: id })}\n`);
}
export const HIGH = (...ids) => (report, made) => ids.reduce((all, id) => failing(all, id, made.record.ruleIds[0]), report);
export const AMBER = report => ({ ...report, items: report.items.map((item, i) => i ? item : { ...item, verdict: 'AMBER', finding: 'a name is unclear', low: [remark('a name is unclear')] }) });
export const LOW = report => ({ ...report, items: report.items.map((item, i) => i ? item : { ...item, low: [remark('a name is unclear')] }) });
export const said = run => `${run.stdout}${run.stderr}`;
export const bounded = run => { const text = said(run); assert.ok(text.length <= 6000 && text.trimEnd().split('\n').length <= 40, `${text.length} characters, ${text.split('\n').length} lines\n${text}`); return text; };
export const ready = async (t, options, ...more) => { const batch = await briefed(t, options, ...more); assert.equal(batch.closed.status, 0, said(batch.closed)); return batch; };
// The command lines a summary prints, each alone on its line, and one of them typed into a shell as it stands.
export const linesIn = (run, word) => [...run.stdout.matchAll(/^ +(node kit\/scripts\/.*)$/gm)].map(found => found[1]).filter(line => line.includes(word));
export function pasted(f, line) {
  const { status, stdout, stderr } = spawnSync('sh', ['-c', line], { cwd: f.root, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } });
  return { status, stdout, stderr };
}
