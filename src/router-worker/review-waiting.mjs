import { plain } from './batch-files.mjs';

// The end of the refusal of `before` while a review between batches is open: each reviewer waited for, with its command.
// `waits`: { reviewer, flag, briefed }; `byCommit`: the brief command of this review takes --commit. Which commits the PM named
// is in no record, so the text gives both forms and names no commit.
export function waitingText({ name, still, smoke, waits, byCommit }) {
  if (!waits.length) return `${smoke ? '' : '.'} It waits for no reviewer and was left open: end it with: rw-batch.mjs abort --instance <instance-root>`;
  const briefWith = (flag, commit = '') => `rw-batch.mjs ${name}-brief${flag}${commit} --instance <instance-root>`;
  const listed = waits.map(({ reviewer, flag, briefed }) => briefed ? `${reviewer} (briefed, not judged): rw-batch.mjs ${name}${flag} --transcript <agent-*.jsonl> --instance <instance-root>`
    : `${reviewer} (no brief waiting): ${briefWith(flag)}${byCommit ? `, or ${briefWith(flag, ' --commit <sha>')}` : ''}`);
  const how = byCommit ? '. The plain form reads the commits the kit finds by itself, and records nothing-to-review as the outcome when it finds none. The form with --commit adds the commit it names. Each commit named with --commit in an earlier brief of this review is named again, by the id it has now, for every reviewer that is to read it'
    : '; a brief command that finds nothing to review records that as the outcome';
  const rest = byCommit && waits.some(entry => !entry.briefed) ? ` One call for every reviewer with no brief waiting: rw-batch.mjs ${name}-brief --instance <instance-root>, with no reviewer, records each one that has nothing to review and gives the command of each other one.` : '';
  return `${smoke ? '' : '.'}${rest} Still ${still}: ${listed.join('; ')}. A reviewer with no brief waiting is briefed first${how}`;
}

// What the line of an outcome says comes next. `again`: the reviewers due for a new review once this one is over.
export function nextText({ name, label, still: word }, flag, still, again) {
  const brief = `brief with: rw-batch.mjs ${name}-brief${flag} --instance <instance-root>`;
  if (still.length) return `Still ${word}: ${still.join(', ')}; ${brief}`;
  return `The ${label} is over; ${again.length ? `due again, in a new one: ${again.join(', ')}; ${brief}` : 'the next batch may open'}`;
}

// The refusal of a review between batches while a batch is open: `batch` is its record, `isSmoke` tells a smoke.
export const batchOpenText = (label, batch, isSmoke) => isSmoke(batch)
  ? `A batch is open, the smoke ${plain(batch.runId)}; the ${label} goes on once the smoke is over. Finish its steps up to commit, or end it with: rw-batch.mjs abort --instance <instance-root>`
  : `A batch is open; the ${label} runs between batches, once the batch is committed or aborted`;
