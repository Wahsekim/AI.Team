import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRun } from './lease.mjs';
import { ARCHIVE, readJSON, plain } from './batch-files.mjs';

// The commits on the batch's branch that no batch made.

const SHA = /^[a-f0-9]{40}$/;

// ADR 0011, amendment of 2026-11-26: the commits on the branch since the end of the newest batch archived on it (its last
// kit commit, or its start when the kit committed nothing) were made outside the kit: every id, oldest first, and their
// `count`. When that end cannot be told, they are the commits of HEAD that no archived batch holds, and `reason` says why.
// `commits` is null, with a reason, when no batch was archived on the branch or Git cannot list them.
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
  if (!last) return { since: null, commits: null, reason: NO_BATCH_ON_BRANCH };
  const madeOf = id => [readJSON(join(instance, ARCHIVE, id, 'commit.json'))?.commits, readJSON(join(instance, ARCHIVE, id, 'commits.json'))?.commits].find(Array.isArray) ?? [];
  const list = (range, since, reason) => {
    const listed = gitRun(productRoot, ['rev-list', '--reverse', '--ignore-missing', '--stdin'], { timeout: 60000, input: range.join('\n') + '\n' });
    if (listed.status !== 0 || listed.error) return { since, commits: null, reason: `${reason ? `${reason}; ` : ''}Git could not list the commits made since (${failedRun(listed)})` };
    const ids = listed.stdout.split('\n').filter(Boolean);
    return { since, commits: ids, count: ids.length, ...(reason ? { reason } : {}) };
  };
  // Where the end is not known, every commit of HEAD that no archived batch holds is counted: a commit is never dropped.
  const unknownEnd = (since, reason) => list(['HEAD', ...new Set(archived.flatMap(({ id, record }) => [record?.productHead, ...madeOf(id).map(commit => commit?.sha)]).filter(sha => SHA.test(sha ?? '')).map(sha => `^${sha}`))],
    since, `${reason}; counted instead: every commit of HEAD that no archived batch holds`);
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

export { outsideCommits };
