import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { shellWord } from './batch-limits.mjs';
import { commandsOf } from './chain-child.mjs';
import { orNamed, refusalOf, reporterOf } from './chain-report.mjs';
import { chainState, reviewCallsOf } from './chain-state.mjs';
import { stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { shown, typed, within } from './chain-summary.mjs';
import { over, pastOf, walk } from './chain-walk.mjs';
import { passable } from './chain-ways.mjs';
import { KitError } from './kit-error.mjs';

// `finish`: the steps from the reviewers' answers to the settlement, each run as the command a PM types.
const REVIEW = /^([a-z][a-z0-9-]*)=(\S+)$/, PAST = /^([a-z][a-z0-9-]*):[0-9a-f]{8}$/;
const DELIVERY = ['pushed', 'pipeline', 'merged'];

function parse(argv) {
  const single = { '--run': 'run', '--instance': 'root', '--session': 'session', '--not-verified': 'notVerified' }, o = { agents: {}, past: [] }, passed = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], value = argv[i + 1], [, review, agent] = REVIEW.exec(value) ?? [], [, step] = PAST.exec(value) ?? [];
    if (value === undefined) return null;
    if (flag === '--review' && review && !Object.hasOwn(o.agents, review)) o.agents[review] = agent;
    else if (flag === '--past' && step && !passed.has(step)) { passed.add(step); o.past.push(value); }
    else if (Object.hasOwn(single, flag) && o[single[flag]] === undefined) o[single[flag]] = value;
    else return null;
  }
  return o.run && o.root && o.session ? { ...o, root: resolve(o.root), session: resolve(o.session) } : null;
}

const finishing = s => stepsOf(s).filter(step => step.command === 'finish' && !DELIVERY.includes(step.name));
const undoneIn = (s, o, steps) => steps.filter(step => step.applies(s) && !step.done(s, o));

// Why `past` names no stop that --past can pass now, or null. The meter's stop is on no record: it is compared when the meter has run, which is the next step then.
function unfit(past, s, o) {
  const steps = finishing(s), at = steps.findIndex(step => step.name === past.split(':')[0]), step = steps[at];
  const stop = step && step.stop !== FROM_OUTPUT ? step.stop(s) : null;
  const fits = step?.stop === FROM_OUTPUT ? !step.done(s, o) && !undoneIn(s, o, steps.slice(0, at)).length : stop && pastOf(step, stop) === past && passable('finish', stop.why);
  return fits ? null : `--past ${past} names no stop of ${s.runId} that it can pass as the records are now. Run finish without it and read where it stops`;
}
function refusedAtStart(s, o) {
  const [undone] = undoneIn(s, o, stepsOf(s).filter(step => step.command === 'close')), unknown = Object.keys(o.agents).filter(name => !s.reviewers.includes(name));
  if (undone) return `The steps of close are not done for ${s.runId}: ${undone.name} is not. ${undone.refuse(s) ?? 'Run close to its end first'}`;
  if (unknown.length) return `--review names ${unknown.join(', ')}, and ${s.runId} is reviewed by ${s.reviewers.join(', ') || 'no one'}`;
  return o.past.map(past => unfit(past, s, o)).find(Boolean) ?? null;
}

// The command line that goes on from the records as they are: what is done is left out, and so is a stop that no longer stands.
function lineOf(s, o, pasts) {
  const steps = finishing(s), open = step => step.applies(s) && !step.done(s, o);
  const reviews = steps.filter(step => step.reviewer && !steps.find(entry => entry.name === 'resolve').done(s, o)).flatMap(step => {
    const again = s.reviews[step.reviewer].verdict?.outcome === 'refused' && step.done(s, o);
    return again || open(step) ? ['--review', `${step.reviewer}=${again ? '<agent id>' : o.agents[step.reviewer] ?? '<agent id>'}`] : []; });
  const kept = pasts.filter(past => !unfit(past, s, o) && !over({ name: past.split(':')[0] }, s, o)), commit = steps.find(step => step.name === 'commit');
  const reason = open(commit) && o.notVerified !== undefined ? ['--not-verified', o.notVerified] : [];
  const line = typed(['rw-batch.mjs', 'finish', '--run', s.runId, '--instance', o.root, '--session', o.session, ...reviews, ...reason, ...kept.flatMap(past => ['--past', past])]);
  return orNamed(line, `the same finish command, with ${kept.length ? kept.map(past => `--past ${past}`).join(' ') : 'no --past'}`);
}

