import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { engineReturn } from '../loop/task-output.mjs';
import { readJSON } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { commandsOf } from './chain-child.mjs';
import { recordPassed } from './amber-concerns.mjs';
import { concernsLeft, orNamed, refusalOf, reporterOf } from './chain-report.mjs';
import { chainState, reviewCallsOf, unwrittenLines } from './chain-state.mjs';
import { passedAmbers, stepsOf } from './chain-steps.mjs';
import { COMMAND, clip, reasons, shown, typed } from './chain-summary.mjs';
import { fits, needed, withoutPassed, withPast } from './chain-past.mjs';
import { over, reviewStop, walk } from './chain-walk.mjs';
import { passable } from './chain-ways.mjs';
import { gateEvidence, gateUnverified } from './gate-evidence.mjs';
import { KitError } from './kit-error.mjs';
import { passedIn, recordPast } from './passed-stops.mjs';
import { briefPrompt } from './review-brief.mjs';
import { recordedEstimate } from './review-estimate.mjs';
import { briefFileOf, isSealedBrief } from './review-judge.mjs';

// `close`: the steps from the engine's return to the prompts of the reviewers, each run as the command a PM types.
function parse(argv) {
  const single = { '--instance': 'root', '--observer': 'observer', '--coverage': 'coverage', '--notes': 'notes', '--session': 'session' }, repeated = { '--q3': 'q3', '--q4': 'q4' };
  const o = { q3: [], q4: [], past: [], again: [], agents: {} }, files = [];
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i], value = argv[i + 1];
    if (!flag.startsWith('--')) { files.push(flag); o.again.push(flag); continue; }
    if (flag === '--pass-amber') {
      if (o.passAmber) return null;
      o.passAmber = true; o.again.push(flag); continue;
    }
    if (flag === '--past') {
      const past = value === undefined ? null : withPast(o.past, value);
      if (!past) return null;
      o.past = past; i++; continue;
    }
    if (value === undefined || !(Object.hasOwn(repeated, flag) || (Object.hasOwn(single, flag) && o[single[flag]] === undefined))) return null;
    if (repeated[flag]) o[repeated[flag]].push(value); else o[single[flag]] = value;
    o.again.push(flag, value);
    i++;
  }
  if (files.length !== 1 || !o.root || !o.observer || !['attended', 'partial', 'unknown'].includes(o.coverage)) return null;
  return { ...o, root: resolve(o.root), result: resolve(files[0]), ...(o.session === undefined ? {} : { session: resolve(o.session) }) };
}

const closing = s => stepsOf(s).filter(step => step.command === 'close');
const waits = review => review.brief && review.verdict?.briefAttempt !== review.brief.attempt;
// close makes the briefs itself: the line that asks for them would have the PM make them twice.
const nextOf = s => s.after.record.next.filter(line => !line.startsWith('The batch is in review: brief each reviewer'));

// What the line of a step leaves out: a stop the chain went past, and the next lines of an `after` an earlier command ran.
const detailOf = (recordOf, gate) => (step, s, { ran, stop }) => {
  if (step.name === 'reconcile') return { notes: ran ? readFileSync(ran.out, 'utf8').split('\n').filter(line => /^(WARN|REMINDER)/.test(line)) : [] };
  if (step.name !== 'after') return {};
  const whole = ran || stop, ended = stop ? null : step.stop(s), left = whole ? 0 : nextOf(s).length;
  return { notes: whole ? nextOf(s) : [], marks: [...(ended ? [`   its stop (${ended.why}) was passed, or ended by a later step: read ${recordOf('after', s)}`, ...(gate ? [`   ${gate}`] : [])] : []),
    ...(left ? [`   ${left} line(s) of its \`next\` are not shown here: read them in ${recordOf('after', s)}`] : [])] };
};
const onFailure = o => ({ step, conflict, ran, s }) => {
  if (conflict) return ['on record:', ...s.attestations.map(line => `  ${clip(line, COMMAND)}`), s.attestations.length > 1
    ? `close goes on only with one attestation line on record. Reword the correction: it must not start with "- Monitoring attestation ${s.runId}:"`
    : 'close goes on only when given the words on record, also once the correction is recorded'];
  // The words agree with the record, so only a hand-made interval differs, and `attest` cannot give it back.
  if (step.name === 'reconcile' && s.attestations.length && ran?.words.some(line => line.includes('DIFFERENT monitoring attestation')))
    return ['the attestation on record has an interval of its own. Without an attestation file this writes only what is missing; then the same close command:',
      `  ${typed(step.argv(s, { ...o, attestation: '' }).slice(0, -2))}`];
  return null;
};

