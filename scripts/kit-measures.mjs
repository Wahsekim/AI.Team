#!/usr/bin/env node
// Prints the kit's efficiency measures from the archived batches of one Router/Worker team (docs/kit-measures.md):
// a short table by default, the whole record with --json. Reads only; no model, no network.
// Exit 0 done, 1 usage, 2 when the instance is not a folder or its batches cannot be listed.
// Usage: node scripts/kit-measures.mjs --instance <instance-root> [--json]
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { measuresOf, readArchive, readScanLog, shortKit } from '../src/router-worker/measures.mjs';
import { outsideBatches } from '../src/router-worker/outside-batches.mjs';

const USAGE = 'usage: node scripts/kit-measures.mjs --instance <instance-root> [--json]';
const args = process.argv.slice(2), json = args.includes('--json'), rest = args.filter(arg => arg !== '--json');
if (rest.length !== 2 || rest[0] !== '--instance' || args.filter(arg => arg === '--json').length > 1) { console.error(USAGE); process.exit(1); }
const instance = resolve(rest[1]);
if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) { console.error(`kit-measures: not a folder: ${instance}`); process.exit(2); }

const LABELS = {
  deliveryTokensPerCommittedTicket: 'Delivery tokens per committed ticket', callTokensPerCommittedTicket: '  call tokens per committed ticket',
  reviewTokensPerCommittedTicket: '  review tokens per committed ticket', callsPerCommittedTicket: 'Calls per committed ticket',
  outputTokensPerCommittedTicket: 'Output tokens per committed ticket', cacheReadTokensPerCommittedTicket: 'Cache-read tokens per committed ticket',
  tokensPerCall: 'Tokens per call', turnsPerCall: 'Turns per call', upkeepShare: 'Upkeep share of tokens', firstTurnShare: 'First-turn share', reviewRunShare: 'Runs with a triggered review', reviewedTicketShare: 'Committed tickets under review',
  reviewCauses: 'Flagged tickets by cause', unverifiedCommitRuns: 'Unverified tree committed', notMeteredRuns: 'Runs settled as not metered',
  firstPassRate: 'First-pass rate', notFirstPassReasons: 'Tickets not passed first, by outcome', stoppedRuns: 'Runs the engine halted', stopCauses: 'Halts by cause',
  abortedRuns: 'Runs archived without commit',
};
const number = value => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const isMeasure = value => value && Object.hasOwn(value, 'coverage');
const row = (label, m) => m.value === null ? `${label.padEnd(44)} unknown: ${m.reason}`
  : typeof m.value === 'object' ? [`${label.padEnd(44)} ${m.denominator ?? ''}`.trimEnd(), ...Object.entries(m.value).sort(([, a], [, b]) => b - a).map(([key, value]) => `    ${String(value).padStart(5)}  ${key}`)].join('\n')
    : `${label.padEnd(44)} ${number(m.value).padEnd(12)} ${`${number(m.numerator)} / ${number(m.denominator)}`.padEnd(22)} runs ${m.coverage.known} of ${m.coverage.total}`;
const rows = (label, value) => isMeasure(value) ? [row(label, value)] : Object.entries(value).map(([key, m]) => row(`${label}: ${key}`, m));

let archive, scanLog; try { archive = readArchive(instance); scanLog = readScanLog(instance); } catch (error) { console.error(`kit-measures: the archive cannot be read: ${error.message}`); process.exit(2); }
const outside = outsideBatches(instance, archive), record = { ...measuresOf(archive, scanLog), outsideBatches: outside }, { runs, smoke, measures, scans, planChecks } = record;
const tallied = value => Object.entries(value).map(([key, n]) => `${key} ${n}`).join(', ') || 'none';
const { recorded, candidatesPerScan: perScan, decisions, ceilings, tokens } = scans;
const scanRows = [`Deepening scans recorded, by outcome: ${tallied(recorded.value)}`,
  `  candidates per accepted scan: ${perScan.value === null ? `unknown: ${perScan.reason}` : `${number(perScan.value)} (${perScan.numerator} / ${perScan.denominator})`}`,
  `  candidates by decision: ${tallied(decisions.value)}`, `  scans at a ceiling: ${ceilings.value.fiveCandidates} with 5 candidates, ${ceilings.value.threeTickets} with 3 tickets`,
  `  metered scan tokens: ${number(tokens.value)} (${tokens.metered} of ${tokens.attempts} attempts metered)`];
