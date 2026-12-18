import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync, lstatSync, realpathSync, statSync, accessSync, chmodSync, constants } from 'node:fs';
import { join, dirname, isAbsolute, delimiter } from 'node:path';
import { userInfo, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { bytesDigest } from '../loop/contracts.mjs';
import { resolveExecutable, trusted, manifestOf } from './codex-executable.mjs';
import { launchEnv, loginPresent, writeKitConfig } from './codex-home.mjs';
import { readSetting, settingLine } from './external-setting.mjs';

// ADR 0012, amendment of decisions 18, 19 and 22: per machine and team, outside every repository, the Codex home the
// owner logs in to and the pin of the executable. The kit never runs, reads or copies the login.
const SHA256 = /^sha256:[0-9a-f]{64}$/;
const PIN_KEYS = Object.freeze(['schemaVersion', 'path', 'sha256', 'version', 'recordedAt']);
// The account's home from the user database: $HOME is a variable a reviewer's environment could set.
const userBase = () => userInfo().homedir;
const quoted = text => `'${text.replaceAll("'", `'\\''`)}'`;
export const loginCommand = home => `CODEX_HOME=${quoted(home)} codex login`;

// The setup base as a path with no link, which an external claim records for the disposal of its review's place.
export const setupBase = (base = userBase()) => realpathSync(base);
export function setupPaths(instance, base = userBase()) {
  const key = createHash('sha256').update(realpathSync(instance)).digest('hex').slice(0, 16);
  const dir = join(realpathSync(base), '.ai-team', 'external-reviewer', key);
  return { dir, home: join(dir, 'codex-home'), executable: join(dir, 'executable.json') };
}

// { pin: { path, sha256 } } as firstCall takes it, or { problem }.
export function readPin(instance, base) {
  const { dir, executable } = setupPaths(instance, base);
  let value;
  try {
    const entry = lstatSync(executable, { throwIfNoEntry: false });
    if (!entry) return { problem: `${executable} is missing: no executable is pinned` };
    if (!entry.isFile()) return { problem: `${executable} is not a regular file (a link is not followed)` };
    if (realpathSync(dir) !== dir) return { problem: `${dir} is reached through a link` };
    value = JSON.parse(readFileSync(executable, 'utf8'));
  } catch (error) {
    return { problem: error instanceof SyntaxError ? `${executable} is not JSON` : `${executable} cannot be read (${error.code ?? 'unknown'})` };
  }
  const shaped = value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === PIN_KEYS.length
    && PIN_KEYS.every(key => Object.hasOwn(value, key)) && value.schemaVersion === 1 && typeof value.path === 'string' && isAbsolute(value.path)
    && typeof value.sha256 === 'string' && SHA256.test(value.sha256) && typeof value.version === 'string' && typeof value.recordedAt === 'string';
  return shaped ? { pin: { path: value.path, sha256: value.sha256 } } : { problem: `${executable} is not a pin the kit writes` };
}

function onPath() {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const path = join(dir, 'codex');
    try { accessSync(path, constants.X_OK); if (statSync(path).isFile()) return path; } catch { /* not here */ }
  }
  return null;
}

function writePin(paths, record) {
  // The recursive mkdir would create the setup folder through a linked parent before the check below could see it.
  for (const parent of [dirname(dirname(paths.dir)), dirname(paths.dir)])
    if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) return `${parent} is a link; nothing is written`;
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  if (realpathSync(paths.dir) !== paths.dir) return `${paths.dir} is reached through a link; nothing is written`;
  const home = lstatSync(paths.home, { throwIfNoEntry: false });
  if (home && !home.isDirectory()) return `${paths.home} is not a directory (a link is not followed); nothing is written`;
  if (!home) mkdirSync(paths.home, { mode: 0o700 }); else chmodSync(paths.home, 0o700);
  const config = writeKitConfig(paths.home);
  if (config) return `${config}; the pin is not written`;
  const temp = `${paths.executable}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, paths.executable);
  return null;
}

// The owner's pin of the executable, established by the adapter's own checks: trusted() inside resolveExecutable, then
// the version probe and its adapter entry. { pin, replaced, paths } or { refusal }; a refusal writes nothing.
export function recordExecutable({ instance, candidate, base = userBase(), testOnlyIdentify }) {
  const given = candidate ?? onPath();
  if (!given) return { refusal: 'codex is not on PATH; pass the path of the native codex binary' };
  const paths = setupPaths(instance, base);
  let sha256 = '';
  // An unreadable candidate keeps no digest; trusted() then names why it cannot be read.
  try { sha256 = bytesDigest(readFileSync(given)); } catch { /* reported by trusted() */ }
  const executable = resolveExecutable({ pin: { path: given, sha256 }, env: launchEnv({ home: paths.home, paths: { userHome: realpathSync(base), tmp: tmpdir() } }), testOnlyIdentify });
  if (!executable.usable) return { refusal: executable.detail };
  const before = readPin(instance, base), record = { schemaVersion: 1, ...manifestOf(executable), recordedAt: new Date().toISOString() };
  let refused;
  try { refused = writePin(paths, record); } catch (error) { refused = `${paths.dir} cannot be written (${error.code ?? 'unknown'})`; }
  if (refused) return { refusal: refused };
  return { pin: record, replaced: before.pin && before.pin.sha256 !== record.sha256 ? before.pin.sha256 : null, paths };
}

export function setupStatus(instance, base, testOnlyIdentify) {
  const paths = setupPaths(instance, base), read = readPin(instance, base), setting = readSetting(instance);
  const executableProblem = read.pin ? trusted(read.pin, testOnlyIdentify).problem ?? null : null;
  // `blocked`: the folder whose reading failed, the setup folder until the home is found.
  let homeExists = false, login = false, homeProblem = null, blocked = paths.dir;
  try { homeExists = lstatSync(paths.home, { throwIfNoEntry: false })?.isDirectory() === true; blocked = paths.home; login = homeExists && loginPresent(paths.home); }
  catch (error) { homeProblem = `${blocked} cannot be read (${error.code ?? 'unknown'})`; }
  const todo = [
    ...(homeProblem ? [`chmod 700 ${quoted(blocked)}`] : []),
    ...(read.problem || executableProblem || !homeExists ? [`node kit/scripts/external-reviewer.mjs setup --instance ${quoted(instance)}`] : []),
    ...(homeExists && !login && !homeProblem ? [loginCommand(paths.home)] : []),
  ];
  return { dir: paths.dir, home: paths.home, pin: read.pin ?? null, pinProblem: read.problem ?? null, executableProblem, homeExists, homeProblem, loginPresent: login,
    setting: setting.refusal ?? settingLine(setting.setting), todo };
}
