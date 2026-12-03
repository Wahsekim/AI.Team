import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitRun } from './lease.mjs';
import { runCommands } from './run-commands.mjs';

// The product's push-gate check (its pipeline's scan of the pushed commits) judges the commits commit is about to make, before
// HEAD moves: they are built through an index of their own, then checked out in a disposable work tree where the command runs.
// Detail: batch-reference.md, "The push-gate check".
const said = result => `${result.error?.code ?? ''} ${result.stderr ?? ''}`.trim().slice(0, 300);

// The commits of `plan` on `parent` (null for a repository with no commit), as commit would make them, in no branch: their ids.
export function candidateCommits(product, parent, plan) {
  const scratch = mkdtempSync(join(tmpdir(), 'rw-push-gate-index-')), env = { GIT_INDEX_FILE: join(scratch, 'index') };
  const run = (args, input) => { const ran = gitRun(product, args, { env, input }); if (ran.status !== 0 || ran.error) throw new Error(`git ${args[0]} failed: ${said(ran)}`); return ran.stdout.trim(); };
  try {
    run(parent ? ['read-tree', parent] : ['read-tree', '--empty']);
    let tip = parent;
    return plan.map(commit => {
      // --remove records a path the work tree no longer holds as deleted, as git add -A does.
      run(['update-index', '--add', '--remove', '-z', '--stdin'], commit.paths.join('\0'));
      tip = run(['commit-tree', run(['write-tree']), ...(tip ? ['-p', tip] : []), '-m', commit.message]);
      return tip;
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Runs `command` at `head`, checked out, with BASE and HEAD naming the range; BASE is empty when the product had no commit.
export function runGate(product, command, base, head) {
  const scratch = mkdtempSync(join(tmpdir(), 'rw-push-gate-')), tree = join(scratch, 'tree');
  try {
    // No hook of the product runs on this checkout: it is the kit's, not a change of the product.
    const added = gitRun(product, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', tree, head]);
    if (added.status !== 0 || added.error) throw new Error(`git worktree add failed: ${said(added)}`);
    const [{ exit, timedOut, overflowed, outputDigest, tail }] = runCommands({ productRoot: tree, commands: [command], frozen: [command], allowed: [command], env: { BASE: base ?? '', HEAD: head } });
    return { command, base, head, exit, timedOut, ...(overflowed ? { overflowed } : {}), outputDigest, tail };
  } finally {
    const removed = gitRun(product, ['worktree', 'remove', '--force', tree]);
    rmSync(scratch, { recursive: true, force: true });
    if (removed.status !== 0) gitRun(product, ['worktree', 'prune']);
  }
}
