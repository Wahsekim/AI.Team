import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refusal } from '../router-worker/batch-record.mjs';
import { proveAuthority } from './authority.mjs';
import { ARCHIVE, LOGS } from './caps.mjs';
import { planLog } from './plan.mjs';
import { batchOpen, readExact, stateOf } from './state.mjs';

// The plans of the three logs, in the order of LOGS. Throws a Refusal, before anything is written, when one of them cannot be planned.
export function planRotation(instance, today) {
  const texts = Object.entries(LOGS).map(([name, { path }]) => {
    const text = readExact(instance, path);
    if (text === null) throw new Refusal(`${path} is missing: this is no deployed team's root, or its bootstrap is incomplete. Give the instance root with --instance, or restore the log`);
    return { name, text };
  });
  const over = texts.some(({ name, text }) => Buffer.byteLength(text) > LOGS[name].cap);
  if (over && batchOpen(instance)) throw new Refusal('a batch is open, and its commands read these logs: commit or abort it, then run this command again');
  const state = over ? stateOf(instance, today) : null, plans = texts.map(({ name, text }) => ({ ...planLog(name, text, state), text }));
  const refused = plans.find(plan => plan.refusal);
  if (refused) throw new Refusal(refused.refusal);
  proveAuthority(plans, state);
  return plans;
}

function replace(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  try { writeFileSync(tmp, text, { flush: true }); renameSync(tmp, path); } finally { rmSync(tmp, { force: true }); }
}
// The archive first: a stop between the two leaves every line in the log, and the next run finds the archive and goes on.
export function writeRotation(instance, plans) {
  if (plans.some(plan => plan.moves)) proveAuthority(plans, stateOf(instance));
  for (const { path, archive, live, text } of plans.filter(plan => plan.moves)) {
    mkdirSync(join(instance, ARCHIVE), { recursive: true });
    if (!archive.exists) replace(join(instance, archive.path), archive.text);
    if (readExact(instance, path) !== text) throw new Refusal(`${path} changed while it was rotated, and was left as it is. Run this command again when nothing else writes to it`);
    replace(join(instance, path), live);
  }
}

const sized = ({ bytes, lines }) => `${lines} lines, ${bytes} bytes`;
export function summaryOf(plans) {
  return plans.flatMap(({ path, cap, before, moves, archive, live, said, held, notices }) => {
    const head = `${path}: ${before.bytes} bytes, ${before.lines} lines, cap ${cap}`, left = Buffer.byteLength(live);
    if (before.bytes <= cap) return [`${head}: left alone`];
    if (!moves) return [head, `  nothing can move: ${held ?? `what stays is ${said.join(', ')}`}`];
    return [head, `  moves ${moves.unit}, ${sized(moves)} to ${archive.path}${archive.exists ? ' (written by a rotation that was cut off; this run finishes it)' : ''}`, `  stays: ${said.join(', ')}; ${left} bytes in all${left > cap ? ', still over the cap' : ''}`,
      ...(held ? [`  held back: ${held}`] : []), ...notices.map(notice => `  note: ${notice}`)];
  });
}
