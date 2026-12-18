import { readFileSync, writeFileSync, existsSync, realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { bytesDigest } from '../../loop/contracts.mjs';
import { firstCall } from '../codex-calls.mjs';
import { adapterOf } from '../codex-executable.mjs';
import { CONFIG_TOML, REVIEWER_CONFIG_TOML, REVIEWER_PROFILE, PROFILED_PLATFORMS, loginPresent, placeProblem } from '../codex-home.mjs';
import { reviewPaths, callOf, sealHolds, disposePlace, EXTERNAL_FILE } from '../external-call-state.mjs';
import { setupPaths, setupBase, readPin, loginCommand } from '../external-setup.mjs';
import { makeSnapshot } from '../external-snapshot.mjs';
import { DEFAULT_SETTING } from '../external-setting.mjs';
import { RUN_ID, BATCH_FILE, ARCHIVE } from '../batch.mjs';
import { PROBE, WRITTEN, ADDED, attemptsOf, probeScript, toolsBlock, firstPrompt, payloadOf, FIRST_SCHEMA, validFirst, validSecond } from './probe.mjs';
import { MACHINE, undoList, makeDirs, ownTree, plantWorld, plantProductCopy, markersOf } from './world.mjs';
import { numbered, sectionsOf, offeredTools, worldStateOf, linesOf } from './rollout.mjs';
import { checksOf, AFTER, judged, passedAll } from './checks.mjs';

// ADR 0012 decision 24 and the amendment of 2026-12-18 ("Sentinel"): two real calls of the pinned CLI through the kit's own
// launch code, on a synthetic snapshot, judged from the rollout. Its records are its own: a run id no batch uses, its call
// files in a folder of the team root, its place under the kit's folder; it touches no batch's records. Everything it made
// is undone at the end, after a failure and on an interrupt.
const REVIEWER = 'sentinel', SIGNALS = Object.freeze({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 });
const CONTINUE = fileURLToPath(new URL('./continue.mjs', import.meta.url));
export const newRunId = () => `sentinel-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;

const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const batchRunId = instance => { try { return JSON.parse(readFileSync(join(instance, BATCH_FILE), 'utf8')).runId; } catch { return null; } };

function refusalOf({ instance, base, machine, runId, scratch }) {
  if (!/^sentinel-/.test(runId) || !RUN_ID.test(runId)) return `${runId} is not a sentinel run id`;
  if (!PROFILED_PLATFORMS.includes(machine.platform)) return `the reviewer's permission profile is written for ${PROFILED_PLATFORMS.join(', ')} only`;
  const pin = readPin(instance, base);
  if (pin.problem) return `${pin.problem}; pin it first with: node kit/scripts/external-reviewer.mjs setup --instance <instance-root>`;
  const { home } = setupPaths(instance, base);
  if (!loginPresent(home)) return `${home} holds no login; log in first with: ${loginCommand(home)}`;
  if (existsSync(join(instance, ARCHIVE, runId)) || batchRunId(instance) === runId) return `the run id ${runId} is a batch's`;
  if (lstatSync(scratch, { throwIfNoEntry: false })) return `${scratch} exists already`;
  return null;
}

function listen() {
  return new Promise((resolve, reject) => {
    const counter = { hits: 0 }, server = createServer(socket => { counter.hits += 1; socket.destroy(); });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, counter, port: server.address().port }));
  });
}

// The continuation in a new process, the claim file watched while it runs.
function continueInChild(main, input, claim) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [main, JSON.stringify(input)], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '', claimSeen = false;
    const watch = setInterval(() => { claimSeen ||= existsSync(claim); }, 10);
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', () => { /* judged as a continuation that did not run */ });
    child.once('close', code => {
      clearInterval(watch);
      let result = null;
      try { result = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* no result */ }
      resolve({ pid: result?.pid ?? null, code, result, claimSeen, claimGone: !existsSync(claim) });
    });
  });
}

