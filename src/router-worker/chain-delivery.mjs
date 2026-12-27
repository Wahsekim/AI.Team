import { oneLine } from './batch-files.mjs';
import { REMOTE_BRANCH, remotesOf } from './batch-deliver.mjs';
import { shellWord } from './batch-limits.mjs';
import { productOf } from './chain-state.mjs';
import { stepsOf } from './chain-steps.mjs';
import { gitRun } from './lease.mjs';

// What `finish` is told of the delivery (chain-steps.mjs records it), and what it asks for next.
const FLAGS = { '--pushed': 'pushed', '--pipeline': 'pipeline', '--merged': 'merged', '--note': 'note' };
const isBranch = value => REMOTE_BRANCH.test(value) && gitRun(process.cwd(), ['check-ref-format', `refs/remotes/${value}`]).status === 0;
const FORMS = { pushed: value => oneLine(value) && isBranch(value), pipeline: value => ['passed', 'failed'].includes(value), merged: value => value === true || (oneLine(value) && !value.startsWith('-')), note: oneLine };
const NEXT = {
  pushed: { waits: 'the pipeline', say: 'wait for the pipeline, then the line below. With no pipeline, merge as merge_policy allows, git fetch, and give --merged in its place:', more: ' --pipeline "<passed|failed>"' },
  'pipeline-passed': { waits: 'your merge', say: 'merge if the merge policy allows it, git fetch, then:', more: ' --merged' },
};

// The delivery arguments of `words` and the other words, or null when one has a wrong form. Only --merged may stand without a value.
export function deliveryIn(words) {
  const delivery = {}, argv = [];
  for (let i = 0; i < words.length; i += 2) {
    const name = Object.hasOwn(FLAGS, words[i]) ? FLAGS[words[i]] : null;
    if (words[i] === '--pass-amber') { argv.push(words[i]); i -= 1; continue; }
    if (!name) { argv.push(...words.slice(i, i + 2)); continue; }
    const alone = name === 'merged' && (words[i + 1] === undefined || words[i + 1].startsWith('--')), value = alone || words[i + 1];
    if (Object.hasOwn(delivery, name) || !FORMS[name](value)) return null;
    delivery[name] = value; if (alone) i -= 1;
  }
  return delivery.note !== undefined && delivery.merged === undefined ? null : { delivery, argv };
}

// What is wrong with a ref of --merged that no branch can have: 'malformed' when it names a remote, as `deliver` reads it, 'unread' when
// the remotes cannot be listed. A merge request may hold a slash too.
export function misnamed(instance, ref) {
  if (typeof ref !== 'string' || !ref.includes('/') || isBranch(ref)) return null;
  const remotes = remotesOf(productOf(instance));
  return remotes === null ? 'unread' : remotes.includes(ref.split('/')[0]) ? 'malformed' : null;
}

const typed = (o, name) => name === 'merged' ? ['--merged', ...(o.merged === true ? [] : [o.merged]), ...(o.note === undefined ? [] : ['--note', o.note])] : [`--${name}`, o[name]];
// What the line that goes on says of the delivery: the arguments not on record yet, or after a failed pipeline the push that must follow.
export function moreOf(s, o) {
  const steps = stepsOf(s).filter(step => Object.hasOwn(FORMS, step.name)), open = steps.filter(step => step.asked(o) && (!step.done(s, o) || step.conflict(s, o)));
  if (!open.some(step => step.name === 'pushed') && steps.some(step => step.stop(s) && !step.ended(s, o))) return ' --pushed "<remote>/<branch>"';
  return open.flatMap(step => typed(o, step.name)).map(word => ` ${shellWord(word)}`).join('');
}

// The next `before` waits for the delivery only of a batch that committed, in a product with a remote.
export const awaitsPush = s => Boolean(s.commit.record?.commits.length && s.settlement.record.delivery?.remotes?.length && !s.delivery.record);
const nextOf = s => NEXT[s.delivery.record?.state];
export const waitsFor = s => awaitsPush(s) ? ', up to your push' : nextOf(s) ? `, up to ${nextOf(s).waits}` : '';
export const yoursNext = (s, line) => nextOf(s) ? [nextOf(s).say, `  ${line(nextOf(s).more)}`] : [];
