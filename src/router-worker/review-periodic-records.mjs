import { readFileSync, writeFileSync, renameSync, readdirSync, lstatSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { intact, Refusal } from './batch-record.mjs';
import { briefFileOf } from './review-judge.mjs';
import { keepBrief } from './review-brief.mjs';

export const LEDGER = 'pm-decisions.md', FINAL = ['accepted', 'not-obtained', 'nothing-to-review', 'not-triggered'];
export const BRIEF_FILE = (kind, reviewer) => `rw-${kind.name}-review-${reviewer}.json`;
export const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
export const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
export const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export const sealed = body => ({ ...body, digest: digest(body) });

// The lines and the briefs of the reviews between batches; `kind` is an entry of KINDS in review-periodic.mjs.
export function linesOf(instance, kind) {
  let text; try { text = readFileSync(join(instance, kind.file), 'utf8'); } catch (error) {
    need(error.code === 'ENOENT', `${kind.file} cannot be read (${error.code ?? error.message}) though it is there, so what it records cannot be counted. Make it readable or restore it, then run the command again`);
    return [];
  }
  const kept = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  need(kept.at(-1) !== null || kept.slice(0, -1).some(line => !intact(line, kind.line)),
    `The last line of ${kind.file} is incomplete, a write that did not finish; remove that line (the review it was recording becomes due again)`);
  need(kept.every(line => intact(line, kind.line)), `${kind.file} was changed; the periodic count cannot be derived. Restore it`);
  return kept;
}
// Read as absent, a lost record would drop the commits the PM named in its brief.
const LOST = 'Restore it. If it is lost, move what is left of that file away, end this review with: rw-batch.mjs abort --instance <instance-root>, and brief again, with each --commit given before';
function lastBriefLeft(instance, reviewer, id) {
  const folder = dirname(briefFileOf(instance, id, reviewer, 1));
  const numbers = exists(folder) ? readdirSync(folder).filter(name => name.startsWith(`${reviewer}-`)).map(name => /^(\d+)\.md$/.exec(name.slice(reviewer.length + 1))?.[1]) : [];
  return Math.max(0, ...numbers.filter(Boolean).map(Number));
}
export function briefsOf(instance, kind, reviewer, id) {
  if (!id) return [];
  const file = BRIEF_FILE(kind, reviewer), path = join(instance, file), present = exists(path), kept = present ? readJSON(path) : null;
  need(!present || typeof kept?.id === 'string', `${file} cannot be read; no outcome was recorded. ${LOST}`);
  if (kept?.id !== id) {
    need(!lastBriefLeft(instance, reviewer, id), `${file} ${present ? 'is the record of another review' : 'is missing'}, and a brief of ${reviewer} for ${id} remains in reviews/briefs; no outcome was recorded. ${LOST}`);
    return [];
  }
  need(kept.reviewer === reviewer && Array.isArray(kept.entries) && kept.entries.every((entry, i) => intact(entry, kind.briefStage) && entry.id === id && entry.attempt === i + 1),
    `${BRIEF_FILE(kind, reviewer)} was changed; nothing was appended`);
  need(lastBriefLeft(instance, reviewer, id) <= kept.entries.length, `${file} lacks an attempt whose brief remains in reviews/briefs; no outcome was recorded. ${LOST}`);
  return kept.entries;
}

// Keeps one brief and its record, sealed, after the reviewer's earlier `entries` under this id.
export function writeBrief(kind, { instance, review, reviewer, id, at }, entries, asked, { intervalSource, ...beside }, decided = {}, first = () => {}) {
  const body = kind.render(asked), briefDigest = digest(body), { wrapper, attempt, interval, productHead, tickets, rules, retryReason } = asked;
  const record = sealed({ schemaVersion: 1, stage: kind.briefStage, id, reviewer, wrapper, attempt, briefDigest, madeAt: at, interval, intervalSource, ...beside, ...(productHead ? { productHead } : {}),
    tickets: tickets.map(({ id: ticket, runs, shas, changedPaths, flaggedFiles, content, links }) => ({ id: ticket, runs, shas, changedPaths, flaggedFiles, content, links })),
    ruleIds: rules.map(rule => rule.id), adrs: review.adrs, ...decided, ...(retryReason ? { retryReason } : {}) });
  first();
  const made = keepBrief(briefFileOf(instance, id, reviewer, attempt), body, briefDigest), path = join(instance, BRIEF_FILE(kind, reviewer));
  writeFileSync(`${path}.tmp`, JSON.stringify({ schemaVersion: 1, id, reviewer, entries: [...entries, record] }, null, 2) + '\n'); renameSync(`${path}.tmp`, path);
  return { ...made, record };
}

function appendLedger(instance, kind, line) {
  try { appendToLedger(join(instance, LEDGER), `${line.ledgerLine}\n`); } catch (error) {
    throw new Refusal(`${line.reviewer}'s outcome ${line.outcome} is recorded in ${kind.file}, but its line could not be written to ${LEDGER} (${error.code ?? error.message}). The line to add: ${line.ledgerLine}`, { recorded: line.outcome });
  }
}
// The line keeps its ledger line, so that a ledger write that failed can be made later.
export function append(instance, kind, body, words) {
  const line = sealed({ ...body, ledgerLine: `${body.at.slice(0, 10)} ${kind.word} ${body.id} ${body.reviewer} ${words}.` });
  mkdirSync(join(instance, 'reviews'), { recursive: true });
  appendToLedger(join(instance, kind.file), `${JSON.stringify(line)}\n`);
  appendLedger(instance, kind, line);
  return line;
}
// Empty for a meter row made before the meter reported these figures.
export const contextWords = row => [row?.uniqueMessages, row?.cacheRebuilds, row?.lastContext].every(Number.isSafeInteger)
  ? ` (written in ${row.uniqueMessages} turn(s), ${row.cacheRebuilds} cache rebuild(s), last context ${row.lastContext})` : '';
// A ledger line is written once for each line of the review, however often this runs.
export function completeLedger(instance, kind, id) {
  const path = join(instance, LEDGER), lines = linesOf(instance, kind).filter(line => line.id === id && line.ledgerLine);
  let left; try { left = lines.length && exists(path) ? readFileSync(path, 'utf8').split('\n') : []; } catch (error) { need(false, `${LEDGER} cannot be read (${error.code ?? error.message}), so the lines of this review in it cannot be checked`); }
  for (const line of lines) {
    const at = left.indexOf(line.ledgerLine);
    if (at < 0) appendLedger(instance, kind, line); else left.splice(at, 1);
  }
}
