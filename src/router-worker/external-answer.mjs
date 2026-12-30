import { join, dirname, relative } from 'node:path';
import { ARCHIVE, RECORDS, RUN_ID, readJSON } from './batch-files.mjs';
import { recordedCalls, splitIn } from './external-call-state.mjs';
import { NO_USAGE, summedUsage, launchesOf } from './external-call-shapes.mjs';
import { keptOf } from './review-dialogue.mjs';
import { KitError } from './kit-error.mjs';

const CALL = /^(\S+)[ \t]+([a-z]+)[ \t]+attempt[ \t]+(\d+)$/;

// The recorded verdict of a reviewer call the external reviewer answered, with the start and the usage of its first call,
// summed over the calls of a split review and over a call and its retry, or null. `review` names the call as a lifecycle entry's Review line does. Throws when the records were changed or cannot be read.
export function externalAnswerOf(instance, review) {
  const [, runId, reviewer, attempt] = CALL.exec(review ?? '') ?? [];
  if (!RUN_ID.test(runId ?? '')) return null;
  const open = readJSON(join(instance, RECORDS['reviews.json']))?.runId === runId, at = name => open ? join(instance, RECORDS[name]) : join(instance, ARCHIVE, runId, name);
  const verdict = keptOf(instance, runId, at('reviews.json')).entries.find(entry => entry.reviewer === reviewer && entry.attempt === Number(attempt) && entry.provider === 'codex' && !entry.finalizes);
  if (!verdict) return null;
  const recorded = recordedCalls(at('external.json'), runId);
  if (recorded.problem) throw new KitError(join(relative(instance, dirname(at('external.json'))), recorded.problem));
  const split = splitIn(recorded.state, { reviewer, attempt: verdict.briefAttempt });
  const calls = split ? split.calls : recorded.calls.filter(item => item.reviewer === reviewer && item.attempt === verdict.briefAttempt && item.kind === 'first' && !item.part).map(item => item.call);
  const launches = calls.flatMap(launchesOf);
  return { verdict, startedAt: launches[0]?.startedAt ?? verdict.judgedAt, usage: split || launches.length > 1 ? summedUsage(launches.map(call => call?.result?.usage)) : launches[0]?.result?.usage ?? NO_USAGE };
}
