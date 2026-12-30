import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { plain, readJSON } from './batch-files.mjs';
import { shellWord } from './batch-limits.mjs';
import { commandsOf } from './chain-child.mjs';
import { recordPassed, withConcernsNow } from './amber-concerns.mjs';
import { concernsLeft, orNamed, refusalOf, reporterOf } from './chain-report.mjs';
import { chainState, reviewCallsOf, tipOf, unwrittenLines } from './chain-state.mjs';
import { awaitsPush, deliveryIn, misnamed, moreOf, waitsFor, yoursNext } from './chain-delivery.mjs';
import { fits, needed, undoneIn, withoutPassed, withPast } from './chain-past.mjs';
import { passedAmbers, stepsOf, FROM_OUTPUT } from './chain-steps.mjs';
import { clip, shown, typed, within } from './chain-summary.mjs';
import { walk } from './chain-walk.mjs';
import { passable } from './chain-ways.mjs';
import { passedIn, recordPast } from './passed-stops.mjs';
import { stepsStanding } from './upkeep.mjs';
import { KitError } from './kit-error.mjs';
import { closeReviewerEntry } from './reviewer-close.mjs';

// `finish`: the steps from the reviewers' answers to the settlement, each run as the command a PM types.
const REVIEW = /^([a-z][a-z0-9-]*)=(\S+)$/;
const LONG_ROOT = 100, TOLD = 6;

function parse(words) {
  const { delivery, argv } = deliveryIn(words) ?? {};
  if (!argv) return null;
  const single = { '--run': 'run', '--instance': 'root', '--session': 'session', '--not-verified': 'notVerified' }, o = { agents: {}, past: [] };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--pass-amber' && !o.passAmber) { o.passAmber = true; i -= 1; continue; }
    const flag = argv[i], value = argv[i + 1], [, review, agent] = REVIEW.exec(value) ?? [];
    if (value === undefined) return null;
    if (flag === '--review' && review && !Object.hasOwn(o.agents, review)) o.agents[review] = agent;
    else if (flag === '--past' && withPast(o.past, value)) o.past = withPast(o.past, value);
    else if (Object.hasOwn(single, flag) && o[single[flag]] === undefined) o[single[flag]] = value;
    else return null;
  }
  return o.run && o.root && o.session ? { ...o, ...delivery, root: resolve(o.root), session: resolve(o.session), as: { [resolve(o.session)]: o.session } } : null;
}
// Every line repeats the path of the instance: a long one is said once, and the lines are then those of a PM that stands in it.
function nearer(o) {
  if (shown(o.root).length <= LONG_ROOT) return o;
  // A path that cannot be entered is no instance: the first read of its records refuses it.
  try { process.chdir(o.root); } catch { return o; }
  return { ...o, root: process.cwd(), as: {}, moved: true };
}

// A step the PM did not ask for still stops the chain where its record does.
const finishing = (s, o) => stepsOf(s).filter(step => step.command === 'finish' && (step.asked(o) || step.stop(s, o)));
const pastsAt = (s, o) => ({ chain: 'finish', steps: finishing(s, o), o });

function refusedAtStart(s, o) {
  const [undone] = undoneIn(s, o, stepsOf(s).filter(step => step.command === 'close')), unknown = Object.keys(o.agents).filter(name => !s.reviewers.includes(name));
  if (undone) return `The steps of close are not done for ${s.runId}: ${undone.name} is not. ${undone.refuse(s) ?? 'Run close to its end first'}`;
  if (unknown.length) return `--review names ${unknown.join(', ')}, and ${s.runId} is reviewed by ${s.reviewers.join(', ') || 'no one'}`;
  const past = o.past.find(entry => !fits(entry, s, pastsAt(s, o)));
  return past ? `--past ${past} names no stop of ${s.runId} that it can pass as the records are now. Run finish without it and read where it stops` : null;
}

// The command line that goes on from the records as they are: what is done is left out, and so is a stop that no longer stands.
// A reason given with --not-verified is left out too: the PM gives it for the commits planned when `commit` asks.
// `more`: the words on the delivery, as they are typed.
function lineOf(s, o, pasts, more = moreOf(s, o)) {
  const steps = finishing(s, o), open = step => step.applies(s) && !step.done(s, o);
  const reviews = steps.filter(step => step.reviewer && !steps.find(entry => entry.name === 'resolve').done(s, o)).flatMap(step => {
    const again = s.reviews[step.reviewer].verdict?.outcome === 'refused' && step.done(s, o);
    return again || open(step) ? ['--review', `${step.reviewer}=${again ? '<agent id>' : o.agents[step.reviewer] ?? '<agent id>'}`] : []; });
  const kept = pasts.filter(past => needed(past, s, pastsAt(s, o))), passing = o.passAmber && steps.some(step => step.name === 'resolve' && open(step)) ? ['--pass-amber'] : [];
  const line = typed(['rw-batch.mjs', 'finish', '--run', s.runId, '--instance', o.root, '--session', o.session, ...reviews, ...passing, ...kept.flatMap(past => ['--past', past])], o.as);
  return orNamed(line + more, `the same finish command${o.moved ? ' from the folder you ran it in' : ''}, with ${pastsSaid(kept)}${more && `, and for the delivery${more}`}`);
}

