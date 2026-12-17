import { mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

// ADR 0012, decision 19: the Codex home the caller names, its kit-owned config.toml and its own login, and the
// environment every codex process gets. Nothing of the parent environment passes.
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

// Node adds NODE_V8_COVERAGE by itself when the kit runs under coverage; neither /bin/sh nor the native binary reads it.
export const launchEnv = ({ home, paths }) => ({ PATH: LAUNCH_PATH, HOME: paths.userHome, TMPDIR: paths.tmp, LANG: LOCALE, LC_ALL: LOCALE, CODEX_HOME: home });

const refused = (failure, detail) => Object.freeze({ failure, detail });
// The file Codex 0.175.0 writes at login, checked by name only: its content is never read. A home or login that is a link is none.
export const loginPresent = home => lstatSync(home, { throwIfNoEntry: false })?.isDirectory() === true && lstatSync(join(home, 'auth.json'), { throwIfNoEntry: false })?.isFile() === true;

// The home ready for a call, or the decision 18 class that refuses it. The login is checked by its presence only.
export function prepareHome({ home, paths }) {
  try {
    for (const dir of [home, paths.userHome, paths.tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const config = join(home, 'config.toml');
    const present = lstatSync(config, { throwIfNoEntry: false });
    if (!present) writeFileSync(config, CONFIG_TOML, { flag: 'wx', mode: 0o600 });
    else if (!present.isFile() || readFileSync(config, 'utf8') !== CONFIG_TOML) return refused('executable', `${config} is not the configuration the kit writes`);
    if (!loginPresent(home)) return refused('authentication', `${home} holds no login; no login is attempted`);
  } catch (error) { return refused('executable', `the Codex home ${home} cannot be prepared (${error.code ?? 'unknown'})`); }
  return null;
}
