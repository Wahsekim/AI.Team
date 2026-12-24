import { join } from 'node:path';
import { ARCHIVE, RECORDS, RUN_ID, readJSON } from './batch-files.mjs';
import { recordedCalls } from './external-call-state.mjs';
import { NO_USAGE } from './external-call-shapes.mjs';
import { keptOf } from './review-dialogue.mjs';

const CALL = /^(\S+)[ \t]+([a-z]+)[ \t]+attempt[ \t]+(\d+)$/;

// The recorded verdict of a reviewer call the external reviewer answered, with the start and the usage of its first call, or
// null. `review` names the call as a lifecycle entry's Review line does. Throws when the records were changed.
export function externalAnswerOf(instance, review) {
  const [, runId, reviewer, attempt] = CALL.exec(review ?? '') ?? [];
  if (!RUN_ID.test(runId ?? '')) return null;
  const open = readJSON(join(instance, RECORDS['reviews.json']))?.runId === runId, at = name => open ? join(instance, RECORDS[name]) : join(instance, ARCHIVE, runId, name);
  const verdict = keptOf(instance, runId, at('reviews.json')).entries.find(entry => entry.reviewer === reviewer && entry.attempt === Number(attempt) && entry.provider === 'codex' && !entry.finalizes);
  if (!verdict) return null;
  const call = (recordedCalls(at('external.json'), runId).calls ?? []).find(item => item.reviewer === reviewer && item.attempt === verdict.briefAttempt && item.kind === 'first')?.call;
  return { verdict, startedAt: call?.startedAt ?? verdict.judgedAt, usage: call?.result?.usage ?? NO_USAGE };
}
