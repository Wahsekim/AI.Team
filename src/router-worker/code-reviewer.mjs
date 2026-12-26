// The code reviewer of ADR 0011 (amendment of 2026-12-22) for a Router/Worker team that went live before the kit had one.
import { readFileSync, writeFileSync, renameSync, linkSync, rmSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { acquireLease, releaseLease, readLease } from './lease.mjs';
import { readBoundary, stateOf } from './write-boundary.mjs';
import { BATCH_FILE, AFTER_FILE } from './batch-files.mjs';
import { wrapper, validateProfile } from './draft.mjs';
import { liveText } from './activate.mjs';
import { rosterWrapper, JOURNAL } from './switch.mjs';
import { planOutsideBaseline } from './review-periodic.mjs';
import { kitReviewers, KIT_REVIEW } from './review-triggers.mjs';
import { readSetting, SETTING_FILE } from './external-setting.mjs';

const KIT = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const ROLE = 'code', LIKE = 'security', ROLE_FILE = `agents/${ROLE}.md`, ROSTER = 'agents/roster.md', MODE_FILE = 'profiles/team-mode.json', LEFTOVER = `${MODE_FILE}.tmp`;
const LIVE = { active: 'Live: Router/Worker mode of this team, role added by kit/scripts/install-code-reviewer.mjs', description: 'standing mode' };

const need = (condition, reason) => { if (!condition) throw Error(reason); };
const entryOf = path => lstatSync(path, { throwIfNoEntry: false });
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const cellsOf = line => line.split('|').slice(1, -1).map(cell => cell.trim());
const rowOf = (lines, role) => lines.findIndex(line => line.startsWith('|') && cellsOf(line)[0] === role);

function skipReason(root, profile) {
  if (!entryOf(join(root, 'kit.lock')) && entryOf(join(root, KIT_REVIEW))) return 'this is a kit checkout, not an instance';
  if (profile?.mode === 'router-worker' && profile.status === 'live') return null;
  return entryOf(join(root, ROSTER)) ? 'this is an earlier team, not a Router/Worker one; its owner switches it with team-mode.mjs switch rw REQUEST.json and it gets this reviewer then, or with switch rw alone when holiday/router-worker holds a packed team; run this script after that one' : 'no live Router/Worker team is installed here; a new one gets this reviewer at its install';
}

function quiet(instance) {
  need(!entryOf(join(instance, JOURNAL)), 'a mode switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
  need(!entryOf(join(instance, LEFTOVER)), `${LEFTOVER} is left by a change of limits that did not finish; run team-mode.mjs limits again first`);
  need(!entryOf(join(instance, BATCH_FILE)) && !entryOf(join(instance, AFTER_FILE)), 'a batch is open; commit or abort it first');
  const boundary = readBoundary(instance), state = boundary ? stateOf(boundary) : null;
  need(state !== 'review', 'a review is open; finish it first');
  need(state === 'closed', 'the write boundary is missing, was changed, or is open for a batch');
}

// The new text of the roster, or null when it holds the row already.
function rosterWith(text, row) {
  const lines = text.split('\n'), at = rowOf(lines, ROLE), after = rowOf(lines, LIKE);
  if (at < 0) return lines.toSpliced(after + 1, 0, row).join('\n');
  if (lines[at] === row) return null;
  const cells = cellsOf(lines[at]);
  need(cells[1] === ROLE_FILE && cells[5] === 'dormant', `${ROSTER} already has another row for the role ${ROLE}`);
  return lines.with(at, row).join('\n');
}

// Everything the installation would write, in the order it is written: team-mode.json last, since it says the role is staffed.
function plan(instance, profile, kit) {
  quiet(instance);
  const text = readFileSync(join(instance, ROSTER), 'utf8'), like = rosterWrapper(instance, LIKE), [, , , model, effort, status] = cellsOf(text.split('\n')[rowOf(text.split('\n'), LIKE)] ?? '');
  need(like.name && status === 'active', `the row of ${LIKE} in ${ROSTER} cannot be read (${like.gap ?? `its status is ${status ?? 'missing'}`}); the new role copies its model and reasoning`);
  const { spec, staffing } = profile, staffed = { ...staffing?.[LIKE], model, effort };
  need(spec?.project?.slug && spec.governance && Array.isArray(profile.ownFiles), `${MODE_FILE} does not hold the spec and the files of this team`);
  try { validateProfile(staffed); } catch (error) { need(false, `the row of ${LIKE} in ${ROSTER} and its staffing in ${MODE_FILE} give no profile to copy (${error.message})`); }

  const path = `.claude/agents/${spec.project.slug}-${ROLE}.md`;
  const files = { [ROLE_FILE]: readFileSync(join(kit, ROLE_FILE), 'utf8'), [path]: liveText(path, wrapper(spec, ROLE, staffed, true), LIVE) };
  const missing = Object.entries(files).filter(([file, wanted]) => {
    const entry = entryOf(join(instance, file));
    need(!entry || (entry.isFile() && readFileSync(join(instance, file), 'utf8') === wanted), `${file} already exists with other content; it is not the kit's code reviewer. Rename that role and its file, then run this again`);
    return !entry;
  });
  const roster = rosterWith(text, `| ${ROLE} | ${ROLE_FILE} | ${path} | ${model} | ${effort} | active |`);
  const nextSpec = { ...spec, governance: { ...spec.governance, [ROLE]: staffed } };
  const mode = { ...profile, staffing: { ...staffing, [ROLE]: staffed }, spec: nextSpec, specDigest: digest(nextSpec), ownFiles: [...new Set([...profile.ownFiles, path])].sort() };
  return { baseline: planOutsideBaseline({ instance, product: spec.project.productRoot, reviewer: ROLE }),
    files: [...missing.map(([file, wanted]) => [file, wanted, true]), ...(roster === null ? [] : [[ROSTER, roster]]), [MODE_FILE, JSON.stringify(mode, null, 2) + '\n']] };
}

export function put(instance, path, text, created) {
  const target = join(instance, path), temporary = `${target}.code-reviewer-tmp.${process.pid}`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(temporary, text);
  if (!created) return renameSync(temporary, target);
  // A link refuses a file that appeared since the plan, where a rename would replace it.
  try { linkSync(temporary, target); } catch (error) { need(error.code !== 'EEXIST', `${path} appeared while this ran and was left as it is`); throw error; } finally { rmSync(temporary); }
}

function routeNote(instance) {
  const { setting } = readSetting(instance);
  return setting?.enabled && kitReviewers().includes(ROLE) && !setting.roles.includes(ROLE)
    ? [`NOTE - ${SETTING_FILE}: roles does not name ${ROLE}, so its reviews run internally; add it there to send them to the external reviewer`] : [];
}

const said = (verb, { files, baseline }) => [...files.map(([path]) => `${verb} - ${path}`), ...(baseline ? [`${verb} - ${baseline.file}: ${baseline.words}`] : [])];

// { code, lines }: what the script prints and exits with. Nothing is written on a skip, a refusal or a check.
export function installCodeReviewer(given, { check = false, kit = KIT } = {}) {
  let writing = false;
  try {
    const root = realpathSync(given), profile = readJSON(join(root, MODE_FILE)), skip = skipReason(root, profile);
    if (skip) return { code: 0, lines: [`SKIP - code reviewer: ${skip}`] };
    const instance = instanceOf(kit, root);
    if (profile.staffing?.[ROLE]) {
      const { gap } = rosterWrapper(instance, ROLE);
      need(!gap, `${MODE_FILE} staffs ${ROLE}, but ${gap}`);
      return { code: 0, lines: ['SKIP - code reviewer: already staffed', ...routeNote(instance)] };
    }
    const first = plan(instance, profile, kit), productRoot = profile.spec.project.productRoot;
    if (check) {
      need(readLease({ productRoot }).status === 'free', 'the product repository is locked, or its lock cannot be read');
      return { code: 0, lines: [...said('PLAN', first), ...routeNote(instance)] };
    }
    const lock = acquireLease({ teamRoot: instance, productRoot, command: true });
    need(!lock.errors, lock.errors?.[0]?.reason);
    try {
      // Planned again under the lock: a batch may have opened and closed since.
      const planned = plan(instance, readJSON(join(instance, MODE_FILE)), kit);
      writing = true;
      planned.baseline?.write();
      for (const [path, text, created] of planned.files) put(instance, path, text, created);
      return { code: 0, lines: [...said('DONE', planned), ...routeNote(instance)] };
    } finally { releaseLease({ productRoot, lease: lock.lease.digest }); }
  } catch (error) { return { code: 1, lines: [`FAIL - code reviewer: ${error.message}. ${writing ? 'The installation is incomplete; run it again to complete it' : 'Nothing was written'}`] }; }
}
