import { need } from './batch-record.mjs';
import { git, gitRun } from './lease.mjs';

export const leftBranch = (product, sha) => gitRun(product, ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 1;

// A retry holds each commit of the reviewer's latest brief: no other record holds one the PM named. A commit that left the
// branch, after an amend for example, is read through the one that replaced it: the kit finds that one itself, or the PM names it.
export function needKept({ product, reviewer, latest, counted, named }) {
  const gone = latest.counted.filter(sha => leftBranch(product, sha)), dropped = latest.counted.filter(sha => !counted.includes(sha) && !gone.includes(sha));
  need(!dropped.length, `${reviewer}'s brief ${latest.attempt} of this review holds commits this call leaves out; brief it again with ${dropped.map(sha => `--commit ${sha}`).join(' ')}`);
  const byName = new Set(named.map(name => git(product, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`)?.trim()));
  const lost = gone.filter(sha => (latest.byHand ?? latest.counted).includes(sha)), replaced = counted.filter(sha => byName.has(sha) && !latest.counted.includes(sha));
  need(lost.length <= replaced.length, `${reviewer}'s brief ${latest.attempt} of this review holds ${lost.join(', ')}, named by hand and no longer on the branch; brief it again with --commit <sha> for each commit that replaced one, or end this review with: rw-batch.mjs abort --instance <instance-root>`);
}
