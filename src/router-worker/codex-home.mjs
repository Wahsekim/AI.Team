import { mkdirSync, readFileSync, writeFileSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { userInfo } from 'node:os';

// ADR 0012, decision 19 and its amendments of 2026-12-17 and 2026-12-18: the Codex home the caller names, its two kit-owned
// configuration files and its own login, the environment every codex process gets, and what must not be on the machine or
// above the review's place. Nothing of the parent environment passes.
export const LAUNCH_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const LOCALE = 'C.UTF-8';

// Commands the reviewer spawns inherit nothing and get only these non-secret values.
export const CONFIG_TOML = `allow_login_shell = false

[shell_environment_policy]
inherit = "none"
experimental_use_profile = false

[shell_environment_policy.set]
PATH = "${LAUNCH_PATH}"
LANG = "${LOCALE}"
LC_ALL = "${LOCALE}"
`;

// `--profile reviewer` layers $CODEX_HOME/reviewer.config.toml. Its filesystem table is the one the probe of 2026-12-18 ran
// on macOS: the CLI's minimal runtime set and the snapshot, the only workspace root, read-only; the shared temp folders and
// the system configuration, application bundles and libraries the minimal set opens are denied.
export const REVIEWER_PROFILE = 'reviewer';
export const PROFILED_PLATFORMS = Object.freeze(['darwin']);
// A deny entry wins over the workspace root, so a place under one of these could not read its own snapshot.
export const DENIED = Object.freeze(['/private/tmp', '/private/var/tmp', '/Applications**', '/opt/homebrew/lib**', '/usr/local/lib**', '/private/etc**',
  '/Library/Preferences**', '/Library/Apple**', '/private/var/db**']);
export const deniedFor = (path, denied = DENIED) => denied.find(entry => path.startsWith(entry.replace(/\*\*$/, ''))) ?? null;
export const PERMISSION_PROFILE = 'review_snapshot', APPROVAL_POLICY = 'never';
export const FILESYSTEM = Object.freeze([[':minimal', 'read'], [':workspace_roots', 'read'], ...DENIED.map(path => [path, 'deny'])].map(row => Object.freeze(row)));
export const REVIEWER_CONFIG_TOML = `default_permissions = "${PERMISSION_PROFILE}"
approval_policy = "${APPROVAL_POLICY}"
web_search = "disabled"
project_doc_max_bytes = 0
project_root_markers = []
cli_auth_credentials_store = "file"

[permissions.${PERMISSION_PROFILE}.filesystem]
${FILESYSTEM.map(([key, access]) => `"${key}" = "${access}"`).join('\n')}

[permissions.${PERMISSION_PROFILE}.network]
enabled = false

[features]
apps = false
plugins = false
remote_plugin = false
recommended_plugins = false
hooks = false
memories = false
skill_mcp_dependency_install = false
shell_snapshot = false
shell_snapshot_v2 = false
multi_agent = false
multi_agent_v2 = false
multi_env_copy_file = false
computer_use = false
image_generation = false
code_mode = false
request_permissions_tool = false
network_proxy = false

[agents]
enabled = false

[skills]
include_instructions = false

[skills.bundled]
enabled = false

[cloud.skills]
enabled = false

[orchestrator.mcp]
enabled = false

[memories]
generate_memories = false
use_memories = false
dedicated_tools = false

[analytics]
enabled = false
`;
const KIT_FILES = Object.freeze({ 'config.toml': CONFIG_TOML, [`${REVIEWER_PROFILE}.config.toml`]: REVIEWER_CONFIG_TOML });

// What may sit in the home besides the kit's files: the CLI's own state, named from codex-cli 0.175.0's strings and
// compared with a real home of it on 2026-12-18, and a thread's claim the kit keeps, each of the type measured. The
// executable is pinned to that version, so the list is closed. Anything else, a link included, makes the home unusable.
// Each entry is checked by lstat and listing only; no file under it is opened.
const isFile = (path, stat) => stat.isFile();
const isDir = (path, stat) => stat.isDirectory();
// The CLI writes its bundled system skills here even with bundled skills off; a user skill beside them is refused.
const systemSkillsOnly = (path, stat) => stat.isDirectory() && readdirSync(path).join('/') === '.system'
  && lstatSync(join(path, '.system')).isDirectory();
const CLI_STATE = Object.freeze([
  [/^(auth\.json|auth\.json\.lock|auth\.lock|\.sqlite-maintenance\.lock|history\.jsonl|version\.json|models_cache\.json|installation_id)$/, isFile],
  [/^(sessions|archived_sessions|tmp|log|thread-writer-locks)$/, isDir],
  [/^(state|logs|goals|memories|queue|thread_history|agent_message_board)_\d+\.sqlite(-wal|-shm)?$/, isFile],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.claim$/i, isFile], [/^skills$/, systemSkillsOnly],
]);
// The machine-wide and managed configuration codex-cli 0.175.0 reads (strings of the binary; the managed-preferences
// domain is inferred). Its cloud-managed requirements are fetched from the provider and cannot be seen here.
export const MACHINE_CONFIG = Object.freeze(['/etc/codex/config.toml', '/etc/codex/requirements.toml', '/etc/codex/managed_config.toml',
  '/Library/Managed Preferences/com.openai.codex.plist']);