// The prompt of a brief that waits for its report, or null when its file is not the brief that was sealed.
function promptOf(instance, runId, [name, { brief }]) {
  const file = briefFileOf(instance, runId, name, brief.attempt), text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  return { name, brief, file, prompt: isSealedBrief(text, { ...brief, reviewer: name }) ? briefPrompt(file, text, brief.briefDigest) : null };
}
function lost({ name, brief, file }, prompts, { failed, next, instance }) {
  const reason = `${name}'s brief ${brief.attempt}, ${shown(file)}, is gone or is not the brief that was sealed: no prompt was made for it`;
  const others = prompts.filter(item => item.prompt !== null).map(item => item.name), again = brief.verification.some(run => run.exit !== 0 || run.timedOut);
  // review-brief makes a brief whose command failed again as it is asked; any other one only once the attempt is given up.
  const way = again ? ['if it was dispatched whole, judge its report. If not, brief again, which spends no attempt since a command failed at this one, then close:',
    `  ${typed(['rw-batch.mjs', 'review-brief', '--reviewer', name])} --instance ${instance}`]
    : ['if it was dispatched whole, judge its report. If not, give the attempt up (a second one ends the review as not obtained), then close:',
      `  ${typed(['rw-batch.mjs', 'review', '--no-answer', 'the brief file was lost', '--reviewer', name])} --instance ${instance}`];
  return failed({ name: `brief-${name}` }, reason, 2, { on: [...(others.length ? [`the prompt for ${others.join(', ')} waits: the next close prints it`] : []), ...way, `  ${next()}`] });
}

const estimateIn = (batch, reviewer) => { const { estimate, pointer } = recordedEstimate(batch, reviewer); return estimate ? ` --estimate ${estimate}` : `; ${pointer}`; };
// What the PM does once every step of close is done, by what the reviews came to.
function yoursOf({ s, o, runId, reviews, prompts, ways, instance }) {
  const calls = s.open ? reviews.filter(([, review]) => waits(review)).map(([name, review]) => `  ${name}: --review "${runId} ${name} attempt ${review.calls + 1}"${estimateIn(s.batch, name)}`) : [];
  const unwritten = s.open ? unwrittenLines(reviewCallsOf(o.root, s), runId, o.root) : [];
  const judge = `${typed(['rw-batch.mjs', 'review', '--reviewer'])} R --agent <agent id> --instance ${instance}`;
  const dispatch = prompts.length ? [`yours now: dispatch each wrapper named below as a new agent, with its prompt unchanged, then: ${judge}`]
    : !reviews.length || !s.open ? []
    : s.resolution.state === 'read' ? ['nothing to dispatch: the reviews are resolved. Yours now: commit, or abort when every commit is held']
    : [`nothing to dispatch.${ways.every(way => way.resolve) ? ' After reading each verdict: resolve' : ''}`];
  const held = `every commit is held. Yours now: ${s.aborted ? '' : 'abort, then '}left, then settle METER.json --run ${runId}`;
  const unreviewed = reviews.length ? [] : s.after.record.holdAll ? [held] : s.open ? ['no ticket needs a review. Yours now: commit'] : [];
  return [...dispatch, ...(calls.length ? ['each reviewer call needs a lifecycle entry, unless it has one: lifecycle-entry.mjs open with', ...calls] : []),
    ...(unwritten.length ? ['lifecycle entries of external answers the kit has not written:', ...unwritten.map(line => `  ${line}`)] : []),
    ...ways.flatMap(way => [`before resolve, decide on review-${way.name} (${way.why}):`, ...(way.why === 'amber' ? way.unchecked : []), ...way.lines.map(line => `  ${line}`)]), ...unreviewed, ...concernsLeft(o.root, runId)];
}
function ended({ s, made }, { o, runId, next, reporter }) {
  const { report, failed, missing, waysOf } = reporter, instance = shellWord(shown(o.root)), undone = missing(s, closing(s));
  if (undone !== null) return undone;
  const reviews = s.aborted ? [] : Object.entries(s.reviews), prompts = reviews.filter(([, review]) => waits(review)).map(entry => promptOf(o.root, runId, entry));
  const unsealed = prompts.find(item => item.prompt === null);
  if (unsealed) return lost(unsealed, prompts, { failed, next, instance });
  const judging = s.open ? reviews.map(([name]) => ({ name, stop: reviewStop(s, name, o) })).filter(({ name, stop }) => stop && !over({ name: `review-${name}` }, s)) : [];
  const ways = judging.flatMap(({ name, stop }) => waysOf(s, { stop, reviewer: name }).map(way => ({ ...way, name, unchecked: reasons({ show: { unchecked: stop.show.unchecked } }) })));
  recordPassed(o.root, runId, passedAmbers(s, o));
  const code = report({ head: `DONE${prompts.length ? `, up to the dispatch of ${prompts.map(item => item.name).join(', ')}` : ''}`, code: judging.length ? 2 : 0,
    yours: yoursOf({ s, o, runId, reviews, prompts, ways, instance }) });
  for (const { name, brief, prompt } of prompts) {
    const earlier = made.has(name) ? '' : `, made at ${brief.madeAt}: dispatch it only if you have not`;
    process.stdout.write(`--- prompt for ${brief.wrapper}, ${name}'s brief ${brief.attempt}${earlier}\n${prompt}--- end of the prompt\n`);
  }
  return code;
}

