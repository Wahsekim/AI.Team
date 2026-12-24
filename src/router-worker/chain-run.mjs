import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { engineReturn } from '../loop/task-output.mjs';
import { AFTER_FILE, ARCHIVE, VERDICTS_FILE, readJSON } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { commandsOf, exitOf } from './chain-child.mjs';
import { chainState } from './chain-state.mjs';
import { stepsOf } from './chain-steps.mjs';
import { REASON, COMMAND, clip, flat, shown, typed, short, wordsOf, said, reasons, within, summary } from './chain-summary.mjs';
import { waysAt } from './chain-ways.mjs';
import { KitError, causeOf } from './kit-error.mjs';
import { briefPrompt } from './review-brief.mjs';
import { briefFileOf, isSealedBrief } from './review-judge.mjs';

// Runs the steps of chain-steps.mjs that `close` chains, each as the command a PM types, and prints one bounded summary.
function parse(argv) {
  const single = { '--instance': 'root', '--observer': 'observer', '--coverage': 'coverage', '--notes': 'notes', '--past': 'past' }, repeated = { '--q3': 'q3', '--q4': 'q4' };
  const o = { q3: [], q4: [], again: [] }, files = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i], value = argv[i + 1];
    if (!flag.startsWith('--')) { files.push(flag); o.again.push(flag); continue; }
    if (value === undefined || !(Object.hasOwn(repeated, flag) || (Object.hasOwn(single, flag) && o[single[flag]] === undefined))) return null;
    if (repeated[flag]) o[repeated[flag]].push(value); else o[single[flag]] = value;
    if (flag !== '--past') o.again.push(flag, value);
    i++;
  }
  const past = o.past === undefined ? [] : /^([a-z][a-z0-9-]*):([0-9a-f]{8})$/.exec(o.past);
  if (files.length !== 1 || !o.root || !o.observer || !['attended', 'partial', 'unknown'].includes(o.coverage) || !past) return null;
  return { ...o, root: resolve(o.root), result: resolve(files[0]), passed: past[1], digest: past[2] };
}

// A stop is over once a later step of the whole batch is done; another reviewer's step says nothing of it.
function over(step, s, o) {
  const steps = stepsOf(s), later = steps.slice(steps.findIndex(entry => entry.name === step.name) + 1);
  return later.some(entry => !entry.reviewer && entry.applies(s) && entry.done(s, o));
}
const reviewStop = (s, reviewer) => stepsOf(s).find(step => step.name === `review-${reviewer}`)?.stop(s) ?? null;
// close makes the briefs itself: the line that asks for them would have the PM make them twice.
const nextOf = s => s.after.record.next.filter(line => !line.startsWith('The batch is in review: brief each reviewer'));

