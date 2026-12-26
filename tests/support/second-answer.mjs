// The second answer the fake codex gives an objected routed review, read from the objection message it was sent: for each
// contested id in order, the answer `answers` names; with `also` an answer for that id too, and with `fresh` a HIGH finding first
// raised now, on the ticket of the first contested id, numbered `fresh` unless that is true.
import { readFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { REVIEW_FILE } from '../../src/router-worker/batch-files.mjs';
import { reportOf, findingOf } from '../fixtures/router-worker/review.mjs';

export const FRESH = 9;
export default function answer(dir, { answers, fresh = false, also }, instance, sent) {
  const [reviewer, attempt] = basename(dirname(dir)).split('-'), shape = /\n(`{3,})json\n([\s\S]*?)\n\1\n/.exec(sent)[2];
  const contested = JSON.parse(shape).answers.map(entry => entry.id), objectionDigest = sent.slice(sent.lastIndexOf('\nobjectionDigest: ')).trim().slice('objectionDigest: '.length);
  const record = JSON.parse(readFileSync(join(instance, REVIEW_FILE(reviewer)), 'utf8')).entries[Number(attempt) - 1];
  const ticket = record.tickets.find(item => contested[0].includes(`-${item.id}-`));
  const findings = fresh ? [findingOf(reportOf({ record }), ticket.id, record.ruleIds[0], fresh === true ? FRESH : fresh)] : [];
  const given = [...contested.slice(0, answers.length).map((id, i) => [id, answers[i]]), ...(also ? [[also, 'withdrawn']] : [])];
  return JSON.stringify({ schemaVersion: 1, reviewer, objectionDigest, answers: given.map(([id, said]) => ({ id, answer: said, reason: `the reviewer ${said} it` })), findings });
}
