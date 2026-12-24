import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { engineReturn } from '../loop/task-output.mjs';
import { AFTER_FILE, readJSON } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { chainState } from './chain-state.mjs';
import { stepsOf } from './chain-steps.mjs';
import { SCRIPTS, REASON, COMMAND, clip, shown, typed, short, wordsOf, said, reasons, within, summary } from './chain-summary.mjs';
import { briefPrompt } from './review-brief.mjs';
import { briefFileOf } from './review-judge.mjs';

// Runs the steps of chain-steps.mjs that `close` chains, each as the command a PM types, and prints one bounded summary.
// The logs of the steps are kept under LOGS; only the attestation there is read by a later step.
const LOGS = '.rw-chain';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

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
const over = (step, s, o) => { const steps = stepsOf(s); return steps.slice(steps.findIndex(entry => entry.name === step.name) + 1).some(entry => !entry.reviewer && entry.applies(s) && entry.done(s, o)); };
const reviewStop = (s, reviewer) => stepsOf(s).find(step => step.name === `review-${reviewer}`)?.stop(s) ?? null;

export async function runClose(argv, usage) {
  const o = parse(argv);
  if (!o) { console.error(usage()); return 1; }
  const refuse = reason => { console.error(`close: ${reason}. Nothing was run`); return 2; };
  const kept = engineReturn(readJSON(o.result), o.result), runId = kept.result?.runId;
  if (kept.refused || typeof runId !== 'string') return refuse(kept.refused ?? `${o.result} is not readable JSON that names a run: pass the engine's return or its task output file`);
  const read = () => { const s = chainState(o.root, runId); if (s.problem) throw new Error(s.problem); return s; };
  const logs = join(o.root, LOGS, runId), entries = [], attestation = join(logs, 'ATTESTATION.json'), given = { ...o, attestation, agents: {} };
  const again = past => typed(['rw-batch.mjs', 'close', ...o.again, ...(past ? ['--past', past] : [])]);
  const next = past => again(past).length > COMMAND ? `the same close command${past ? `, with --past ${past}` : ''}` : again(past);
  let child = null, stopped = null;
  for (const signal of SIGNALS) process.on(signal, () => { stopped = signal; child?.kill(signal); });

  async function run(step, s) {
    const steps = stepsOf(s), log = join(logs, `${String(steps.findIndex(entry => entry.name === step.name) + 1).padStart(2, '0')}-${step.name}`);
    mkdirSync(logs, { recursive: true }); writeFileSync(join(o.root, LOGS, '.gitignore'), '*\n');
    const [script, ...rest] = step.argv(s, given), files = ['out', 'err'].map(kind => openSync(`${log}.${kind}`, 'w'));
    try {
      child = spawn(process.execPath, [join(SCRIPTS, script), ...rest], { stdio: ['ignore', ...files] });
      const [code, signal] = await once(child, 'close');
      return { code: code ?? 128 + constants.signals[signal], log, command: typed([script, ...rest]), words: wordsOf(readFileSync(`${log}.err`, 'utf8')) };
    } finally { child = null; files.forEach(closeSync); }
  }
  // `needs`: what the PM must read; `yours`: what it may do next. Both are always whole; the rest fills the room left.
  function report({ head, needs = [], yours, code, spent = 0 }) {
    console.log(summary({ head: `close ${runId}: ${head}`, entries, needs, tail: [`logs: ${shown(logs)}/`, ...yours, `exit ${code}`], spent }));
    return code;
  }
  const failed = (step, s, reason, code, ran) => {
    const text = clip(reason, REASON); console.error(text);
    entries.push({ name: step.name, text: 'refused or failed: see standard error' });
    return report({ head: `FAILED at ${step.name} (exit ${code})`, code, spent: text.length + 1, yours: [...(ran ? [`command: ${clip(ran.command, COMMAND)}`, `full output: ${shown(ran.log)}.err and .out`] : []), 'continue, once the reason is dealt with:', `  ${next(o.past)}`] });
  };
  // A stop is a finding of the records. `ran` is absent when an earlier command made the record.
  function pause(step, s, stop, ran) {
    const past = `${step.name}:${short(stop.digest)}`, code = ran?.code || 2, brief = step.reviewer ? typed(step.argv(s, { ...given, passed: undefined })) : null;
    const ways = stop.why === 'refused' ? ['continue: close makes the next brief, with the reasons:', `  ${next()}`]
      : stop.why === 'not-obtained' ? ['continue: resolve will hold its tickets. The other reviewers are briefed by:', `  ${next()}`]
      : stop.why === 'verification-failed' ? [`your choice: deal with the cause, brief again, then close without --past: ${brief}`, 'or go on with the brief as it stands:', `  ${next(past)}`]
      : [...(stop.why === 'all-held' ? ['every commit is held: close can still attest and reconcile, then: abort, left, settle'] : [`read the record: ${shown(join(o.root, AFTER_FILE))}`]), 'continue, once you have decided:', `  ${next(past)}`];
    return report({ head: `STOPPED at ${step.name} (${stop.why}): the records need your judgment`, code, needs: within([...(ran && step.reviewer ? ran.words.map(line => `  ${line}`) : []), ...reasons(stop)], 10, REASON),
      yours: [...(ran ? [`command: ${clip(ran.command, COMMAND)}`, `full output: ${shown(ran.log)}.out and .err`] : []), ...ways] });
  }
  function ended(s, made) {
    const reviews = s.aborted ? [] : Object.entries(s.reviews), steps = stepsOf(s).filter(step => step.command === 'close'), undone = steps.filter(step => step.applies(s) && !step.done(s, o));
    if (undone.length) return failed(undone[0], s, `Every command ended well, and the records do not show ${undone.map(step => step.name).join(', ')} as done. Read the logs before you go on`, 2);
    const waiting = reviews.filter(([, review]) => review.brief && review.verdict?.briefAttempt !== review.brief.attempt);
    const judging = s.open ? reviews.map(([name]) => [name, reviewStop(s, name)]).filter(([name, stop]) => stop && !over({ name: `review-${name}` }, s, o)) : [];
    const prompts = waiting.map(([name, { brief }]) => { const file = briefFileOf(o.root, runId, name, brief.attempt); return { name, brief, prompt: briefPrompt(file, readFileSync(file, 'utf8'), brief.briefDigest) }; });
    // The external call's entry has the attempt of its verdict; one still to be judged, the next.
    const calls = s.open ? reviews.filter(([name, review]) => waiting.some(([waits]) => waits === name) || review.verdict?.provider === 'codex').map(([name, review]) => `  ${name}: --review "${runId} ${name} attempt ${waiting.some(([waits]) => waits === name) ? review.calls + 1 : review.verdict.attempt}"`) : [];
    const yours = [
      ...(prompts.length ? [`yours now: dispatch each wrapper named below as a new agent, with its prompt unchanged, then: ${typed(['rw-batch.mjs', 'review', '--reviewer'])} R --agent <agent id> --instance ${shellWord(shown(o.root))}`] : reviews.length && s.open ? ['nothing to dispatch. After reading each verdict: resolve'] : []),
      ...(calls.length ? ['each reviewer call needs a lifecycle entry, unless it has one: lifecycle-entry.mjs open with', ...calls] : []),
      ...judging.map(([name, stop]) => `before resolve, decide on review-${name} (${stop.why}): contest it once with review --object, or accept it`),
      ...(reviews.length ? [] : s.after.record.holdAll ? [`every commit is held. Yours now: ${s.aborted ? '' : 'abort, then '}left, then settle METER.json --run ${runId}`] : s.open ? ['no ticket needs a review. Yours now: commit'] : [])];
    const code = report({ head: `DONE${prompts.length ? `, up to the dispatch of ${prompts.map(item => item.name).join(', ')}` : ''}`, code: judging.length ? 2 : 0, yours });
    for (const { name, brief, prompt } of prompts) process.stdout.write(`--- prompt for ${brief.wrapper}, ${name}'s brief ${brief.attempt}${made.has(name) ? '' : `, made at ${brief.madeAt}: dispatch it only if you have not`}\n${prompt}--- end of the prompt\n`);
    return code;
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
      const pending = () => { const stop = step.stop(s); return stop && !(o.passed === step.name && short(stop.digest) === o.digest) ? stop : null; };
      let stop = over(step, s, o) ? null : pending(), ran = null;
      if (!stop && !step.done(s, o)) {
        const refused = step.refuse(s);
        if (refused) return failed(step, s, refused, 2);
        const judged = s.reviews[step.reviewer]?.verdict?.digest;
        ran = await run(step, s); s = read();
        const review = s.reviews[step.reviewer];
        stop = pending() ?? (ran.code && review?.verdict && review.verdict.digest !== judged ? reviewStop(s, step.reviewer) : null);
        if (!stop && ran.code && !step.soft(s, ran.code)) return failed(step, s, ran.words.join('\n') || `${step.name} ended with exit ${ran.code} and said nothing`, ran.code, ran);
        if (step.reviewer) made.add(step.reviewer);
      }
      const notes = step.name === 'after' && (ran || stop) ? s.after.record.next : step.name === 'reconcile' && ran ? readFileSync(`${ran.log}.out`, 'utf8').split('\n').filter(line => /^(WARN|REMINDER)/.test(line)) : [];
      // close makes the briefs itself: the line that asks for them would have the PM make them twice.
      entries.push({ name: step.name, text: `${ran ? 'done now' : stop ? 'done earlier, not passed yet' : 'done earlier'}: ${said(step, s, o)}`, notes: notes.filter(line => !line.startsWith('The batch is in review: brief each reviewer')).map(line => `   ${clip(line, 400)}`),
        warnings: ran && !(stop && step.reviewer) ? ran.words.map(line => `   ${step.name} warned: ${clip(line, 700)}`) : [] });
      if (stop) return pause(step, s, stop, ran);
      if (stopped) return report({ head: `STOPPED by ${stopped} after ${step.name}`, code: 128 + constants.signals[stopped], yours: ['continue:', `  ${next()}`] });
    }
  } catch (error) { console.error(`close: ${error.message}`); return 2; }
}
