import { join } from 'node:path';
import { readJSON } from './batch-files.mjs';
import { digest } from '../loop/contracts.mjs';
import { stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { flat, short, typed, wordsOf } from './chain-summary.mjs';

// The walk both chains share: read the state, take the next step, look for its stop, run its command. It prints nothing.
export const pastOf = (step, stop) => `${step.name}:${short(stop.digest)}`;
export const reviewStop = (s, reviewer) => stepsOf(s).find(step => step.name === `review-${reviewer}`)?.stop(s) ?? null;
// A stop is over once a later step of the whole batch is done; another reviewer's step says nothing of it.
export function over(step, s, o) {
  const steps = stepsOf(s), later = steps.slice(steps.findIndex(entry => entry.name === step.name) + 1);
  return later.some(entry => !entry.reviewer && entry.applies(s) && entry.done(s, o));
}

// The agents a meter saw start and not finish. One with no word on that is a warning of measure-spawn.mjs only.
function unfinishedIn(file) {
  const open = (readJSON(file)?.subagents ?? []).filter(row => row.finished === false || row.entries === 0);
  const unfinished = open.map(row => ({ agent: row.agentId, type: row.agentType, workflow: row.workflowRunId })).sort((a, b) => a.agent < b.agent ? -1 : 1);
  return unfinished.length ? { why: 'unfinished', digest: digest(unfinished.map(row => row.agent)), show: { unfinished } } : null;
}
const stopOf = (step, s, ran) => step.stop !== FROM_OUTPUT ? step.stop(s) : ran && !ran.code ? unfinishedIn(ran.out) : null;

async function runStep(step, s, { o, commands }) {
  const place = stepsOf(s).findIndex(entry => entry.name === step.name) + 1, folder = commands.claim(), meter = join(folder, 'METER.json');
  const line = step.argv(s, { ...o, attestation: join(folder, 'ATTESTATION.json'), meter });
  const ran = await commands.run(`${String(place).padStart(2, '0')}-${step.name}`, line, step.stop === FROM_OUTPUT ? meter : undefined);
  return { ...ran, words: wordsOf(ran.stderr), command: `command: ${flat(typed(line))}` };
}

// `steps(s)`: the chain's own steps; `passes(why)`: whether --past may pass that stop; `enter(step, s, { ran, stop, skipped })`: told of each step;
// `gathers(step)`: its stop waits until the steps like it are through; `wants(step, s)`: the stop of a step the PM gave nothing to run with.
// Resolves to { end, s, step, ... }: 'ended'; 'stopped' with stops: [{ step, stop, ran }]; 'failed' with reason, code, ran and conflict; 'signal'.
export async function walk({ o, read, steps, commands, passes, enter, gathers = () => false, wants = () => null }) {
  const stops = [], made = new Set();
  const pending = (step, s, ran) => { const stop = stopOf(step, s, ran); return stop && !(passes(stop.why) && o.past.includes(pastOf(step, stop))) ? stop : null; };
  for (let i = 0; ; i++) {
    let s = read(), ran = null;
    const step = steps(s)[i], failed = (reason, code, more) => ({ end: 'failed', s, step, reason, code, ran, ...more });
    if (stops.length && !(step && gathers(step))) return { end: 'stopped', s, stops };
    if (!step) return { end: 'ended', s, made };
    if (!step.applies(s)) { enter(step, s, { skipped: true }); continue; }
    const conflict = step.conflict(s, o);
    if (conflict) return failed(conflict, 1, { conflict });
    let stop = over(step, s, o) ? null : pending(step, s);
    if (!stop && !step.done(s, o)) {
      const refused = step.refuse(s);
      if (refused) return failed(refused, 2);
      stop = wants(step, s);
      if (!stop) {
        const judged = s.reviews[step.reviewer]?.verdict?.digest;
        ran = await runStep(step, s, { o, commands }); s = read();
        const verdict = s.reviews[step.reviewer]?.verdict;
        stop = pending(step, s, ran) ?? (ran.code && verdict && verdict.digest !== judged ? reviewStop(s, step.reviewer) : null);
        if (!stop && ran.code && !step.soft(s, ran.code)) return failed(ran.words.join('\n') || `${step.name} ended with exit ${ran.code} and said nothing`, ran.code);
        if (step.reviewer) made.add(step.reviewer);
      }
    }
    enter(step, s, { ran, stop });
    if (stop) stops.push({ step, stop, ran });
    if (stop && !gathers(step)) return { end: 'stopped', s, stops };
    if (commands.stopped()) return { end: 'signal', s, step, signal: commands.stopped() };
  }
}
