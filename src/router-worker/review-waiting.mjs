// The end of the refusal of `before` while a review between batches is open: each reviewer waited for, with its command.
// `waits`: { reviewer, flag, briefed }; `byCommit`: the brief command of this review takes --commit. Which commits a review was
// started with is in no record, so the text gives both forms and names no commit.
export function waitingText({ name, still, smoke, waits, byCommit }) {
  if (!waits.length) return '';
  const briefWith = (flag, commit = '') => `rw-batch.mjs ${name}-brief${flag}${commit} --instance <instance-root>`;
  const listed = waits.map(({ reviewer, flag, briefed }) => briefed ? `${reviewer} (briefed, not judged): rw-batch.mjs ${name}${flag} --transcript <agent-*.jsonl> --instance <instance-root>`
    : `${reviewer} (no brief waiting): ${briefWith(flag)}${byCommit ? `, or ${briefWith(flag, ' --commit <sha>')}` : ''}`);
  const how = byCommit ? '. If the review was started with --commit, brief each reviewer with the same --commit; otherwise the kit finds the commits by itself and the plain form is enough'
    : '; a brief command that finds nothing to review records that as the outcome';
  return `${smoke ? '' : '.'} Still ${still}: ${listed.join('; ')}. A reviewer with no brief waiting is briefed first${how}`;
}