// Which stop the line of a step went past.
function detail(step, s, { ran, stop }) {
  const passed = stop ? null : step.stop === FROM_OUTPUT ? (ran?.words ?? []).some(line => /finished=false|entries=0/.test(line)) && 'unfinished' : step.stop(s)?.why;
  return passed ? { marks: [`   its stop (${passed}) was passed`] } : {};
}
// commit says itself whether it takes a reason: the summary repeats the flag only then.
const onFailure = (o, next) => ({ step, ran }) => {
  const words = ran?.words.join('\n') ?? '';
  if (step.name !== 'commit') return null;
  if (words.includes('--not-verified "<reason>"')) return [
    'deal with the reason and continue, or say what you ran on the planned commits and what it showed:', `  ${next(o.past)} --not-verified "<reason>"`];
  if (words.includes('--not-verified has nothing to except')) return ['continue:', `  ${next(o.past, { notVerified: undefined })}`];
  return null;
};

// The next `before` waits for the delivery only of a batch that committed, in a product with a remote.
const awaitsPush = s => Boolean(s.commit.record?.commits.length && s.settlement.record.delivery?.remotes?.length && !s.delivery.record);
function yoursOf(s, o) {
  const root = shellWord(shown(o.root)), line = (command, rest) => `  ${typed(['rw-batch.mjs', command])} --instance ${root} --run ${s.runId}${rest}`;
  const commit = s.commit.record, { upkeep } = s.settlement.record, last = s.delivery.record?.state;
  const entries = reviewCallsOf(o.root, s).filter(call => call.entry !== 'closed').map(call => `${call.reviewer} attempt ${call.attempt} (${call.entry})`);
  const next = [upkeep?.next ?? []].flat().map(text => `  ${text}`);
  const deliver = last ? [`delivery: ${last} is on record`] : !awaitsPush(s) ? []
    : [`push ${commit.branch} if the owner approved it, git fetch, then:`, line('deliver', ' --state pushed --ref "<remote>/<branch>"')];
  return [...(entries.length ? [`lifecycle entries of reviewer calls that are not closed (lifecycle-entry.mjs): ${entries.join(', ')}`] : []),
    ...(commit?.left.length ? [`${commit.left.length} path(s) are left in the work tree:`, line('left', '')] : s.aborted ? ['nothing was committed. Unless you have run it:', line('left', '')] : []),
    ...(next.length ? ['upkeep:', ...within(next, 6, 2000)] : []), ...deliver];
}

export async function runFinish(argv, usage) {
  const o = parse(argv), refuse = refusalOf('finish');
  if (!o) { console.error(usage()); return 1; }
  let s;
  const read = () => { s = chainState(o.root, o.run); if (s.problem) throw new KitError(s.problem); return s; };
  const next = (pasts = [], change = {}) => s ? lineOf(s, { ...o, ...change }, pasts) : 'the same finish command', commands = commandsOf(o.root, o.run);
  const { enter, missing, concluded, faulted, report } = reporterOf({ name: 'finish', runId: o.run, o, commands, next, detail, onFailure: onFailure(o, next) });
  try {
    if (![o.session, `${o.session}.jsonl`].some(existsSync)) return refuse(`--session ${shown(o.session)} does not exist: name the folder of the session that ran the engine and the reviewers`);
    const refused = refusedAtStart(read(), o);
    if (refused) return refuse(refused);
    const wants = step => step.reviewer && !o.agents[step.reviewer] ? { why: 'no-verdict', digest: '', show: {} } : null;
    const result = await walk({ o, read, steps: finishing, commands, enter, wants, passes: why => passable('finish', why), gathers: step => Boolean(step.reviewer) });
    if (result.end !== 'ended') return concluded(result);
    return missing(s, finishing(s)) ?? report({ head: awaitsPush(s) ? 'DONE, up to your push' : 'DONE', code: 0, yours: ['yours now:', ...yoursOf(s, o)] });
  } catch (error) { return faulted(error); }
}
