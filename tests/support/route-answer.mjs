// The final message the fake codex gives a routed review: the report a reviewer returns for the brief the kit made for
// that snapshot folder, as `variant` asks: a passing one, one with a HIGH finding, or one the kit refuses.
import { readFileSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { REVIEW_FILE } from '../../src/router-worker/batch.mjs';
import { reportOf, failing } from '../fixtures/router-worker/review.mjs';

export default function answer(dir, variant = 'pass') {
  const instance = resolve(dir, '../../../../..'), [reviewer, attempt] = basename(dirname(dir)).split('-');
  const record = JSON.parse(readFileSync(join(instance, REVIEW_FILE(reviewer)), 'utf8')).entries[Number(attempt) - 1];
  const report = { ...reportOf({ record }), readBeyondPrompt: [] };
  const given = variant === 'high' ? failing(report, record.tickets[0].id, record.ruleIds[0]) : variant === 'refused' ? { ...report, items: [] } : report;
  return JSON.stringify(given);
}
