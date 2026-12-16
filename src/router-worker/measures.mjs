import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { ARCHIVE } from './batch.mjs';
import { intact } from './batch-close.mjs';
import { isSmoke } from './smoke-verify.mjs';
import { SCAN_FILE } from './review-periodic.mjs';
import { MAX_CANDIDATES } from './scan.mjs';
import { DECISIONS_FILE, TICKETS_PER_SCAN } from './scan-decisions.mjs';
import { RULE_NAMES } from './plan-checks.mjs';

// The kit's efficiency measures, computed from the archived batches of a team (docs/kit-measures.md). Reads only, no model.
const FILES = { batch: 'batch.json', after: 'after.json', result: 'return.json', settlement: 'settlement.json', commit: 'commit.json', abandoned: 'abandoned.json' };
const TOKENS = 'tokens (input+cache_creation)';
// The engine's halt reasons (.claude/workflows/run-n-rounds.js), by the words each starts with; count-complete is the normal end.
const HALTS = ['count-complete', 'token-burnout', 'agent() threw', 'terminal-stop', 'broken-checker', 'failure-policy', 'repeated-failure', 'board-exhausted', 'invalid-args'];

const load = path => {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (error) { return { state: error?.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
  try { return { state: 'read', value: JSON.parse(text) }; } catch { return { state: 'unreadable' }; }
};

export function readArchive(instance) {
  let folders;
  try { folders = readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name).sort(); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; folders = []; }
  return folders.map(runId => ({ runId, records: Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, load(join(instance, ARCHIVE, runId, file))])) }));
}

// A record is used only when its own digest holds, it names its run and it is bound to the trusted batch record;
// the settlement and the commit also name the close they were taken against. return.json carries no digest of its own: after seals it.
export function trusted({ runId, records }) {
  const value = key => records[key]?.state === 'read' ? records[key].value : null;
  const sealed = (key, stages) => { const record = value(key); return record && stages.some(stage => intact(record, stage)) && record.runId === runId ? record : null; };
  const batch = sealed('batch', ['batch-open']);
  const bound = record => record && (!batch || record.batchDigest === batch.digest) ? record : null;
  const settlement = sealed('settlement', ['batch-settled', 'batch-not-metered']);
  const after = bound(sealed('after', ['batch-closed']));
  const closed = record => record && (!after || record.afterDigest === after.digest) ? record : null;
  const kept = { batch, after, settlement: settlement?.stage === 'batch-settled' ? closed(bound(settlement)) : settlement, commit: closed(bound(sealed('commit', ['batch-committed']))),
    abandoned: sealed('abandoned', ['batch-archived-without-commit']), result: after && value('result') && digest(value('result')) === after.returnDigest ? value('result') : null };
  // Without a trusted after nothing says whether a return that parses is the run's: it is unknown, not damaged.
  const judged = key => records[key]?.state === 'unreadable' || (records[key]?.state === 'read' && (key !== 'result' || after));
  const damaged = Object.keys(FILES).filter(key => judged(key) && !kept[key]).map(key => FILES[key]);
  return { ...kept, kind: !batch ? 'unclassified' : isSmoke(batch) ? 'smoke' : 'business', damaged };
}

const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const tally = keys => keys.reduce((counts, key) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 }), {});
const round = value => Math.round(value * 100) / 100;
const measure = ({ value, unit, numerator, denominator, known, total, reason, ...rest }) =>
  ({ value, unit, numerator, denominator, coverage: { known, total }, ...rest, ...(value === null ? { reason } : {}) });
const ratio = ({ numerator, denominator, reason, ...rest }) => measure({ value: denominator ? round(numerator / denominator) : null, numerator, denominator, reason, ...rest });
const count = ({ numerator, ...rest }) => measure({ value: numerator, numerator, ...rest });
const unknown = (unit, reason) => measure({ value: null, unit, numerator: null, denominator: null, known: 0, total: 0, reason });

