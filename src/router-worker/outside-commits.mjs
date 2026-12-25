import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRun } from './lease.mjs';
import { ARCHIVE, readJSON, plain } from './batch-files.mjs';
import { intact } from './batch-record.mjs';

// The commits on the batch's branch that no batch made.

const SHA = /^[a-f0-9]{40}$/, MODE_FILE = 'profiles/team-mode.json';
// The commit the product was on when the team went live, which the switch records; its `commit` is null when the product had none.
// A file that cannot be read gives a start with no commit, which is refused: only a team whose file names none has no start.
const startOf = instance => { const mode = readJSON(join(instance, MODE_FILE)); return mode ? mode.reviewsFrom : {}; };

// ADR 0011, amendment of 2026-11-26: the commits on the branch since the end of the newest batch archived on it (its last
// kit commit, or its start when the kit committed nothing) were made outside the kit: every id, oldest first, and their
// `count`. When that end cannot be told, they are the commits of HEAD that no archived batch holds, and `reason` says why.
// With no batch archived on the branch, they are those since the team went live (`since.runId` is null), less those a batch made or named.
// `commits` is null, with a reason, when no batch was archived on the branch of a team with no recorded start, or Git cannot list them.
// `archived`: [{ id, record }], each archive's batch record as read, null when it cannot be read.
export const NO_BATCH_ON_BRANCH = 'No batch was archived on this branch';
const failedRun = run => plain(run.error ? (run.error.code === 'ETIMEDOUT' ? 'timed out' : run.error.code ?? run.error.message) : `exit ${run.status}: ${String(run.stderr ?? '').trim().split('\n')[0]}`).slice(0, 200);
function outsideCommits(instance, archived, productRoot, branch) {
  const placed = archived.map(({ id, record }) => {
    if (typeof record?.openedAt === 'string' && typeof record.branch === 'string' && SHA.test(record.productHead ?? '')) return { id, record, time: record.openedAt, branch: record.branch };
    // A batch record that cannot be read is placed by the other records of its archive: with no time it counts as the newest,
    // with no branch as one on this branch, since its own commits would otherwise be counted against an older batch.
    const at = name => readJSON(join(instance, ARCHIVE, id, name));
    return { id, record: null, time: [at('after.json')?.closedAt, at('abandoned.json')?.archivedAt, at('commit.json')?.committedAt].find(value => typeof value === 'string') ?? '\uffff',
      branch: [record?.branch, at('commit.json')?.branch].find(value => typeof value === 'string') ?? branch };
  }).filter(entry => entry.branch === branch).sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const last = placed.at(-1);
  const madeOf = id => [readJSON(join(instance, ARCHIVE, id, 'commit.json'))?.commits, readJSON(join(instance, ARCHIVE, id, 'commits.json'))?.commits].find(Array.isArray) ?? [];
  const list = (range, since, reason) => {
    const listed = gitRun(productRoot, ['rev-list', '--reverse', '--ignore-missing', '--stdin'], { timeout: 60000, input: range.join('\n') + '\n' });
    if (listed.status !== 0 || listed.error) return { since, commits: null, reason: `${reason ? `${reason}; ` : ''}Git could not list the commits made since (${failedRun(listed)})` };
    const ids = listed.stdout.split('\n').filter(Boolean);
    return { since, commits: ids, count: ids.length, ...(reason ? { reason } : {}) };
  };
  const sinceStart = start => {
    if (start === undefined) return { since: null, commits: null, reason: NO_BATCH_ON_BRANCH };
    const commit = start?.commit, since = { runId: null, commit }, none = reason => ({ since, commits: null, reason });
    if (commit !== null && !(typeof commit === 'string' && SHA.test(commit))) return none(`reviewsFrom in ${MODE_FILE} is damaged or cannot be read: its commit is neither a full commit id nor null; restore it`);
    const shared = commit && gitRun(productRoot, ['merge-base', commit, 'HEAD'], { timeout: 60000 });
    if (shared && (shared.status !== 0 || shared.error)) return none(`The commit the team went live at (${commit.slice(0, 8)}) shares no history with the branch the product is on, or Git cannot read it (${failedRun(shared)}). Check out a branch that holds it; when the history was rewritten, set reviewsFrom.commit in ${MODE_FILE} to the commit that replaced it`);
    const found = list([commit ? `${commit}..HEAD` : 'HEAD'], since, shared && shared.stdout.trim() !== commit ? 'That commit is not an ancestor of HEAD: the branch was rebuilt since; counted instead: every commit of HEAD it does not hold' : undefined);
    const known = new Set(archived.flatMap(({ id, record }) => [...madeOf(id).map(made => made?.sha), ...(intact(record, 'batch-open') ? record.outsideCommits?.commits ?? [] : [])]));
    const commits = found.commits?.filter(sha => !known.has(sha));
    return commits ? { ...found, commits, count: commits.length } : found;
  };
  // Where the end is not known, every commit of HEAD that no archived batch holds is counted: a commit is never dropped.
  const unknownEnd = (since, reason) => list(['HEAD', ...new Set(archived.flatMap(({ id, record }) => [record?.productHead, ...madeOf(id).map(commit => commit?.sha)]).filter(sha => SHA.test(sha ?? '')).map(sha => `^${sha}`))],
    since, `${reason}; counted instead: every commit of HEAD that no archived batch holds`);
  if (!last) return sinceStart(startOf(instance));
  if (!last.record) return unknownEnd({ runId: last.id, commit: null }, `The batch record of ${plain(last.id)}, the newest batch archived on this branch, cannot be read: where that batch ended is not known`);
  const made = madeOf(last.id).at(-1)?.sha;
  const since = { runId: last.id, commit: SHA.test(made ?? '') ? made : last.record.productHead }, end = `batch ${plain(last.id)} (${since.commit.slice(0, 8)})`;
  const ancestor = gitRun(productRoot, ['merge-base', '--is-ancestor', since.commit, 'HEAD'], { timeout: 60000 });
  if (ancestor.status === 1 && !ancestor.error) return unknownEnd(since, `The end of ${end} is not an ancestor of HEAD: the branch was rebuilt since`);
  if (ancestor.status !== 0 || ancestor.error) return unknownEnd(since, `Git could not tell whether the end of ${end} is an ancestor of HEAD (${failedRun(ancestor)})`);
  return list([`${since.commit}..HEAD`], since);
}
// The same, between batches, on the branch the product is on now.
export function outsideNow(instance, productRoot) {
  const branch = git(productRoot, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim();
  if (!branch) return { since: null, commits: null, reason: 'The product repository is not on a branch; check out its working branch' };
  let ids; try { ids = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name); } catch { ids = []; }
  return outsideCommits(instance, ids.map(id => ({ id, record: readJSON(join(instance, ARCHIVE, id, 'batch.json')) })), productRoot, branch);
}

// What the kit cannot vouch for in a team that went live before its start was recorded; null once a batch has said it.
export function notVouchedFor(instance, archived, { branch, head }) {
  if (startOf(instance) !== undefined || archived.some(({ record }) => record?.notVouchedFor)) return null;
  const first = archived.map(({ record }) => record).filter(record => record?.branch === branch && typeof record.openedAt === 'string' && SHA.test(record.productHead ?? '')).sort((a, b) => a.openedAt.localeCompare(b.openedAt))[0];
  const upTo = first?.productHead ?? head;
  return { branch, upTo, note: `This team has no record of the commit it went live at. The kit cannot vouch for a commit made by hand on a branch before its first batch there: on ${plain(branch)}, any commit up to ${upTo.slice(0, 8)}. No outside review finds such a commit by itself. To have one reviewed, between batches: rw-batch.mjs outside-brief --reviewer <reviewer> --commit <sha> --instance <instance-root>, with one --commit for each. This is said until a batch that said it is archived` };
}

export { outsideCommits };