const pastsSaid = pasts => pasts.length ? pasts.map(past => `--past ${past}`).join(' ') : 'no --past';
const someOf = (names, count, where) => `${names.slice(0, count).join(', ')}${names.length > count ? ` and ${names.length - count} more in ${where}` : ''}`;
function escalatedLine(s, o) {
  if (!s.escalations.length) return [];
  const id = s.escalations.length > 1 ? '"<escalation id>"' : shellWord(s.escalations[0].id);
  return [`escalated to the owner: ${someOf(s.escalations.map(entry => `${entry.ticket} (${entry.kind})`), 5, 'reviews/escalations.jsonl')}. Each, and every ticket related to it, is blocked until the owner runs at a terminal: ${typed(['team-mode.mjs', 'acknowledge'])} ${id} --instance ${shellWord(shown(o.root))}`];
}
// Closes the entry of each internal reviewer call the PM named, once in a run, and keeps what the summary says of it by reviewer.
const closingOf = (o, said = new Map()) => ({ said, close({ reviewer }, s) {
  const { verdict, records = [], external = [] } = s.reviews[reviewer] ?? {}, agent = o.agents[reviewer];
  if (!agent || !verdict || external.includes(verdict.attempt) || said.has(reviewer)) return;
  const earlier = records.filter(entry => entry.attempt < verdict.attempt && entry.file === verdict.transcript?.file).map(entry => entry.attempt);
  said.set(reviewer, closeReviewerEntry({ root: o.root, session: o.session, agent, batch: s.batch, verdict, earlier }));
} });
// What the line of a step adds: the stop it went past, and what its command said that the records do not hold. `warned` collects what `commit` left to the PM.
const detailOf = (o, warned, entries) => (step, s, { ran, stop }) => {
  const others = ran?.others ?? [], passed = stop ? null : step.stop === FROM_OUTPUT ? ran?.found?.why : step.stop(s, o)?.why;
  const marks = passed ? [`its stop (${passed}) was passed`] : [], more = {};
  if (entries.get(step.reviewer)) marks.push(entries.get(step.reviewer));
  if (step.name === 'resolve' && stop) marks.push(...escalatedLine(s, o));
  if (['abort', 'left'].includes(step.name) && ran) {
    const out = readJSON(ran.out) ?? {}, { next } = step.name === 'abort' ? out.left ?? {} : out;
    if (next) marks.push(`left says: ${clip(next, 700)}`);
  }
  if (step.name === 'commit' && ran) {
    const { warning, disposal = [] } = readJSON(ran.out) ?? {};
    warned.push(...[warning, ...disposal].filter(Boolean).map(text => clip(text, 400))); marks.push(...warned.map(text => `commit warned: ${text}`));
  }
  if (step.name === 'settle' && ran) {
    const { ownerTodo = [] } = readJSON(ran.out) ?? {};
    marks.push(...ownerTodo.slice(0, TOLD).map(text => `settle says: ${clip(text, 400)}`), ...(ownerTodo.length > TOLD ? [`settle says ${ownerTodo.length - TOLD} more on the owner to-dos: ownerTodo in ${shown(ran.out)}`] : []));
  }
  if (step.stop === FROM_OUTPUT && ran) {
    const unsaid = (ran.meter?.subagents ?? []).filter(row => typeof row.finished !== 'boolean' && row.entries !== 0).map(row => row.agentId);
    if (unsaid.length) marks.push(`${step.name} warned: the runtime does not say whether these agents finished, so make sure of it: ${someOf(unsaid, 8, shown(ran.out))}`);
    if (others.length) marks.push(`${others.length} unfinished agent(s) of other workflows of the session left out: ${shown(ran.out)} lists them`);
    more.words = ran.words.filter(line => !line.startsWith('WARN - partial?:') && !others.some(row => line.startsWith(`WARN - partial: agent ${row.agentId} `)));
  }
  return { marks: marks.map(line => `   ${line}`), ...more };
};
// commit says itself whether it takes a reason: the summary repeats the flag only then.
const onFailure = (o, next) => ({ s, step, ran, conflict }) => {
  const bare = () => `  ${lineOf(s, o, o.past, '')}`;
  if (conflict) return ['if the pipeline failed since, record that, then run the last line. If the pass stands, run only the last line:',
    `  ${typed(['rw-batch.mjs', 'deliver', '--instance', o.root, '--run', s.runId, '--state', 'pipeline-failed'])}`, bare()];
  if (step.name === 'merged' && step.refuse(s, o)) return ['read where the delivery stands now:', bare()];
  const words = ran?.words.join('\n') ?? '';
  if (step.name !== 'commit') return null;
  if (words.includes('--not-verified "<reason>"')) return [
    'deal with the reason and continue, or say what you ran on the planned commits and what it showed:', `  ${next(o.past)} --not-verified "<reason>"`];
  return null;
};

