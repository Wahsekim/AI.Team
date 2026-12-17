// The second answer the fake codex gives an objected routed review, read from the objection the kit recorded for that
// snapshot folder: for each contested id in order, the answer `answers` names, and with `fresh` a HIGH finding first raised now.
import { readFileSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { REVIEW_FILE, VERDICTS_FILE } from '../../src/router-worker/batch.mjs';
import { reportOf, findingOf } from '../fixtures/router-worker/review.mjs';

export const FRESH = 9;
export default function answer(dir, { answers, fresh = false }) {
  const instance = resolve(dir, '../../../../..'), [reviewer, attempt] = basename(dirname(dir)).split('-');
  const { contested, objectionDigest } = JSON.parse(readFileSync(join(instance, VERDICTS_FILE), 'utf8')).reviews[reviewer].objection;
  const record = JSON.parse(readFileSync(join(instance, REVIEW_FILE(reviewer)), 'utf8')).entries[Number(attempt) - 1];
  const findings = fresh ? [findingOf(reportOf({ record }), record.tickets[0].id, record.ruleIds[0], FRESH)] : [];
  return JSON.stringify({ schemaVersion: 1, reviewer, objectionDigest, answers: contested.slice(0, answers.length).map((id, i) => ({ id, answer: answers[i], reason: `the reviewer ${answers[i]} it` })), findings });
}
