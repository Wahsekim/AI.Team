import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJSON } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { commandsOf } from './chain-child.mjs';
import { orNamed, refusalOf, reporterOf } from './chain-report.mjs';
import { chainState, reviewCallsOf } from './chain-state.mjs';
import { stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { clip, shown, typed, within } from './chain-summary.mjs';
import { over, pastOf, walk } from './chain-walk.mjs';
import { passable } from './chain-ways.mjs';
import { KitError } from './kit-error.mjs';

// `finish`: the steps from the reviewers' answers to the settlement, each run as the command a PM types.
const REVIEW = /^([a-z][a-z0-9-]*)=(\S+)$/, PAST = /^([a-z][a-z0-9-]*):[0-9a-f]{8}$/;
const DELIVERY = ['pushed', 'pipeline', 'merged'], LONG_ROOT = 100;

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
  return o.run && o.root && o.session ? { ...o, root: resolve(o.root), session: resolve(o.session), as: { [resolve(o.session)]: o.session } } : null;
}
// Every line repeats the path of the instance: a long one is said once, and the lines are then those of a PM that stands in it.
function nearer(o) {
  if (shown(o.root).length <= LONG_ROOT || !existsSync(o.root)) return o;
  process.chdir(o.root); return { ...o, root: process.cwd(), as: {}, moved: true };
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
// A reason given with --not-verified is left out too: the PM gives it for the commits planned when `commit` asks.
function lineOf(s, o, pasts) {
  const steps = finishing(s), open = step => step.applies(s) && !step.done(s, o);
  const reviews = steps.filter(step => step.reviewer && !steps.find(entry => entry.name === 'resolve').done(s, o)).flatMap(step => {
    const again = s.reviews[step.reviewer].verdict?.outcome === 'refused' && step.done(s, o);
    return again || open(step) ? ['--review', `${step.reviewer}=${again ? '<agent id>' : o.agents[step.reviewer] ?? '<agent id>'}`] : []; });
  const kept = pasts.filter(past => !unfit(past, s, o) && !over({ name: past.split(':')[0] }, s));
  const line = typed(['rw-batch.mjs', 'finish', '--run', s.runId, '--instance', o.root, '--session', o.session, ...reviews, ...kept.flatMap(past => ['--past', past])], o.as);
  return orNamed(line, `the same finish command${o.moved ? ' from the folder you ran it in' : ''}, with ${kept.length ? kept.map(past => `--past ${past}`).join(' ') : 'no --past'}`);
}

const someOf = (names, count, where) => `${names.slice(0, count).join(', ')}${names.length > count ? ` and ${names.length - count} more in ${where}` : ''}`;
function escalatedLine(s, o) {
  if (!s.escalations.length) return [];
  const id = s.escalations.length > 1 ? '"<escalation id>"' : shellWord(s.escalations[0].id);
  return [`escalated to the owner: ${someOf(s.escalations.map(entry => `${entry.ticket} (${entry.kind})`), 5, 'reviews/escalations.jsonl')}. Each, and every ticket related to it, is blocked until the owner runs at a terminal: ${typed(['team-mode.mjs', 'acknowledge'])} ${id} --instance ${shellWord(shown(o.root))}`];
}
// What the line of a step adds: the stop it went past, and what its command said that the records do not hold. `warned` collects what `commit` left to the PM.
const detailOf = (o, warned) => (step, s, { ran, stop }) => {
  const passed = stop ? null : step.stop === FROM_OUTPUT ? (ran?.words ?? []).some(line => /finished=false|entries=0/.test(line)) && 'unfinished' : step.stop(s)?.why;
  const marks = passed ? [`its stop (${passed}) was passed`] : [], more = {};
  if (step.name === 'resolve' && stop) marks.push(...escalatedLine(s, o));
  if (step.name === 'commit' && ran) {
    const { warning, disposal = [] } = readJSON(ran.out) ?? {};
    warned.push(...[warning, ...disposal].filter(Boolean).map(text => clip(text, 400))); marks.push(...warned.map(text => `commit warned: ${text}`));
  }
  if (step.stop === FROM_OUTPUT && ran) {
    const unsaid = (readJSON(ran.out)?.subagents ?? []).filter(row => typeof row.finished !== 'boolean' && row.entries !== 0).map(row => row.agentId);
    if (unsaid.length) marks.push(`${step.name} warned: the runtime does not say whether these agents finished, so make sure of it: ${someOf(unsaid, 8, shown(ran.out))}`);
    more.words = ran.words.filter(line => !line.startsWith('WARN - partial?:'));
  }
  return { marks: marks.map(line => `   ${line}`), ...more };
};
// commit says itself whether it takes a reason: the summary repeats the flag only then.
const onFailure = (o, next) => ({ step, ran }) => {
  const words = ran?.words.join('\n') ?? '';
  if (step.name !== 'commit') return null;
  if (words.includes('--not-verified "<reason>"')) return [
    'deal with the reason and continue, or say what you ran on the planned commits and what it showed:', `  ${next(o.past)} --not-verified "<reason>"`];
  return null;
};

// The next `before` waits for the delivery only of a batch that committed, in a product with a remote.
const awaitsPush = s => Boolean(s.commit.record?.commits.length && s.settlement.record.delivery?.remotes?.length && !s.delivery.record);
function yoursOf(s, o, warned) {
  const root = shellWord(shown(o.root)), line = (command, rest) => `  ${typed(['rw-batch.mjs', command])} --instance ${root} --run ${s.runId}${rest}`;
  const commit = s.commit.record, { upkeep } = s.settlement.record, last = s.delivery.record?.state;
  const entries = reviewCallsOf(o.root, s).filter(call => call.entry !== 'closed').map(call => `${call.reviewer} attempt ${call.attempt} (${call.entry})`);
  const next = [upkeep?.next ?? []].flat().map(text => `  ${text}`);
  const deliver = last ? [`delivery: ${last} is on record`] : !awaitsPush(s) ? []
    : [`push ${commit.branch} if the owner approved it, git fetch, then:`, line('deliver', ' --state pushed --ref "<remote>/<branch>"')];
  return [...(warned.length ? ['what commit warned of:', ...warned.map(text => `  ${text}`)] : []), ...escalatedLine(s, o), ...(entries.length ? [`lifecycle entries of reviewer calls that are not closed (lifecycle-entry.mjs): ${entries.join(', ')}`] : []),
    ...(commit?.left.length ? [`${commit.left.length} path(s) are left in the work tree:`, line('left', '')] : s.aborted ? ['nothing was committed. Unless you have run it:', line('left', '')] : []),
    ...(next.length ? ['upkeep:', ...within(next, 6, 2000)] : []), ...deliver];
}

export async function runFinish(argv, usage) {
  const given = parse(argv), refuse = refusalOf('finish');
  if (!given) { console.error(usage()); return 1; }
  const o = nearer(given);
  let s;
  const read = () => { s = chainState(o.root, o.run); if (s.problem) throw new KitError(s.problem); return s; };
  const next = (pasts = [], earlier = []) => s ? lineOf(s, o, [...earlier, ...pasts]) : 'the same finish command', commands = commandsOf(o.root, o.run), warned = [];
  const { enter, missing, concluded, faulted, report } = reporterOf({ name: 'finish', runId: o.run, o, commands, next, detail: detailOf(o, warned), onFailure: onFailure(o, next) });
  try {
    if (![o.session, `${o.session}.jsonl`].some(existsSync)) return refuse(`--session ${given.as[given.session]} does not exist: name the folder of the session that ran the engine and the reviewers`);
    const refused = refusedAtStart(read(), o);
    if (refused) return refuse(refused);
    const wants = step => step.reviewer && !o.agents[step.reviewer] ? { why: 'no-verdict', digest: '', show: {} } : null;
    const result = await walk({ o, read, steps: finishing, commands, enter, wants, passes: why => passable('finish', why), gathers: step => Boolean(step.reviewer) });
    if (result.end !== 'ended') return concluded(result);
    return missing(s, finishing(s)) ?? report({ head: `DONE${warned.length ? ' with a warning of commit' : ''}${awaitsPush(s) ? ', up to your push' : ''}`, code: 0, yours: ['yours now:', ...yoursOf(s, o, warned)] });
  } catch (error) { return faulted(error); }
}
