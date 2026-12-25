import { UPKEEP_ROLES, causeOf, committedOf, committedUnverified, deliveryOf, dispatchesOf, firstPassOf, groupedByKit, hasCommitOutcome, trusted } from './measures.mjs';

// The kit's signals: what is out of bounds in a team's archived batches, each with a stable id and a state (docs/kit-signals.md).
// Reads only, no model. The thresholds were calibrated on a real team's history (docs/kit-signals.md, "Thresholds").
export const WINDOW = 5;
export const TOKEN_RISE = 0.5;
export const REVIEW_RISE = 0.2;
export const FIRST_PASS_DROP = 0.2;
export const METHOD_STREAK_BOUND = 2;
export const CONTEXT_RISE = 0.05;

const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const round = value => Math.round(value * 100) / 100;
const unknown = reason => ({ known: false, reason });
const reading = ({ value, bound, breached, detail }) => ({ known: true, value, bound, breached, detail });
const tally = keys => keys.reduce((counts, key) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 }), {});
const listed = counts => Object.entries(counts).sort(([, a], [, b]) => b - a).map(([key, n]) => `${key}: ${n}`).join(', ');

// The trusted business runs of an archive in the order they opened; a batch that does not say when it opened has no place in it.
export function historyOf(archived) {
  return archived.map(run => ({ runId: run.runId, ...trusted(run) })).filter(run => run.kind === 'business' && typeof run.batch.openedAt === 'string')
    .sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt) || a.runId.localeCompare(b.runId));
}

// The kit commits of the last WINDOW runs of a history and of every earlier run; it informs, no signal reads it.
const kitCounts = runs => groupedByKit(runs).map(({ commit, runs: own }) => ({ commit, runs: own.length }));
export const kitsOf = history => ({ window: kitCounts(lastRuns(history)), earlier: kitCounts(history.slice(0, -WINDOW)) });

// The last WINDOW runs that hold what a figure needs, against every earlier one. Unknown when either side has fewer than WINDOW
// runs or a figure has nothing to divide.
function compared(history, usable, figure, what) {
  const runs = history.filter(usable), window = runs.slice(-WINDOW), earlier = runs.slice(0, -WINDOW);
  if (earlier.length < WINDOW) return { reason: `${runs.length} ${what}: the last ${WINDOW} and the earlier history need ${WINDOW} each` };
  const now = figure(window), before = figure(earlier);
  return now === null || before === null ? { reason: `no committed ticket in the ${now === null ? 'last' : 'earlier'} ${what}` } : { now, before, window, earlier };
}

// A row's `basis(history, from)`: how many measurements its reading at the last run of `history` is judged on (`size`), and how
// many of them come from after an adoption sealed from the run at index `from` on (`fresh`). docs/kit-signals.md, "Effect of an adoption".
const indexesOf = (runs, usable) => runs.flatMap((run, index) => usable(run) ? [index] : []);
const freshOf = (indexes, from) => indexes.filter(index => index >= from).length;
const windowBasis = usable => (history, from) => ({ size: WINDOW, fresh: freshOf(indexesOf(history, usable).slice(-WINDOW), from) });

const methodChosen = run => run.batch.tickets.some(ticket => Object.values(ticket?.methods ?? {}).some(choice => choice !== 'none'));
const methodRecorded = run => Array.isArray(run.batch.tickets) && run.batch.tickets.some(ticket => ticket?.methods);
const METHOD = {
  id: 'method-not-selected',
  // A streak grows by one with each batch; its length is not news.
  worse: () => false,
  // Open only while the last METHOD_STREAK_BOUND + 1 recording batches chose none.
  basis: (history, from) => ({ size: METHOD_STREAK_BOUND + 1, fresh: freshOf(indexesOf(history, methodRecorded).slice(-(METHOD_STREAK_BOUND + 1)), from) }),
  read(history) {
    const recorded = history.filter(methodRecorded);
    if (!recorded.length) return unknown('no batch records the method choice of its tickets');
    const streak = recorded.length - 1 - recorded.findLastIndex(methodChosen);
    return reading({ value: streak, bound: METHOD_STREAK_BOUND, breached: streak > METHOD_STREAK_BOUND, detail: `no ticket chose a method in the last ${streak} batch(es) that record the choice` });
  },
};