export async function runClose(argv, usage) {
  const o = parse(argv);
  if (!o) { console.error(usage()); return 1; }
  const refuse = reason => { console.error(`close: ${reason}. Nothing was run`); return 2; };
  const kept = engineReturn(readJSON(o.result), o.result), runId = kept.result?.runId;
  if (kept.refused || typeof runId !== 'string') return refuse(kept.refused ?? `${o.result} is not readable JSON that names a run: pass the engine's return or its task output file`);
  const read = () => { const s = chainState(o.root, runId); if (s.problem) throw new KitError(s.problem); return s; };
  const commands = commandsOf(o.root, runId), entries = [];
  const again = past => typed(['rw-batch.mjs', 'close', ...o.again, ...(past ? ['--past', past] : [])]);
  const next = past => again(past).length > COMMAND || /[\r\n]/.test(again(past)) ? `the same close command${past ? `, with --past ${past}` : ''}` : again(past);
  const instance = shellWord(shown(o.root)), recordOf = s => shown(s.open ? join(o.root, AFTER_FILE) : join(o.root, ARCHIVE, runId, 'after.json'));

  async function run(step, s) {
    const place = stepsOf(s).findIndex(entry => entry.name === step.name) + 1;
    const line = step.argv(s, { ...o, attestation: join(commands.claim(), 'ATTESTATION.json'), agents: {} });
    const ran = await commands.run(`${String(place).padStart(2, '0')}-${step.name}`, line);
    return { ...ran, words: wordsOf(ran.stderr), command: `command: ${flat(typed(line))}` };
  }
  // `needs`: what the PM must read; `yours`: what it may do next. Both are always whole; the rest fills the room left.
  function report({ head, needs = [], yours, code, said: refusal = [] }) {
    const logs = commands.folder() ? `logs: ${shown(commands.folder())}/` : 'logs: none, this close started no command';
    console.log(summary({ head: `close ${runId}: ${head}`, entries, needs, tail: [logs, ...yours, `exit ${code}`], said: refusal }));
    return code;
  }
  // `on`: the way on, when the same command line is not it.
  function failed(step, reason, code, { ran, on = ['continue, once the reason is dealt with:', `  ${next(o.past)}`] } = {}) {
    const refusal = within(clip(reason, REASON).split('\n'), 10, REASON + 20); console.error(refusal.join('\n'));
    const line = { name: step.name, text: 'refused or failed: see standard error' }, at = entries.findIndex(entry => entry.name === step.name);
    if (at < 0) entries.push(line); else entries[at] = line;
    return report({ head: `FAILED at ${step.name} (exit ${code})`, code, said: refusal, yours: [...(ran ? [ran.command, `full output: ${shown(ran.log)}.err and .out`] : []), ...on] });
  }
  const waysOf = (s, stop, reviewer, brief = null) => waysAt(stop).map(way => ({ ...way, lines: way.may({
    reviewer, brief, record: recordOf(s), verdicts: VERDICTS_FILE, external: s.reviews[reviewer]?.verdict?.provider === 'codex' }) }));
  // A stop is a finding of the records. `ran` is absent when an earlier command made the record.
  function pause(step, s, stop, ran) {
    const past = `${step.name}:${short(stop.digest)}`, code = ran?.code || 2, brief = step.reviewer ? typed(step.argv(s, { ...o, passed: undefined })) : null;
    const ways = waysOf(s, stop, step.reviewer, brief), words = ran && step.reviewer ? ran.words.map(line => `  ${line}`) : [];
    return report({ head: `STOPPED at ${step.name} (${stop.why}): the records need your judgment`, code, needs: within([...words, ...reasons(stop)], 10, REASON),
      yours: [...(ran ? [ran.command, `full output: ${shown(ran.log)}.out and .err`] : []), ...ways.flatMap(way => way.lines),
        'continue, once you have decided:', `  ${next(ways[0].go === 'past' ? past : undefined)}`] });
  }
  // The prompt of a brief that waits for its report, or null when its file is not the brief that was sealed.
  function promptOf([name, { brief }]) {
    const file = briefFileOf(o.root, runId, name, brief.attempt), text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    return { name, brief, file, prompt: isSealedBrief(text, { ...brief, reviewer: name }) ? briefPrompt(file, text, brief.briefDigest) : null };
  }
  function lost({ name, brief, file }) {
    const reason = `${name}'s brief ${brief.attempt}, ${shown(file)}, is gone or is not the brief that was sealed: no prompt was made for it`;
    return failed({ name: `brief-${name}` }, reason, 2, { on: ['if it was dispatched whole, judge its report. If not, give the attempt up (a second one ends the review as not obtained), then close:',
      `  ${typed(['rw-batch.mjs', 'review', '--no-answer', 'the brief file was lost', '--reviewer', name])} --instance ${instance}`, `  ${next()}`] });
  }
  function ended(s, made) {
    const reviews = s.aborted ? [] : Object.entries(s.reviews), undone = stepsOf(s).filter(step => step.command === 'close' && step.applies(s) && !step.done(s, o));
    if (undone.length) return failed(undone[0], `Every command ended well, and the records do not show ${undone.map(step => step.name).join(', ')} as done. Read the logs before you go on`, 2);
    const waits = ([, review]) => review.brief && review.verdict?.briefAttempt !== review.brief.attempt, prompts = reviews.filter(waits).map(promptOf);
    const unsealed = prompts.find(item => item.prompt === null);
    if (unsealed) return lost(unsealed);
    const judging = s.open ? reviews.map(([name]) => ({ name, stop: reviewStop(s, name) })).filter(({ name, stop }) => stop && !over({ name: `review-${name}` }, s, o)) : [];
    const ways = judging.flatMap(({ name, stop }) => waysOf(s, stop, name).map(way => ({ ...way, name })));
    // The external call's entry has the attempt of its verdict; one still to be judged, the next.
    const calls = s.open ? reviews.filter(entry => waits(entry) || entry[1].verdict?.provider === 'codex')
      .map(entry => `  ${entry[0]}: --review "${runId} ${entry[0]} attempt ${waits(entry) ? entry[1].calls + 1 : entry[1].verdict.attempt}"`) : [];
    const judge = `${typed(['rw-batch.mjs', 'review', '--reviewer'])} R --agent <agent id> --instance ${instance}`;
    const dispatch = prompts.length ? [`yours now: dispatch each wrapper named below as a new agent, with its prompt unchanged, then: ${judge}`]
      : !reviews.length || !s.open ? []
      : s.resolution.state === 'read' ? ['nothing to dispatch: the reviews are resolved. Yours now: commit, or abort when every commit is held']
      : [`nothing to dispatch.${ways.every(way => way.resolve) ? ' After reading each verdict: resolve' : ''}`];
    const held = `every commit is held. Yours now: ${s.aborted ? '' : 'abort, then '}left, then settle METER.json --run ${runId}`;
    const unreviewed = reviews.length ? [] : s.after.record.holdAll ? [held] : s.open ? ['no ticket needs a review. Yours now: commit'] : [];
    const yours = [...dispatch, ...(calls.length ? ['each reviewer call needs a lifecycle entry, unless it has one: lifecycle-entry.mjs open with', ...calls] : []),
      ...ways.flatMap(way => [`before resolve, decide on review-${way.name} (${way.why}):`, ...way.lines.map(line => `  ${line}`)]), ...unreviewed];
    const code = report({ head: `DONE${prompts.length ? `, up to the dispatch of ${prompts.map(item => item.name).join(', ')}` : ''}`, code: judging.length ? 2 : 0, yours });
    for (const { name, brief, prompt } of prompts) {
      const earlier = made.has(name) ? '' : `, made at ${brief.madeAt}: dispatch it only if you have not`;
      process.stdout.write(`--- prompt for ${brief.wrapper}, ${name}'s brief ${brief.attempt}${earlier}\n${prompt}--- end of the prompt\n`);
    }
    return code;
  }
  // The line of a step, with what it leaves out: a stop the chain went past, and the next lines of an `after` an earlier command ran.
  function entered(step, s, { ran, stop }) {
    const isAfter = step.name === 'after', whole = ran || stop, state = ran ? 'done now' : stop ? 'done earlier, not passed yet' : 'done earlier';
    const notes = isAfter && whole ? nextOf(s) : step.name === 'reconcile' && ran ? readFileSync(`${ran.log}.out`, 'utf8').split('\n').filter(line => /^(WARN|REMINDER)/.test(line)) : [];
    const ended = isAfter && !stop ? step.stop(s) : null, left = isAfter && !whole ? nextOf(s).length : 0;
    const marks = [...(ended ? [`   its stop (${ended.why}) was passed, or ended by a later step: read ${recordOf(s)}`] : []),
      ...(left ? [`   ${left} line(s) of its \`next\` are not shown here: read them in ${recordOf(s)}`] : [])];
    return { name: step.name, text: `${state}: ${said(step, s, o)}`, marks, notes: notes.map(line => `   ${clip(line, 400)}`),
      warnings: ran && !(stop && step.reviewer) ? ran.words.map(line => `   ${step.name} warned: ${clip(line, 700)}`) : [] };
  }

  try {
    let s = read();
    if (o.past) {
      const stop = stepsOf(s).find(step => step.command === 'close' && step.name === o.passed)?.stop(s);
      if (!stop || short(stop.digest) !== o.digest) return refuse(`--past ${o.past} names no stop of ${runId} as its records are now. Run close without it and read where it stops`);
    }
    const made = new Set();
    for (let i = 0; ; i++) {
      s = read();
      const step = stepsOf(s).filter(entry => entry.command === 'close')[i];
      if (!step) return ended(s, made);
      if (!step.applies(s)) { entries.push({ name: step.name, text: 'does not apply' }); continue; }
      const conflict = step.conflict(s, o);
      if (conflict) return failed(step, conflict, 1, { on: ['on record:', ...s.attestations.map(line => `  ${clip(line, COMMAND)}`),
        'close goes on only when given the words on record, also once the correction is recorded'] });
      const pending = () => { const stop = step.stop(s); return stop && !(o.passed === step.name && short(stop.digest) === o.digest) ? stop : null; };
      let stop = over(step, s, o) ? null : pending(), ran = null;
      if (!stop && !step.done(s, o)) {
        const refused = step.refuse(s);
        if (refused) return failed(step, refused, 2);
        const judged = s.reviews[step.reviewer]?.verdict?.digest;
        ran = await run(step, s); s = read();
        const review = s.reviews[step.reviewer];
        stop = pending() ?? (ran.code && review?.verdict && review.verdict.digest !== judged ? reviewStop(s, step.reviewer) : null);
        if (!stop && ran.code && !step.soft(s, ran.code)) return failed(step, ran.words.join('\n') || `${step.name} ended with exit ${ran.code} and said nothing`, ran.code, { ran });
        if (step.reviewer) made.add(step.reviewer);
      }
      entries.push(entered(step, s, { ran, stop }));
      if (stop) return pause(step, s, stop, ran);
      const signal = commands.stopped();
      if (signal) return report({ head: `STOPPED by ${signal} after ${step.name}`, code: exitOf(signal), yours: ['continue:', `  ${next()}`] });
    }
  } catch (error) {
    if (error instanceof KitError) { console.error(`close: ${error.message}`); return 2; }
    // Only the frames of the stack: its first lines can be another program's text.
    const frames = String(error?.stack ?? '').split('\n').filter(line => /^ +at /.test(line)).slice(0, 6), fault = [`close failed on a fault, not on a refusal (${causeOf(error)})`, ...frames];
    console.error(fault.join('\n'));
    return report({ head: 'FAILED on a fault of its own (exit 1)', code: 1, said: fault, yours: ['the records say how far it came. Continue, once the cause is gone:', `  ${next(o.past)}`] });
  }
}
