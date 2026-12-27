import { Refusal } from '../router-worker/batch-record.mjs';
import { isOpen } from '../router-worker/lifecycle-entry.mjs';
import { lifecycleCounters } from '../router-worker/lifecycle-counter.mjs';
import { limitsIn } from '../router-worker/switch.mjs';
import { CONFIRMED, unusedIn } from '../router-worker/setup.mjs';
import { memorySlice } from '../pm-start/digest.mjs';
import { ARCHIVE } from './caps.mjs';
import { guardsOf } from './decisions.mjs';

// What the kit reads out of a log must be the same before and after a rotation, whatever cut made the plan.
const NNN = n => `[${String(n).padStart(3, '0')}]`;
const numbersOf = text => [...text.matchAll(/^## \[(\d+)\]/gm)].map(found => Number(found[1]));
const openIn = text => text.split(/^## \[/m).slice(1).filter(isOpen).map(entry => parseInt(entry, 10));

// Why the numbers of the log are no unbroken run that ends just before its counter, or null.
export function sequenceProblem(text) {
  const numbers = numbersOf(text), counters = lifecycleCounters(null, text), at = numbers.findIndex((n, i) => i > 0 && n !== numbers[i - 1] + 1);
  if (at > 0) return `the numbers skip at ${NNN(numbers[at])}, after ${NNN(numbers[at - 1])}: repair the numbering (validate-team.sh, lifecycle-continuity), then run this command again`;
  if (counters.length !== 1) return `${counters.length} "Next NNN to assign" lines give a number: leave one, with the number of the next entry, then run this command again`;
  return counters[0] === numbers.at(-1) + 1 ? null : `the counter gives ${NNN(counters[0])} and the last entry is ${NNN(numbers.at(-1))}: repair the counter, then run this command again`;
}

function lifecycleLoss({ text, live, archive }, { archives }) {
  const sequence = sequenceProblem(live);
  if (sequence) return sequence;
  const open = openIn(live), gone = openIn(text).find(n => !open.includes(n));
  if (gone !== undefined) return `entry ${NNN(gone)} is open and would leave the log`;
  const twice = (path, held, numbers) => { const n = numbersOf(held).find(number => numbers.has(number)); return n === undefined ? null : `entry ${NNN(n)} stands in ${path} and in the log: compare the two and leave the entry in one place, then run this command again`; };
  const all = new Set(numbersOf(text)), others = archives.filter(file => file.name.startsWith('lifecycle-') && `${ARCHIVE}/${file.name}` !== archive.path);
  return twice(archive.path, archive.text, new Set(numbersOf(live))) ?? others.map(file => twice(`${ARCHIVE}/${file.name}`, file.text, all)).find(Boolean) ?? null;
}

const bareLines = text => text.split(/\r?\n/);
function decisionsLoss({ text, live }, state) {
  if (limitsIn(text) !== limitsIn(live)) return `the limits in force would change from ${limitsIn(text)} to ${limitsIn(live)}`;
  const confirmations = bareLines(`${text}\n${live}`).map(line => CONFIRMED.exec(line)).filter(Boolean);
  const changed = confirmations.find(([, proposed, wanted]) => unusedIn(text, { proposed, wanted }) !== unusedIn(live, { proposed, wanted }));
  if (changed) return `the setup confirmation ${changed[1]} would ${unusedIn(text, { proposed: changed[1], wanted: changed[2] }) ? 'be lost' : 'become usable again'}`;
  const guards = of => new Map(guardsOf(bareLines(of), state).map(([name, found]) => [name, found.map(at => bareLines(of)[at])])), after = guards(live);
  for (const [name, lines] of guards(text)) if (lines.join('\n') !== after.get(name).join('\n')) return `the lines for ${name} would change: "${(lines.find(line => !after.get(name).includes(line)) ?? lines[0] ?? after.get(name)[0]).slice(0, 80)}"`;
  return null;
}

function memoryLoss({ text, live }, { counterNames }) {
  const read = of => JSON.stringify([memorySlice(of).counters, memorySlice(of).blocks, counterNames.map(name => bareLines(of).find(line => line.startsWith(`${name}:`)))]);
  return read(text) === read(live) ? null : 'the counters or the last dated blocks would change';
}

const LOSS = { lifecycle: lifecycleLoss, decisions: decisionsLoss, memory: memoryLoss };
export function proveAuthority(plans, state) {
  for (const plan of plans.filter(({ moves }) => moves)) {
    const loss = LOSS[plan.name](plan, state);
    if (loss) throw new Refusal(`${plan.path}: ${loss}. Nothing was written`);
  }
}