export async function runClose(argv, usage) {
  const o = parse(argv), refuse = refusalOf('close');
  if (!o) { console.error(usage()); return 1; }
  const kept = engineReturn(readJSON(o.result), o.result), runId = kept.result?.runId;
  if (kept.refused || typeof runId !== 'string') return refuse(kept.refused ?? `${o.result} is not readable JSON that names a run: pass the engine's return or its task output file`);
  let s, gate = null;
  const read = () => { s = chainState(o.root, runId); if (s.problem) throw new KitError(s.problem); return s; }, at = () => ({ chain: 'close', steps: closing(s), o });
  // The line keeps each --past that its next run takes; of those that stopped nothing here, the ones still needed.
  const next = (pasts = [], earlier = []) => {
    const kept = s ? [...earlier.filter(past => needed(past, s, at())), ...pasts.filter(past => fits(past, s, at()))] : pasts;
    return orNamed(typed(['rw-batch.mjs', 'close', ...o.again, ...kept.flatMap(past => ['--past', past])]), `the same close command${kept.length ? `, with ${kept.map(past => `--past ${past}`).join(' ')}` : ''}`);
  };
  const commands = commandsOf(o.root, runId), reporter = reporterOf({ name: 'close', runId, o, commands, next, onFailure: onFailure(o), detail: (...args) => detailOf(reporter.recordOf, gate)(...args) });
  const enter = async (step, now, at) => {
    if (step.name === 'after' && o.session && !over(step, now, o) && gateUnverified(now)) gate = clip(await gateEvidence({ s: now, o, commands }), 270);
    reporter.enter(step, now, at);
  };
  const withGate = result => gate && result.stops ? { ...result, stops: result.stops.map(entry => entry.step.name === 'after' ? { ...entry, stop: { ...entry.stop, show: { gate: [gate], ...entry.stop.show } } } : entry) } : result;
  try {
    if (o.past.length) Object.assign(o, withoutPassed(o.past, read(), at(), passedIn(o.root, runId, 'close')));
    const past = o.past.find(entry => !fits(entry, s, at()));
    if (past) return refuse(`--past ${past} names no stop of ${runId} as its records are now. Run close without it and read where it stops`);
    const result = await walk({ o, read, steps: closing, commands, enter, passes: why => passable('close', why),
      passed: (past, step, stop) => recordPast(o.root, { runId, chain: 'close', past, why: `${step.name} (${stop.why})` }) });
    return result.end === 'ended' ? ended(result, { o, runId, next, reporter }) : reporter.concluded(withGate(result));
  } catch (error) { return reporter.faulted(error); }
}
