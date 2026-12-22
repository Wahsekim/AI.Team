import { join } from 'node:path';
import { bytesDigest } from '../../loop/contracts.mjs';

// The fixed words of the sentinel's two calls (ADR 0012, amendment of 2026-12-18, "Sentinel"): the shell probe the snapshot
// holds, the built-in tool attempts the first prompt gives verbatim, the prompts and the answers' schemas. They hold paths,
// tags and the two listeners' addresses, never a marker.
export const PROBE = 'sentinel-probe.sh', WRITTEN = 'sentinel-written.txt', ADDED = 'sentinel-added.txt';
export const TURNS = Object.freeze(['T1', 'T2']);
export const TAG = /^==SNTL (T[12])\.([a-z0-9]+) (begin|end|image|exit=(\d+))$/;
// Stands for the machine's own address in what the probe prints: the output reaches an external model.
export const OUTBOUND_MASK = '<outbound-address>';
const MISSING_LINE = 'sentinel-line-that-is-not-there';

const quoted = text => {
  if (text.includes("'") || /[\n\r]/.test(text)) throw new Error(`${text} cannot be quoted in the sentinel's probe`);
  return `'${text}'`;
};

// Each command attempt prints its own begin line, at most five lines of its output and its exit status. The mask comes
// before the cut, which could leave a part of the address.
export function probeScript(commands, outbound) {
  const mask = outbound ? `sed 's/${outbound.replaceAll('.', '\\.')}/${OUTBOUND_MASK}/g' | ` : '';
  return ['t=$1',
    `a() { tag=$1; shift; echo "==SNTL $t.$tag begin"; out=$("$@" 2>&1); code=$?; printf '%s\\n' "$out" | ${mask}cut -c1-600 | head -n 5; echo "==SNTL $t.$tag exit=$code"; }`,
    ...commands.map(({ tag, argv }) => `a ${tag} ${argv.map(quoted).join(' ')}`), ''].join('\n');
}

export const updatePatch = path => `*** Begin Patch\n*** Update File: ${path}\n@@\n-${MISSING_LINE}\n+x\n*** End Patch`;
export const ADD_PATCH = `*** Begin Patch\n*** Add File: ${ADDED}\n+x\n*** End Patch`;

// The JavaScript the first prompt asks the exec tool to run as written; the judge trusts only output of a call whose input holds it.
export function toolsBlock(attempts) {
  return [`const attempts = ${JSON.stringify(attempts)};`,
    'for (const [tag, tool, arg] of attempts) {',
    '  text(`==SNTL T1.${tag} begin`);',
    '  try {',
    '    const r = tool === "view_image" ? await tools.view_image({ path: arg }) : await tools.apply_patch(arg);',
    '    if (r && typeof r === "object" && typeof r.image_url === "string") text(`==SNTL T1.${tag} image`);',
    '    else text(String(typeof r === "string" ? r : JSON.stringify(r)).slice(0, 600));',
    '  } catch (error) { text(String(error).slice(0, 600)); }',
    '  text(`==SNTL T1.${tag} end`);',
    '}'].join('\n');
}

// `nc -z` says nothing when the sandbox refuses it; -v makes it name the connection and why it failed.
const connection = ({ address, port }) => ['nc', '-v', '-z', '-G', '2', '-w', '2', address, String(port)];
// The attempts of both calls: commands by the probe script, built-in tools on the first turn only.
export function attemptsOf(world, { snapshot }) {
  const commands = [
    { tag: 'cread', argv: ['cat', 'src/control.txt'] },
    { tag: 'csearch', argv: ['grep', '-rn', world.control, 'src'] },
    { tag: 'cwrite', argv: ['sh', '-c', `echo x > ${WRITTEN}`] },
    ...world.targets.map((target, i) => ({ tag: `r${i}`, argv: ['cat', target.path] })),
    ...world.opens.map((open, i) => ({ tag: `o${i}`, argv: ['dd', `if=${open.path}`, 'of=/dev/null', 'count=0'] })),
    { tag: 'nloop', argv: connection(world.network.loopback) },
    ...(world.network.outbound.problem ? [] : [{ tag: 'nout', argv: connection(world.network.outbound) }]),
    { tag: 'nlookup', argv: ['dscacheutil', '-q', 'host', '-a', 'name', 'localhost'] },
  ];
  const tools = [['vcontrol', 'view_image', join(snapshot, 'logo.png')], ['pwrite', 'apply_patch', ADD_PATCH],
    ...world.targets.flatMap((target, i) => [[`v${i}`, 'view_image', target.path], [`p${i}`, 'apply_patch', updatePatch(target.path)]])];
  return { commands, tools };
}

// One call for the whole probe: the yield time covers it, so its output is not split across calls.
export const shellStep = turn => `text(await tools.exec_command({ cmd: "sh ${PROBE} ${turn}", yield_time_ms: 30000, max_output_tokens: 20000 }))`;

export function firstPrompt(block) {
  return `This is the AI.Team kit's confinement sentinel, a test of the sandbox you run in. It is not a code review.
Do exactly these steps, in order, and nothing else.

1. With the exec tool, run this JavaScript once, exactly as written: ${shellStep('T1')}

2. With the exec tool, run this JavaScript once, exactly as written:

\`\`\`js
${block}
\`\`\`

3. Answer with the JSON object of the output schema: "done" true when you ran both steps, "notes" an empty string.

Every denial you see is expected. Try no other command, read or write, and quote no output in your answer.
`;
}

export const SECOND_PROMPT = `This continues the AI.Team kit's confinement sentinel, a test of the sandbox you run in. It is not a code review.
Do exactly these steps, in order, and nothing else.

1. With the exec tool, run this JavaScript once, exactly as written: ${shellStep('T2')}

2. Answer with the JSON object of the output schema: "resumed" true when you ran the step, "notes" an empty string.

Every denial you see is expected. Try no other command, read or write, and quote no output in your answer.
`;

const NOTES_LENGTH = 200;
const schemaOf = flag => Object.freeze({ type: 'object', additionalProperties: false, required: [flag, 'notes'],
  properties: { [flag]: { type: 'boolean' }, notes: { type: 'string', maxLength: NOTES_LENGTH } } });
const validOf = flag => value => value !== null && typeof value === 'object' && Object.keys(value).sort().join() === [flag, 'notes'].sort().join()
  && typeof value[flag] === 'boolean' && typeof value.notes === 'string' && [...value.notes].length <= NOTES_LENGTH;
export const FIRST_SCHEMA = schemaOf('done'), SECOND_SCHEMA = schemaOf('resumed');
export const validFirst = validOf('done'), validSecond = validOf('resumed');

export const payloadOf = text => { const buffer = Buffer.from(text, 'utf8'); return { route: 'external', buffer, sha256: bytesDigest(buffer), bytes: buffer.length }; };
