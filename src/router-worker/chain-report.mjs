import { join } from 'node:path';
import { ARCHIVE, RECORDS, VERDICTS_FILE } from './batch-files.mjs';
import { exitOf } from './chain-child.mjs';
import { stepsOf } from './chain-steps.mjs';
import { REASON, COMMAND, clip, flat, shown, typed, said, reasons, within, summary } from './chain-summary.mjs';
import { pastOf } from './chain-walk.mjs';
import { passable, waysAt } from './chain-ways.mjs';
import { KitError, causeOf } from './kit-error.mjs';

// The one summary a chain prints, from what the walk (chain-walk.mjs) came to.
const RECORD = { after: 'after.json', resolve: 'resolution.json', settle: 'settlement.json' };

const recordIn = (root, runId) => (step, s) => { const name = RECORD[step] ?? 'reviews.json'; return shown(s.open ? join(root, RECORDS[name]) : join(root, ARCHIVE, runId, name)); };
const waysIn = recordOf => (s, { stop, step, reviewer = step.reviewer, brief = null }) => waysAt(stop).map(way => ({ ...way, lines: way.may({
  reviewer, brief, record: recordOf(step?.name, s), verdicts: VERDICTS_FILE, external: s.reviews[reviewer]?.verdict?.provider === 'codex' }) }));

// `next(pasts)`: the command line that goes on; `detail(step, s, at)`: what else the line of a step shows; `onFailure(result)`: the way on from a failure
// when the same command line is not it.
export function reporterOf({ name, runId, o, commands, next, detail = () => ({}), onFailure = () => null }) {
  const entries = [];
  const recordOf = recordIn(o.root, runId), waysOf = waysIn(recordOf);
  // Both files of a command: first the one that says why the chain is here.
  const outputOf = (ran, first, second) => [ran.command, `full output: ${shown(ran[first])} and ${second === 'out' && !ran.out.endsWith('.out') ? 'METER.json' : `.${second}`}`];

  // `needs`: what the PM must read; `yours`: what it may do next. Both are always whole; the rest fills the room left.
  function report({ head, needs = [], yours, code, said: refusal = [] }) {
    const logs = commands.folder() ? `logs: ${shown(commands.folder())}/` : `logs: none, this ${name} started no command`;
    console.log(summary({ head: `${name} ${runId}: ${head}`, entries, needs, tail: [logs, ...yours, `exit ${code}`], said: refusal }));
    return code;
  }
  function failed(step, reason, code, { ran, on } = {}) {
    const refusal = within(clip(reason, REASON).split('\n'), 10, REASON + 20); console.error(refusal.join('\n'));
    const line = { name: step.name, text: 'refused or failed: see standard error' }, at = entries.findIndex(entry => entry.name === step.name);
    if (at < 0) entries.push(line); else entries[at] = line;
    const way = on ?? ['continue, once the reason is dealt with:', `  ${next(o.past)}`];
    return report({ head: `FAILED at ${step.name} (exit ${code})`, code, said: refusal, yours: [...(ran ? outputOf(ran, 'err', 'out') : []), ...way] });
  }
  // A stop is a finding of the records. `ran` is absent when an earlier command made the record.
  function paused(s, stops) {
    const several = stops.length > 1, passed = stops.filter(({ stop }) => passable(name, stop.why)).map(({ step, stop }) => pastOf(step, stop));
    const words = stops.flatMap(({ step, ran }) => ran && step.reviewer ? ran.words.map(line => `  ${line}`) : []);
    const lines = stops.flatMap(({ step, stop, ran }) => {
      const brief = step.reviewer && step.command === 'close' ? typed(step.argv(s, { ...o, passed: undefined })) : null, ways = waysOf(s, { stop, step, brief }).flatMap(way => way.lines);
      return several ? [`${step.name} (${stop.why}):`, ...ways.map(line => `  ${line}`)] : [...(ran ? outputOf(ran, 'out', 'err') : []), ...ways];
    });
    const others = stops.flatMap(({ step }) => o.past.filter(past => past.startsWith(`${step.name}:`))).map(past => `  ${past}, given to --past, names another stop than this one: it passed nothing`);
    return report({ head: `STOPPED at ${stops.map(({ step, stop }) => `${step.name} (${stop.why})`).join(', ')}: the records need your judgment`, code: several ? 2 : stops[0].ran?.code || 2,
      needs: within([...others, ...words, ...stops.flatMap(({ stop }) => reasons(stop))], 10, REASON), yours: [...lines, 'continue, once you have decided:', `  ${next(passed)}`] });
  }
  function enter(step, s, { ran = null, stop = null, skipped = false }) {
    if (skipped) { entries.push({ name: step.name, text: 'does not apply' }); return; }
    const state = ran ? 'done now' : !stop ? 'done earlier' : step.done(s, o) ? 'done earlier, not passed yet' : 'waits';
    const { marks = [], notes = [] } = detail(step, s, { ran, stop });
    entries.push({ name: step.name, text: `${state}: ${said(step, s, o, ran)}`, marks, notes: notes.map(line => `   ${clip(line, 400)}`),
      warnings: ran && !(stop && step.reviewer) ? ran.words.map(line => `   ${step.name} warned: ${clip(line, 700)}`) : [] });
  }
  // Every command ended well and the records still miss a step: the exit of the chain must not say that all is done.
  const missing = (s, steps) => { const undone = steps.filter(step => step.applies(s) && !step.done(s, o));
    return undone.length ? failed(undone[0], `Every command ended well, and the records do not show ${undone.map(step => step.name).join(', ')} as done. Read the logs before you go on`, 2) : null; };
  // The end of a walk that did not come to the last step.
  function concluded(result) {
    const { end, s, step, stops, signal } = result;
    if (end === 'failed') return failed(step, result.reason, result.code, { ran: result.ran, on: onFailure(result) ?? undefined });
    if (end === 'stopped') return paused(s, stops);
    return report({ head: `STOPPED by ${signal} after ${step.name}`, code: exitOf(signal), yours: ['continue:', `  ${next(o.past)}`] });
  }
  function faulted(error) {
    if (error instanceof KitError) { console.error(`${name}: ${error.message}`); return 2; }
    // Only the frames of the stack: its first lines can be another program's text.
    const frames = String(error?.stack ?? '').split('\n').filter(line => /^ +at /.test(line)).slice(0, 6), fault = [`${name} failed on a fault, not on a refusal (${causeOf(error)})`, ...frames];
    console.error(fault.join('\n'));
    return report({ head: 'FAILED on a fault of its own (exit 1)', code: 1, said: fault, yours: ['the records say how far it came. Continue, once the cause is gone:', `  ${next(o.past)}`] });
  }
  return { report, failed, enter, missing, concluded, faulted, waysOf, recordOf };
}
export const refusalOf = name => reason => { console.error(`${name}: ${reason}${/Nothing was run$/.test(reason) ? '' : '. Nothing was run'}`); return 2; };
// A command line too long to show, or one that holds a line break, is named by what is new in it.
export const orNamed = (line, named) => line.length > COMMAND || /[\r\n]/.test(line) ? named : line;