// The tickets a run committed; an aborted run names the commits the kit had made ("<ticket> <sha>"). null when no trusted record says.
export const committedOf = run => Array.isArray(run.commit?.commits) ? run.commit.commits.map(entry => entry.ticket)
  : Array.isArray(run.abandoned?.commitsMade) ? run.abandoned.commitsMade.map(made => String(made).split(' ')[0]) : null;
const reviewMetered = review => Number.isSafeInteger(review?.spentTokens) || review?.countedWith !== undefined;
// What a metered run spent and committed; null when any of it is not known.
export function deliveryOf(run) {
  const committed = committedOf(run), calls = run.settlement?.calls, reviews = run.settlement?.reviews ?? [];
  if (run.settlement?.stage !== 'batch-settled' || committed === null || !Array.isArray(calls) || !Array.isArray(reviews)) return null;
  // A call a resumed run started again: its spend is a finding of the settlement, not a call.
  const restarted = (Array.isArray(run.settlement.findings) ? run.settlement.findings : []).filter(finding => finding?.code === 'CALL_ABANDONED');
  if (![...calls, ...restarted].every(entry => Number.isSafeInteger(entry?.tokens)) || !reviews.every(reviewMetered)) return null;
  return { committed: committed.length, calls, restarted, callTokens: sum([...calls, ...restarted], entry => entry.tokens), reviewTokens: sum(reviews, entry => entry.spentTokens ?? 0) };
}
const spent = entry => [entry?.workerTokens, entry?.verifierTokens].every(Number.isSafeInteger) ? entry.workerTokens + entry.verifierTokens : null;
// The engine's own output-token deltas for a run: every attempt of every ticket and the Guardian.
function outputOf(result) {
  const parts = [result?.guardianTokens, ...(Array.isArray(result?.results) ? result.results.flatMap(entry => [spent(entry), ...(entry?.priorAttempts ?? []).map(spent)]) : [null])];
  return parts.every(Number.isSafeInteger) ? sum(parts, part => part) : null;
}

function tokenMeasures(business) {
  const metered = business.map(run => ({ run, delivery: deliveryOf(run) })).filter(entry => entry.delivery);
  const known = metered.length, total = business.length, committed = sum(metered, entry => entry.delivery.committed);
  const perTicket = (numerator, unit = `${TOKENS} per committed ticket`) => ratio({ numerator, denominator: committed, unit, known, total, reason: 'no metered business run with a known commit' });
  const callTokens = sum(metered, entry => entry.delivery.callTokens), reviewTokens = sum(metered, entry => entry.delivery.reviewTokens);
  const outputs = metered.map(entry => ({ ...entry, output: outputOf(entry.run.result) })).filter(entry => entry.output !== null);
  const calls = metered.flatMap(entry => entry.delivery.calls), restarted = metered.flatMap(entry => entry.delivery.restarted), duties = [...new Set(calls.map(entry => entry.duty))].sort();
  return {
    deliveryTokensPerCommittedTicket: perTicket(callTokens + reviewTokens),
    callTokensPerCommittedTicket: perTicket(callTokens),
    reviewTokensPerCommittedTicket: perTicket(reviewTokens),
    callsPerCommittedTicket: perTicket(calls.length, 'calls per committed ticket'),
    outputTokensPerCommittedTicket: ratio({ numerator: sum(outputs, entry => entry.output), denominator: sum(outputs, entry => entry.delivery.committed), unit: 'output tokens (engine budget deltas, return.json) per committed ticket',
      known: outputs.length, total, reason: 'no metered business run with a known commit and an intact engine return' }),
    tokensPerCall: Object.fromEntries(duties.map(duty => {
      const own = calls.filter(entry => entry.duty === duty);
      return [duty, ratio({ numerator: sum([...own, ...restarted.filter(entry => entry.duty === duty)], entry => entry.tokens), denominator: own.length, unit: `${TOKENS} per call`, known, total })];
    })),
    ...meterReadMeasures(metered, total),
  };
}

