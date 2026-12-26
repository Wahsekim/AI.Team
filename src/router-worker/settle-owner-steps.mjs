import { addTodo, loadRecord, openItems, supersede, updateRecord, withdraw } from '../dashboard/todo-store.mjs';
import { plain } from './batch-files.mjs';
import { stepsNamedIn, toldOwner } from './owner-step.mjs';
import { waitingCandidates } from './scan-decisions.mjs';
import { historyNow } from './settle-signals.mjs';
import { isWorse, seriesOf, WINDOW } from './signals.mjs';

// What settle asks the owner beside the limits: each signal out of bounds, and the queued scan candidates no ticket took up. Both are
// derived from the records at every settle, so one that died before its to-do is made good by the next. Contract: docs/dashboard.md, "To-dos the kit records".
const SIGNAL = 'signal-out-of-bounds', CANDIDATES = 'scan-candidates-queued', OPEN = ['new', 'worse', 'same'], SHOWN = 5;
const NOTHING_WAITS = [{ note: 'Nothing waits: the next batch runs either way', waits: false }];
const WHO = { exec: 'the workers', check: 'the checkers', guard: 'the Guardian, which looks at each run as a whole,' }, who = duty => WHO[duty] ?? `the ${duty} calls`;
const MEASURES = [
  [/^tokens-per-ticket-(.+)$/, duty => `the tokens ${who(duty)} use for each committed ticket`],
  [/^tokens-per-run-(.+)$/, duty => `the tokens ${who(duty)} use in each batch`],
  [/^turns-per-call-(.+)$/, duty => `the turns ${who(duty)} take in one call`],
  [/^unverified-commit$/, () => `how many of the last ${WINDOW} batches committed code that was not verified`],
  [/^not-metered$/, () => `how many of the last ${WINDOW} batches were closed without measuring their tokens`],
  [/^review-rate$/, () => 'the share of committed tickets that needed a review'],
  [/^first-pass-rate$/, () => 'the share of tickets that passed on the first attempt'],
  [/^context-budget:(.+)$/, key => `the estimated tokens of the files an agent reads as it starts (${key})`],
  [/^tokens-per-dispatch:(.+)$/, role => `the tokens of one call of the ${role}`],
];
const measured = id => MEASURES.map(([form, say]) => { const found = form.exec(id); return found && ` It measures ${say(found[1])}.`; }).find(Boolean) ?? '';
const LOWER_IS_WORSE = ['first-pass-rate'];

const unchanged = (record, id, said = null) => ({ record, id, added: false, said });
// Adds the to-do and closes the ones in `open` as superseded by it.
function replacing(record, open, item, now) {
  const { record: next, id, added } = addTodo(record, item, now);
  if (!added) return unchanged(record, id);
  return { record: open.reduce((next, todo) => supersede(next, todo.id, id, now), next), id, added: true, ...(open.length ? { said: `It replaces owner to-do ${open.map(todo => todo.id).join(', ')}, now closed as superseded` } : {}) };
}
const answeredIn = record => record.items.filter(item => item.doneAt && !item.supersededBy && !item.withdrawn);

// A to-do stands for one signal at the value it last reported. It belongs to the episode the signal is in now when the batch
// it names stands in the history at or after the one the signal opened at. When it was asked says nothing: a to-do that waited comes back with a new time.
const signalOf = item => item.source?.kind === SIGNAL ? /^(.*) since (\S+) at (\S+)$/.exec(item.source.id)?.slice(1) : undefined;
const about = id => item => signalOf(item)?.[0] === id;
const waits = todo => Boolean(todo.outcomes?.some(({ answer }) => answer === 'wait'));
function addSignal(signal, history) {
  const runs = history.map(run => run.runId), opened = runs.indexOf(signal.since);
  const sameEpisode = todo => { const [, named] = signalOf(todo); return named === signal.since || (opened >= 0 && runs.indexOf(named) >= opened); };
  return (record, item, now) => {
    const [open] = openItems(record).filter(about(signal.id));
    if (answeredIn(record).some(todo => about(signal.id)(todo) && sameEpisode(todo) && !waits(todo))) return unchanged(record, open?.id);
    if (open && sameEpisode(open) && !isWorse(history, signal.id, signal.reported, Number(signalOf(open)[2]))) return unchanged(record, open.id);
    return replacing(record, open ? [open] : [], item, now);
  };
}
function signalStep(instance, signal, history) {
  const { id, value, bound, since, reported, detail } = signal;
  return { instance, add: addSignal(signal, history), source: { kind: SIGNAL, id: `${id} since ${since} at ${reported}` }, kind: 'decision', title: `Decide on the signal ${id}`,
    why: `The kit watches a few figures of the team from batch to batch, and this one is outside its bound.${measured(id)} Only you decide whether the team spends work on it.`,
    blocks: NOTHING_WAITS,
    decisions: [{ title: 'Act on this figure, or leave it', now: `${value}; it should not be ${LOWER_IS_WORSE.includes(id) ? 'below' : 'above'} ${bound}`, change: 'The PM looks for the cause and proposes a change to you', recommend: 'yes',
      reason: `Out of bounds since batch ${since}${detail ? `. Detail: ${plain(detail)}` : ''}`, ifRejected: 'Nothing changes. The kit asks again only if the figure comes back within its bound and leaves it again' }] };
}

