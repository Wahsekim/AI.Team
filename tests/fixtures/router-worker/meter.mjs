import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The session's transcripts as the runtime leaves them, read by the kit's meter: one agent per call, in the engine's order.
// `killed`: agents that started and never returned, each [its place in the journal, the index of the call whose wrapper and brief it has, tokens,
// 'refused' for one a usage limit refused before any work, or 'limited' for one it stopped after some].
const METER = fileURLToPath(new URL('../../../scripts/measure-spawn.mjs', import.meta.url));
// What the runtime writes in place of an answer when a usage limit refuses the call.
export const refusalEntry = id => ({ type: 'assistant', isSidechain: true, agentId: id, isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429, message: { id: `msg_refused_${id}`, model: '<synthetic>', role: 'assistant',
  stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'usage limit reached' }], usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });
export function meterOf(f, tokens, { briefOf = brief => brief, guardBrief = f.guardianBrief, request = 'run the batch', session = 'sess', wf = 'wf_1', ticketsRun = f.open.args.plan.length, killed = [] } = {}) {
  const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n', dir = join(f.base, 'projects'), folder = join(dir, `${session}/subagents/workflows/${wf}`);
  const usage = (id, agentId, create) => ({ type: 'assistant', isSidechain: Boolean(agentId), agentId, requestId: `req_${id}`, message: { id: `msg_${id}`, model: 'm', role: 'assistant', content: [],
    usage: { input_tokens: 10, cache_creation_input_tokens: create, cache_read_input_tokens: 0, output_tokens: 100 } } });
  const indented = text => text.split('\n').map(line => '  ' + line).join('\n'), relayed = text => ({ type: 'user', message: { role: 'user', content: `[Workflow harness — computed task] The task text follows:\n${indented(text)}\n  ` } });
  const asked = { type: 'user', message: { role: 'user', content: `[Workflow harness — user request] The harness relays what the user asked:\n${indented(request)}` } };
  // A standing batch's prompt is the brief and, after a blank line, the duty's rules section, as the engine sends it.
  const sent = (brief, duty) => `${briefOf(brief)}\n\n${f.open.args.workerRules[duty]}`;
  const agents = [...f.open.args.plan.slice(0, ticketsRun).flatMap((item, i) => [...(item.checkOnly ? [] : [[`${wf}-exec${i}`, item.agentType, sent(item.brief, 'exec')]]), [`${wf}-check${i}`, item.verifierAgentType, sent(item.verifierBrief, 'check')]]), [`${wf}-guard`, f.open.args.guardianAgentType, guardBrief]];
  mkdirSync(folder, { recursive: true }); writeFileSync(join(dir, `${session}.jsonl`), jsonl([usage('main', undefined, 7000)]));
  const put = (id, agentType, brief, spent, end) => {
    const answers = [...(end === 'refused' ? [] : [usage(id, id, spent)]), ...(end ? [refusalEntry(id)] : [])];
    writeFileSync(join(folder, `agent-${id}.jsonl`), jsonl([asked, relayed(brief), ...answers]));
    writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType, description: id }));
  };
  agents.forEach(([id, agentType, brief], i) => put(id, agentType, brief, tokens[i]));
  const lost = killed.map(([at, of, spent, end], n) => { put(`${wf}-killed${n}`, agents[of][1], agents[of][2], spent, end); return [at, `${wf}-killed${n}`]; });
  writeFileSync(join(folder, 'journal.jsonl'), jsonl([{ type: 'launched' }, ...agents.flatMap(([agentId], i) => [...lost.filter(([at]) => at === i).map(([, id]) => ({ type: 'started', agentId: id })),
    { type: 'started', agentId }, { type: 'result', agentId, result: {} }])]));
  const run = spawnSync(process.execPath, [METER, join(dir, session), '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