const managedForUser = () => join('/Library/Managed Preferences', userInfo().username, 'com.openai.codex.plist');

// Node adds NODE_V8_COVERAGE by itself when the kit runs under coverage; neither /bin/sh nor the native binary reads it.
export const launchEnv = ({ home, paths }) => ({ PATH: LAUNCH_PATH, HOME: paths.userHome, TMPDIR: paths.tmp, LANG: LOCALE, LC_ALL: LOCALE, CODEX_HOME: home });

const refused = (failure, detail) => Object.freeze({ failure, detail });
// The file Codex 0.175.0 writes at login, checked by name only: its content is never read. A home or login that is a link is none.
export const loginPresent = home => lstatSync(home, { throwIfNoEntry: false })?.isDirectory() === true && lstatSync(join(home, 'auth.json'), { throwIfNoEntry: false })?.isFile() === true;

// The kit's files as they are; the first one that is missing or not as the kit writes it, or null. A link is not followed.
const asWritten = (path, text) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true && readFileSync(path, 'utf8') === text;
const notWritten = path => `${path} is not the configuration the kit writes`;
export function kitConfigProblem(home) {
  const name = Object.keys(KIT_FILES).find(file => !asWritten(join(home, file), KIT_FILES[file]));
  return name ? notWritten(join(home, name)) : null;
}
// The same, each missing file written first.
export function writeKitConfig(home) {
  for (const [name, text] of Object.entries(KIT_FILES)) {
    const path = join(home, name);
    if (!lstatSync(path, { throwIfNoEntry: false })) writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
    else if (!asWritten(path, text)) return notWritten(path);
  }
  return null;
}

const foreignIn = home => readdirSync(home).find(name => !Object.hasOwn(KIT_FILES, name)
  && !CLI_STATE.some(([pattern, allowed]) => pattern.test(name) && allowed(join(home, name), lstatSync(join(home, name)))));
export const machineConfigFound = (paths = [...MACHINE_CONFIG, managedForUser()]) => paths.find(path => lstatSync(path, { throwIfNoEntry: false })) ?? null;

// Checked before anything is copied there, and again before each call: the place lies under no denied prefix, the
// nearest folder of it that exists is its real path, and neither that folder nor one above it holds a `.git` entry.
export function placeProblem(place) {
  const denied = deniedFor(place);
  if (denied) return `${place} lies under ${denied}, which the reviewer's profile denies`;
  try {
    let found = place;
    while (!lstatSync(found, { throwIfNoEntry: false })) found = dirname(found);
    if (realpathSync(found) !== found) return `${found} is reached through a link`;
    if (!lstatSync(found).isDirectory()) return `${found} is not a folder`;
    for (let dir = found; ; dir = dirname(dir)) {
      if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return `${join(dir, '.git')} makes the review's place part of a Git repository`;
      if (dirname(dir) === dir) return null;
    }
  } catch (error) { return `the review's place ${place} cannot be checked (${error.code ?? 'unknown'})`; }
}
// Right before a process starts in them: the snapshot, HOME and TMPDIR are real folders directly under the place.
export function placeFoldersProblem(paths) {
  try {
    const bad = [paths.snapshot, paths.userHome, paths.tmp].find(dir => !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || realpathSync(dir) !== dir);
    return bad ? `${bad} is not a real folder directly under the review's place (a link is not followed)` : null;
  } catch (error) { return `the folders of the review's place cannot be checked (${error.code ?? 'unknown'})`; }
}

// The home and the place ready for a call, or the decision 18 class that refuses it. The login is checked by its presence only.
export function prepareHome({ home, paths }) {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const problem = writeKitConfig(home);
    if (problem) return refused('executable', problem);
    const foreign = foreignIn(home);
    if (foreign !== undefined) return refused('executable', `${join(home, foreign)} is not the kit's or the CLI's own; the kit's Codex home holds nothing else`);
    const machine = machineConfigFound();
    if (machine) return refused('executable', `${machine} is a machine-wide or managed Codex configuration; the reviewer runs under none`);
    const place = placeProblem(paths.place);
    if (place) return refused('executable', place);
    for (const dir of [paths.userHome, paths.tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const folders = placeFoldersProblem(paths);
    if (folders) return refused('executable', folders);
    if (!loginPresent(home)) return refused('authentication', `${home} holds no login; no login is attempted`);
  } catch (error) { return refused('executable', `the Codex home ${home} cannot be prepared (${error.code ?? 'unknown'})`); }
  return null;
}