// A candidate is known by when it was queued: one rejected and queued again is a new one.
const keyOf = ({ scan, candidate, queuedAt }) => `${scan}/${candidate}@${queuedAt}`, keysIn = item => item.source.id.split(', ');
const ofCandidates = item => item.source?.kind === CANDIDATES;
const addCandidates = waiting => (record, item, now) => {
  const open = openItems(record).filter(ofCandidates), answered = answeredIn(record).filter(ofCandidates).flatMap(keysIn);
  if (waiting.every(entry => answered.includes(keyOf(entry)))) return unchanged(record, open[0]?.id, open[0] && `No queued candidate waits for the owner's answer any more: close owner to-do ${open[0].id} with owner-todo.mjs done ${open[0].id} --instance <instance-root>`);
  return open.some(todo => todo.source.id === item.source.id) ? unchanged(record, open[0].id) : replacing(record, open, item, now);
};
function candidatesStep(instance, asked) {
  const waiting = waitingCandidates(instance), named = waiting.slice(0, SHOWN).map(({ scan, candidate, title }) => `${plain(title)} (${candidate} of ${scan})`).join('; ');
  if (!waiting.length && !asked) return null;
  return { instance, add: addCandidates(waiting), source: { kind: CANDIDATES, id: waiting.map(keyOf).sort().join(', ') || 'none' }, kind: 'other', title: 'Choose among the queued improvements to the code',
    why: `In a deepening scan the Architect looks for places where the code can be made simpler to change. The PM queued ${waiting.length} of its proposals, and no committed ticket has taken them up. Only you decide what the team works on next.`,
    blocks: NOTHING_WAITS,
    steps: [{ text: `Read what is queued: ${named}${waiting.length > SHOWN ? `; and ${waiting.length - SHOWN} more` : ''}.` },
      { text: 'Tell the PM which ones go into a coming batch, and which to reject or shelve. You may also leave them queued: the kit asks again only when another one is queued.' }] };
}

// The signals as the records stand now: those the settlement sealed, unless a later batch is on record. `rows`: the ids the kit computes there.
function signalsNow({ runId, upkeep }, instance) {
  const history = historyNow(instance), last = seriesOf(history).at(-1);
  return { history, signals: last?.runId === runId ? upkeep?.signals ?? null : last?.signals ?? [], rows: last?.rows ?? [] };
}
const isOut = ({ state }) => OPEN.includes(state);
// A removed signal is never back in bounds, so its question would stay open for good. One with no words in MEASURES has no row either.
function withdrawRemoved(instance, asked, signals) {
  const removed = todo => signalOf(todo) && !measured(signalOf(todo)[0]) && !signals.some(signal => signal.id === signalOf(todo)[0]), why = todo => `The kit no longer computes the signal ${signalOf(todo)[0]}`;
  if (!asked.some(removed)) return [];
  return updateRecord(instance, record => { const gone = openItems(record).filter(removed), now = new Date().toISOString();
    return { record: gone.reduce((next, todo) => withdraw(next, todo.id, why(todo), now), record), said: gone.map(todo => `${why(todo)}: owner to-do ${todo.id} is closed, with no answer needed`) }; });
}
function signalLines(record, instance, asked) {
  const { history, signals, rows } = signalsNow(record, instance);
  if (!signals) return [];
  // A signal that is unknown, or that has no row because its records are gone, is not known to be back.
  const inBounds = id => rows.includes(id) && !signals.some(signal => signal.id === id && signal.state !== 'cleared'), back = asked.filter(todo => signalOf(todo) && inBounds(signalOf(todo)[0]));
  return [...withdrawRemoved(instance, asked, signals), ...linesOf(signals.filter(isOut).map(signal => () => signalStep(instance, signal, history))),
    ...back.map(todo => `The signal ${signalOf(todo)[0]} is back in bounds: tell the owner that "todo ${todo.id}: 1=no" closes owner to-do ${todo.id}`)];
}
function outNow(record, instance) {
  try { return signalsNow(record, instance).signals?.filter(isOut).map(signal => signal.id) ?? null; } catch { return null; }
}
const linesOf = steps => toldOwner(steps).ownerTodo ?? [];
const saidOr = (build, otherwise) => { try { return build(); } catch (error) { return [otherwise(plain(String(error?.message ?? error).split(':')[0]))]; } };

// The step is built first: what cannot be read is said as such, and not as a to-do to add by hand.
const candidateLines = (instance, asked) => saidOr(() => { const step = candidatesStep(instance, asked.some(ofCandidates)); return linesOf([() => step]); },
  why => `The queued scan candidates could not be read (${why}): their owner to-do, if there is one, stays as it is, and the next settle reads them again`);

// The steps of a settlement, metered or not, recorded once it is kept.
export function settledStepsOf(record, instance) {
  if (record.errors) return {};
  const derived = saidOr(() => {
    const asked = openItems(loadRecord(instance));
    return [...saidOr(() => signalLines(record, instance, asked), why => `The signals could not be read for the owner to-dos (${why}): the next settle reads them again`), ...candidateLines(instance, asked)];
  }, why => { const ids = outNow(record, instance), which = ids === null ? ', which could not be read either,' : ids.length ? ` (${ids.join(', ')})` : '';
    return `The kit could not read the owner to-dos (${why}): nothing was recorded on the signals out of bounds${which} or the queued scan candidates, and a to-do that no longer applies is not named. The next settle that can read the file does both`; });
  const lines = [...linesOf(stepsNamedIn(record, instance)), ...derived];
  return lines.length ? { ownerTodo: lines } : {};
}