// What the meter read beside each call's tokens, from the runs whose settlement holds it for every call; older settlements hold none.
const firstTurnTokens = entry => entry.firstTurn.input + entry.firstTurn.cacheCreate;
function meterReadMeasures(metered, total) {
  const spent = entry => [...entry.delivery.calls, ...entry.delivery.restarted];
  const holding = field => metered.filter(entry => spent(entry).length && spent(entry).every(call => call?.[field] !== null && call?.[field] !== undefined));
  const why = (held, what, empty) => held.length ? empty : `no metered business run with a known commit whose settlement holds ${what} of every call (settlements made before the kit kept them hold none)`;
  const reads = holding('cacheReadTokens'), firsts = holding('firstTurn'), turns = holding('turns'), turnCalls = turns.flatMap(spent);
  const duties = [...new Set(metered.flatMap(entry => entry.delivery.calls).map(entry => entry.duty))].sort();
  return {
    cacheReadTokensPerCommittedTicket: ratio({ numerator: sum(reads.flatMap(spent), entry => entry.cacheReadTokens), denominator: sum(reads, entry => entry.delivery.committed),
      unit: 'cache-read tokens of the calls per committed ticket', known: reads.length, total, reason: why(reads, 'the cache reads', 'the runs that hold the cache reads committed no ticket') }),
    firstTurnShare: ratio({ numerator: sum(firsts.flatMap(spent), firstTurnTokens), denominator: sum(firsts.flatMap(spent), entry => entry.tokens),
      unit: 'share of call tokens (input+cache_creation) spent on the first turn', known: firsts.length, total, reason: why(firsts, 'the first turn', 'the calls that hold a first turn spent no token') }),
    turnsPerCall: Object.fromEntries(duties.map(duty => [duty, ratio({ numerator: sum(turnCalls.filter(entry => entry.duty === duty), entry => entry.turns),
      denominator: turns.flatMap(entry => entry.delivery.calls).filter(entry => entry.duty === duty).length, unit: 'turns per call', known: turns.length, total,
      reason: why(turns, 'the turns', `the runs that hold turns made no ${duty} call`) })])),
  };
}

// A role's dispatches in a run's dispatch reading, as its batch sealed it when it opened: null when it holds none, a problem, or a
// list that is not entries in rising order, each with its tokens.
const rising = list => list.every((item, i) => Number.isSafeInteger(item?.entry) && item.entry > 0 && Number.isSafeInteger(item.tokens) && item.tokens > 0 && (i === 0 || item.entry > list[i - 1].entry));
export const UPKEEP_ROLES = ['coach', 'auditor'];
export const dispatchesOf = (run, role) => {
  const sealed = run.batch.readings?.dispatches;
  return sealed?.problem === undefined && Array.isArray(sealed?.[role]) && rising(sealed[role]) ? sealed[role] : null;
};

// The period runs from the first metered run, whose first lifecycle number opens it, to the latest run with a good dispatch reading,
// whose Coach and Auditor dispatches from that number on are its upkeep. Runs that do not say when they opened have no place in it.
function upkeepShare(business) {
  const unit = 'share of tokens spent on Coach and Auditor dispatches', total = business.length;
  const ordered = business.filter(run => typeof run.batch.openedAt === 'string').sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt) || a.batch.runId.localeCompare(b.batch.runId));
  const last = ordered.findLastIndex(run => UPKEEP_ROLES.every(role => dispatchesOf(run, role)));
  const none = reason => ({ ...unknown(unit, reason), coverage: { known: 0, total } });
  if (last < 0) return none('no business run holds a good dispatch reading');
  const metered = ordered.slice(0, last + 1).filter(run => deliveryOf(run)), latest = ordered[last];
  if (!metered.length) return none(`no metered business run up to ${latest.batch.runId}, the latest with a good dispatch reading`);
  const firstEntry = metered[0].batch.args?.nextLifecycleNumber;
  if (!Number.isSafeInteger(firstEntry)) return none(`${metered[0].batch.runId}, the first metered business run, records no first lifecycle entry`);
  const upkeep = sum(UPKEEP_ROLES.flatMap(role => dispatchesOf(latest, role)).filter(item => item.entry >= firstEntry), item => item.tokens);
  const delivery = sum(metered.map(deliveryOf), entry => entry.callTokens + entry.reviewTokens);
  return ratio({ numerator: upkeep, denominator: upkeep + delivery, unit, known: metered.length, total, reason: 'no token spent in the period',
    period: { from: metered[0].batch.runId, to: latest.batch.runId, firstEntry } });
}

