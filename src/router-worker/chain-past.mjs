import { FROM_OUTPUT } from './chain-steps.mjs';
import { over, pastOf } from './chain-walk.mjs';
import { passable } from './chain-ways.mjs';

// `--past <step>:<digest8>`, as both chains take it: once per stop.
const PAST = /^([a-z][a-z0-9-]*):[0-9a-f]{8}$/;
const stepIn = past => past.split(':')[0];
// `pasts` with `value`, or null when that is no --past or its step has one.
export const withPast = (pasts, value) => PAST.test(value) && !pasts.some(past => stepIn(past) === stepIn(value)) ? [...pasts, value] : null;
export const undoneIn = (s, o, steps) => steps.filter(step => step.applies(s) && !step.done(s, o));

// Whether `past` names a stop of `steps`, those of `chain`, that --past can pass now. The meter's stop is on no record: it is compared when the meter has run, which is the next step then.
export function fits(past, s, { chain, steps, o }) {
  const at = steps.findIndex(step => step.name === stepIn(past)), step = steps[at];
  if (step?.stop === FROM_OUTPUT) return !step.done(s, o) && !undoneIn(s, o, steps.slice(0, at)).length;
  // The line printed at a stop still runs once the owner declined what it stopped for, and stops at what else the record holds.
  return Boolean(step) && [step.stop(s, o), step.answered(s)].some(stop => stop && pastOf(step, stop) === past && passable(chain, stop.why));
}
// `pasts` without those that name no stop now and are in `passed`, the values this chain passed before. What is left is judged as ever.
export function withoutPassed(pasts, s, at, passed) {
  const ignored = pasts.filter(past => !fits(past, s, at) && passed.has(past));
  return { past: pasts.filter(past => !ignored.includes(past)), ignored };
}
// Whether the next command line still needs it: a stop a record ended does not, nor one of a step that does not apply now, as `resolve` after an abort.
export function needed(past, s, at) {
  const step = at.steps.find(entry => entry.name === stepIn(past)), stands = stop => stop !== null && pastOf(step, stop) === past;
  return fits(past, s, at) && (step.stop === FROM_OUTPUT || stands(step.stop(s, at.o))) && step.applies(s) && !over(step, s);
}
