import { readFileSync, writeFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, posix } from 'node:path';
import { git, isRepositoryRoot } from './lease.mjs';
import { BATCH_FILE, AFTER_FILE, ARCHIVE } from './batch-files.mjs';
import { defaultBranches } from './product-state.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { nextLifecycleNumber, LIFECYCLE } from './lifecycle-counter.mjs';
import { loadReview, flagPaths, isReviewListError } from './review-triggers.mjs';
import { readSetting, frozenSetting, routedSetting } from './external-setting.mjs';
import { setupStatus } from './external-setup.mjs';

// The live smoke batch (docs/design/router-worker/smoke.md): one ticket that writes one Markdown note, which the kit's
// own triggers give to the code reviewer; the steps name the others with --ticket. A relative link is there for after's document
// check. The batch then runs as any other.
export const SMOKE_FILE = 'SMOKE-BATCH.json', SMOKE_ID = /^SMOKE-(\d+)$/;
const FOLDER = 'docs/kit-smoke', BASE_REVIEWER = 'code', NOTE = `${FOLDER}/note-`, EARLIER_NOTE = `${FOLDER}/migrations/session-note-`;
const MODE_FILE = 'profiles/team-mode.json', CATALOG = 'config/router-worker/catalog.json';
class Refusal extends Error {}
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));

// The archived batch records, oldest first by openedAt.
export function archivedBatches(instance) {
  let ids; try { ids = readdirSync(join(instance, ARCHIVE)).filter(id => !id.startsWith('.')); } catch { ids = []; }
  return ids.map(id => ({ id, record: readJSON(join(instance, ARCHIVE, id, 'batch.json')) })).filter(({ record }) => record && typeof record.openedAt === 'string')
    .sort((a, b) => a.record.openedAt.localeCompare(b.record.openedAt));
}
// Execution, check and rework within the authorization per ticket; output below the allowance and the batch's stop line.
function estimateOf(limits) {
  const auth = limits.authorizationPerTicket, allowance = limits.outputAllowancePerTicket, share = limits.guardianOutputShare;
  const room = Math.ceil((4 * allowance - share) / 5) - 1, outputTokens = Math.min(6000, Math.floor(room / 2));
  need(outputTokens >= 1000, `The team's output allowance per ticket (${allowance}) with the Guardian's share (${share}) leaves no room for a 1000-token ticket under the stop line; the owner sets the limits with team-mode.mjs limits`);
  return { execTokens: Math.min(12000, Math.floor(auth / 2)), checkTokens: Math.min(6000, Math.floor(auth / 4)), reworkTokens: Math.min(6000, Math.floor(auth / 4)), outputTokens };
}
// A tracked file of the product the note links to: README.md when tracked, else the first plain path.
function linkTarget(productRoot) {
  const tracked = (git(productRoot, 'ls-files', '-z') ?? '').split('\0').filter(path => path && /^[A-Za-z0-9._/-]+$/.test(path) && !path.startsWith(`${FOLDER}/`)).sort();
  const target = tracked.find(path => path === 'README.md') ?? tracked[0];
  need(target, 'The product tracks no file with a plain name for the note to link to; commit one first');
  return target;
}
const stampOf = at => at.toISOString().replace(/[-:]/g, '').slice(0, 15).toLowerCase();
export const isSmokeNote = path => typeof path === 'string' && [NOTE, EARLIER_NOTE].some(start => path.startsWith(start) && /^\d{8}t\d{6}\.md$/.test(path.slice(start.length)));

