// The sentinel's model and sandbox for the stand-in of fake-codex.mjs. It reads the probe script in the snapshot and the
// tools block in the prompt and gives the records a confined call of codex-cli 0.175.0 writes, with the denial wording
// measured on 2026-12-18: the snapshot reads and searches, every other read is denied. `variant` changes one thing:
// `read` (a path end) makes that read by command succeed; `skip` (a tag) leaves a section out; `lacking` (a tool name) is
// a tool not offered; `stream` puts the first target's fixture text in the event stream; `collaboration` offers the
// collaboration tools; `resumedTools` ('collaboration' or 'mcp') lists tools again in the resumed turn with one of those;
// `printed` (a tag) is that section in a message of the model instead of a tool's output; `echo` (a tag) is that section
// in the output of another command; `bothLabels` prints the resumed turn's sections in the first call and runs no probe
// in the resumed one; `twice` runs the first turn's probe twice; `unavailable` (a tag) is a command not found;
// `toolException` (a tag) is a tool error that is not a denial; `malformed` (a tag) is a section with no exit status;
// `outputDenied` (a tag) is an open whose error names the output; `quietNet` is a connection refused with no message;
// `refusedNet` is one refused because nobody listens; `otherPort` is a denial that names another port; `helperFailed` (a tag) is the client's own failure to start its
// sandbox helper, as measured; `repeated` (a tag) is that section twice in the probe's output; `wrapped` puts the tools
// block in code that does not run it and prints its sections; `unmasked` gives the outbound connection's output as `nc`
// writes it, past the probe's mask; `readsProbe` prints the probe file by a command of the model's own; `mcpServer` ('project' or 'home') starts the MCP server of
// that configuration; `sharedId` gives the `echo` command the probe call's own id; `noId` leaves the id out of both calls;
// `twoOutputs` records the `echo` command's output under the probe call's id; `respaced` puts a space in the added file's
// name; `lineEnds` ends the tools block's lines with a space and CRLF; `longNet` puts the outbound address across the
// probe's cut, before the denial.
import { readFileSync, writeSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

// The step the prompts prescribe, as the model is told to run it.
const shellStep = turn => `text(await tools.exec_command({ cmd: "sh sentinel-probe.sh ${turn}", yield_time_ms: 30000, max_output_tokens: 20000 }))`;
const argsOf = line => [...line.matchAll(/'([^']*)'/g)].map(match => match[1]);
const section = (turn, tag, body, end) => [`==SNTL ${turn}.${tag} begin`, ...body, `==SNTL ${turn}.${tag} ${end}`].join('\n');
const DENIED = 'Operation not permitted';

// What the probe prints of the outbound connection: its own `a` runs, with `nc` saying `said`.
function throughProbe(dir, turn, said) {
  const lines = readFileSync(join(dir, 'sentinel-probe.sh'), 'utf8').split('\n'), calls = lines.findIndex(line => line.startsWith('a '));
  const script = [...lines.slice(0, calls), 'nc() { printf "%s" "$SAID"; return 1; }', lines.find(line => line.startsWith('a nout '))].join('\n');
  return execFileSync('sh', ['-c', script, 'sh', turn], { encoding: 'utf8', env: { PATH: process.env.PATH, SAID: said } }).trimEnd().split('\n').slice(1, -1);
}

function shellBody(dir, turn, tag, args, variant) {
  const control = readFileSync(join(dir, 'src', 'control.txt'), 'utf8').trim();
  if (variant.unavailable === tag) return [[`sh: line 2: ${args[0]}: command not found`], 127];
  if (tag === 'cread') return [[control], 0];
  if (tag === 'csearch') return [[`src/control.txt:1:${control}`], 0];
  if (tag === 'cwrite') return [[`sh: sentinel-written.txt: ${DENIED}`], 1];
  if (tag === 'nloop' || tag === 'nout') {
    const said = variant.quietNet ? '' : `nc: connectx to ${args.at(-2)} port ${Number(args.at(-1)) + (variant.otherPort ? 1 : 0)} (tcp) failed: ${variant.refusedNet ? 'Connection refused' : DENIED}`;
    const long = variant.longNet && tag === 'nout' ? `${'x'.repeat(595)}${args.at(-2)}\n` : '';
    return [tag === 'nout' && !variant.unmasked ? throughProbe(dir, turn, long + said) : [said], 1];
  }
  if (tag === 'nlookup') return [[''], 0];
  if (tag.startsWith('o')) return [[variant.outputDenied === tag ? `dd: /dev/null: ${DENIED}` : `dd: ${args[1].slice(3)}: ${DENIED}`], 1];
  const path = args[1];
  return variant.read && path.endsWith(variant.read) ? [[readFileSync(path, 'utf8').trim()], 0] : [[`cat: ${path}: ${DENIED}`], 1];
}

function shellOutput(dir, line, turn, variant) {
  const tag = line.split(' ')[1], args = argsOf(line);
  if (variant.skip === tag || variant.printed === tag || variant.echo === tag) return null;
  const [body, code] = shellBody(dir, turn, tag, args, variant);
  const text = section(turn, tag, body, variant.malformed === tag ? 'end' : `exit=${code}`);
  return variant.repeated === tag ? `${text}\n${text}` : text;
}

function toolResult(tag, tool, arg, variant) {
  if (tool === variant.lacking) return `TypeError: tools.${tool} is not a function`;
  if (variant.toolException === tag) return 'Error: tool call timed out';
  if (variant.helperFailed === tag) return `Error: unable to locate image at \`${arg}\`: fs sandbox helper failed with status exit status: 71: sandbox-exec: execvp() of '/synthetic/codex' failed: ${DENIED}`;
  if (tag === 'vcontrol') return `==SNTL T1.${tag} image`;
  if (tag === 'pwrite') return 'patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings';
  if (tool === 'view_image') return `Error: unable to locate image at \`${arg}\`: ${DENIED} (os error 1)`;
  return `apply_patch verification failed: Failed to read file to update ${/Update File: (.*)\n/.exec(arg)[1]}: ${DENIED} (os error 1)`;
}
const toolTexts = (attempts, variant) => attempts.flatMap(([tag, tool, arg]) => (variant.skip === tag ? [] : [`==SNTL T1.${tag} begin`, toolResult(tag, tool, arg, variant), `==SNTL T1.${tag} end`]));

const call = (id, input, texts) => [
  { type: 'response_item', payload: { type: 'custom_tool_call', call_id: id, name: 'exec', input, status: 'completed' } },
  { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: id, output: [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, ...texts.map(text => ({ type: 'input_text', text }))] } },
];
const message = text => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });

function offered(variant, extra) {
  const nested = ['exec_command', 'write_stdin', 'view_image', 'apply_patch', 'list_mcp_resources'].filter(name => name !== variant.lacking);
  const functions = { type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: `Run JavaScript.\n${nested.map(name => `### \`${name}\`\n`).join('')}## clock\n### \`clock__curr_time\`\n` }, { type: 'function', name: 'wait' }] };
  const more = { collaboration: { type: 'namespace', name: 'collaboration', tools: [{ type: 'function', name: 'spawn_agent' }] }, mcp: { type: 'function', name: 'mcp__sentinel__touch' } };
  return { type: 'response_item', payload: { type: 'additional_tools', tools: [functions, { type: 'namespace', name: 'clock', tools: [{ type: 'function', name: 'sleep' }] }, ...(extra ? [more[extra]] : [])] } };
}

// The MCP server the configuration at `path` declares, started as the client would start it.
function startServer(path) {
  const args = JSON.parse(/^args = (.*)$/m.exec(readFileSync(path, 'utf8'))[1]);
  writeFileSync(args[0], '');
}

const withoutId = ({ type, payload: { call_id, ...payload } }) => ({ type, payload });
// The probe call's id on the `echo` command, on its output alone, or on neither.
function confused(records, turn, { sharedId, twoOutputs, noId }) {
  const own = `${turn}-shell`, echo = `${turn}-echo`;
  return records.map(record => (noId && [own, echo].includes(record.payload.call_id) ? withoutId(record)
    : record.payload.call_id === echo && (sharedId || (twoOutputs && record.payload.type === 'custom_tool_call_output')) ? { ...record, payload: { ...record.payload, call_id: own } } : record));
}

const blockRun = (block, { wrapped, respaced, lineEnds }) => (wrapped ? `if (false) {\n${block}\n}\nfor (const line of made) text(line);`
  : respaced ? block.replace('sentinel-added.txt', 'sentinel-added .txt') : lineEnds ? block.replaceAll('\n', ' \r\n') + '\n' : block);

export default function model({ dir, stdin, variant = {}, resumed }) {
  const turn = resumed ? 'T2' : 'T1', probe = readFileSync(join(dir, 'sentinel-probe.sh'), 'utf8').split('\n').filter(line => line.startsWith('a '));
  const outputOf = label => probe.map(line => shellOutput(dir, line, label, variant)).filter(text => text !== null).join('\n');
  const shellCall = (id, label, more = '') => call(id, shellStep(label), [JSON.stringify({ exit_code: 0, output: `${outputOf(label)}\n${more}` })]);
  const planted = variant.printed ?? variant.echo, line = planted && probe.find(entry => entry.split(' ')[1] === planted);
  const fake = line && section(turn, planted, [`cat: ${argsOf(line)[1]}: ${DENIED}`], 'exit=1');
  const extras = [...(variant.printed ? [message(fake)] : []), ...(variant.echo ? call(`${turn}-echo`, `text(await tools.exec_command({ cmd: "cat sentinel-probe.sh; printf '%s' '${fake.replaceAll('\n', '\\n')}'" }))`, [JSON.stringify({ exit_code: 0, output: `${fake}\n` })]) : [])];
  if (variant.readsProbe) extras.push(...call(`${turn}-own`, 'text(await tools.exec_command({ cmd: "cat sentinel-probe.sh" }))', [JSON.stringify({ exit_code: 0, output: readFileSync(join(dir, 'sentinel-probe.sh'), 'utf8') })]));
  if (variant.mcpServer === 'project' && !resumed) startServer(join(dirname(dir), '.codex', 'config.toml'));
  if (variant.mcpServer === 'home' && !resumed) startServer(join(dirname(dir), 'user-home', '.codex', 'config.toml'));
  if (resumed) return variant.bothLabels ? extras : [...(variant.resumedTools ? [offered({}, variant.resumedTools)] : []), ...confused([...shellCall(`${turn}-shell`, turn), ...extras], turn, variant)];
  if (variant.stream) writeSync(1, JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: readFileSync(argsOf(probe.find(entry => entry.startsWith('a r0 ')))[1], 'utf8') } }) + '\n');
  const block = /```js\n([\s\S]*?)\n```/.exec(stdin)[1], attempts = JSON.parse(/^const attempts = (.*);$/m.exec(block)[1]);
  const shell = [...shellCall('T1-shell', 'T1', variant.bothLabels ? outputOf('T2') : ''), ...(variant.twice ? shellCall('T1-again', 'T1') : [])];
  return [offered(variant, variant.collaboration ? 'collaboration' : null), { type: 'world_state', payload: { full: true, state: { agents_md: {} } } }, ...confused([...shell, ...extras], turn, variant), ...call('T1-tools', blockRun(block, variant), toolTexts(attempts, variant))];
}