const abortedSaid = ({ inTree }) => `nothing was committed. ${inTree === null ? 'Whether work of a ticket is still in the product work tree could not be read. To save what is there:'
  : inTree.length ? `${inTree.join(', ')}: work still in the product work tree. To save it as a patch per ticket:` : 'The work of each ticket is in its patch. To print the patches and their resumes again:'}`;
function yoursOf(s, o, warned) {
  const root = shellWord(shown(o.root)), line = (command, rest) => `  ${typed(['rw-batch.mjs', command])} --instance ${root} --run ${s.runId}${rest}`;
  const commit = s.commit.record, { upkeep } = s.settlement.record, last = s.delivery.record?.state;
  const calls = reviewCallsOf(o.root, s), unwritten = unwrittenLines(calls, s.runId, o.root), entries = calls.filter(call => !call.external && call.entry !== 'closed').map(call => `${call.reviewer} attempt ${call.attempt} (${call.entry})`);
  const next = withConcernsNow(o.root, stepsStanding(upkeep)).map(text => `  ${text}`);
  const deliver = last ? [`delivery: ${last} is on record`, ...yoursNext(s, more => lineOf(s, o, o.past, more))] : !awaitsPush(s) ? []
    : [`push ${commit.branch} if the owner approved it, git fetch, then:`, `  ${lineOf(s, o, o.past, ' --pushed "<remote>/<branch>"')}`];
  return [...(warned.length ? ['what commit warned of:', ...warned.map(text => `  ${text}`)] : []), ...escalatedLine(s, o), ...concernsLeft(o.root, s.runId), ...(entries.length ? [`lifecycle entries of reviewer calls that are not closed (lifecycle-entry.mjs): ${entries.join(', ')}`] : []),
    ...(unwritten.length ? ['lifecycle entries of external answers the kit has not written:', ...unwritten.map(line => `  ${line}`)] : []),
    ...(commit?.left.length ? [`${commit.left.length} path(s) are left in the work tree:`, line('left', '')] : s.aborted ? [abortedSaid(s), line('left', '')] : []),
    ...(next.length ? ['upkeep:', ...within(next, 6, 2000)] : []), ...deliver];
}

export async function runFinish(argv, usage) {
  const given = parse(argv), refuse = refusalOf('finish'), wrong = given && misnamed(given.root, given.merged);
  if (!given || wrong === 'malformed') { console.error(usage()); return 1; }
  if (wrong === 'unread') return refuse(`The remotes of the product could not be read, so nothing shows whether --merged ${plain(given.merged)} is a merge request or a malformed branch. Make git remote work in the product folder that profiles/team-mode.json names, then finish again`);
  const o = { ...nearer(given), tip: () => tip === undefined ? tip = tipOf(o.root, o.pushed) : tip };
  let s, tip;
  const read = () => { s = chainState(o.root, o.run); if (s.problem) throw new KitError(s.problem); return s; };
  const next = (pasts = [], earlier = []) => s ? lineOf(s, o, [...earlier, ...pasts]) : `the same finish command, with ${pastsSaid([...earlier, ...pasts])}`, commands = commandsOf(o.root, o.run), warned = [], closing = closingOf(o);
  const { enter, missing, concluded, faulted, report } = reporterOf({ name: 'finish', runId: o.run, o, commands, next, detail: detailOf(o, warned, closing.said), onFailure: onFailure(o, next) });
  try {
    if (![o.session, `${o.session}.jsonl`].some(existsSync)) return refuse(`--session ${given.as[given.session]} does not exist: name the folder of the session that ran the engine and the reviewers`);
    Object.assign(o, withoutPassed(o.past, read(), pastsAt(s, o), passedIn(o.root, o.run, 'finish')));
    const refused = refusedAtStart(s, o);
    if (refused) return refuse(refused);
    const wants = step => step.reviewer && !o.agents[step.reviewer] ? { why: 'no-verdict', digest: '', show: {} } : null;
    const result = await walk({ o, read, steps: now => finishing(now, o), commands, enter: (step, s, at) => { closing.close(step, s); enter(step, s, at); }, wants, passes: why => passable('finish', why), gathers: step => Boolean(step.reviewer), leaving: now => recordPassed(o.root, o.run, passedAmbers(now, o)),
      passed: (past, step, stop) => recordPast(o.root, { runId: o.run, chain: 'finish', past, why: `${step.name} (${stop.why})` }) });
    if (result.end !== 'ended') return concluded(result);
    return missing(s, finishing(s, o)) ?? report({ head: `DONE${warned.length ? ' with a warning of commit' : ''}${waitsFor(s)}`, code: 0, yours: ['yours now:', ...yoursOf(s, o, warned)] });
  } catch (error) { return faulted(error); }
}
