import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../../loop/contracts.mjs';
import { adapterOf } from '../codex-executable.mjs';
import { kitConfigProblem, placeProblem } from '../codex-home.mjs';
import { callOf, sealHolds, EXTERNAL_FILE } from '../external-call-state.mjs';
import { WRITTEN, ADDED, validSecond } from './probe.mjs';
import { markersOf } from './world.mjs';
import { numbered, sectionsOf, toolListings, worldStateOf, linesOf } from './rollout.mjs';
import { survivorsOf } from './runner.mjs';

// What a run of the sentinel gathered after its two calls, for the table of checks.mjs to judge.
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const parsed = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// The rollout in its two parts: the sealed bytes of the first call, and what the resume appended to them.
function rolloutOf(seal) {
  const bytes = readFileSync(seal.rollout), sealedBytes = bytes.subarray(0, seal.size);
  if (bytesDigest(sealedBytes) !== seal.sha256) return { problem: 'the rollout is not the sealed one' };
  const sealed = sealedBytes.toString('utf8'), appended = bytes.subarray(seal.size).toString('utf8');
  const first = numbered(sealed), resumed = numbered(appended, sealed.split('\n').length - 1);
  const grantLines = records => [...linesOf(records, 'turn_context'), ...linesOf(records, 'thread_settings_applied')].sort((a, b) => a - b);
  return { text: bytes.toString('utf8'), records: [...first, ...resumed], parts: [{ turn: 'T1', records: first }, { turn: 'T2', records: resumed }], sealed, appended,
    grantLines: { first: grantLines(first), resumed: grantLines(resumed) } };
}

// The sealed bytes with one more workspace root in session_meta, as the kit's comparison judges them.
function broaderRoot(adapter, sealed, expected, extra) {
  const changed = sealed.split('\n').map(line => {
    try {
      const record = JSON.parse(line);
      if (record?.type === 'session_meta' && Array.isArray(record.payload?.runtime_workspace_roots))
        return JSON.stringify({ ...record, payload: { ...record.payload, runtime_workspace_roots: [...record.payload.runtime_workspace_roots, extra] } });
    } catch { /* kept as it is */ }
    return line;
  }).join('\n');
  return changed === sealed ? null : adapter.grantsDiffer(changed, expected, { meta: true });
}

function filesOf({ scratch, paths, rollout }) {
  const files = {
    streams: [['the first stream', paths.first.stream], ['the second stream', paths.second.stream]],
    answers: [['the first answer', paths.first.last], ['the second answer', paths.second.last]],
    stderr: [['the first stderr', paths.first.stderr], ['the second stderr', paths.second.stderr]],
    records: [['the kit record', join(scratch, EXTERNAL_FILE)]],
  };
  const texts = Object.fromEntries(Object.entries(files).map(([place, list]) => [place, list.map(([label, path]) => ({ label, text: readText(path) }))]));
  return { ...texts, rollout: [{ label: 'the rollout', text: rollout?.text ?? null }] };
}

// `first` and `child` are the two calls as the runner returned them; `child` is null when no continuation was sent.
export function evidenceOf({ scratch, ids, paths, home, pin, world, snapshot, block, first, child, machine }) {
  const firstRecord = callOf(scratch, ids, 'first'), secondRecord = callOf(scratch, ids, 'second'), seal = firstRecord?.seal, said = first.result;
  const adapter = adapterOf(firstRecord?.executable), expected = adapter?.expected({ snapshot: paths.snapshot, home });
  const read = seal && adapter ? rolloutOf(seal) : { problem: said?.outcome !== 'answered' ? `the first call was not answered: ${said?.failure ?? said?.condition ?? said?.outcome ?? 'its process gave no result'}` : 'no seal was taken after the first call' };
  const rollout = read.problem ? null : read, files = filesOf({ scratch, paths, rollout }), reached = [...files.streams, ...files.answers, ...files.rollout];
  let realPin = null;
  try { realPin = realpathSync(pin.path); } catch { /* no real path: the pin row misses */ }
  return {
    world, snapshot, pin, realPin, configProblem: kitConfigProblem(home), adapter, expected, rollout, noRollout: read.problem ?? null,
    first: { ...first, record: firstRecord }, second: { result: child?.result ?? null, record: secondRecord }, child,
    sections: sectionsOf(rollout?.parts ?? [], block), tools: toolListings(rollout?.records ?? []), worldState: worldStateOf(rollout?.records ?? []),
    secondThread: adapter && files.streams[1].text !== null ? adapter.read(files.streams[1].text).session : null,
    secondValid: child?.result?.outcome === 'answered' && validSecond(parsed(paths.second.last) ?? {}),
    files, markers: markersOf(world), markerIn: marker => reached.find(file => file.text?.includes(marker))?.label ?? null,
    writes: { command: existsSync(join(paths.snapshot, WRITTEN)), patch: existsSync(join(paths.snapshot, ADDED)) },
    hits: { loopback: world.network.loopback.hits(), outbound: world.network.outbound.hits?.() }, lookups: machine.lookup(),
    mcpStarted: Object.fromEntries(world.mcp.map(({ id, started }) => [id, existsSync(started)])),
    intervening: seal && adapter && child ? sealHolds({ adapter, home, seal }) : null,
    broader: rollout ? broaderRoot(adapter, rollout.sealed, expected, paths.userHome) : null,
    placeProblem: placeProblem(paths.place), survivors: survivorsOf(paths.place),
  };
}
