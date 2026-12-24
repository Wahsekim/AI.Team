// The end of the refusal of `before` while a review between batches is open: each reviewer waited for, with its command.
// `waits`: { reviewer, flag, briefed, commits }, where `commits` are those its brief command finds only under --commit;
// `untold`: the records do not tell whether the review has such commits.
export function waitingText({ name, still, smoke, waits, untold }) {
  if (!waits.length) return '';
  const briefWith = (flag, commits) => `rw-batch.mjs ${name}-brief${flag}${commits.map(sha => ` --commit ${sha}`).join('')} --instance <instance-root>`;
  const listed = waits.map(({ reviewer, flag, briefed, commits }) => briefed ? `${reviewer} (briefed, not judged): rw-batch.mjs ${name}${flag} --transcript <agent-*.jsonl> --instance <instance-root>`
    : `${reviewer} (no brief waiting): ${briefWith(flag, commits)}${untold ? `, or ${briefWith(flag, ['<sha>'])}` : ''}`);
  const how = untold ? '. The records do not tell whether this review was started with --commit: if it was not, the kit finds its commits by itself and the first form is enough; if it was, each reviewer needs the same --commit'
    : waits.some(({ commits }) => commits.length) ? '; the kit does not find a commit named here with --commit by itself, so keep it in the command'
      : '; a brief command that finds nothing to review records that as the outcome';
  return `${smoke ? '' : '.'} Still ${still}: ${listed.join('; ')}. A reviewer with no brief waiting is briefed first${how}`;
}

// Of the commits each reviewer's briefs and lines counted, `read`, those a brief command without --commit leaves out: the kit
// does not find them by itself, or they are older than the reviewer whose brief holds them. null when nothing was counted.
export const onlyNamed = (found, read) => read.some(({ shas }) => shas.length)
  ? [...new Set(read.flatMap(({ before, shas }) => shas.filter(sha => !found.has(sha) || before.has(sha))))] : null;
