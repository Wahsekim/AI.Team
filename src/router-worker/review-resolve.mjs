import { readFileSync, writeFileSync, renameSync, mkdirSync, mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { appendToLedger } from './ledger-append.mjs';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { git, gitRun, acquireLease, releaseLease, HOLDER_WAIT_MS } from './lease.mjs';
import { readBoundary, closeBoundary, stateOf } from './write-boundary.mjs';
import { runCommands, confirmedOf, declaredEnv, envField } from './run-commands.mjs';
import { BATCH_FILE, AFTER_FILE, RESOLUTION_FILE, ARCHIVE, RUN_ID, TICKET_ID, plain } from './batch-files.mjs';
import { changedPaths, contentOf, entriesOf, hooksOf, HOOKS_MOVED } from './product-state.mjs';
import { openBatch, intact, Refusal, ABANDON, alive } from './batch-record.mjs';
import { IN_PROGRESS } from './product-state.mjs';
import { HELD_REASONS, HELD_FOR_OWNER, DEPENDENCY_HELD, FILES_FAILED, waitingOn } from './held-reasons.mjs';
import { treeOf, writesOutside } from './batch-verify.mjs';
import { ticketFiles } from './ticket-files.mjs';
import { lockedIn } from './claim-lock.mjs';
import { reviewGate, requireJudged, verdictsOf, briefsOf, finalOf } from './review-judge.mjs';
import { keptOf, settleOpen } from './review-dialogue.mjs';
import { toldOwner } from './owner-step.mjs';

// ADR 0011, decisions 14 and 15, with the owner's answer of 2026-11-20: once the reviews are over, each ticket a review
// rejected or could not obtain is saved as a patch and taken out of the work tree; when a ticket is still to be
// committed, the verification commands run again, and if they fail or change a file still to be committed, every
// ticket after the first removed one is held too. A pass counts only for the tickets it ran on: one held later makes
// the commands run once more. The resolution record is what commit commits.
export { RESOLUTION_FILE };
export const HELD = 'reviews/held';
const LEDGER = 'pm-decisions.md', AFTER_REMOVAL = 'verification-failed-after-removal';
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const sealed = body => ({ ...body, digest: digest(body) });
const replace = (path, record) => { writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };
const ok = step => step.status === 0 && !step.error;
const literal = (product, args, paths, options = {}) => gitRun(product, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { ...options, input: paths.join('\0') });
// What failed when `briefs` were made, and of it what holds the batch. The latest complete brief's run of the commands decides,
// whichever reviewer it was for: a failure there holds the batch when the tree is exactly what would be committed; otherwise every
// failure is recorded. A record made before briefs were numbered (no seq) comes before every numbered one.
export function failuresAtBriefs(briefs) {
  const ordered = [...briefs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.madeAt > b.madeAt) - (a.madeAt < b.madeAt));
  const failing = brief => (brief?.verification ?? []).filter(run => run.exit !== 0 || run.timedOut)
    .map(({ command, exit, timedOut }) => ({ reviewer: brief.reviewer, attempt: brief.attempt, command, exit, timedOut }));
  // Only a brief that ran every frozen command can clear an earlier failure (no command run proves nothing); a later failure, complete or not, stands.
  const latest = ordered.findLastIndex(brief => brief.verification?.length && !brief.dropped?.length);
  return { failedAtBrief: ordered.flatMap(failing), holding: ordered.slice(Math.max(0, latest)).flatMap(failing) };
}
// What resolve finalizes is the latest verdict of each reviewer. One value stands for that set, for a caller to say what it
// read; the finalizations resolve writes itself leave it as it is.
const recorded = entries => entries.filter(entry => entry.finalizes !== 'resolve');
export function verdictsRead(entries) {
  const latest = new Map(recorded(entries).map(({ reviewer, attempt, digest: verdict }) => [reviewer, { reviewer, attempt, verdict }]));
  return digest([...latest.values()].sort((a, b) => a.reviewer < b.reviewer ? -1 : 1)).replace('sha256:', '').slice(0, 8);
}
// The verdicts are kept in the order they came, so those after the part the caller read are the ones it has not seen.
function requireRead(read, entries) {
  if (read === undefined || read === verdictsRead(entries)) return;
  const all = recorded(entries), seen = all.findLastIndex((_, i) => verdictsRead(all.slice(0, i)) === read), late = seen === -1 ? [] : [...new Set(all.slice(seen).map(entry => entry.reviewer))];
  need(false, `${late.length ? `A verdict was recorded by ${late.map(plain).join(' and ')} meanwhile` : 'The verdicts are not those the caller read: one was recorded or changed meanwhile'}, so the batch was not resolved. Run the same finish again: it reads every verdict as it is now`);
}
export const resolving = resolution => resolution?.stage === 'batch-resolving' && alive(resolution.pid);