// The Guardian runs once per run whatever the batch holds, so its tokens are set against runs; the other duties against committed tickets.
const per = duty => duty === 'guard' ? 'run' : 'ticket';
const spendOf = run => { const delivery = deliveryOf(run); return delivery ? [...delivery.calls, ...delivery.restarted] : []; };
const dutyFigure = duty => runs => {
  const over = per(duty) === 'run' ? runs.length : sum(runs, run => deliveryOf(run).committed);
  return over ? sum(runs.flatMap(spendOf).filter(entry => entry.duty === duty), entry => entry.tokens) / over : null;
};
const called = duty => run => spendOf(run).some(entry => entry.duty === duty);
const dutiesOf = history => [...new Set(history.flatMap(spendOf).map(entry => entry.duty).filter(duty => typeof duty === 'string'))].sort();
const tokensRow = duty => ({
  id: `tokens-per-${per(duty)}-${duty}`,
  worse: (now, then) => now > Math.round(then * (1 + TOKEN_RISE)),
  basis: windowBasis(called(duty)),
  read(history) {
    // Only the runs that called the duty: one that first appears has no earlier figure, which is not a figure of 0.
    const found = compared(history, called(duty), dutyFigure(duty), `metered business runs that called ${duty}`);
    if (found.reason) return unknown(found.reason);
    const value = Math.round(found.now), bound = Math.round(found.before * (1 + TOKEN_RISE));
    return reading({ value, bound, breached: value > bound, detail: `${value} in the last ${WINDOW} metered runs that called ${duty} against ${Math.round(found.before)} over ${found.earlier.length} earlier` });
  },
});

const lastRuns = history => history.slice(-WINDOW);
const countRow = ({ id, of, hit, none }) => ({
  id,
  worse: (now, then) => now > then,
  basis(history, from) { const indexes = indexesOf(history, of).filter(index => index >= history.length - WINDOW); return { size: indexes.length, fresh: freshOf(indexes, from) }; },
  read(history) {
    const runs = lastRuns(history).filter(of), hits = runs.filter(hit);
    if (!runs.length) return unknown(none);
    return reading({ value: hits.length, bound: 0, breached: hits.length > 0, detail: hits.length ? hits.map(run => run.runId).join(', ') : null });
  },
});
// Cache reads grow with the turns of a call and are outside the kit unit, so a rise in turns is how they show.
const ownCalls = (run, duty) => (deliveryOf(run)?.calls ?? []).filter(entry => entry.duty === duty);
const ownSpend = (run, duty) => spendOf(run).filter(entry => entry.duty === duty);
const holdsTurns = duty => run => ownCalls(run, duty).length > 0 && ownSpend(run, duty).every(entry => Number.isSafeInteger(entry.turns));
const turnsIn = (runs, duty) => sum(runs.flatMap(run => ownSpend(run, duty)), entry => entry.turns), callsIn = (runs, duty) => sum(runs, run => ownCalls(run, duty).length);
const turnsFigure = duty => runs => turnsIn(runs, duty) / callsIn(runs, duty);
const turnsRow = duty => ({
  id: `turns-per-call-${duty}`,
  worse: (now, then) => now > round(then * (1 + TOKEN_RISE)),
  basis: windowBasis(holdsTurns(duty)),
  read(history) {
    const what = `runs that hold the turns of their ${duty} calls`, found = compared(history, holdsTurns(duty), turnsFigure(duty), `metered business ${what}`);
    if (found.reason) return unknown(found.reason);
    const value = round(found.now), bound = round(found.before * (1 + TOKEN_RISE));
    // In whole numbers, so that a rise of exactly TOKEN_RISE is not above it whatever the divisions round to.
    const breached = turnsIn(found.window, duty) * callsIn(found.earlier, duty) > turnsIn(found.earlier, duty) * callsIn(found.window, duty) * (1 + TOKEN_RISE);
    return reading({ value, bound, breached, detail: `${value} turns a call in the last ${WINDOW} ${what} against ${round(found.before)} over ${found.earlier.length} earlier` });
  },
});
const turnDuties = history => dutiesOf(history).filter(duty => history.some(holdsTurns(duty)));

const UNVERIFIED = countRow({ id: 'unverified-commit', of: hasCommitOutcome, hit: run => committedUnverified(run) && typeof run.commit.verification.exception !== 'string',
  none: `no run of the last ${WINDOW} has a commit record` });
const NOT_METERED = countRow({ id: 'not-metered', of: run => run.settlement, hit: run => run.settlement.stage === 'batch-not-metered',
  none: `no run of the last ${WINDOW} has a settlement` });

