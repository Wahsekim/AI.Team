#!/usr/bin/env node
// Prints the kit's signals from the archived batches of one Router/Worker team (docs/kit-signals.md): what is out of bounds
// after the last business run, or after the run --as-of names, then the effect of each adoption that run sealed. Reads only; no model, no network.
// Exit 0 done, 1 usage, 2 when the instance is not a folder, its batches cannot be listed or --as-of names no trusted business run of its archive.
// Usage: node scripts/kit-signals.mjs --instance <instance-root> [--as-of <run-id>] [--json]
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { readArchive, shortKit } from '../src/router-worker/measures.mjs';
import { historyOf, kitsOf, seriesOf } from '../src/router-worker/signals.mjs';
import { effectsOf, kitChangeOf } from '../src/router-worker/effects.mjs';

const USAGE = 'usage: node scripts/kit-signals.mjs --instance <instance-root> [--as-of <run-id>] [--json]';
const args = process.argv.slice(2), json = args.includes('--json'), rest = args.filter(arg => arg !== '--json');
const pairs = Object.fromEntries(rest.flatMap((arg, index) => index % 2 ? [] : [[arg, rest[index + 1]]]));
const known = rest.length % 2 === 0 && Object.keys(pairs).length === rest.length / 2 && Object.keys(pairs).every(flag => ['--instance', '--as-of'].includes(flag));
if (!known || !pairs['--instance'] || args.filter(arg => arg === '--json').length > 1) { console.error(USAGE); process.exit(1); }
const instance = resolve(pairs['--instance']);
if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) { console.error(`kit-signals: not a folder: ${instance}`); process.exit(2); }

let archive; try { archive = readArchive(instance); } catch (error) { console.error(`kit-signals: the archive cannot be read: ${error.message}`); process.exit(2); }
const history = historyOf(archive), asOf = pairs['--as-of'];
const end = asOf === undefined ? history.length : history.findIndex(run => run.runId === asOf) + 1;
if (!end && asOf !== undefined) { console.error(`kit-signals: ${asOf} is not a trusted business run of this archive`); process.exit(2); }
const past = history.slice(0, end), series = seriesOf(past), signals = series.at(-1)?.signals ?? [], { effects: judged, problem } = effectsOf(past, series);
const inBounds = (series.at(-1)?.rows ?? []).filter(id => !signals.some(signal => signal.id === id));
const effects = judged && judged.map(effect => ({ ...effect, ...kitChangeOf(effect, past) })), kits = kitsOf(past);
const record = { schemaVersion: 1, asOf: past.at(-1)?.runId ?? null, businessRuns: past.length, kits, signals, inBounds, effects, ...(problem ? { effectsProblem: problem } : {}) };

const row = s => s.state === 'unknown' ? `${s.id.padEnd(28)} unknown${s.since ? ` (open since ${s.since})` : ''}: ${s.reason}`
  : `${s.id.padEnd(28)} ${s.state.padEnd(8)} ${String(s.value).padEnd(8)} bound ${String(s.bound).padEnd(8)} since ${s.since}  ${s.detail ?? ''}`.trimEnd();
const shorts = commits => commits.length > 3 ? `${commits.filter(commit => commit !== null).length} kit commits${commits.includes(null) ? ' and unrecorded runs' : ''}` : commits.map(shortKit).join(', ');
// An archive that names no kit at all says so once, on the kit line.
const recordedIn = sides => [...sides.before, ...sides.since].some(commit => commit !== null);
const effect = e => `${e.adoption}  ${e.finding}  ${e.signal}  ${e.verdict}  since ${e.since}${e.reason ? `: ${e.reason}` : ''}${e.kitChanged ? `  kit changed: ${shorts(e.kits.before)} -> ${shorts(e.kits.since)}` : e.kitUnrecorded && recordedIn(e.kits) ? '  kit unrecorded for some runs' : ''}`;
const counted = groups => groups.map(group => `${shortKit(group.commit)} x${group.runs}`).join(', ');
const runsOf = groups => groups.reduce((total, group) => total + group.runs, 0);
const kitLine = `Kit commits by archive order: last ${runsOf(kits.window)} run(s) ${counted(kits.window)}; ${kits.earlier.length ? `earlier ${runsOf(kits.earlier)} run(s) ${counted(kits.earlier)}` : 'no earlier run'}`;
const effectLines = problem ? [`Effects of adoptions not computed: ${problem}`] : effects.length ? [`Effects of adoptions as of ${record.asOf}`, ...effects.map(effect)] : [];
if (json) process.stdout.write(JSON.stringify(record, null, 2) + '\n');
else process.stdout.write([...(record.asOf ? [`Signals as of ${record.asOf} (${past.length} business runs)`, kitLine] : ['Signals: no business run archived']), ...signals.map(row), ...(inBounds.length ? [`In bounds: ${inBounds.join(', ')}`] : []), ...effectLines].join('\n') + '\n');
