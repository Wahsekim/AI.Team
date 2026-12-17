// The final message the fake codex gives a routed review: the report a reviewer returns for the brief the kit made for
// that snapshot folder, as `variant` asks: a passing one, one with a HIGH finding, one with three, one the kit refuses, or a
// passing one after a search that reads every file of the folder and names the paths it read.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { REVIEW_FILE } from '../../src/router-worker/batch.mjs';
import { reportOf, failing } from '../fixtures/router-worker/review.mjs';

export default function answer(dir, variant = 'pass') {
  const instance = resolve(dir, '../../../../..'), [reviewer, attempt] = basename(dirname(dir)).split('-');
  const record = JSON.parse(readFileSync(join(instance, REVIEW_FILE(reviewer)), 'utf8')).entries[Number(attempt) - 1];
  const searched = variant === 'search' ? readdirSync(dir, { recursive: true }).filter(path => statSync(join(dir, path)).isFile()).sort() : [];
  for (const path of searched) readFileSync(join(dir, path));
  const report = { ...reportOf({ record }), readBeyondPrompt: searched };
  const high = { high: 1, highs: 3 }[variant] ?? 0;
  const given = variant === 'refused' ? { ...report, items: [] } : Array.from({ length: high }).reduce(made => failing(made, record.tickets[0].id, record.ruleIds[0]), report);
  return JSON.stringify(given);
}
