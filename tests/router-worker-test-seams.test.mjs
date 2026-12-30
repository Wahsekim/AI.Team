// The external reviewer's test seams (ADR 0012 decisions 17 to 19): tests may replace the setting, the setup base (also
// disposal's), the running platform, the native-executable check and the process supervision. No production caller
// passes one: the lines of src/ that name a seam are the definitions and pass-throughs below, and no line of scripts/ names one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ALLOWED = [
  ['src/router-worker/smoke-plan.mjs', 'export function planSmoke({ instance, command, sensitive = [], now = new Date(), testOnlyBase, testOnlyIdentify, testOnlyPlatform }) {'],
  ['src/router-worker/smoke-plan.mjs', 'externalReady(instance, testOnlyBase, testOnlyIdentify, testOnlyPlatform);'],
  ['src/router-worker/review-route.mjs', '// so that two commands never route at once. `testOnly` is for tests alone: `setting` replaces the frozen one, `base` is the setup base, `platform` the running one, and'],
  ['src/router-worker/review-route.mjs', 'const settingOf = (batch, testOnly) => {'],
  ['src/router-worker/review-route.mjs', 'if (!testOnly.setting) return routedSetting(batch.externalReviewer);'],
  ['src/router-worker/review-route.mjs', 'return testOnly.setting.enabled === true && testOnly.setting.released === true ? testOnly.setting : null;'],
  ['src/router-worker/review-route.mjs', 'const { instance, reviewer, setting, batch, testOnly } = route;'],
  ['src/router-worker/review-route.mjs', 'const pin = readPin(instance, testOnly.base);'],
  ['src/router-worker/review-route.mjs', 'try { login = loginPresent(setupPaths(instance, testOnly.base).home); } catch { /* an unreadable home holds no usable login */ }'],
  ['src/router-worker/review-route.mjs', 'const { instance, batch, reviewer, setting, testOnly } = route;'],
  ['src/router-worker/review-route.mjs', 'return { instance, runId: batch.runId, reviewer, attempt: brief.attempt, base: testOnly.base, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin,'],
  ['src/router-worker/review-route.mjs', 'sealedPayload: (part ?? manifest)?.payload, retryProblem: () => platformProblem(testOnly.platform) ?? snapshotProblem(route, brief, manifest),'],
  ['src/router-worker/review-route.mjs', 'testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process };'],
  ['src/router-worker/review-route.mjs', 'const paths = reviewPaths({ instance: route.instance, ...idsOf(route, brief), base: route.testOnly.base });'],
  ['src/router-worker/review-route.mjs', 'const paths = reviewPaths({ instance: route.instance, ...idsOf(route, brief), base: route.testOnly.base });'],
  ['src/router-worker/review-route.mjs', 'const claim = { seq: 1, route: \'external\', provider: \'codex\', briefDigest: brief.briefDigest, claimedAt: now(), setupBase: setupBase(route.testOnly.base) };'],
  ['src/router-worker/review-route.mjs', 'export async function routeBrief({ teamRoot, instanceRoot, reviewer, tickets = [], dispatch = false, testOnly = {} }) {'],
  ['src/router-worker/review-route.mjs', 'const setting = instance && batch ? settingOf(batch, testOnly) : null;'],
  ['src/router-worker/review-route.mjs', 'const context = { teamRoot, instanceRoot, instance, batch, reviewer, setting, testOnly, product: batch.productRoot };'],
  ['src/router-worker/review-external.mjs', '// finding is continued once with its own findings, and the answers are judged as one. `testOnly` is for tests alone, as routeBrief takes it.'],
  ['src/router-worker/review-external.mjs', 'const settingOf = (batch, testOnly) => {'],
  ['src/router-worker/review-external.mjs', 'if (!testOnly.setting) return routedSetting(batch.externalReviewer);'],
  ['src/router-worker/review-external.mjs', 'return testOnly.setting.enabled === true && testOnly.setting.released === true ? testOnly.setting : null;'],
  ['src/router-worker/review-external.mjs', 'async function continued({ external, split, options, objection, objected, messages, testOnly }) {'],
  ['src/router-worker/review-external.mjs', 'const { instance, batch, ids, first } = external, context = waiting(options), setting = settingOf(batch, testOnly), paths = reviewPaths({ instance, ...ids, base: testOnly.base });'],
  ['src/router-worker/review-external.mjs', 'results.push({ part, result: notSent.get(part) ?? await continueCall({ instance, ...ids, part, base: testOnly.base, briefDigest: context.brief.briefDigest, home: setupPaths(instance, testOnly.base).home, pin: readPin(instance, testOnly.base).pin, payload, schema: secondSchema,'],
  ['src/router-worker/review-external.mjs', 'validate, timeoutSeconds: setting.timeoutSeconds, testOnlyIdentify: testOnly.identify, testOnlyProcess: testOnly.process }) });'],
  ['src/router-worker/review-external.mjs', 'export async function objectExternal({ teamRoot, instanceRoot, reviewer, objection, testOnly = {} }) {'],
  ['src/router-worker/review-external.mjs', 'const sent = await continued({ external, split, options, objection, objected, messages: parts ?? [{ contested: objected.contested, message: objected.message }], testOnly });'],
  ['src/router-worker/codex-calls.mjs', 'const trust = trusted(input.pin, input.testOnlyIdentify);'],
  ['src/router-worker/codex-calls.mjs', 'const run = await runProcess({ path: executable.path, argv, input: input.payload.buffer, fds: openFiles(files), env: launchEnv({ home: input.home, paths }), cwd: paths.snapshot, adapter, deadline, stallSeconds: limits(input).stallSeconds, testOnly: input.testOnlyProcess });'],
  ['src/router-worker/codex-calls.mjs', 'const executable = resolveExecutable({ pin: input.pin, env: launchEnv({ home, paths }), testOnlyIdentify: input.testOnlyIdentify });'],
  ['src/router-worker/codex-calls.mjs', 'const trust = trusted(input.pin, input.testOnlyIdentify);'],
  ['src/router-worker/codex-executable.mjs', '// `testOnlyIdentify` lets tests run a script fake; production callers leave it undefined.'],
  ['src/router-worker/codex-executable.mjs', 'export function trusted(pin, testOnlyIdentify = nativeExecutable) {'],
  ['src/router-worker/codex-executable.mjs', 'if (!testOnlyIdentify(bytes)) return { problem: `${path} is not a native executable for this machine` };'],
  ['src/router-worker/codex-executable.mjs', 'export function resolveExecutable({ pin, env, testOnlyIdentify }) {'],
  ['src/router-worker/codex-executable.mjs', 'const trust = trusted(pin, testOnlyIdentify);'],
  ['src/router-worker/codex-process.mjs', '// lifeline and waits for the group to be shown empty; `unproved` says it was not. `testOnly` is for tests alone: `attached`'],
  ['src/router-worker/codex-process.mjs', 'export function runProcess({ path, argv, input, fds, env, cwd, adapter, deadline, stallSeconds, testOnly = {} }) {'],
  ['src/router-worker/codex-process.mjs', 'const child = spawn(\'/bin/sh\', [\'-c\', SUPERVISOR, \'codex-call\', seconds, path, ...argv], { cwd, env, stdio: [\'pipe\', fds.stream, fds.stderr, \'pipe\', \'pipe\'], detached: !testOnly.attached });'],
  ['src/router-worker/codex-process.mjs', 'const proved = outcome.spawnError || await emptied(child.pid, testOnly.probe ?? groupGone);'],
  ['src/router-worker/external-setup.mjs', 'export function recordExecutable({ instance, candidate, base = userBase(), testOnlyIdentify }) {'],
  ['src/router-worker/external-setup.mjs', 'const executable = resolveExecutable({ pin: { path: given, sha256 }, env: launchEnv({ home: paths.home, paths: { userHome: realpathSync(base), tmp: tmpdir() } }), testOnlyIdentify });'],
  ['src/router-worker/external-setup.mjs', 'export function setupStatus(instance, base, testOnlyIdentify) {'],
  ['src/router-worker/external-setup.mjs', 'const executableProblem = read.pin ? trusted(read.pin, testOnlyIdentify).problem ?? null : null;'],
  ['src/router-worker/review-route.mjs', 'const off = platformProblem(testOnly.platform);'],
  ['src/router-worker/review-route.mjs', 'const place = placeProblem(reviewPaths({ instance, ...idsOf(route, brief), base: testOnly.base }).place);'],
  ['src/router-worker/review-external.mjs', 'const off = platformProblem(testOnly.platform);'],
  ['src/router-worker/batch-commit.mjs', 'export function commitBatch({ teamRoot, instanceRoot, notVerified, testOnlyBase }) {'],
  ['src/router-worker/batch-commit.mjs', 'const disposal = archiveBatch(instance, batch.runId, { \'commit.json\': record }, recordsFor(batch), testOnlyBase);'],
  ['src/router-worker/batch-archive.mjs', 'export function archiveBatch(instance, runId, records, sources, testOnlyBase) {'],
  ['src/router-worker/batch-archive.mjs', 'return disposeRun(instance, runId, testOnlyBase);'],
  ['src/router-worker/batch-draft.mjs', 'export async function draftRefusals(instance, batch, { testOnlyPlatform } = {}) {'],
  ['src/router-worker/batch-draft.mjs', 'gather(() => { review = DRAFT_CHECKS.reviewList({ instance }); }, () => { routed = routedSetting(frozenSetting(DRAFT_CHECKS.externalSetting({ instance }).setting, testOnlyPlatform)); });'],
  ['src/router-worker/batch.mjs', 'export async function beforeBatch({ teamRoot, instanceRoot, batch, startAsIs = false, manifest, runner, canSleep, testOnlyBase, testOnlyPlatform }) {'],
  ['src/router-worker/batch.mjs', 'const estimated = DRAFT_CHECKS.reviewCalls({ batch, review, limits, history: reviewedBefore, routed: routedSetting(frozenSetting(external.setting, testOnlyPlatform))?.roles });'],
  ['src/router-worker/batch.mjs', '...(runsAgain.length ? { runsAgain } : {}), ...(team ? { packages: { file: PACKAGES, digest: team.digest, packages: team.packages.map(({ name, dir, interfaces }) => ({ name, dir, interfaces })) } } : {}), sensitivePaths: batch.sensitivePaths, verificationCommands: batch.verificationCommands, review, reviewWrappers, reviewEstimate: estimated, triggerChanges: triggerChanges(lastFrozen, review), outsideCommits: outside, ...(setup ? { setup } : {}), externalReviewer: frozenSetting(external.setting, testOnlyPlatform),'],
  ['src/router-worker/batch.mjs', 'const disposal = archives.filter(id => !id.startsWith(\'.\')).flatMap(id => disposeRun(instance, id, testOnlyBase));'],
  ['src/router-worker/batch-abort.mjs', 'export function abortBatch({ teamRoot, instanceRoot, notClosed, testOnlyBase }) {'],
  ['src/router-worker/batch-abort.mjs', 'const disposal = archiveBatch(instance, id, { \'abandoned.json\': { ...note, digest: digest(note) } }, recordsFor(record), testOnlyBase);'],
  ['src/router-worker/external-call-state.mjs', 'export function disposeRun(instance, runId, testOnlyBase) {'],
  ['src/router-worker/external-call-state.mjs', 'try { base = setupBase(testOnlyBase); } catch (error) { return [`run ${runId}: the setup base cannot be read (${error.code ?? \'unknown\'}); no review place was disposed of`]; }'],
  ['src/router-worker/sentinel/call.mjs', 'const result = await call({ ...input, payload: payloadOf(prompt), schema, validate, testOnlyIdentify: identify });'],
  ['src/router-worker/sentinel/run.mjs', '// test names one); `machine` names the temporary folders, denied prefixes and controls. `testOnly` is for tests alone:'],
  ['src/router-worker/sentinel/run.mjs', 'export async function runSentinel({ teamRoot, base, machine = MACHINE, runId = newRunId(), timeoutSeconds = DEFAULT_SETTING.timeoutSeconds, testOnly = {} }) {'],
  ['src/router-worker/sentinel/run.mjs', 'const layout = layoutOf({ instance, base, runId, thread: testOnly.thread ?? randomUUID() }), inTheWay = occupied(layout, machine);'],
  ['src/router-worker/sentinel/run.mjs', 'const calls = callRunner({ main: testOnly.callMain ?? CALL, place: layout.paths.place, recordOf: kind => callOf(scratch, layout.ids, kind), gone: testOnly.groupGone });'],
  ['src/router-worker/sentinel/run.mjs', 'const evidence = await gather({ layout, machine, timeoutSeconds, undo, calls, outboundBind: testOnly.outboundBind }), table = checksOf(evidence.world);'],
];

const named = () => execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard', '--', 'src', 'scripts'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  .flatMap(file => readFileSync(join(ROOT, file), 'utf8').split('\n').filter(line => /\btestOnly\w*/.test(line)).map(line => [file, line.trim()]));

test('no production caller passes a test-only seam', () => {
  const found = named();
  assert.deepEqual(found.filter(([file]) => file.startsWith('scripts/')), [], 'no line of scripts/ names a seam');
  const key = ([file, line]) => `${file}\t${line}`;
  assert.deepEqual(found.map(key).sort(), ALLOWED.map(key).sort());
});