// The smoke reaches every reviewer: with the external reviewer on, its instance setup is checked as status checks it (existence only).
function externalReady(instance, base, identify, platform) {
  const { setting, refusal } = readSetting(instance);
  need(!refusal, refusal);
  if (!routedSetting(frozenSetting(setting, platform))) return;
  const status = setupStatus(instance, base, identify);
  need(!status.todo.length, `The external reviewer is on for this instance but its setup is not ready (${status.pinProblem ?? status.executableProblem ?? status.homeProblem ?? (status.homeExists ? 'no login in its Codex home' : 'no Codex home')}): run node kit/scripts/external-reviewer.mjs setup --instance <instance-root> and log in (${status.todo.join('; ')}), or set "enabled" to false in profiles/external-reviewer.json, then plan again`);
}
export function planSmoke({ instance, command, method, sensitive = [], now = new Date(), testOnlyBase, testOnlyIdentify, testOnlyPlatform }) {
  try {
    const profile = readJSON(join(instance, MODE_FILE)), limits = profile?.limits;
    need(profile?.mode === 'router-worker' && profile.status === 'live', 'The team is not live in Router/Worker mode; the smoke batch runs only on a live Router/Worker team (team-mode.mjs switch router-worker)');
    need(!exists(join(instance, BATCH_FILE)) && !exists(join(instance, AFTER_FILE)), `A batch is open (${BATCH_FILE}); finish it with after and commit, or abort it, then plan the smoke`);
    const productRoot = profile.spec?.project?.productRoot;
    need(typeof productRoot === 'string', `${MODE_FILE} does not name the product repository`);
    need(isRepositoryRoot(productRoot), `The product root ${productRoot} is not the top of its own Git repository; productRoot in ${MODE_FILE} must name the top folder of the product's Git repository`);
    const branch = git(productRoot, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim();
    need(branch, 'The product repository is not on a branch; the owner names a scratch branch for the smoke, and the PM checks it out');
    need(!defaultBranches(productRoot).includes(branch), `The product repository is on its default branch (${branch}); the smoke commits a file, so the owner names a scratch branch for it, and the PM checks it out before planning`);
    // A branch that tracks another branch is shared work, not a scratch branch: the smoke's commit would land there.
    const upstream = git(productRoot, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`)?.trim();
    externalReady(instance, testOnlyBase, testOnlyIdentify, testOnlyPlatform);
    const allowed = Array.isArray(limits?.allowedCommands) ? limits.allowedCommands : [];
    need(allowed.length, 'The team has no confirmed verification command (allowedCommands is empty); the owner confirms one with team-mode.mjs limits at a terminal');
    const verify = command ?? allowed[0];
    need(allowed.includes(verify), `${JSON.stringify(verify)} is not a command the owner confirmed for the team (allowedCommands); pass one of them with --command`);
    const archived = archivedBatches(instance), sensitivePaths = sensitive.length ? sensitive : archived.at(-1)?.record.sensitivePaths ?? [];
    need(Array.isArray(sensitivePaths) && sensitivePaths.length, 'No archived batch names the sensitive paths of this product; give them with --sensitive <path> (repeat it for each)');
    const catalog = readJSON(join(instance, 'kit', CATALOG)), checks = (catalog?.methods ?? []).filter(entry => entry.allowedDuties?.includes('check') && entry.allowedModes?.includes('router-worker')).map(entry => entry.id);
    const chosen = method ?? checks[0] ?? 'none';
    need(chosen === 'none' || checks.includes(chosen), `${JSON.stringify(chosen)} is not a check method of the kit's catalog (${[...checks, 'none'].join(', ')})`);
    // The path is judged by the kit's own trigger matcher with the declared sensitive paths, as after will judge it: a reviewer it does not require reviews electively.
    const path = `${NOTE}${stampOf(now)}.md`;
    let review; try { review = loadReview({ instance, kit: join(instance, 'kit') }); } catch (error) { if (isReviewListError(error)) need(false, error.message); throw error; }
    const flagged = flagPaths(review, [path], declaredOf({ paths: [path] }, sensitivePaths)), elective = review.reviewers.filter(name => !flagged.required.includes(name));
    need(flagged.required.includes(BASE_REVIEWER), `${path} does not require ${BASE_REVIEWER} under the review triggers; the smoke must exercise the review every batch gets. Restore kit.every-change in the kit's review list`);
    const used = archived.flatMap(({ record }) => (record.tickets ?? []).map(entry => SMOKE_ID.exec(entry?.id ?? '')?.[1])).filter(Boolean).map(Number);
    const id = `SMOKE-${Math.max(0, ...used) + 1}`, target = linkTarget(productRoot), link = posix.relative(posix.dirname(path), target), lifecycle = nextLifecycleNumber(instance);
    // No nextLifecycleNumber in the plan: before takes the ledger's number when it runs, so entries opened in between do not make it stale.
    // Every acceptance item is one the checker can prove by reading the note; which files changed is the kit's to prove (WRITE_OUTSIDE_PATHS in after; one-commit in verify).
    const batch = { tickets: [{ id, title: 'Kit smoke note', goal: `Write a short session note at ${path} to prove a live batch end to end`,
      acceptance: [`${path} exists and holds about 10 lines of Markdown: a title, the date, and a sentence saying it is a kit smoke note`, `The note links to ${target} with the relative link [${target}](${link})`],
      paths: [path], estimate: estimateOf(limits), methods: { check: chosen } }],
    verificationCommands: [verify], sensitivePaths };
    writeFileSync(join(instance, SMOKE_FILE), JSON.stringify(batch, null, 2) + '\n');
    return { file: join(instance, SMOKE_FILE), ticket: id, path, link: target, branch, reviewers: review.reviewers, elective, because: flagged.because.map(entry => `${entry.reviewer} by ${entry.trigger ?? entry.declared}`),
      method: chosen, verificationCommand: verify,
      ...(upstream ? { warning: `The product is on ${branch}, which tracks ${upstream}: the smoke commits a file on it. Unless the owner named this branch for the smoke, cut a scratch branch from the default branch (git -C <product> switch --no-track -c chore/kit-smoke-<date> <default branch>) and plan again` } : {}),
      ...(lifecycle === null ? { notice: `${LIFECYCLE} has no "Next NNN to assign" line: fill nextLifecycleNumber in ${SMOKE_FILE} before step 1` } : {}),
      steps: [
        `node kit/scripts/rw-batch.mjs before ${SMOKE_FILE} --instance . --receipt`,
        'Call the Workflow tool with the receipt\'s scriptPath and no args; wait for its completion notice',
        'node kit/scripts/rw-batch.mjs after <the task output file> --instance .',
        'node kit/scripts/reconcile-run.mjs <the task output file> . --monitoring ATTESTATION.json',
        ...review.reviewers.flatMap(reviewer => [`node kit/scripts/rw-batch.mjs review-brief --reviewer ${reviewer}${elective.includes(reviewer) ? ` --ticket ${id}` : ''} --instance .`, `Dispatch the ${reviewer} wrapper as a new agent with the printed prompt unchanged`,
          `node kit/scripts/rw-batch.mjs review --reviewer ${reviewer} --transcript <its agent-*.jsonl> --instance .`]),
        'node kit/scripts/rw-batch.mjs resolve --instance .',
        'node kit/scripts/rw-batch.mjs commit --instance .',
        'node kit/scripts/measure-spawn.mjs <session-dir> --json > METER.json; node kit/scripts/rw-batch.mjs settle METER.json --instance . --run <run id>',
        'node kit/scripts/rw-smoke.mjs verify --instance .'] };
  } catch (error) {
    if (error instanceof Refusal) return { errors: [{ code: 'SMOKE_REFUSED', reason: error.message }] };
    throw error;
  }
}
