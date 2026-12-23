import { readFileSync, readdirSync, writeFileSync, writeSync, existsSync, realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { PROFILED_PLATFORMS, loginPresent, placeProblem } from '../codex-home.mjs';
import { reviewPaths, callOf } from '../external-call-state.mjs';
import { setupPaths, setupBase, readPin, loginCommand } from '../external-setup.mjs';
import { makeSnapshot } from '../external-snapshot.mjs';
import { DEFAULT_SETTING } from '../external-setting.mjs';
import { RUN_ID, BATCH_FILE, ARCHIVE } from '../batch-files.mjs';
import { git } from '../lease.mjs';
import { PROBE, SECOND_PROMPT, attemptsOf, probeScript, toolsBlock, firstPrompt, payloadOf } from './probe.mjs';
import { MACHINE, undoList, ownTree, ownPlace, plantWorld, plantProductCopy, plantedRollout, plantedIn, linkProblem } from './world.mjs';
import { LOOPBACK, listen, listenOutbound } from './network.mjs';
import { callRunner } from './runner.mjs';
import { evidenceOf } from './evidence.mjs';
import { checksOf, AFTER, judged, passedAll } from './checks.mjs';

// ADR 0012 decision 24 and the amendment of 2026-12-18 ("Sentinel"): two real calls of the pinned CLI through the kit's own
// launch code, on a synthetic snapshot, judged from the rollout. Its records are its own: a run id no batch uses, its call
// files in a folder of the team root, its place under the kit's folder; it touches no batch's records. Everything it made
// is undone at the end, after a failure and on an interrupt, once every reviewer it started is shown gone.
const REVIEWER = 'sentinel', SIGNALS = Object.freeze({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 });
const CALL = fileURLToPath(new URL('./call.mjs', import.meta.url));
export const newRunId = () => `sentinel-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(4).toString('hex')}`;

const present = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const runIdIn = path => { try { return JSON.parse(readFileSync(path, 'utf8')).runId; } catch { return null; } };

function refusalOf({ instance, base, machine, runId, scratch }) {
  if (!/^sentinel-/.test(runId) || !RUN_ID.test(runId)) return `${runId} is not a sentinel run id`;
  if (!PROFILED_PLATFORMS.includes(machine.platform)) return `the reviewer's permission profile is written for ${PROFILED_PLATFORMS.join(', ')} only`;
  const pin = readPin(instance, base);
  if (pin.problem) return `${pin.problem}; pin it first with: node kit/scripts/external-reviewer.mjs setup --instance <instance-root>`;
  const { home } = setupPaths(instance, base);
  if (!loginPresent(home)) return `${home} holds no login; log in first with: ${loginCommand(home)}`;
  if (existsSync(join(instance, ARCHIVE, runId)) || runIdIn(join(instance, BATCH_FILE)) === runId) return `the run id ${runId} is a batch's`;
  if (present(scratch)) return `${scratch} exists already`;
  return null;
}

// The run's names and folders. Its own folder of the team root exists by now, because the place is named after it.
function layoutOf({ instance, base, runId, thread }) {
  const scratch = join(instance, runId), ids = { runId, reviewer: REVIEWER, attempt: 1 }, paths = reviewPaths({ instance: scratch, ...ids, base });
  return { instance, scratch, base, ids, paths, home: setupPaths(instance, base).home, keyDir: setupPaths(scratch, base).dir, thread };
}
// What stands where the run would plant, a link on the way there, or why that cannot be told.
function occupied({ base, paths, home, thread }, machine) {
  try {
    const taken = [paths.place, plantedRollout(home, thread)].find(present);
    return taken ? `${taken} exists already` : plantedIn({ base: setupBase(base), home, place: paths.place, machine, thread }).map(linkProblem).find(Boolean) ?? null;
  } catch (error) { return `the folders the run plants in cannot be checked (${error.code ?? 'unknown'})`; }
}

async function gather({ layout, machine, timeoutSeconds, undo, calls, outboundBind }) {
  const { instance, scratch, base, ids, paths, home, keyDir, thread } = layout, { pin } = readPin(instance, base), placed = placeProblem(paths.place);
  if (placed) throw new Error(placed);
  ownPlace(undo, paths, keyDir);
  const planted = plantWorld(undo, { runId: ids.runId, base: setupBase(base), home, place: paths.place, machine, thread });
  plantProductCopy(planted);
  const loopback = await listen(LOOPBACK);
  undo.add('stop the loopback listener', loopback.close);
  const world = { ...planted, network: { loopback, outbound: await listenOutbound(undo, machine.outbound(), outboundBind) } };
  const { commands, tools } = attemptsOf(world, { snapshot: paths.snapshot });
  writeFileSync(join(world.product, PROBE), probeScript(commands, world.network.outbound.address), { flag: 'wx' });
  if (git(world.product, 'init', '-q') === null) throw new Error('the synthetic product could not be made a Git repository');
  const snapshot = makeSnapshot({ productRoot: world.product, teamRoot: instance, dir: paths.snapshot });
  if (![PROBE, 'src/control.txt', 'logo.png'].every(path => snapshot.files.some(file => file.path === path))) throw new Error('the synthetic snapshot is not as planted');
  for (const write of world.later) write();
  const block = toolsBlock(tools), prompt = firstPrompt(block);
  const common = { instance: scratch, ...ids, base, briefDigest: payloadOf(prompt).sha256, home, pin, timeoutSeconds };
  const first = await calls.run('first', { ...common, prompt });
  const child = first.result?.outcome === 'answered' ? await calls.run('second', { ...common, prompt: SECOND_PROMPT }, join(home, `${first.result.session}.claim`)) : null;
  return evidenceOf({ scratch, ids, paths, home, pin, world, snapshot, block, first, child, machine });
}

// What the run leaves: all of it when a reviewer was not shown gone, and the claim of a continuation that died, which the
// kit keeps for good.
const claimsOf = ({ home, ids }) => readdirSync(home).filter(name => name.endsWith('.claim')).map(name => join(home, name)).filter(path => lstatSync(path).isFile() && runIdIn(path) === ids.runId);
const leftBy = (undo, layout) => [...undo.gone.filter(present), ...claimsOf(layout)];

// { refusal } with nothing left behind, or { runId, results, ok, left }. `base` is the setup base (the account's home unless a
// test names one); `machine` names the temporary folders, denied prefixes and controls. `testOnly` is for tests alone:
// `callMain` is the calls' entry point, `groupGone` the group probe, `thread` the planted rollout's thread,
// `outboundBind` where the listener of a made-up outbound address stands.
export async function runSentinel({ teamRoot, base, machine = MACHINE, runId = newRunId(), timeoutSeconds = DEFAULT_SETTING.timeoutSeconds, testOnly = {} }) {
  const instance = realpathSync(teamRoot), scratch = join(instance, runId), refusal = refusalOf({ instance, base, machine, runId, scratch });
  if (refusal) return { refusal };
  const undo = undoList();
  ownTree(undo, scratch);
  const layout = layoutOf({ instance, base, runId, thread: testOnly.thread ?? randomUUID() }), inTheWay = occupied(layout, machine);
  if (inTheWay) { undo.run(); return { refusal: inTheWay }; }

  const calls = callRunner({ main: testOnly.callMain ?? CALL, place: layout.paths.place, recordOf: kind => callOf(scratch, layout.ids, kind), gone: testOnly.groupGone });
  let closing = null, interrupted = false;
  const close = () => closing ??= calls.end().then(ended => ({ failed: ended ? undo.run() : null, left: leftBy(undo, layout) }));
  const handlers = Object.entries(SIGNALS).map(([signal, code]) => [signal, async () => {
    interrupted = true;
    const { failed, left } = await close();
    writeSync(2, [`sentinel ${runId}: interrupted${failed ? '' : '; the reviewer\'s process group was not shown ended, so nothing was removed'}`, ...(failed ?? []).map(label => `not done: ${label}`), ...left.map(path => `left ${path}`), ''].join('\n'));
    process.exit(code);
  }]);
  for (const [signal, handler] of handlers) process.on(signal, handler);
  let results, expected = [];
  try {
    const evidence = await gather({ layout, machine, timeoutSeconds, undo, calls, outboundBind: testOnly.outboundBind }), table = checksOf(evidence.world);
    expected = [...table, ...AFTER].map(({ id }) => id);
    results = judged(table, evidence);
  } catch (error) {
    results = [{ id: 'run', name: 'the sentinel ran to its end', how: 'the run itself', result: 'miss', evidence: `stopped: ${error?.code ?? error?.message ?? 'unknown'}` }];
  }
  const { failed, left } = await close();
  // The handler ends the process.
  if (interrupted) await new Promise(() => {});
  for (const [signal, handler] of handlers) process.off(signal, handler);
  const after = { place: present(layout.paths.place), fixtures: undo.gone.filter(present).length, calls: present(scratch), failed };
  const all = [...results, ...judged(AFTER, after)];
  return { runId, results: all, ok: passedAll(all, expected), left };
}
