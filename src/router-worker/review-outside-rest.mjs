import { resolve } from 'node:path';
import { instanceOf } from './roots.mjs';
import { readBoundary, stateOf, closeBoundary } from './write-boundary.mjs';
import { Refusal } from './batch-record.mjs';
import { outsideBrief, outsideOpen, completeOutsideLedger, refuse } from './review-periodic.mjs';

export function openOf(instance) {
  const boundary = readBoundary(instance), id = boundary?.runId;
  return boundary && stateOf(boundary) === 'review' && boundary.periodic === true && id.startsWith('outside-') ? { id, ...outsideOpen(instance, id) } : null;
}
const command = (reviewer, commits = []) => `rw-batch.mjs outside-brief --reviewer ${reviewer}${commits.map(sha => ` --commit ${sha}`).join('')} --instance <instance-root>`;

// One call for every reviewer of the open outside review with no brief waiting. No record tells a commit the PM named from one
// the kit found, so each reviewer is asked about every commit of the review.
export function outsideRest({ teamRoot, instanceRoot, commits = [] }) {
  try {
    const instance = instanceOf(resolve(teamRoot), instanceRoot), open = instance && openOf(instance);
    if (!open) throw new Refusal(`No outside review is open. Make the first brief with: ${command('<reviewer>')}; this call then records the reviewers that have nothing to review`);
    completeOutsideLedger(instance, open.id);
    const named = [...new Set([...open.commits, ...commits])], recorded = [], needed = [];
    const ask = reviewer => {
      const made = outsideBrief({ teamRoot, instanceRoot, reviewer, commits: named, stated: commits, recordOnly: true }), error = made.errors?.[0];
      if (!error) return made;
      const before = recorded.length ? `. Recorded before that: ${recorded.map(entry => `${entry.reviewer} ${entry.outcome}`).join(', ')}` : '';
      throw new Refusal(`${error.reason}${before}. ${error.recorded ? 'This call, run again, adds that line and goes on'
        : `Nothing was recorded for ${reviewer}; brief each reviewer by name with: ${command('<reviewer>')}, and --commit <sha> for each commit named by hand`}`);
    };
    for (const { reviewer } of open.waits.filter(entry => !entry.briefed)) {
      const made = ask(reviewer);
      if (made.needed) needed.push(reviewer); else recorded.push({ reviewer, outcome: made.outcome });
    }
    // Asked again: a recorded outcome turns a commit named by hand into one the plain form finds.
    const toBrief = needed.map(reviewer => {
      const { needed: shas, byName, plain } = ask(reviewer);
      return { reviewer, commits: shas, command: command(reviewer, byName), ...(byName.length && plain ? { withoutThem: command(reviewer) } : {}) };
    });
    const left = openOf(instance), waits = left?.waits ?? [];
    if (left && !waits.length) closeBoundary({ teamRoot: instance, periodic: true });
    return { id: open.id, recorded, toBrief, next: waits.length ? `Still to review: ${waits.map(({ reviewer, briefed }) => `${reviewer} (${briefed ? 'briefed, not judged' : 'brief it with its command in toBrief'})`).join(', ')}`
      : 'The outside review is over; the next batch may open' };
  } catch (error) { return refuse({ label: 'outside review' }, error); }
}
