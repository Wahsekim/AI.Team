#!/usr/bin/env node
// Rotates the logs of a deployed team that are over their byte caps (docs/process-index.md, "Rotation Regime"): pm-decisions.md,
// agents/lifecycle.md and memory/pm.md. What moves goes byte-identical to a new file under agents/archive/; what a kit command still reads stays.
// Usage: node scripts/rotate.mjs --instance <team root> [--write]      (kit/scripts/rotate.mjs in a two-root team)
// Without --write it prints the plan and writes nothing. Run it between batches, with no other command of the team running.
// Exit 0 done or nothing to do, 1 usage, 2 refused: one line that names the fix.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { planRotation, summaryOf, writeRotation } from '../src/rotate/apply.mjs';
import { underLedger } from '../src/router-worker/ledger-lock.mjs';
import { Refusal } from '../src/router-worker/batch-record.mjs';

const args = process.argv.slice(2), write = args.includes('--write'), rest = args.filter(arg => arg !== '--write'), [flag, root, ...extra] = rest;
if (flag !== '--instance' || !root || extra.length || args.length - rest.length > 1) { console.error('usage: node scripts/rotate.mjs --instance <team root> [--write]'); process.exit(1); }
const instance = resolve(root), today = new Date().toISOString().slice(0, 10);
try {
  if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`${instance} is no folder: give the team root with --instance`);
  const plan = () => planRotation(instance, today);
  const plans = write ? underLedger(instance, () => { const made = plan(); writeRotation(instance, made); return made; }) : plan();
  const due = plans.some(({ before, cap }) => before.bytes > cap), moving = plans.some(({ moves }) => moves);
  console.log(summaryOf(plans).join('\n'));
  console.log(!due ? 'No log is over its cap; nothing to rotate.' : !moving ? 'Nothing was written.' : write ? 'Rotated.' : 'This is the plan; nothing was written. Run the same command with --write to do it.');
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  console.error(`rotate: ${error.message.replaceAll('\n', ' ')}`); process.exitCode = 2;
}
