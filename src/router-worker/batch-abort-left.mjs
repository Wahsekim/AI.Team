import { resolve } from 'node:path';
import { abortBatch } from './batch-abort.mjs';
import { patchAdvice, saveLeftWork, settledSince, tracedArchive } from './batch-left.mjs';
import { typed } from './chain-summary.mjs';

// The abort command: a batch after closed is archived, then left saves what its tickets left in the product work tree.
// `left`: what left returned. `unsaved`: why work may still be in the tree and the command that saves it, or absent. `leftNotRun`: why left was not run, and that command. The archive stands either way.
export function abortAndSave(options) {
  const done = abortBatch(options), instance = resolve(options.instanceRoot);
  if (done.stage !== 'batch-archived-without-commit' || options.notClosed !== undefined || !tracedArchive(instance, done.runId)) return done;
  const command = typed(['rw-batch.mjs', 'left', '--instance', instance, '--run', done.runId]);
  if (settledSince(instance, done.runId)) return { ...done, leftNotRun: `Batch ${done.runId} was settled after it was archived, so left was not run and what is in the product work tree stays there. To save the work of its tickets as patches: ${command}` };
  const left = saveLeftWork({ teamRoot: options.teamRoot, instanceRoot: instance, runId: done.runId });
  const why = left.errors ? left.errors[0].reason : patchAdvice(left.tickets).stuck;
  return { ...done, left, ...(why ? { unsaved: `Batch ${done.runId} is archived, and left did not save all of its work. Once the cause below is gone, run:\n${command}\n${why}` } : {}) };
}
