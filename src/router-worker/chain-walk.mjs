import { join } from 'node:path';
import { readJSON } from './batch-files.mjs';
import { digest } from '../loop/contracts.mjs';
import { stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { flat, short, typed, wordsOf } from './chain-summary.mjs';
import { workflowsNaming } from './launch-settle.mjs';

// The walk both chains share: read the state, take the next step, look for its stop, run its command. It prints nothing.
export const pastOf = (step, stop) => `${step.name}:${short(stop.digest)}`;
export const reviewStop = (s, reviewer, o) => stepsOf(s).find(step => step.name === `review-${reviewer}`)?.stop(s, o) ?? null;
export const over = ({ name }, s, o) => stepsOf(s).find(step => step.name === name).ended(s, o);

// The agents a meter saw start and not finish. One with no word on that is a warning of measure-spawn.mjs only.
// `counted`: those that can be the batch's own; `others`: those of a workflow whose agents all have a type, none of them the
// engine's, so a run resumed under another workflow id still counts, and those of a workflow that ran before the batch was opened,
// as an earlier batch of the session did. Unless exactly one workflow names the run, all are counted.
function unfinishedIn(meter, { runId, batch }) {
  const all = meter?.subagents ?? [], open = all.filter(row => row.finished === false || row.entries === 0);
  const { wrappers, named } = Array.isArray(batch?.args?.plan) ? workflowsNaming({ meter, args: batch.args, runId }) : { wrappers: [], named: [] };
  const engines = new Set(all.filter(row => !row.agentType || typeof row.agentType !== 'string' || wrappers.includes(row.agentType)).map(row => row.workflowRunId));
  const starts = id => all.filter(row => row.workflowRunId === id).map(row => Date.parse(row.startedAt)).filter(Number.isFinite), opened = Date.parse(batch?.openedAt);
  const earlier = id => starts(id).length > 0 && starts(id).every(at => at < opened);
  const foreign = row => named.length === 1 && Boolean(row.workflowRunId) && row.workflowRunId !== named[0] && (!engines.has(row.workflowRunId) || earlier(row.workflowRunId));
  return { counted: open.filter(row => !foreign(row)), others: open.filter(foreign) };
}
// Read once for a run of the meter: the transcripts it names can change, and the summary must list the agents --past was compared with.
function foundIn(file, s) {
  const meter = readJSON(file), { counted, others } = unfinishedIn(meter, s), unfinished = counted.map(row => ({ agent: row.agentId, type: row.agentType, workflow: row.workflowRunId, ...(row.refused ? { state: 'refused by a usage limit, no work done' } : {}) })).sort((a, b) => a.agent < b.agent ? -1 : 1);
  return { meter, others, found: unfinished.length ? { why: 'unfinished', digest: digest(unfinished.map(row => row.agent)), show: { unfinished } } : null };
}
const stopOf = (step, s, o, ran) => step.stop !== FROM_OUTPUT ? step.stop(s, o) : ran?.found ?? null;

async function runStep(step, s, { o, commands }) {
  const place = stepsOf(s).findIndex(entry => entry.name === step.name) + 1, folder = commands.claim(), meter = join(folder, 'METER.json');
  const line = step.argv(s, { ...o, attestation: join(folder, 'ATTESTATION.json'), meter });
  const ran = await commands.run(`${String(place).padStart(2, '0')}-${step.name}`, line, step.stop === FROM_OUTPUT ? meter : undefined);
  return { ...ran, words: wordsOf(ran.stderr), command: `command: ${flat(typed(line, o.as))}` };
}

// `steps(s)`: the chain's own steps; `passes(why)`: whether --past may pass that stop; `enter(step, s, { ran, stop, skipped })`: told of each step, and waited for, again when its stop changed;
// `gathers(step)`: its stop waits until the steps like it are through; `leaving(s)`: told of the state each other step starts from, once no gathered stop is left; `wants(step, s)`: the stop of a step the PM gave nothing to run with;
// `passed(past, step, stop)`: told of each stop --past lets pass, again when it is met again.
// `ran` of the meter holds `meter`, what it printed, `found`, its stop or null, passed or not, and `others`, the unfinished agents left out of it.
// Resolves to { end, s, step, ... }: 'ended'; 'stopped' with stops: [{ step, stop, ran }]; 'failed' with reason, code, ran and conflict; 'signal'.
export async function walk({ o, read, steps, commands, passes, enter, gathers = () => false, leaving = () => {}, wants = () => null, passed = () => {} }) {
  const stops = new Map(), entered = new Set(), made = new Set(), stopped = s => ({ end: 'stopped', s, stops: [...stops.values()] });
  const pending = (step, s, ran) => {
    const stop = stopOf(step, s, o, ran), past = stop && pastOf(step, stop);
    if (!stop || !(passes(stop.why) && o.past.includes(past))) return stop;
    passed(past, step, stop); return null;
  };
  // A verdict can come or change while the walk is elsewhere: every gathered stop is decided again on the state the next command starts from.
  const recheck = s => { for (const step of steps(s).filter(gathers)) {
    const before = stops.get(step.name), stop = !step.applies(s) || over(step, s, o) ? null : pending(step, s) ?? (step.done(s, o) ? null : wants(step, s));
    if (before?.stop.digest === stop?.digest) continue;
    // What the step's command said is of the record it left, which is not this one.
    if (stop) stops.set(step.name, { step, stop, ran: null }); else stops.delete(step.name);
    enter(step, s, { stop });
  } };
  for (;;) {
    let s = read(), ran = null;
    const step = steps(s).find(entry => !entered.has(entry.name)), failed = (reason, code, more) => ({ end: 'failed', s, step, reason, code, ran, ...more });
    if (!(step && gathers(step))) recheck(s);
    if (stops.size && !(step && gathers(step))) return stopped(s);
    if (!step) return { end: 'ended', s, made };
    if (!gathers(step)) leaving(s);
    entered.add(step.name);
    if (!step.applies(s)) { enter(step, s, { skipped: true }); continue; }
    const conflict = step.conflict(s, o);
    if (conflict) return failed(conflict, 1, { conflict });
    let stop = over(step, s, o) ? null : pending(step, s);
    if (!stop && !step.done(s, o)) {
      const refused = step.refuse(s, o);
      if (refused) return failed(refused, 2);
      stop = wants(step, s);
      if (!stop) {
        const judged = s.reviews[step.reviewer]?.verdict?.digest;
        ran = await runStep(step, s, { o, commands }); s = read();
        if (step.stop === FROM_OUTPUT && !ran.code) ran = { ...ran, ...foundIn(ran.out, s) };
        const verdict = s.reviews[step.reviewer]?.verdict;
        stop = pending(step, s, ran) ?? (ran.code && verdict && verdict.digest !== judged ? reviewStop(s, step.reviewer, o) : null);
        if (!stop && ran.code && !step.soft(s, ran.code)) return failed(ran.words.join('\n') || step.unexplained(s) || `${step.name} ended with exit ${ran.code} and said nothing`, ran.code);
        if (step.reviewer) made.add(step.reviewer);
      }
    }
    await enter(step, s, { ran, stop });
    if (stop) stops.set(step.name, { step, stop, ran });
    if (stop && !gathers(step)) return stopped(s);
    if (commands.stopped()) return { end: 'signal', s, step, signal: commands.stopped() };
  }
}
