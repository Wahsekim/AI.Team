// The external-reviewer setting of a Router/Worker team (ADR 0012, decisions 15 and 16).
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { kitReviewers } from './review-triggers.mjs';
import { causeOf } from './kit-error.mjs';
import { PROFILED_PLATFORMS } from './codex-home.mjs';

export { PROFILED_PLATFORMS };

export const SETTING_FILE = 'profiles/external-reviewer.json';
// Provisional until the fixtures of decision 24 set them.
export const TIMEOUT_SECONDS = { min: 60, max: 3600 }, PROMPT_BYTES = { min: 100000, max: 1200000 };
export const DEFAULT_SETTING = Object.freeze({ schemaVersion: 1, enabled: true, roles: Object.freeze(['security', 'architect', 'code']), timeoutSeconds: 900, maxPromptBytes: 600000 });
// Decision 16. Released by the owner before the evidence of decision 24, which is collected after the release.
export const RELEASED = true;

const KEYS = Object.keys(DEFAULT_SETTING);
const whole = (value, { min, max }, key) => !Number.isInteger(value) ? `${key} must be a whole number` : value < min || value > max ? `${key} must be from ${min} to ${max}` : null;

function problemOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'must hold one JSON object';
  const unknown = Object.keys(value).find(key => !KEYS.includes(key)), missing = KEYS.find(key => !Object.hasOwn(value, key));
  if (unknown) return `has an unknown key ${unknown.slice(0, 40)}`;
  if (missing) return `has a missing key ${missing}`;
  if (value.schemaVersion !== 1) return 'schemaVersion must be 1';
  if (typeof value.enabled !== 'boolean') return 'enabled must be true or false';
  if (!Array.isArray(value.roles) || !value.roles.every(role => typeof role === 'string')) return 'roles must be a list of reviewer names';
  const reviewers = kitReviewers(), stranger = value.roles.find(role => !reviewers.includes(role)), twice = value.roles.find((role, i) => value.roles.indexOf(role) !== i);
  if (stranger !== undefined) return `roles: ${stranger.slice(0, 40)} is not a reviewer of the kit (${reviewers.join(', ')})`;
  if (twice !== undefined) return `roles: ${twice} is listed twice`;
  return whole(value.timeoutSeconds, TIMEOUT_SECONDS, 'timeoutSeconds') ?? whole(value.maxPromptBytes, PROMPT_BYTES, 'maxPromptBytes');
}

// { setting } or { refusal }: a missing file is the defaults.
export function readSetting(instance) {
  let entry, text;
  try { entry = lstatSync(join(instance, SETTING_FILE), { throwIfNoEntry: false }); } catch (error) { return { refusal: `${SETTING_FILE} cannot be read (${causeOf(error)}); make it a readable file or delete it to use the defaults` }; }
  if (!entry) return { setting: DEFAULT_SETTING };
  if (!entry.isFile()) return { refusal: `${SETTING_FILE} is not a regular file (a link, a folder or a special file); make it a plain file or delete it to use the defaults` };
  try { text = readFileSync(join(instance, SETTING_FILE), 'utf8'); } catch (error) {
    return error?.code === 'ENOENT' ? { setting: DEFAULT_SETTING } : { refusal: `${SETTING_FILE} cannot be read (${causeOf(error)}); make it a readable file or delete it to use the defaults` };
  }
  let value;
  try { value = JSON.parse(text); } catch { return { refusal: `${SETTING_FILE} is not JSON; fix it or delete it to use the defaults` }; }
  const problem = problemOf(value);
  return problem ? { refusal: `${SETTING_FILE} ${problem}; it holds exactly ${KEYS.join(', ')}` } : { setting: value };
}

const profiledOn = platform => PROFILED_PLATFORMS.includes(platform);
// The frozen record keeps the profile's values, the kit's release and whether this platform has a reviewer permission
// profile (amendment of 2026-12-18); effectiveSetting reads such a record.
export const frozenSetting = (setting, platform = process.platform) => { const frozen = { ...setting, released: RELEASED, profiled: profiledOn(platform) }; return { setting: frozen, digest: digest(frozen) }; };
// A launch, first call or continuation, also needs the running platform to have the profile; a record is read on any platform.
export const platformProblem = (platform = process.platform) => profiledOn(platform) ? null : `${platform} has no reviewer permission profile (only macOS has one); nothing is launched`;
export const effectiveSetting = frozen => ({ ...frozen, enabled: frozen.enabled && frozen.released && frozen.profiled === true });
// Decision 17 routes only on a frozen record read strictly: the three flags exactly true and the digest the setting's own.
export const routedSetting = record => { const setting = record?.setting; return setting?.enabled === true && setting.released === true && setting.profiled === true && record.digest === digest(setting) ? setting : null; };

export function settingLine(setting, released = RELEASED, profiled = profiledOn(process.platform)) {
  if (!setting.enabled) return `external reviewer off (enabled is false in ${SETTING_FILE}): all reviews internal`;
  const why = [...(released ? [] : ['not released in this kit']), ...(profiled ? [] : ['no reviewer permission profile for this platform (only macOS has one)'])];
  if (why.length) return `external reviewer on, ${why.join(', and ')}: all reviews internal`;
  return `external reviewer on: the product snapshot may go to the external reviewer's service for the ${[setting.roles.slice(0, -1).join(', '), ...setting.roles.slice(-1)].filter(Boolean).join(' and ')} reviews of a batch; to turn it off, set enabled to false in ${SETTING_FILE}`;
}

const liveRouterWorker = instance => { try { const mode = JSON.parse(readFileSync(join(instance, 'profiles/team-mode.json'), 'utf8')); return mode?.mode === 'router-worker' && mode.status === 'live'; } catch { return false; } };

// What install, the mode switch and the pin of a kit print: the defaults are written when the file is missing, never over one.
export function installSetting(instance, check = false) {
  if (existsSync(join(instance, 'agents/roster.md')) && !liveRouterWorker(instance)) return `SKIP - ${SETTING_FILE}: this is an earlier team, not a Router/Worker one; its owner switches it with team-mode.mjs switch rw REQUEST.json, or switch rw alone when holiday/router-worker holds a packed team`;
  if (lstatSync(join(instance, SETTING_FILE), { throwIfNoEntry: false })) {
    const read = readSetting(instance);
    return read.refusal ? `WARN - ${read.refusal}; every batch is refused until it is fixed` : `SKIP - ${SETTING_FILE}: already present (never overwritten); ${settingLine(read.setting)}`;
  }
  if (check) return `PLAN - ${SETTING_FILE}: would write the defaults; ${settingLine(DEFAULT_SETTING)}`;
  mkdirSync(dirname(join(instance, SETTING_FILE)), { recursive: true });
  writeFileSync(join(instance, SETTING_FILE), JSON.stringify(DEFAULT_SETTING, null, 2) + '\n', { flag: 'wx' });
  return `DONE - ${SETTING_FILE}: written with the defaults; ${settingLine(DEFAULT_SETTING)}`;
}
