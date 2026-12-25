import { need } from './batch-record.mjs';
import { git, gitRun } from './lease.mjs';
import { outsideNow } from './outside-commits.mjs';

const within = (product, sha, of) => gitRun(product, ['merge-base', '--is-ancestor', sha, of]).status;
// Status 128 with no such object: the commit left the branch and Git has removed it since.
const leftBranch = (product, sha) => { const status = within(product, sha, 'HEAD'); return status === 1 || (status === 128 && gitRun(product, ['cat-file', '-e', sha]).status === 1); };

// The scope of an outside review without the commits that left the branch, after an amend for example. Such a commit is read
// through the one that replaced it. The kit finds that one when both came after the newest batch; else the PM names it (`stated`), once,
// and the brief keeps the lost id in `replaced`. A retry holds every other commit of the reviewer's latest brief.
export function onBranch({ instance, product, reviewer, latest, over, stated, scope, counted }) {
  const before = latest?.counted ?? [], replaced = [...new Set([latest, ...over].flatMap(record => record?.replaced ?? []))], known = [...new Set([...before, ...counted])], gone = known.filter(sha => leftBranch(product, sha));
  const dropped = before.filter(sha => !counted.includes(sha) && !gone.includes(sha));
  need(!dropped.length, `${reviewer}'s brief ${latest?.attempt} of this review holds commits this call leaves out; brief it again with ${dropped.map(sha => `--commit ${sha}`).join(' ')}`);
  const end = gone.length ? outsideNow(instance, product).since?.commit : null;
  // An end the branch no longer holds says nothing about where the kit looks now.
  const holds = end && within(product, end, 'HEAD') === 0;
  const lost = gone.filter(sha => !replaced.includes(sha) && !(holds && within(product, end, sha) === 0));
  const byName = new Set(stated.map(name => git(product, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`)?.trim())), others = [...byName].filter(sha => !before.includes(sha));
  need(lost.length <= others.length, `This outside review holds ${lost.join(', ')}, no longer on the branch the product is on; brief ${reviewer} with --commit <sha> for each commit that replaced one, or end this review with: rw-batch.mjs abort --instance <instance-root>`);
  return { scope: scope.filter(entry => !gone.includes(entry.sha)), counted: counted.filter(sha => !gone.includes(sha)), replaced: [...replaced, ...lost], stated: lost.length ? others : [] };
}