const committedTickets = run => committedOf(run)?.map(id => (run.after?.tickets ?? []).find(ticket => ticket?.id === id)) ?? [];
const flagged = ticket => ticket.review?.required?.length > 0;
const causeShares = runs => {
  const tickets = runs.flatMap(committedTickets);
  return Object.fromEntries(Object.entries(tally(tickets.filter(flagged).flatMap(ticket => [...new Set((ticket.review.because ?? []).map(causeOf))]))).map(([cause, n]) => [cause, n / tickets.length]));
};
const reviewUsable = run => run.after && committedTickets(run).length > 0 && committedTickets(run).every(Boolean);
const REVIEW = {
  id: 'review-rate',
  worse: (now, then) => now > round(then + REVIEW_RISE),
  basis: windowBasis(reviewUsable),
  read(history) {
    const share = runs => { const tickets = runs.flatMap(committedTickets); return tickets.filter(flagged).length / tickets.length; };
    const found = compared(history, reviewUsable, share, 'business runs with committed tickets and an intact after');
    if (found.reason) return unknown(found.reason);
    const value = round(found.now), bound = round(found.before + REVIEW_RISE), now = causeShares(found.window), before = causeShares(found.earlier);
    const grew = Object.keys(now).filter(cause => now[cause] > (before[cause] ?? 0)).map(cause => `${cause} ${round(before[cause] ?? 0)} -> ${round(now[cause])}`);
    return reading({ value, bound, breached: value > bound, detail: `share of committed tickets under review; grew: ${grew.join(', ') || 'no cause'}` });
  },
};

const judgedTickets = run => run.result.results.map(entry => firstPassOf(entry, (run.after.tickets ?? []).find(ticket => ticket?.id === entry?.ticket)?.status)).filter(entry => !entry.excluded);
const firstPassUsable = run => run.result && run.after && Array.isArray(run.result.results) && judgedTickets(run).length > 0;
const FIRST_PASS = {
  id: 'first-pass-rate',
  worse: (now, then) => now < round(then - FIRST_PASS_DROP),
  basis: windowBasis(firstPassUsable),
  read(history) {
    const rate = runs => { const judged = runs.flatMap(judgedTickets); return judged.filter(entry => entry.first).length / judged.length; };
    const found = compared(history, firstPassUsable, rate, 'business runs with a ticket a worker ran');
    if (found.reason) return unknown(found.reason);
    const value = round(found.now), bound = round(found.before - FIRST_PASS_DROP);
    const reasons = tally(found.window.flatMap(judgedTickets).filter(entry => !entry.first).map(entry => entry.reason));
    return reading({ value, bound, breached: value < bound, detail: `not first pass in the last ${WINDOW}: ${listed(reasons) || 'none'}` });
  },
};

// A run's context reading as its batch sealed it when it opened: its sets, or null when it holds none, a problem, or sets that are not each one key with its tokens and budget.
const measuredSet = set => typeof set?.key === 'string' && Number.isSafeInteger(set.tokens) && set.tokens >= 0 && Number.isSafeInteger(set.budget) && set.budget > 0;
const contextOf = run => {
  const { sets, problem } = run.batch.readings?.context ?? {};
  return problem === undefined && Array.isArray(sets) && sets.every(measuredSet) && new Set(sets.map(set => set.key)).size === sets.length ? sets : null;
};
const contextKeys = history => [...new Set(history.flatMap(run => contextOf(run) ?? []).map(set => set.key))].sort();
const contextRow = key => ({
  id: `context-budget:${key}`,
  worse: (now, then) => now > then * (1 + CONTEXT_RISE),
  basis: (history, from) => ({ size: 1, fresh: history.length - 1 >= from ? 1 : 0 }),
  // The run's own reading only: an older one says nothing of the sets as this batch opened.
  read(history) {
    const run = history.at(-1), sets = contextOf(run), sealed = run.batch.readings?.context;
    if (!sets) return unknown(sealed === undefined ? `${run.runId} holds no context reading` : typeof sealed?.problem === 'string' ? `the context reading of ${run.runId} has a problem: ${sealed.problem}` : `the context reading of ${run.runId} is malformed`);
    const set = sets.find(entry => entry.key === key);
    if (!set) return reading({ value: null, bound: null, breached: false, detail: `${key} is no longer measured` });
    return reading({ value: set.tokens, bound: set.budget, breached: set.tokens > set.budget, detail: `~${set.tokens} of ${set.budget} estimated tokens as ${run.runId} opened` });
  },
});

