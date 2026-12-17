import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// ADR 0012, decision 19: the Codex home the caller names, its kit-owned config.toml, the credential channel, and the
// environment every codex process gets. Nothing of the parent environment passes but the key under `api-key`.
export const CHANNELS = Object.freeze(['api-key', 'home-login']);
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

export const launchEnv = ({ home, paths, key }) => ({ PATH: LAUNCH_PATH, HOME: paths.userHome, TMPDIR: paths.tmp, LANG: LOCALE, LC_ALL: LOCALE, CODEX_HOME: home, ...(key ? { CODEX_API_KEY: key } : {}) });
export const keyOf = credential => (credential === 'api-key' ? process.env.CODEX_API_KEY || null : null);

const refused = (failure, detail) => Object.freeze({ failure, detail });

// The home ready for a call, or the decision 18 class that refuses it. The login is checked by its presence only.
export function prepareHome({ home, credential, paths }) {
  try {
    for (const dir of [home, paths.userHome, paths.tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const config = join(home, 'config.toml');
    const present = statSync(config, { throwIfNoEntry: false });
    if (!present) writeFileSync(config, CONFIG_TOML, { flag: 'wx', mode: 0o600 });
    else if (!present.isFile() || readFileSync(config, 'utf8') !== CONFIG_TOML) return refused('executable', `${config} is not the configuration the kit writes`);
  } catch (error) { return refused('executable', `the Codex home ${home} cannot be prepared (${error.code ?? 'unknown'})`); }
  if (credential === 'api-key' && !keyOf(credential)) return refused('authentication', 'channel api-key, and CODEX_API_KEY is not set in the kit\'s environment; no login is attempted');
  if (credential === 'home-login' && !statSync(join(home, 'auth.json'), { throwIfNoEntry: false })?.isFile()) return refused('authentication', `channel home-login, and ${home} holds no login; no login is attempted`);
  return null;
}