// The cause a review flag names: a trigger id, or what the ticket declared.
export const causeOf = entry => entry.trigger ?? `declared ${entry.declared}`;

function reviewMeasures(business) {
  const closed = business.filter(run => run.after), total = business.length;
  const flagged = closed.flatMap(run => (run.after.tickets ?? []).filter(ticket => ticket?.review?.required?.length));
  const withCommits = closed.map(run => committedOf(run)?.map(id => (run.after.tickets ?? []).find(ticket => ticket?.id === id))).filter(tickets => tickets?.every(Boolean));
  const committed = withCommits.flat();
  return {
    reviewRunShare: ratio({ numerator: closed.filter(run => Object.keys(run.after.reviews ?? {}).length).length, denominator: closed.length, unit: 'share of runs',
      known: closed.length, total, reason: 'no business run with an intact record of after' }),
    reviewedTicketShare: ratio({ numerator: committed.filter(ticket => ticket?.review?.required?.length).length, denominator: committed.length, unit: 'share of committed tickets',
      known: withCommits.length, total, reason: 'no committed ticket in a business run with intact records of after and of the commit' }),
    reviewCauses: measure({ value: tally(flagged.flatMap(ticket => [...new Set((ticket.review.because ?? []).map(causeOf))])), unit: 'tickets flagged, by cause',
      numerator: null, denominator: flagged.length, known: closed.length, total }),
  };
}

// Only commit records whether the tree was verified: a run aborted after some of its commits says nothing of it.
export const hasCommitOutcome = run => Array.isArray(run.commit?.commits) || committedOf(run)?.length === 0;
export const committedUnverified = run => run.commit?.verification?.committedTree === 'not-verified' && run.commit.commits.length > 0;

function commitMeasures(business) {
  const outcomes = business.filter(hasCommitOutcome), total = business.length;
  const unverified = outcomes.filter(committedUnverified);
  const settled = business.filter(run => run.settlement);
  const runs = numerator => count({ numerator, denominator: outcomes.length, unit: 'runs', known: outcomes.length, total });
  return {
    unverifiedCommitRuns: { withException: runs(unverified.filter(run => typeof run.commit.verification.exception === 'string').length),
      withoutException: runs(unverified.filter(run => typeof run.commit.verification.exception !== 'string').length) },
    notMeteredRuns: count({ numerator: settled.filter(run => run.settlement.stage === 'batch-not-metered').length, denominator: settled.length, unit: 'runs', known: settled.length, total }),
  };
}

// One ticket of a run, judged by the engine's return and after's status.
export function firstPassOf(entry, status) {
  if (entry?.workerStatus === 'check_only') return { excluded: 'check-only' };
  if (!Number.isSafeInteger(entry?.attempts) || entry.attempts < 1) return { excluded: 'not-run' };
  if (entry.attempts === 1 && entry.verificationStatus === 'passed' && status === 'passed') return { first: true };
  if (entry.verificationStatus !== 'passed') return { reason: `${entry.workerStatus}/${entry.verificationStatus}` };
  return { reason: status === 'passed' ? `passed on attempt ${entry.attempts}` : `after: ${status}` };
}

