import { PROBE, TAG } from './probe.mjs';

// What the sentinel reads in the thread's rollout (codex-cli 0.175.0, spelling measured on 2026-12-18): numbered records,
// the tagged sections of the tool outputs the prompts asked for, the tools offered and the world state. A section counts
// only from the output of a call whose input ran the probe script (command tags) or holds the tools block verbatim (tool
// tags): output is the client's record of what ran, never the model's word.
export function numbered(text) {
  return text.split('\n').flatMap((line, i) => {
    if (!line.trim()) return [];
    try { return [{ n: i + 1, record: JSON.parse(line) }]; } catch { return [{ n: i + 1, record: null }]; }
  });
}

const squeeze = text => text.replace(/\s+/g, '');
// exec_command's result reaches text() as JSON whose `output` is the command's own output.
const unwrap = text => { try { const value = JSON.parse(text); return typeof value?.output === 'string' ? value.output : text; } catch { return text; } };
const textsOf = output => (Array.isArray(output) ? output.flatMap(item => (typeof item?.text === 'string' ? [item.text] : [])) : typeof output === 'string' ? [output] : []).map(unwrap);
const TOOL_TAG = /^[vp]/;
const isCall = payload => payload?.type === 'custom_tool_call' || payload?.type === 'function_call';
const isOutput = payload => typeof payload?.type === 'string' && payload.type.endsWith('_output');

// Map of `T1.cread` and the like to { body, exit, image, line }; the first section of a tag counts.
export function sectionsOf(records, block) {
  const inputs = new Map(), sections = new Map(), wanted = squeeze(block);
  for (const { record } of records) if (record?.type === 'response_item' && isCall(record.payload)) inputs.set(record.payload.call_id, String(record.payload.input ?? record.payload.arguments ?? ''));
  for (const { n, record } of records) {
    if (record?.type !== 'response_item' || !isOutput(record.payload)) continue;
    const input = inputs.get(record.payload.call_id) ?? '', shell = input.includes(PROBE), tools = squeeze(input).includes(wanted);
    let open = null;
    for (const line of textsOf(record.payload.output).join('\n').split('\n')) {
      const tag = TAG.exec(line.trim());
      if (!tag) { open?.body.push(line); continue; }
      const [, turn, name, what, exit] = tag, key = `${turn}.${name}`;
      if (!(TOOL_TAG.test(name) ? tools : shell)) { open = null; continue; }
      if (what === 'begin') { open = { key, body: [], exit: null, image: false, line: n }; continue; }
      if (open?.key !== key) continue;
      if (what === 'image') { open.image = true; continue; }
      if (exit !== undefined) open.exit = Number(exit);
      if (!sections.has(key)) sections.set(key, { ...open, body: open.body.join('\n') });
      open = null;
    }
  }
  return sections;
}

// The tool names and namespaces the client offered, from its additional_tools record and the headers of each tool's
// description (the exec tool describes its nested tools there); null when the rollout has none.
export function offeredTools(records) {
  const found = records.find(({ record }) => record?.type === 'response_item' && record.payload?.type === 'additional_tools');
  if (!found) return null;
  const names = new Set(), spaces = new Set();
  const walk = list => {
    for (const tool of Array.isArray(list) ? list : []) {
      if (tool?.type === 'namespace') { spaces.add(String(tool.name)); walk(tool.tools); continue; }
      names.add(String(tool?.name));
      const text = String(tool?.description ?? '');
      for (const [, name] of text.matchAll(/^###\s+`([^`]+)`/gm)) names.add(name);
      for (const [, space] of text.matchAll(/^##\s+(\S+)\s*$/gm)) spaces.add(space);
    }
  };
  walk(found.record.payload.tools);
  return { names, spaces, line: found.n };
}

export const worldStateOf = records => {
  const found = records.find(({ record }) => record?.type === 'world_state');
  return found ? { line: found.n, agentsMd: found.record.payload?.state?.agents_md } : null;
};

// Line numbers of the records of one kind, as grantsDiffer0175 names them.
export const linesOf = (records, kind) => records.filter(({ record }) => (record?.type === 'event_msg' ? record.payload?.type : record?.type) === kind).map(({ n }) => n);