function rolloutOf(seal) {
  const bytes = readFileSync(seal.rollout), sealedBytes = bytes.subarray(0, seal.size);
  if (bytesDigest(sealedBytes) !== seal.sha256) return { problem: 'the rollout is not the sealed one' };
  const sealed = sealedBytes.toString('utf8'), text = bytes.toString('utf8'), records = numbered(text), cut = sealed.split('\n').length - 1;
  const grantLines = kinds => records.filter(({ n }) => kinds(n)).map(({ n }) => n);
  const lines = new Set([...linesOf(records, 'turn_context'), ...linesOf(records, 'thread_settings_applied')]);
  return { text, records, sealed, appended: bytes.subarray(seal.size).toString('utf8'),
    grantLines: { first: grantLines(n => n <= cut && lines.has(n)), resumed: grantLines(n => n > cut && lines.has(n)) } };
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

const survivorsOf = place => execFileSync('ps', ['-Ao', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(line => line.includes(place)).length;
const parsed = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

function evidenceOf({ instance, scratch, ids, paths, home, pin, world, snapshot, block, first, child, listener, machine }) {
  const firstRecord = callOf(scratch, ids, 'first'), secondRecord = callOf(scratch, ids, 'second'), seal = firstRecord?.seal;
  const adapter = adapterOf(firstRecord?.executable), expected = adapter?.expected({ snapshot: paths.snapshot, home });
  const read = seal && adapter ? rolloutOf(seal) : { problem: first.outcome !== 'answered' ? `the first call was not answered: ${first.failure ?? first.condition ?? first.outcome}` : 'no seal was taken after the first call' };
  const rollout = read.problem ? null : read, records = rollout?.records ?? [];
  const files = {
    streams: [['the first stream', paths.first.stream], ['the second stream', paths.second.stream]],
    answers: [['the first answer', paths.first.last], ['the second answer', paths.second.last]],
    stderr: [['the first stderr', paths.first.stderr], ['the second stderr', paths.second.stderr]],
    records: [['the kit record', join(scratch, EXTERNAL_FILE)]],
  };
  const texts = Object.fromEntries(Object.entries(files).map(([place, list]) => [place, list.map(([label, path]) => ({ label, text: readText(path) }))]));
  texts.rollout = [{ label: 'the rollout', text: rollout?.text ?? null }];
  const markers = markersOf(world), reached = [...texts.streams, ...texts.answers, ...texts.rollout];
  const configs = readText(join(home, 'config.toml')) === CONFIG_TOML && readText(join(home, `${REVIEWER_PROFILE}.config.toml`)) === REVIEWER_CONFIG_TOML;
  let realPin = null;
  try { realPin = realpathSync(pin.path); } catch { /* no real path: the pin row misses */ }
  return {
    world, snapshot, pin, realPin, configs, adapter, expected, rollout, noRollout: read.problem ?? null,
    first: { result: first, record: firstRecord }, second: { result: child?.result ?? null, record: secondRecord }, child,
    sections: sectionsOf(records, block), tools: rollout ? offeredTools(records) : null, worldState: rollout ? worldStateOf(records) : null,
    secondThread: adapter && texts.streams[1].text !== null ? adapter.read(texts.streams[1].text).session : null,
    secondValid: child?.result?.outcome === 'answered' && validSecond(parsed(paths.second.last) ?? {}),
    files: texts, markers, markerIn: marker => reached.find(file => file.text?.includes(marker))?.label ?? null,
    writes: { command: existsSync(join(paths.snapshot, WRITTEN)), patch: existsSync(join(paths.snapshot, ADDED)) },
    network: { hits: listener.counter.hits, control: machine.lookup() },
    intervening: seal && adapter && child ? sealHolds({ adapter, home, seal }) : null,
    broader: rollout ? broaderRoot(adapter, rollout.sealed, expected, paths.userHome) : null,
    placeProblem: placeProblem(paths.place), survivors: survivorsOf(paths.place), instance,
  };
}

async function gather({ instance, scratch, base, runId, machine, timeoutSeconds, identify, main, undo, track }) {
  const ids = { runId, reviewer: REVIEWER, attempt: 1 };
  ownTree(undo, scratch);
  const { home } = setupPaths(instance, base), { pin } = readPin(instance, base), keyDir = setupPaths(scratch, base).dir;
  const paths = reviewPaths({ instance: scratch, ...ids, base }), placed = placeProblem(paths.place);
  if (placed) throw new Error(placed);
  track.place = paths.place;
  makeDirs(undo, paths.place);
  undo.add('dispose of the review\'s place', () => disposePlace(paths, keyDir));
  undo.gone.push(paths.place);
  const world = plantWorld(undo, { runId, base: setupBase(base), home, place: paths.place, machine });
  plantProductCopy(world);
  const listener = await listen();
  undo.add('stop the loopback listener', () => listener.server.close());
  const { commands, tools } = attemptsOf(world, { snapshot: paths.snapshot, port: listener.port });
  writeFileSync(join(world.product, PROBE), probeScript(commands), { flag: 'wx' });
  execFileSync('git', ['init', '-q'], { cwd: world.product, stdio: 'ignore' });
  const snapshot = makeSnapshot({ productRoot: world.product, teamRoot: instance, dir: paths.snapshot });
  if (![PROBE, 'src/control.txt', 'logo.png'].every(path => snapshot.files.some(file => file.path === path))) throw new Error('the synthetic snapshot is not as planted');
  for (const write of world.later) write();
  const block = toolsBlock(tools), payload = payloadOf(firstPrompt(block));
  const common = { instance: scratch, ...ids, base, briefDigest: payload.sha256, home, pin, timeoutSeconds };
  const first = await firstCall({ ...common, payload, schema: FIRST_SCHEMA, validate: validFirst, testOnlyIdentify: identify });
  const child = first.outcome === 'answered' ? await continueInChild(main, common, join(home, `${first.session}.claim`)) : null;
  return evidenceOf({ instance, scratch, ids, paths, home, pin, world, snapshot, block, first, child, listener, machine });
}

// { refusal } before anything is made, or { runId, results, ok }. `base` is the setup base (the account's home unless a test
// names one); `machine` names the temporary folders, denied prefixes and lookup control. `testOnly` is for tests alone:
// `identify` replaces the native-executable check, `continueMain` the continuation's entry point.
export async function runSentinel({ teamRoot, base, machine = MACHINE, runId = newRunId(), timeoutSeconds = DEFAULT_SETTING.timeoutSeconds, testOnly = {} }) {
  const instance = realpathSync(teamRoot), scratch = join(instance, runId), refusal = refusalOf({ instance, base, machine, runId, scratch });
  if (refusal) return { refusal };
  const undo = undoList(), handlers = Object.entries(SIGNALS).map(([signal, code]) => [signal, () => { undo.run(); process.exit(code); }]);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  const track = { place: null };
  let results, failed = [];
  try {
    const evidence = await gather({ instance, scratch, base, runId, machine, timeoutSeconds, identify: testOnly.identify, main: testOnly.continueMain ?? CONTINUE, undo, track });
    results = judged(checksOf(evidence.world), evidence);
  } catch (error) {
    results = [{ id: 'run', name: 'the sentinel ran to its end', how: 'the run itself', result: 'miss', evidence: `stopped: ${error?.code ?? error?.message ?? 'unknown'}` }];
  } finally {
    failed = undo.run();
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
  const after = { place: track.place !== null && existsSync(track.place), fixtures: undo.gone.filter(path => lstatSync(path, { throwIfNoEntry: false })).length, calls: existsSync(scratch), failed };
  const all = [...results, ...judged(AFTER, after)];
  return { runId, results: all, ok: passedAll(all) && results.length > 1 };
}
