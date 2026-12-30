import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { openConcerns } from './amber-concerns.mjs';
import { ARCHIVE, RECORDS, VERDICTS_FILE } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { exitOf } from './chain-child.mjs';
import { stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { KIT, REASON, COMMAND, clip, flat, shown, typed, said, ends, reasons, shared, within, summary } from './chain-summary.mjs';
import { pastOf } from './chain-walk.mjs';
import { passable, waysAt } from './chain-ways.mjs';
import { KitError, causeOf } from './kit-error.mjs';

// The one summary a chain prints, from what the walk (chain-walk.mjs) came to.
const FRAME = 240, CONCERNS = 5, CONCERNS_SIZE = 1200, RECORD = { after: 'after.json', resolve: 'resolution.json', settle: 'settlement.json' };

const recordIn = (root, runId) => (step, s) => { const name = RECORD[step] ?? 'reviews.json'; return shown(s.open ? join(root, RECORDS[name]) : join(root, ARCHIVE, runId, name)); };
const waysIn = (recordOf, root, runId) => (s, { stop, step, reviewer = step.reviewer, brief = null }) => waysAt(stop).map(way => ({ ...way, lines: way.may({
  root, runId, reviewer, brief, record: recordOf(step?.name, s), verdicts: VERDICTS_FILE, external: s.reviews[reviewer]?.verdict?.provider === 'codex' }) }));

// `next(pasts, earlier)`: the command line that goes on, `earlier` being the --past given that stopped nothing here; `detail(step, s, at)`: what else the line of a step shows; `onFailure(result)`: the way on from a failure
// when the same command line is not it.
export function reporterOf({ name, runId, o, commands, next, detail = () => ({}), onFailure = () => null }) {
  const entries = [];
  // The stop of the meter that --past passed in this run.
  let passed = null;
  const recordOf = recordIn(o.root, runId), waysOf = waysIn(recordOf, o.root, runId);
  // Both files of a command: first the one that says why the chain is here.
  const outputOf = (ran, first, second) => [ran.command, `full output: ${shown(ran[first])} and ${second === 'out' && !ran.out.endsWith('.out') ? 'METER.json' : `.${second}`}`];

  const put = entry => { const at = entries.findIndex(({ name: known }) => known === entry.name); if (at < 0) entries.push(entry); else entries[at] = entry; };
  // Where the whole text of a cut summary is. A fault of the machine can be why there is a summary, so not writing it is no second one.
  function keep(text) {
    try { const file = join(commands.claim(), 'SUMMARY.txt'); writeFileSync(file, text); return `in ${shown(file)}`; } catch (error) { return `which could not be written to a file (${causeOf(error)})`; }
  }
  // `needs`: what the PM must read; `yours`: what it may do next. The rest fills the room left.
  function report({ head, needs = [], yours, code, said: refusal = [], together }) {
    const logs = commands.folder() ? `logs: ${shown(commands.folder())}/` : `logs: none, this ${name} started no command`;
    console.log(summary({ head: `${name} ${runId}: ${head}`, entries, needs, tail: [logs, ...(o.ignored?.length ? [`${o.ignored.join(', ')}, given to --past: passed earlier by ${name}, so ignored`] : []), ...(o.moved ? [`run these lines in the instance: cd ${shellWord(o.root)}`] : []), ...yours, `exit ${code}`], said: refusal, together }, keep));
    return code;
  }
  function failed(step, reason, code, { ran, on } = {}) {
    const refusal = within(clip(reason, REASON).split('\n'), 10, REASON + 20); console.error(refusal.join('\n'));
    put({ name: step.name, text: 'refused or failed: see standard error' });
    const { way, ...agents } = on ? { way: on } : again('continue, once the reason is dealt with:');
    return report({ head: `FAILED at ${step.name} (exit ${code})`, code, said: refusal, ...agents, yours: [...(ran ? outputOf(ran, 'err', 'out') : []), ...way] });
  }
  // --past accepts every agent its digest covers: when the summary cannot show each, the line stands only below the whole list. Two workflows can hold the same agent id.
  function goingOn(stops, needs, line) {
    const agents = stops.flatMap(({ stop }) => stop.show.unfinished ?? []), rows = agents.map(row => JSON.stringify(row));
    if (needs.filter(line => rows.some(row => line.endsWith(row))).length >= rows.length) return ['continue, once you have decided:', `  ${line}`];
    const file = join(commands.folder(), 'UNFINISHED.txt');
    writeFileSync(file, [...agents.map(({ agent, type, workflow, state }) => `${agent}  ${type}${workflow ? `  workflow ${workflow}` : ''}${state ? `  ${state}` : ''}`), '', 'continue, once you have decided on each of them:', `  ${line}`, ''].join('\n'));
    return [`${agents.length} agents are unfinished and not all are shown here. Read each in ${relative(o.root, file)}, which ends with the line that goes on`];
  }
  // The way on after an end that is no stop. The line passes the meter's stop again only beside each agent that --past accepts.
  function again(words) {
    const given = o.past.find(past => past.startsWith('measure:')), line = next(o.past);
    if (!given || !line.includes(`--past ${given}`)) return { way: [words, `  ${line}`] };
    const bare = [words, `  ${next(o.past.filter(past => past !== given))}`];
    if (!passed) return { way: [...bare, `the --past given for measure is left out: no agent it accepts was read here. When ${name} stops at measure, it lists them`] };
    const needs = within(reasons(passed), 10, REASON);
    try {
      const way = goingOn([{ stop: passed }], needs, line);
      return way.length > 1 ? { needs, together: true, way: [words, way[1]] } : { way: [...bare, ...way] };
    } catch (error) { return { way: [...bare, `the --past given for measure is left out, and the list of its agents could not be written (${causeOf(error)}). When ${name} stops at measure, it lists them`] }; }
  }
  // A stop is a finding of the records. `ran` is absent when an earlier command made the record.
  function paused(s, stops) {
    const several = stops.length > 1, passing = stops.filter(({ stop }) => passable(name, stop.why)).map(({ step, stop }) => pastOf(step, stop));
    const judged = stops.every(({ step }) => step.reviewer && step.command === 'finish');
    const shownOf = ({ step, stop, ran }) => { const words = ran && step.reviewer ? ran.words.map(line => `  ${line}`) : [], found = reasons(stop), high = line => judged && /^ {2}\S+ HIGH /.test(line);
      return { lines: [...found.filter(high), ...words, ...found.filter(line => !high(line))], where: `${step.reviewer} in ${VERDICTS_FILE}` }; };
    const why = stops.map(shownOf), needs = judged ? shared(why, 10, REASON) : why.flatMap(entry => entry.lines);
    const lines = stops.flatMap(({ step, stop, ran }) => {
      const brief = step.reviewer && step.command === 'close' ? typed(step.argv(s, { ...o, past: [] })) : null, ways = waysOf(s, { stop, step, brief }).flatMap(way => way.lines);
      return several ? [`${step.name} (${stop.why}):`, ...ways.map(line => `  ${line}`)] : [...(ran ? outputOf(ran, 'out', 'err') : []), ...ways];
    });
    const others = stops.flatMap(({ step }) => o.past.filter(past => past.startsWith(`${step.name}:`))).map(past => `  ${past}, given to --past, names another stop than this one: it passed nothing`);
    const read = judged ? [...others, ...needs] : within([...others, ...needs], 10, REASON), earlier = o.past.filter(past => !stops.some(({ step }) => past.startsWith(`${step.name}:`)));
    return report({ head: `STOPPED at ${stops.map(({ step, stop }) => `${step.name} (${stop.why})`).join(', ')}: the records need your judgment`, code: several ? 2 : stops[0].ran?.code || 2,
      needs: read, together: stops.some(({ stop }) => stop.show.unfinished), yours: [...lines, ...goingOn(stops, read, next(passing, earlier))] });
  }
  function enter(step, s, { ran = null, stop = null, skipped = false }) {
    if (step.stop === FROM_OUTPUT) passed = stop ? null : ran?.found ?? null;
    if (skipped) { put({ name: step.name, text: step.idle(s) }); return; }
    const state = ran ? 'done now' : !stop ? 'done earlier' : step.done(s, o) ? 'done earlier, not passed yet' : 'waits';
    const { marks = [], notes = [], words = ran?.words ?? [] } = detail(step, s, { ran, stop });
    put({ name: step.name, text: `${state}: ${said(step, s, o, ran)}`, marks: [...(step.answered(s)?.said ?? []).map(line => `   ${line}`), ...marks], notes: notes.map(line => `   ${clip(line, 400)}`),
      warnings: ran && !(stop && step.reviewer) ? words.map(line => `   ${step.name} warned: ${clip(line, 700)}`) : [] });
  }
  // Every command ended well and the records still miss a step: the exit of the chain must not say that all is done.
  const missing = (s, steps) => { const undone = steps.filter(step => step.applies(s) && !step.done(s, o));
    return undone.length ? failed(undone[0], `Every command ended well, and the records do not show ${undone.map(step => step.name).join(', ')} as done. Read the logs before you go on`, 2) : null; };
  // The end of a walk that did not come to the last step.
  function concluded(result) {
    const { end, s, step, stops, signal } = result;
    if (end === 'failed') return failed(step, result.reason, result.code, { ran: result.ran, on: onFailure(result) ?? undefined });
    if (end === 'stopped') return paused(s, stops);
    const { way, ...agents } = again('continue:');
    return report({ head: `STOPPED by ${signal} after ${step.name}`, code: exitOf(signal), ...agents, yours: way });
  }
  function faulted(error) {
    if (error instanceof KitError) { console.error(`${name}: ${error.message}`); return 2; }
    // Only the frames of the stack: its first lines can be another program's text, which can look like a frame of any length.
    const frames = String(error?.stack ?? '').split('\n').filter(line => /^ +at /.test(line)).slice(0, 6).map(line => ends(line.replaceAll(KIT, ''), FRAME)), fault = [`${name} failed on a fault, not on a refusal (${causeOf(error)})`, ...frames];
    console.error(fault.join('\n'));
    const { way, ...agents } = again('the records say how far it came. Continue, once the cause is gone:');
    return report({ head: 'FAILED on a fault of its own (exit 1)', code: 1, said: fault, ...agents, yours: way });
  }
  return { report, failed, enter, missing, concluded, faulted, waysOf, recordOf };
}
// What --pass-amber let pass in this batch and the PM has not decided on, for the block of what is the PM's.
export function concernsLeft(root, runId) {
  let open; try { open = openConcerns(root, runId); } catch (error) { return [`the AMBER concerns of this batch could not be read (${causeOf(error)})`]; }
  if (!open.length) return [];
  const command = `  ${typed(['rw-batch.mjs', 'amber-decide'])} --instance ${shellWord(shown(root))}`, lines = open.map(({ ticket, reviewer, finding }) => `  ${ticket} ${reviewer}: ${JSON.stringify(finding)}`);
  let used = 0; const over = lines.findIndex((line, i) => i >= CONCERNS || (used += line.length + 1) > CONCERNS_SIZE), kept = over < 0 ? lines : lines.slice(0, over);
  return ['AMBER concerns --pass-amber passed. Act on each or decline it, then record that:', ...kept, ...(kept.length < lines.length ? [`  ...and ${lines.length - kept.length} more concern(s). To list all:`, `${command} --list`] : []),
    `${command} --run ${runId} --reviewer "<reviewer>" --ticket "<ticket id>" --outcome "<acted|declined>" --reason "<why>"`];
}
export const refusalOf = name => reason => { console.error(`${name}: ${reason}${/Nothing was run$/.test(reason) ? '' : '. Nothing was run'}`); return 2; };
// A command line too long to show, or one that holds a line break, is named by what is new in it.
export const orNamed = (line, named) => line.length > COMMAND || /[\r\n]/.test(line) ? named : line;