const planRows = [`Plan checks recorded: ${planChecks.recorded.value} of ${planChecks.recorded.total} business batches`,
  ...Object.entries(planChecks.rules).map(([name, rule]) => `  ${name}: applied in ${rule.applied}, a finding in ${rule.withFindings}, ${rule.findings} findings`)];
const SHOWN = 10, { unreadable } = outside.entries ?? { unreadable: [] }, before = outside.beforeReviewEntries, others = outside.groups.slice(SHOWN);
const sumOf = (list, key) => list.reduce((total, item) => total + item[key], 0);
const outsideRows = [row('Tokens outside batches per committed ticket', outside.perCommittedTicket),
  ...(outside.period ? [`  measured from entry [${String(outside.period.firstEntry).padStart(3, '0')}]`] : []),
  ...(before ? [`  before review entries named their run: ${number(before.tokens)} tokens in ${before.entries.counted} entries, not counted${before.entries.unreadable.length ? `; ${before.entries.unreadable.length} more cannot be read` : ''}`] : []),
  ...outside.groups.slice(0, SHOWN).map(({ role, entries, tokens: spent }) => `  ${role ?? 'unlabelled'}: ${number(spent)} tokens, ${entries} entries`),
  ...(others.length ? [`  ${others.length} more groups: ${number(sumOf(others, 'tokens'))} tokens, ${sumOf(others, 'entries')} entries`] : []),
  ...(outside.entries ? [`  entries counted ${outside.entries.counted}, still open ${outside.entries.open}, answered by the external reviewer ${outside.entries.external}; ${unreadable.length} cannot be read`
    + (unreadable.length ? `: ${unreadable.slice(0, SHOWN).map(({ entry, reason }) => `[${entry}] ${reason}`).join('; ')}${unreadable.length > SHOWN ? ` and ${unreadable.length - SHOWN} more (--json names all)` : ''}` : '')] : [])];
const figure = m => m.value === null ? 'unknown' : number(m.value);
const kitRow = ({ commit, runs: n, firstRun, lastRun, measures: m }) => `  ${shortKit(commit).padEnd(12)}  runs ${n} (${firstRun} to ${lastRun})  delivery tokens per ticket ${figure(m.deliveryTokensPerCommittedTicket)}`
  + `  reviewed tickets ${figure(m.reviewedTicketShare)}  first pass ${figure(m.firstPassRate)}`;
const kitRows = record.byKit.length ? ['By kit commit', ...record.byKit.map(kitRow)] : ['By kit commit: no business run'];
if (json) process.stdout.write(JSON.stringify(record, null, 2) + '\n');
else {
  const damaged = Object.entries(runs.damaged).map(([file, n]) => `${file} ${n}`).join(', ') || 'none';
  process.stdout.write([`Archived runs: ${runs.archived} (${runs.business} business, ${runs.smoke} smoke, ${runs.unclassified} unclassified); damaged records: ${damaged}`,
    `Smoke runs, left out: ${smoke.runs} (${smoke.metered} metered: ${smoke.calls} calls, ${number(smoke.callTokens)} call tokens, ${number(smoke.reviewTokens)} review tokens, ${smoke.committedTickets} committed tickets)`,
    ...Object.entries(measures).flatMap(([key, value]) => rows(LABELS[key] ?? key, value)), ...kitRows, ...scanRows, ...planRows, ...outsideRows].join('\n') + '\n');
}
