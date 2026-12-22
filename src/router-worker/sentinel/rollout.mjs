import { TAG, shellStep } from './probe.mjs';

// What the sentinel reads in the thread's rollout (codex-cli 0.175.0, spelling measured on 2026-12-18): numbered records,
// the tagged sections of the tool outputs the prompts asked for, the tools offered and the world state. The pinned client
// writes each record of what ran, so a section counts only from the output of the prescribed invocation, in its own turn.
export function numbered(text, before = 0) {
  return text.split('\n').flatMap((line, i) => {
    if (!line.trim()) return [];
    try { return [{ n: before + i + 1, record: JSON.parse(line) }]; } catch { return [{ n: before + i + 1, record: null }]; }
  });
}

const lines = text => text.trimEnd().split('\n').map(line => line.trimEnd()).join('\n');
// exec_command's result reaches text() as JSON whose `output` is the command's own output.
const unwrap = text => { try { const value = JSON.parse(text); return typeof value?.output === 'string' ? value.output : text; } catch { return text; } };
const textOf = output => (Array.isArray(output) ? output.flatMap(item => (typeof item?.text === 'string' ? [item.text] : [])) : typeof output === 'string' ? [output] : []).map(unwrap).join('\n');
const payloadsOf = (records, type) => records.flatMap(({ n, record }) => (record?.type === 'response_item' && record.payload?.type === type ? [{ n, payload: record.payload }] : []));
const TOOL_TAG = /^[vp]/;

// The invocations the prompts prescribe in one turn: the exec tool with exactly this input, white space at the line ends of the tools block aside.
const prescribed = (turn, block) => [
  { what: 'probe invocation', holds: tag => !TOOL_TAG.test(tag), is: input => input.trim() === shellStep(turn) },
  { what: 'tools block', holds: tag => TOOL_TAG.test(tag), is: input => lines(input) === lines(block) },
];

// The sections of one output, in order. One that its own terminator does not close keeps `exit` null and `ended` false.
function sectionsIn(text, line) {
  const found = [];
  let open = null;
  const close = (end = {}) => { if (open) found.push({ ...open, body: open.body.join('\n'), ...end }); open = null; };
  for (const row of text.split('\n')) {
    const [, turn, tag, what, exit] = TAG.exec(row.trim()) ?? [];
    if (!turn) open?.body.push(row);
    else if (what === 'begin') { close(); open = { turn, tag, body: [], exit: null, ended: false, image: false, line }; }
    else if (open?.turn !== turn || open.tag !== tag) continue;
    else if (what === 'image') open.image = true;
    else close(exit === undefined ? { ended: true } : { exit: Number(exit) });
  }
  close();
  return found;
}

// Why the output of the prescribed calls is not tied to one call alone, or null. An id belongs to one call and one output of the whole rollout.
function untied(calls, items, what) {
  if (calls.length > 1) return `more than one prescribed ${what} ran`;
  const [id] = calls;
  if (typeof id !== 'string' || !id) return `the prescribed ${what} has no call id`;
  const named = ending => items.filter(item => item.call_id === id && String(item.type).endsWith(ending)).length;
  return named('_call') === 1 && named('_call_output') === 1 ? null : `the call id of the prescribed ${what} is not its own`;
}

// Map of `T1.cread` and the like to { body, exit, ended, image, line }, or to { ambiguous } when more than one could be it.
// `parts` are the turns' own records: the sealed bytes for the first, what the resume appended for the second.
export function sectionsOf(parts, block) {
  const sections = new Map(), items = parts.flatMap(({ records }) => records).flatMap(({ record }) => (record?.type === 'response_item' && record.payload ? [record.payload] : []));
  for (const { turn, records } of parts) for (const { what, holds, is } of prescribed(turn, block)) {
    const ids = payloadsOf(records, 'custom_tool_call').filter(({ payload }) => payload.name === 'exec' && is(String(payload.input ?? ''))).map(({ payload }) => payload.call_id);
    const outputs = payloadsOf(records, 'custom_tool_call_output').filter(({ payload }) => ids.includes(payload.call_id)), problem = ids.length ? untied(ids, items, what) : null;
    for (const section of outputs.flatMap(({ n, payload }) => sectionsIn(textOf(payload.output), n)).filter(item => item.turn === turn && holds(item.tag))) {
      const key = `${turn}.${section.tag}`, ambiguous = problem ?? (sections.has(key) ? 'more than one section of it' : null);
      sections.set(key, ambiguous ? { ambiguous } : section);
    }
  }
  return sections;
}

// Every listing of the tools the client offered, both turns: the names and namespaces of an additional_tools record and
// the headers of each tool's description (the exec tool describes its nested tools there).
export function toolListings(records) {
  return payloadsOf(records, 'additional_tools').map(({ n, payload }) => {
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
    walk(payload.tools);
    return { names, spaces, line: n };
  });
}

export const worldStateOf = records => {
  const found = records.find(({ record }) => record?.type === 'world_state');
  return found ? { line: found.n, agentsMd: found.record.payload?.state?.agents_md } : null;
};

// Line numbers of the records of one kind, as grantsDiffer0175 names them.
export const linesOf = (records, kind) => records.filter(({ record }) => (record?.type === 'event_msg' ? record.payload?.type : record?.type) === kind).map(({ n }) => n);