const mean = list => sum(list, item => item.tokens) / list.length;
const dispatchRow = role => ({
  id: `tokens-per-dispatch:${role}`,
  worse: (now, then) => now > then * (1 + TOKEN_RISE),
  // A dispatch is fresh above every entry of every good reading before the adoption; with none, nothing is known to be fresh.
  basis(history, from) {
    const window = (dispatchesOf(history.at(-1), role) ?? []).slice(-WINDOW), prior = history.slice(0, from).filter(run => dispatchesOf(run, role));
    // A reduce, not Math.max over a spread: a long log would pass the engine's argument limit.
    const seen = prior.length ? prior.flatMap(run => UPKEEP_ROLES.flatMap(each => dispatchesOf(run, each) ?? [])).reduce((top, item) => Math.max(top, item.entry), 0) : Infinity;
    return { size: WINDOW, fresh: window.filter(item => item.entry > seen).length };
  },
  // The run's own reading only, as for the context reading: it holds every dispatch of the role up to the batch.
  read(history) {
    const run = history.at(-1), list = dispatchesOf(run, role), sealed = run.batch.readings?.dispatches;
    if (!list) return unknown(sealed === undefined ? `${run.runId} holds no dispatch reading` : typeof sealed?.problem === 'string' ? `the dispatch reading of ${run.runId} has a problem: ${sealed.problem}` : `the dispatch reading of ${run.runId} is malformed`);
    if (list.length < 2 * WINDOW) return unknown(`${list.length} ${role} dispatches in the reading of ${run.runId}: the last ${WINDOW} and the earlier ones need ${WINDOW} each`);
    const window = list.slice(-WINDOW), earlier = list.slice(0, -WINDOW), value = Math.round(mean(window)), limit = mean(earlier) * (1 + TOKEN_RISE);
    return reading({ value, bound: Math.round(limit), breached: value > limit, detail: `${window.map(item => `[${String(item.entry).padStart(3, '0')}] ${item.tokens}`).join(', ')} in the last ${WINDOW} ${role} dispatches against ${Math.round(mean(earlier))} over ${earlier.length} earlier` });
  },
});
const DISPATCH_ROWS = UPKEEP_ROLES.map(dispatchRow);

const rowsOf = history => [METHOD, ...dutiesOf(history).map(tokensRow), ...turnDuties(history).map(turnsRow), UNVERIFIED, NOT_METERED, REVIEW, FIRST_PASS, ...contextKeys(history).map(contextRow), ...DISPATCH_ROWS];

// One signal at one run, from its reading there and what was open after the run before. `open` is what the next run starts from.
function judged(row, found, prior, runId) {
  const shape = (state, since, reported) => ({ id: row.id, state, value: found.value, bound: found.bound, since, reported, detail: found.detail });
  if (!found.known) return { signal: { id: row.id, state: 'unknown', value: null, bound: null, since: prior?.since ?? null, reported: prior?.reported ?? null, detail: null, reason: found.reason }, open: prior };
  if (!found.breached) return { signal: prior ? shape('cleared', prior.since, prior.reported) : null, open: null };
  const state = !prior ? 'new' : row.worse(found.value, prior.reported) ? 'worse' : 'same', since = prior?.since ?? runId, reported = state === 'same' ? prior.reported : found.value;
  return { signal: shape(state, since, reported), open: { since, reported } };
}

// The basis of the signal `id` at the last run of `history` (a row's `basis`), or null when the kit computes no such signal there.
export const basisOf = (history, id, from) => rowsOf(history).find(row => row.id === id)?.basis(history, from) ?? null;

// Whether the kit calls `now` worse than `then` for the signal `id`, by the signal's own rule.
export const isWorse = (history, id, now, then) => rowsOf(history).find(row => row.id === id)?.worse(now, then) ?? false;

// The fold over a history, one step per run: `{ runId, signals, open, rows }`, with the signals after the run, what is open after it
// and the ids of the rows that exist at it. A fold, so the same archive gives the same answer.
export function seriesOf(history) {
  return history.reduce((series, run, index) => {
    const past = history.slice(0, index + 1), open = series.at(-1)?.open ?? {}, rows = rowsOf(past);
    const step = rows.map(row => ({ id: row.id, ...judged(row, row.read(past), open[row.id], run.runId) }));
    return [...series, { runId: run.runId, signals: step.map(entry => entry.signal).filter(Boolean),
      open: Object.fromEntries(step.filter(entry => entry.open).map(entry => [entry.id, entry.open])), rows: rows.map(row => row.id) }];
  }, []);
}

// The signals after the last run of a history: open ones, and those that changed state at that run.
export const signalsOf = history => seriesOf(history).at(-1)?.signals ?? [];

// News for the Coach: a signal that changed at this run, or one open that no earlier settlement recorded as open at the value it last
// reported, as in a team that upgraded with signals already open or a batch settled before its commit. `earlier` holds the `upkeep.signals` of the earlier settlements.
const OPEN = ['new', 'worse', 'same'];
const recorded = (earlier, signal) => earlier.some(list => Array.isArray(list) && list.some(seen => OPEN.includes(seen?.state) && seen.id === signal.id && seen.since === signal.since && seen.reported === signal.reported));
export const newsOf = ({ signals, earlier }) => signals.filter(signal => ['new', 'worse'].includes(signal.state) || (signal.state === 'same' && !recorded(earlier, signal)));
export const signalsTrigger = news => news.length ? { code: 'SIGNALS', detail: news.map(signal => `${signal.id} ${signal.state}: ${signal.detail}`).join('; ') } : null;