function runMeasures(business) {
  const total = business.length, ran = business.filter(run => run.result && run.after && Array.isArray(run.result.results));
  const judged = ran.flatMap(run => run.result.results.map(entry => firstPassOf(entry, (run.after.tickets ?? []).find(ticket => ticket?.id === entry?.ticket)?.status)));
  const counted = judged.filter(entry => !entry.excluded), others = counted.filter(entry => !entry.first);
  const returned = business.filter(run => typeof run.result?.haltReason === 'string');
  const halted = returned.filter(run => run.result.haltReason !== 'count-complete'), aborted = business.filter(run => run.abandoned);
  return {
    firstPassRate: ratio({ numerator: counted.length - others.length, denominator: counted.length, unit: 'share of tickets a worker ran', known: ran.length, total,
      reason: 'no ticket a worker ran in a business run with an intact engine return', excluded: tally(judged.filter(entry => entry.excluded).map(entry => entry.excluded)) }),
    notFirstPassReasons: measure({ value: tally(others.map(entry => entry.reason)), unit: 'tickets, by recorded outcome', numerator: null, denominator: others.length, known: ran.length, total }),
    stoppedRuns: count({ numerator: halted.length, denominator: returned.length, unit: 'runs', known: returned.length, total }),
    stopCauses: measure({ value: tally(halted.map(run => HALTS.find(kind => run.result.haltReason.startsWith(kind)) ?? 'unrecognized')), unit: 'runs, by engine halt',
      numerator: null, denominator: halted.length, known: returned.length, total }),
    abortedRuns: count({ numerator: aborted.length, denominator: total, unit: 'runs', known: total, total }),
  };
}

function smokeLine(smoke) {
  const metered = smoke.map(deliveryOf).filter(Boolean);
  return { runs: smoke.length, metered: metered.length, calls: sum(metered, entry => entry.calls.length), callTokens: sum(metered, entry => entry.callTokens),
    reviewTokens: sum(metered, entry => entry.reviewTokens), committedTickets: sum(metered, entry => entry.committed) };
}

