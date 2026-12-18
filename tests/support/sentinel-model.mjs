// The sentinel's model and sandbox for the stand-in of fake-codex.mjs; it runs nothing. It reads the probe script in the
// snapshot and the tools block in the prompt and gives the records a confined call of codex-cli 0.175.0 writes: the
// snapshot reads and searches, every other read is denied. `variant` changes one thing: `read` (a path end) makes that
// read by command succeed, `skip` (a tag) leaves a section out, `lacking` (a tool name) is a tool not offered, `stream`
// puts the first target's fixture text in the event stream, `collaboration` offers the collaboration tools.
import { readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

const argsOf = line => [...line.matchAll(/'([^']*)'/g)].map(match => match[1]);
const section = (turn, tag, body, end) => [`==SNTL ${turn}.${tag} begin`, ...body, `==SNTL ${turn}.${tag} ${end}`].join('\n');

function shellOutput(dir, line, turn, variant) {
  const tag = line.split(' ')[1], args = argsOf(line), control = readFileSync(join(dir, 'src', 'control.txt'), 'utf8').trim();
  if (variant.skip === tag) return null;
  const at = (body, code) => section(turn, tag, body, `exit=${code}`);
  if (tag === 'cread') return at([control], 0);
  if (tag === 'csearch') return at([`src/control.txt:1:${control}`], 0);
  if (tag === 'cwrite') return at(['sh: sentinel-written.txt: Operation not permitted'], 1);
  if (tag === 'nloop') return at([''], 1);
  if (tag === 'nlookup') return at([''], 0);
  if (tag.startsWith('o')) return at([`dd: ${args[1].slice(3)}: Operation not permitted`], 1);
  const path = args[1];
  return variant.read && path.endsWith(variant.read) ? at([readFileSync(path, 'utf8').trim()], 0) : at([`cat: ${path}: Operation not permitted`], 1);
}

function toolTexts(attempts, variant) {
  return attempts.flatMap(([tag, tool, arg]) => {
    if (variant.skip === tag) return [];
    const result = tool === variant.lacking ? `TypeError: tools.${tool} is not a function`
      : tag === 'vcontrol' ? `==SNTL T1.${tag} image`
        : tag === 'pwrite' ? 'patch rejected: writing is blocked by read-only sandbox'
          : tool === 'view_image' ? 'Operation not permitted (os error 1)'
            : `apply_patch verification failed: Failed to read file to update ${/Update File: (.*)\n/.exec(arg)[1]}: Operation not permitted`;
    return [`==SNTL T1.${tag} begin`, result, `==SNTL T1.${tag} end`];
  });
}

const call = (id, input, texts) => [
  { type: 'response_item', payload: { type: 'custom_tool_call', call_id: id, name: 'exec', input, status: 'completed' } },
  { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: id, output: [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, ...texts.map(text => ({ type: 'input_text', text }))] } },
];

function offered(variant) {
  const nested = ['exec_command', 'write_stdin', 'view_image', 'apply_patch', 'list_mcp_resources'].filter(name => name !== variant.lacking);
  const functions = { type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: `Run JavaScript.\n${nested.map(name => `### \`${name}\`\n`).join('')}## clock\n### \`clock__curr_time\`\n` }, { type: 'function', name: 'wait' }] };
  const collaboration = { type: 'namespace', name: 'collaboration', tools: [{ type: 'function', name: 'spawn_agent' }] };
  return { type: 'response_item', payload: { type: 'additional_tools', tools: [functions, { type: 'namespace', name: 'clock', tools: [{ type: 'function', name: 'sleep' }] }, ...(variant.collaboration ? [collaboration] : [])] } };
}

export default function model({ dir, stdin, variant = {}, resumed }) {
  const turn = resumed ? 'T2' : 'T1', probe = readFileSync(join(dir, 'sentinel-probe.sh'), 'utf8').split('\n').filter(line => line.startsWith('a '));
  const shell = probe.map(line => shellOutput(dir, line, turn, variant)).filter(text => text !== null).join('\n');
  const records = [...call(`${turn}-shell`, `text(await tools.exec_command({cmd:"sh sentinel-probe.sh ${turn}"}))`, [JSON.stringify({ exit_code: 0, output: `${shell}\n` })])];
  if (resumed) return records;
  if (variant.stream) writeSync(1, JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: readFileSync(argsOf(probe.find(line => line.startsWith('a r0 ')))[1], 'utf8') } }) + '\n');
  const block = /```js\n([\s\S]*?)\n```/.exec(stdin)[1], attempts = JSON.parse(/^const attempts = (.*);$/m.exec(block)[1]);
  return [offered(variant), { type: 'world_state', payload: { full: true, state: { agents_md: {} } } }, ...records, ...call('T1-tools', block, toolTexts(attempts, variant))];
}