// The paths' change from the batch's start as a binary patch, untracked files included, through an index of its own.
function patchOf(product, head, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-held-')), env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    const steps = [gitRun(product, ['read-tree', head], { env }), literal(product, ['add', '-A'], paths, { env })];
    const diff = gitRun(product, ['diff', '--cached', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', head], { env, encoding: 'buffer' });
    need([...steps, diff].every(ok) && diff.stdout.length > 0, 'The patch of a held ticket could not be made');
    return diff.stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Back to the batch's start: a path the start holds is checked out from it, index included; any other is unstaged and deleted.
function removeFrom(product, head, paths) {
  const listed = gitRun(product, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', head, '--', ...paths]);
  need(ok(listed), 'The paths of a held ticket could not be read from the batch\'s start');
  const tracked = new Set(listed.stdout.split('\0').filter(Boolean)), old = paths.filter(path => tracked.has(path)), fresh = paths.filter(path => !tracked.has(path));
  if (old.length) need(ok(literal(product, ['checkout', head], old)), `${old.slice(0, 5).map(plain).join(', ')} could not be checked out from the batch's start`);
  if (fresh.length) need(ok(literal(product, ['rm', '--cached', '-q', '--ignore-unmatch'], fresh)), `${fresh.slice(0, 5).map(plain).join(', ')} could not be unstaged`);
  for (const path of fresh) rmSync(join(product, path), { force: true });
  const still = changedPaths(product).filter(path => paths.includes(path));
  need(!still.length, `${still.slice(0, 5).map(plain).join(', ')} still show as changed after the held ticket was removed`);
}
const savePatch = (instance, patch, bytes) => { const file = join(instance, patch); mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, bytes); renameSync(`${file}.tmp`, file); };
export const heldAt = (runId, ticket) => typeof runId === 'string' && RUN_ID.test(runId) ? `${HELD}/${runId}/${ticket}.patch` : null;
// What a ticket whose removal failed part-way still has in the tree is also in the patch saved before the removal.
export const savedWhole = patch => `its saved patch ${patch} is the complete one: discard what is left of that ticket in the work tree, and do not save it again`;
// Which ticket a changed path belongs to is told only by the records before and after sealed.
export const attributable = (batch, after) => intact(batch, 'batch-open') && intact(after, 'batch-closed') && after.batchDigest === batch.digest && Array.isArray(batch.tickets) && Array.isArray(after.tickets);
export const BY_HAND = 'no command of the kit can tell which ticket each changed path belongs to: save it by hand before the work tree is cleaned (in the product: git add -A, then git diff --cached --binary HEAD > <a file outside the product>)';
// A patch is one section per file: a saved patch holds what is left of its ticket when it holds each section of that part.
const sections = bytes => bytes.toString('latin1').split(/^(?=diff --git )/m);
const holdsAll = (saved, part) => { const whole = new Set(sections(saved)); return sections(part).every(section => whole.has(section)); };
export const productState = (productRoot, taken) => {
  const head = git(productRoot, 'rev-parse', 'HEAD')?.trim(), gitDir = git(productRoot, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
  let changed = null; try { changed = changedPaths(productRoot); } catch { /* named below */ }
  const problem = taken.errors ? `The lock on the product repository could not be taken: ${taken.errors[0].reason}` : !head || !gitDir ? 'The product repository cannot be read'
    : busy.length ? `A Git operation is in progress in the product repository (${busy.join(', ')})` : changed ? null : 'The state of the product repository cannot be read';
  return { head, changed, problem };
};

// One ticket's work in the work tree (`changed` less what is not `recorded` as its own) saved at `patch` against `head`, then
// taken out. Nothing is removed before its patch is on disk, and a patch already there is never written over: one with the
// same bytes is the work of a run that died after saving it, one that holds all that is left is a removal that failed part-way.
// Out of the tree, the ticket is named by the one of `found` on disk written last. `finish`: such a part-way removal is finished.
export function setAside({ instance, productRoot, head, changed, problem, recorded, patch, found, finish = false }) {
  const paths = changed ? changed.filter(path => recorded.includes(path)) : recorded;
  if (changed && !paths.length) {
    const at = [...new Set(found)].filter(path => path && exists(join(instance, path))).sort((a, b) => lstatSync(join(instance, a)).mtimeMs - lstatSync(join(instance, b)).mtimeMs).at(-1);
    return at ? { state: 'patch', patch: at } : { state: 'not-in-tree' };
  }
  let saved = false;
  try {
    need(!problem, problem);
    const bytes = patchOf(productRoot, head, paths), file = join(instance, patch);
    const kept = exists(file) ? readFileSync(file) : null;
    if (!kept) savePatch(instance, patch, bytes);
    else if (!kept.equals(bytes)) {
      saved = holdsAll(kept, bytes);
      need(saved && finish, saved ? `what is left of this ticket in the work tree is all in ${patch}, saved before a removal that failed part-way` : `${patch} already holds another patch, which is not written over`);
    }
    saved = true;
    removeFrom(productRoot, head, paths);
    return { state: 'patch', patch };
  } catch (error) { return { state: 'in-tree', paths, problem: plain(error?.message ?? error).slice(0, 300), ...(saved ? { patch } : {}) }; }
}

// ADR 0012, decision 5: abort finalizes a provisional review as unobjected and an objected one as not obtained, before holdUnpassed
// weighs the verdicts. Returns why that failed, or null; a review that cannot be finalized here passes no ticket.
export function settleForAbort(instance) {
  const after = readJSON(join(instance, AFTER_FILE)), batch = readJSON(join(instance, BATCH_FILE));
  if (!(intact(after, 'batch-closed') && intact(batch, 'batch-open') && batch.runId === after.runId)) return null;
  try { settleOpen({ instance, batch, after, cause: 'abort' }); return null; } catch (error) { return plain(error?.message ?? String(error)).slice(0, 300); }
}

// ADR 0012, decision 5: a finalization an abort could not finish is finished by the next before, from the archived records,
// with the history resolve writes, once. Returns, for each archive that still owes it, why, and the tickets its open reviews
// cover, as blockedTickets takes blocks: those tickets, and the tickets that resume their saved work, wait for it.
export const settleAborted = (instance, ids) => owedReviews(instance, ids, settleOpen);
// The same for plan-check, which writes nothing: a retry writes, so each open one is still owed, for the reason its abort recorded.
export const owedByAborts = (instance, ids) => owedReviews(instance, ids, (_, recorded) => need(false, recorded));
// The reviewers whose review in these verdicts is not finished.
export const openIn = record => Object.values(record?.reviews ?? {}).filter(review => review?.intent || ['provisional', 'objected'].includes(review?.state)).map(review => review.reviewer);
function owedReviews(instance, ids, finish) {
  const owed = [];
  for (const id of ids) {
    const dir = join(instance, ARCHIVE, id), keptAt = join(dir, 'reviews.json'), kept = readJSON(keptAt);
    const recorded = readJSON(join(dir, 'abandoned.json'))?.unsettled;
    if (!recorded) continue;
    const open = openIn(kept);
    if (kept && !open.length) continue;
    const batch = readJSON(join(dir, 'batch.json')), after = readJSON(join(dir, 'after.json'));
    try {
      need(intact(batch, 'batch-open') && intact(after, 'batch-closed') && batch.runId === after.runId && batch.runId === id, 'its archived batch records were changed');
      finish({ instance, batch, after, cause: 'abort', keptAt }, recorded);
    } catch (error) {
      // A review this retry finalized before another failed covers nothing now.
      const now = readJSON(keptAt), still = now && openIn(now).length ? openIn(now) : open;
      const covered = (kept?.entries ?? []).filter(entry => still.includes(entry?.reviewer)).flatMap(entry => entry.tickets ?? []).map(item => item?.id);
      const tickets = (covered.length ? covered : (batch?.tickets ?? []).map(item => item?.id)).filter(item => typeof item === 'string');
      owed.push({ id, reason: plain(error?.message ?? String(error)).slice(0, 300), ticket: tickets[0], tickets, paths: [] });
    }
  }
  return owed;
}

// ADR 0011, amendment of 2026-11-26: abort holds each ticket after flagged that no review passed, and each one resolve held.
// Against the product's HEAD, where a resume applies; a saved patch is never written over, so a second abort finds the first one's work done.
export function holdUnpassed({ instance, productRoot, runId }) {
  const after = readJSON(join(instance, AFTER_FILE));
  if (!Array.isArray(after?.tickets)) return [];
  const tickets = after.tickets.filter(ticket => typeof ticket?.id === 'string' && TICKET_ID.test(ticket.id) && Array.isArray(ticket.changedPaths) && ticket.changedPaths.every(path => typeof path === 'string'));
  // A record changed since after wrote it cannot say which ticket a review needed: nothing is taken out on its word.
  if (!intact(after, 'batch-closed')) return tickets.filter(ticket => ticket.changedPaths.length)
    .map(ticket => ({ ticket: ticket.id, reason: 'not-reviewed', state: 'in-tree', paths: ticket.changedPaths, problem: `${AFTER_FILE} is not the record after wrote: it was changed since after wrote it, so nothing is taken out` }));
  let verdicts = [];
  try { verdicts = verdictsOf(instance, after.runId); } catch { /* verdicts that cannot be read pass no ticket */ }
  const resolution = readJSON(join(instance, RESOLUTION_FILE)), byResolve = new Map((Array.isArray(resolution?.removed) ? resolution.removed : []).map(entry => [entry?.ticket, entry]));
  // Why no review passed it, weighed as reviewGate weighs it; a reviewer with no final verdict never reviewed it.
  const outcome = (id, reviewer) => { const final = finalOf(verdicts, reviewer), verdict = final?.tickets?.find?.(item => item?.id === id)?.verdict;
    return !final ? 'not-reviewed' : verdict === 'passed' ? null : ['rejected', HELD_FOR_OWNER].includes(verdict) ? verdict : 'review-not-obtained'; };
  const reasonOf = ticket => { const resolved = byResolve.get(ticket.id)?.reason; if (HELD_REASONS.includes(resolved)) return resolved;
    const outcomes = (Array.isArray(ticket.review?.required) ? ticket.review.required : []).map(reviewer => outcome(ticket.id, reviewer));
    return outcomes.find(reason => reason === HELD_FOR_OWNER) ?? outcomes.find(reason => reason === 'rejected') ?? outcomes.find(Boolean) ?? null; };
  // An owner's edit of a shared file is in its follower's file: the follower is held with an owner held here. Owners come first.
  const reasons = new Map(), carried = id => (Array.isArray(after.shared) ? after.shared : []).some(entry => entry?.follower === id && reasons.get(entry.owner));
  for (const ticket of tickets) reasons.set(ticket.id, reasonOf(ticket) ?? (carried(ticket.id) ? DEPENDENCY_HELD : null));
  const held = tickets.map(ticket => ({ ticket: ticket.id, reason: reasons.get(ticket.id), recorded: ticket.changedPaths })).filter(entry => entry.reason);
  if (!held.length) return [];
  // abort releases this team's lock, which a resolve still running holds: its removals are not raced.
  if (resolving(resolution))
    return held.map(({ ticket, reason, recorded }) => ({ ticket, reason, state: 'in-tree', paths: recorded, problem: `A resolve of this batch is still running (process ${resolution.pid}); nothing is taken out while it runs` }));
  const taken = acquireLease({ teamRoot: instance, productRoot, command: true });
  try {
    const { head, changed, problem } = productState(productRoot, taken);
    return held.map(({ ticket, reason, recorded }) => {
      // An abort that archives under another name than the batch's run id finds what resolve or an earlier abort saved under that id.
      const out = setAside({ instance, productRoot, head, changed, problem, recorded, patch: heldAt(runId, ticket), found: [heldAt(after.runId, ticket), heldAt(runId, ticket)] });
      return out.state === 'patch' ? { ticket, reason, state: 'patch', patch: out.patch, by: out.patch === byResolve.get(ticket)?.patch ? 'resolve' : 'abort' } : { ticket, reason, ...out };
    });
  } finally { if (!taken.errors) releaseLease({ productRoot, lease: taken.lease.digest }); }
}

// The commits after the first removed one, from the first ticket whose file a command changed if that comes earlier.
function heldAfterVerification(commits, first, verification) {
  if (!verification?.ran || (!verification.failed && !verification.changed.length)) return [];
  const changedAt = commits.findIndex(commit => commit.paths.some(path => verification.changed.includes(path)));
  return commits.slice(changedAt === -1 ? first + 1 : Math.min(first + 1, changedAt));
}

const allBriefs = (instance, batch) => batch.review.reviewers.flatMap(reviewer => briefsOf(instance, reviewer, batch.runId));
// What resolve decides from, or in `resolved` the resolution when it is finished.
function recordsOf(teamRoot, instanceRoot) {
  const { instance, batch } = openBatch(teamRoot, instanceRoot), after = readJSON(join(instance, AFTER_FILE)), path = join(instance, RESOLUTION_FILE);
  need(intact(after, 'batch-closed') && after.batchDigest === batch.digest, `The batch is not closed, or ${AFTER_FILE} was changed or belongs to another batch. ${ABANDON}`);
  const kept = exists(path) ? readJSON(path) : null;
  if (intact(kept, 'batch-resolved') && kept.afterDigest === after.digest) return { resolved: kept };
  need(!kept || (kept.stage === 'batch-resolving' && kept.runId === batch.runId && kept.afterDigest === after.digest && Array.isArray(kept.removed)), `${RESOLUTION_FILE} cannot be read, or belongs to another batch. ${ABANDON}`);
  const boundary = readBoundary(instance);
  need(boundary && ((stateOf(boundary) === 'review' && boundary.runId === batch.runId) || (kept && (boundary.periodic || stateOf(boundary) === 'closed'))), 'No batch is in review in this team: resolve follows the reviews of a flagged batch');
  return { instance, batch, after, kept, reviews: keptOf(instance, batch.runId), briefs: allBriefs(instance, batch) };
}

// `read`: the verdicts the caller read, as verdictsRead gives them; any other set by now is refused.
export function resolveBatch({ teamRoot, instanceRoot, run = runCommands, read }) {
  let lease = null, product;
  try {
    need(read === undefined || /^[0-9a-f]{8}$/.test(read), '--read is the first 8 characters of the digest of the verdicts read');
    const asked = recordsOf(teamRoot, instanceRoot);
    if (asked.resolved) return asked.resolved;
    product = asked.batch.productRoot;
    // Held to the end: every command that records a verdict needs this lease too.
    const taken = acquireLease({ teamRoot: asked.instance, productRoot: product, command: true, waitMs: HOLDER_WAIT_MS });
    need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`); lease = taken.lease.digest;
    const found = recordsOf(teamRoot, instanceRoot);
    // Another resolve may have finished between the first read and the lock.
    if (found.resolved) return found.resolved;
    const { instance, batch, after, kept, reviews, briefs } = found, path = join(instance, RESOLUTION_FILE);
    requireRead(read, reviews.entries);
    if (JSON.stringify(found) !== JSON.stringify(asked)) requireJudged(instance, batch, after);
    need(JSON.stringify(found) === JSON.stringify(asked), 'A verdict, a brief or the resolution of the batch changed while this resolve waited for the lock on the product repository; nothing was resolved. Read it, then run resolve again');
    // ADR 0012, decision 5: resolve finalizes each provisional review, before the verdicts are read, and only once no reviewer
    // is still to judge: a refusal leaves the PM its objection to every provisional review.
    if (!kept) settleOpen({ instance, batch, after, cause: 'resolve', ready: () => requireJudged(instance, batch, after) });
    const verdicts = verdictsOf(instance, batch.runId), reviewsDigest = digest(verdicts);
    // settleOpen may have finished a second answer that a stopped command left half done.
    requireRead(read, verdicts);
    need(!kept || kept.reviewsDigest === reviewsDigest, `${RESOLUTION_FILE} was started on other verdicts than those in the team now. ${ABANDON}`);
    const { env, reason: envChanged, ownerStep } = declaredEnv(instance, batch);
    if (envChanged) throw new Refusal(`${envChanged}. Nothing was changed. ${ABANDON}`, {}, ownerStep);
    const { reasons, heldWithoutCommit } = reviewGate(instance, batch, after, verdicts);
    const { failedAtBrief, holding } = failuresAtBriefs(briefs);
    const named = runs => runs.map(run => `${plain(run.command)} (${run.reviewer}'s brief ${run.attempt}: ${run.timedOut ? 'timed out' : `exit ${run.exit}`})`).join(', '), failures = named(failedAtBrief);
    need(!holding.length || batch.preexisting.length || after.left.length || reasons.some(Boolean) || heldWithoutCommit.length, `A verification command failed when the review was briefed, on a work tree that held only what would be committed: ${named(holding)}. ${ABANDON}`);

    need(git(product, 'rev-parse', 'HEAD')?.trim() === batch.productHead, `The product branch moved since the batch opened. ${ABANDON}`);
    need(git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() === batch.branch, `The product repository is no longer on the batch's branch (${plain(batch.branch)}). ${ABANDON}`);
    const gitDir = git(product, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
    need(gitDir && !busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
    need(hooksOf(product).digest === batch.hooks?.digest, `${HOOKS_MOVED}. ${ABANDON}`);

    let journal = { schemaVersion: 1, stage: 'batch-resolving', runId: batch.runId, batchDigest: batch.digest, afterDigest: after.digest, reviewsDigest, pid: process.pid,
      removed: kept?.removed ?? [], verification: kept?.verification ?? null, ranOn: kept?.ranOn, condemned: kept?.condemned };
    const save = next => { journal = next; replace(path, journal); };
    // review-brief records under this lock, not always under the lease, and refuses once the journal is there.
    lockedIn(instance, () => { requireJudged(instance, batch, after); need(JSON.stringify(allBriefs(instance, batch)) === JSON.stringify(briefs), 'A brief was made while this resolve ran; nothing was resolved. Run resolve again'); save(journal); }, RESOLUTION_FILE);
    for (const entry of journal.removed) need(exists(join(instance, entry.patch)) && bytesDigest(readFileSync(join(instance, entry.patch))) === entry.patchDigest, `${plain(entry.patch)} is missing or was changed since resolve saved it. ${ABANDON}`);

    const commits = after.commits, pinned = id => after.tickets.find(ticket => ticket.id === id) ?? {};
    const isRemoved = id => journal.removed.some(entry => entry.ticket === id);
    // The first ticket taken out: by a review, or by the file check below, which may hold an earlier ticket.
    const firstOut = () => commits.findIndex((commit, i) => reasons[i] || isRemoved(commit.ticket));
    // What Git would record, as commit binds it; an earlier kit's record pinned only the bytes.
    const drift = list => list.flatMap(commit => { const { entries, content = {} } = pinned(commit.ticket), now = entries ? entriesOf(product, batch.productHead, commit.paths) : contentOf(product, commit.paths);
      return commit.paths.filter(file => now[file] !== (entries ?? content)[file]); });
    // What is not yet removed must be what after recorded and the reviewers read; on a resume, the tickets the commands
    // already condemned are exempt, since a command may have changed them.
    // They are kept from the run on, since a ticket held later may come before them; an earlier kit's journal has none.
    const condemnedOf = verification => heldAfterVerification(commits, firstOut(), verification).map(commit => commit.ticket);
    journal = { ...journal, condemned: journal.condemned ?? condemnedOf(journal.verification) };
    const moved = drift(commits.filter(commit => !isRemoved(commit.ticket) && !journal.condemned.includes(commit.ticket)));
    need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since after; what would be committed is not what was reviewed. Restore it, or abort the batch`);

    // A removal the journal records may not have happened: a resolve that died between saving a patch and removing its work
    // left it in the tree (review R30-02). What is left must be part of the saved patch; anything else was written since
    // (by hand, or by a command), and stays. A removal recorded as done is not judged again: a command may since have written there.
    const cleared = id => save({ ...journal, removed: journal.removed.map(entry => entry.ticket === id ? { ...entry, cleared: true } : entry) });
    for (const entry of journal.removed.filter(item => item.cleared !== true)) {
      const left = changedPaths(product).filter(file => entry.paths.includes(file));
      if (left.length) {
        need(holdsAll(readFileSync(join(instance, entry.patch)), patchOf(product, batch.productHead, left)),
          `${left.slice(0, 5).map(plain).join(', ')} of held ticket ${plain(String(entry.ticket))} changed since resolve saved ${plain(entry.patch)} (an edit by hand, or a command's write); nothing was removed. Save or undo that change, then run resolve again`);
        removeFrom(product, batch.productHead, entry.paths);
      }
      cleared(entry.ticket);
    }
    const hold = (commit, reason, extra = {}) => {
      if (isRemoved(commit.ticket)) return;
      const patch = `${HELD}/${batch.runId}/${commit.ticket}.patch`, bytes = patchOf(product, batch.productHead, commit.paths);
      savePatch(instance, patch, bytes);
      save({ ...journal, removed: [...journal.removed, { ticket: commit.ticket, reason, ...extra, patch, patchDigest: bytesDigest(bytes), paths: commit.paths }] });
      removeFrom(product, batch.productHead, commit.paths);
      cleared(commit.ticket);
    };
    // Before the commands run again, so they judge the tree that is committed.
    const holdDependents = () => { const waits = waitingOn(batch.tickets, [...journal.removed.map(entry => entry.ticket), ...heldWithoutCommit]);
      for (const commit of commits.filter(entry => waits[entry.ticket])) hold(commit, DEPENDENCY_HELD, { waitsOn: waits[commit.ticket] }); };
    commits.forEach((commit, i) => { if (reasons[i]) hold(commit, reasons[i]); });
    // A link to a file a held ticket wrote no longer resolves (review R02-02): the files of the tickets still to commit are checked
    // again on the tree that will be committed, after every hold, until a check holds nothing more; their dependents follow.
    const holdFailingFiles = () => {
      const listed = gitRun(product, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', batch.productHead]);
      need(ok(listed), `The files of the product's commit ${batch.productHead} cannot be listed (git ls-tree failed); run resolve again`);
      for (let count = -1; count !== journal.removed.length;) {
        count = journal.removed.length;
        const failedFiles = ticketFiles({ productRoot: product, tickets: batch.tickets, passed: commits.filter(commit => !isRemoved(commit.ticket)).map(commit => commit.ticket),
          changed: changedPaths(product).filter(file => !batch.preexisting.includes(file)), head: listed.stdout.split('\0').filter(Boolean), dependents: ids => Object.keys(waitingOn(batch.tickets, ids)) });
        for (const { ticket, missing, brokenLinks } of failedFiles) hold(commits.find(commit => commit.ticket === ticket), FILES_FAILED, { missing, brokenLinks });
        holdDependents();
      }
    };
    const toCommit = () => commits.filter(commit => !isRemoved(commit.ticket)), idsOf = list => list.map(commit => commit.ticket);
    const runAgain = () => {
      const list = toCommit(), committing = new Set(list.flatMap(commit => commit.paths));
      const { allowed, commands, dropped } = confirmedOf(instance, batch.verificationCommands);
      // What Git shows outside the tickets to commit, as after keeps it (review R02-01).
      const rest = () => treeOf(product, batch.productHead, file => !committing.has(file)), aside = rest();
      const runs = run({ productRoot: product, commands, frozen: batch.verificationCommands, allowed, declared: env });
      need(!runs.errors, runs.errors?.[0]?.reason);
      // No confirmed command left to run proves nothing about the tickets that remain.
      const failed = !runs.length || runs.some(entry => entry.exit !== 0 || entry.timedOut);
      const verification = { ran: true, failed, commands: runs.map(({ command, exit, timedOut, outputDigest, tail }) => ({ command, exit, timedOut, outputDigest, tail })), dropped, ...envField(env),
        changed: drift(list).sort(), ...writesOutside(product, batch.productHead, aside, rest()), outsideAtStart: Object.keys(aside).sort() };
      save({ ...journal, verification, ranOn: idsOf(list), condemned: condemnedOf(verification) });
    };
    const passed = () => !journal.verification.failed && !journal.verification.changed.length;
    // Each run after the first follows a pass and a removal since it, so there are at most as many runs as tickets.
    const mustRun = () => journal.removed.length > 0 && toCommit().length > 0 && (!journal.verification || (passed() && digest(journal.ranOn ?? null) !== digest(idsOf(toCommit()))));
    for (let again = true; again;) {
      for (const commit of commits.filter(entry => journal.condemned.includes(entry.ticket))) hold(commit, AFTER_REMOVAL);
      holdDependents();
      if (journal.removed.length) holdFailingFiles();
      again = mustRun();
      if (again) runAgain();
    }

    const now = readBoundary(instance);
    if (now && stateOf(now) === 'review') closeBoundary({ teamRoot: instance });
    const at = new Date().toISOString(), removed = journal.removed, plan = commits.filter(commit => !isRemoved(commit.ticket));
    // A path changed now that after did not leave and no ticket to commit holds was written since after: by a command, at a
    // brief or here, or by hand. commit leaves it uncommitted and names it.
    const seen = new Set([...after.left, ...plan.flatMap(commit => commit.paths)]);
    const wrote = changedPaths(product).filter(file => !batch.preexisting.includes(file) && !seen.has(file));
    const verification = { ...(journal.verification ?? { ran: false, failed: false, commands: [], dropped: [], changed: [] }), wrote };
    const record = sealed({ schemaVersion: 1, stage: 'batch-resolved', runId: batch.runId, batchDigest: batch.digest, afterDigest: after.digest, reviewsDigest, resolvedAt: at,
      removed, verification, failedAtBrief, commits: plan, left: after.left });
    const again = `${verification.ran ? `; verification run again ${verification.failed ? 'FAILED' : 'passed'}${verification.changed.length ? `, changed ${verification.changed.slice(0, 10).map(plain).join(', ')}` : ''}` : ''}${wrote.length ? `; written since after, left uncommitted: ${wrote.slice(0, 10).map(plain).join(', ')}` : ''}`;
    appendToLedger(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${batch.runId} RESOLVED: ${removed.length ? `held ${removed.map(entry => `${entry.ticket} (${entry.reason}${entry.waitsOn ? ` on ${entry.waitsOn.join(', ')}` : ''})`).join(', ')} as patches under ${HELD}/${batch.runId}/` : 'nothing held'}; ${plan.length} to commit${again}${failures ? `; verification failed when the review was briefed: ${failures}` : ''}.\n`);
    replace(path, record);
    return record;
  } catch (error) {
    return { errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: error instanceof Refusal ? error.message : `The batch could not be resolved: ${error?.code ?? error?.message}` }], ...toldOwner([error?.ownerStep]) };
  } finally { if (lease) releaseLease({ productRoot: product, lease }); }
}