// The deepening scans' lines and the PM's decisions on their candidates, each line kept when its seal holds (ADR 0011, amendment of 2026-12-15).
export function readScanLog(instance) {
  const lines = (file, stage) => {
    let text; try { text = readFileSync(join(instance, file), 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw error; return []; }
    return text.split('\n').filter(Boolean).filter(line => { try { return intact(JSON.parse(line), stage); } catch { return false; } }).map(line => JSON.parse(line));
  };
  return { scans: lines(SCAN_FILE, 'scan-review'), decisions: lines(DECISIONS_FILE, 'scan-decision') };
}
const SCAN_FINAL = ['accepted', 'not-obtained', 'nothing-to-review'];
// `runs`: the trusted runs, whose batch records name the tickets that came from a scan's candidates.
function scanMeasures({ scans, decisions }, runs) {
  const final = scans.filter(line => SCAN_FINAL.includes(line.outcome)), accepted = final.filter(line => line.outcome === 'accepted');
  const candidates = accepted.flatMap(line => line.candidates.map(item => `${line.id} ${item.id}`)), current = new Map(decisions.map(line => [`${line.scan} ${line.candidate}`, line.outcome]));
  const tickets = runs.flatMap(run => Array.isArray(run.batch?.tickets) ? run.batch.tickets : []).filter(ticket => typeof ticket?.origin?.scan === 'string' && typeof ticket.id === 'string');
  const fromScan = id => new Set(tickets.filter(ticket => ticket.origin.scan === id).map(ticket => ticket.id.toLowerCase())).size, metered = scans.filter(line => Number.isSafeInteger(line.tokens));
  return {
    recorded: { value: tally(final.map(line => line.outcome)), unit: 'scans, by final outcome' },
    candidatesPerScan: { value: accepted.length ? round(candidates.length / accepted.length) : null, unit: 'candidates per accepted scan', numerator: candidates.length, denominator: accepted.length,
      ...(accepted.length ? {} : { reason: 'no accepted scan' }) },
    decisions: { value: tally(candidates.map(key => current.get(key) ?? 'undecided')), unit: 'candidates of accepted scans, by current decision' },
    ceilings: { value: { fiveCandidates: accepted.filter(line => line.candidates.length >= MAX_CANDIDATES).length, threeTickets: [...new Set(final.map(line => line.id))].filter(id => fromScan(id) >= TICKETS_PER_SCAN).length },
      unit: 'scans that reached a ceiling' },
    tokens: { value: sum(metered, line => line.tokens), unit: 'metered tokens of every scan attempt', metered: metered.length, attempts: scans.length },
  };
}

// The plan checks each business batch sealed when it opened: per rule, the evidence a team reads before it moves a rule from hint to refuse.
// A record lacks a rule sealed after it, or one with no field to read in that batch; a rule counts over the records that hold it.
const ruleRecord = check => typeof check?.applied === 'boolean' && Array.isArray(check.findings);
function planCheckMeasures(business) {
  const recorded = business.filter(run => RULE_NAMES.some(name => ruleRecord(run.batch.planChecks?.[name])));
  const ofRule = name => { const applied = recorded.map(run => run.batch.planChecks[name]).filter(check => ruleRecord(check) && check.applied);
    return { applied: applied.length, withFindings: applied.filter(check => check.findings.length).length, findings: sum(applied, check => check.findings.length), unit: 'batches where the rule applied, batches with a finding, findings' }; };
  return { recorded: { value: recorded.length, unit: 'business batches whose record holds the plan checks', total: business.length }, rules: Object.fromEntries(RULE_NAMES.map(name => [name, ofRule(name)])) };
}

const measuresFor = business => ({ ...tokenMeasures(business), upkeepShare: upkeepShare(business), ...reviewMeasures(business), ...commitMeasures(business), ...runMeasures(business) });

// The kit commit a batch ran on, as its record names it; null when it names none or something that is not a commit.
const COMMIT = /^[0-9a-f]{7,64}$/;
export const kitOf = run => typeof run.batch?.kit?.commit === 'string' && COMMIT.test(run.batch.kit.commit) ? run.batch.kit.commit : null;
export const shortKit = commit => commit === null ? 'unrecorded' : commit.slice(0, 12);
// Runs grouped by kit commit, in the order the runs come: `[{ commit, runs: [...] }]`.
export const groupedByKit = runs => [...new Set(runs.map(kitOf))].map(commit => ({ commit, runs: runs.filter(run => kitOf(run) === commit) }));

// Runs that do not say when they opened come after those that do.
const opened = run => typeof run.batch.openedAt === 'string';
const inOpeningOrder = (a, b) => Number(opened(b)) - Number(opened(a)) || (opened(a) && opened(b) ? a.batch.openedAt.localeCompare(b.batch.openedAt) : 0) || a.batch.runId.localeCompare(b.batch.runId);
// The upkeep of a period is every Coach and Auditor dispatch inside it: with a run of another kit inside, it is not this kit's alone.
const sharedUpkeep = (share, total) => ({ ...unknown(share.unit, 'runs of another kit commit lie inside the period of this one: their upkeep cannot be told apart'), coverage: { known: 0, total } });
function byKit(business) {
  const ordered = [...business].sort(inOpeningOrder);
  return groupedByKit(ordered).map(({ commit, runs }) => {
    const inARow = ordered.indexOf(runs.at(-1)) - ordered.indexOf(runs[0]) + 1 === runs.length, measures = measuresFor(runs);
    return { commit, runs: runs.length, firstRun: runs[0].batch.runId, lastRun: runs.at(-1).batch.runId,
      measures: inARow ? measures : { ...measures, upkeepShare: sharedUpkeep(measures.upkeepShare, runs.length) } };
  });
}

export function measuresOf(archived, scanLog = { scans: [], decisions: [] }) {
  const runs = archived.map(trusted), business = runs.filter(run => run.kind === 'business'), smoke = runs.filter(run => run.kind === 'smoke');
  return {
    schemaVersion: 1,
    runs: { archived: runs.length, business: business.length, smoke: smoke.length, unclassified: runs.filter(run => run.kind === 'unclassified').length, damaged: tally(runs.flatMap(run => run.damaged)) },
    smoke: smokeLine(smoke),
    measures: measuresFor(business),
    byKit: byKit(business),
    scans: scanMeasures(scanLog, runs),
    planChecks: planCheckMeasures(business),
  };
}
