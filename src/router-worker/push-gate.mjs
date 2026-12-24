import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitRun } from './lease.mjs';
import { runCommands } from './run-commands.mjs';
import { GATE_TREE, isGateTree } from './isolation.mjs';

// The product's push-gate check (its pipeline's scan of the pushed commits) judges the commits commit is about to make, before
// HEAD moves: they are built through an index of their own, then checked out in a disposable work tree where the command runs.
// Detail: batch-reference.md, "The push-gate check".
const said = result => `${result.error?.code ?? ''} ${result.stderr ?? ''}`.trim().slice(0, 300);

// A planned path the check reads (a scanner file of `paths`; a bare entry is a file or a folder), compared without case as claims are.
export const scannerFile = (paths, path) => paths.some(entry => { const [e, p] = [entry.toLowerCase().replace(/\/\*\*$/, ''), path.toLowerCase()]; return p === e || p.startsWith(`${e}/`); });

// The commits of `plan` on `parent` (null for a repository with no commit), as commit would make them, in no branch: their ids.
export function candidateCommits(product, parent, plan) {
  const scratch = mkdtempSync(join(tmpdir(), 'rw-push-index-')), env = { GIT_INDEX_FILE: join(scratch, 'index') };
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

// A command killed mid-check leaves its work tree registered, which every later "before" counts; only those of the kit are removed.
function clearLeftovers(product) {
  const listed = gitRun(product, ['worktree', 'list', '--porcelain']);
  const paths = (listed.stdout ?? '').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length));
  for (const path of paths.filter(isGateTree)) gitRun(product, ['worktree', 'remove', '--force', path]);
}

// Runs `command` at `head`, checked out, with BASE and HEAD naming the range; BASE is empty when the product had no commit.
// The command gets the PM's environment without its GIT_* variables, which could point Git at another repository or configuration,
// and the team's declared verification environment, which names none of them nor BASE or HEAD.
export function runGate(product, command, base, head, timeoutMs, declared = {}) {
  clearLeftovers(product);
  const tree = mkdtempSync(join(tmpdir(), GATE_TREE));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), BASE: base ?? '', HEAD: head };
  try {
    // No hook of the product runs on this checkout: it is the kit's, not a change of the product.
    const added = gitRun(product, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', tree, head]);
    if (added.status !== 0 || added.error) throw new Error(`git worktree add failed: ${said(added)}`);
    const [{ exit, timedOut, overflowed, groupLeft, outputDigest, tail }] = runCommands({ productRoot: tree, commands: [command], frozen: [command], allowed: [command], declared, env, timeoutMs });
    return { command, base, head, exit, timedOut, ...(overflowed ? { overflowed } : {}), ...(groupLeft ? { groupLeft } : {}), outputDigest, tail };
  } finally { gitRun(product, ['worktree', 'remove', '--force', tree]); rmSync(tree, { recursive: true, force: true }); }
}
