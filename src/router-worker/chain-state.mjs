import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE, BATCH_FILE, AFTER_FILE, PROGRESS_FILE, RECORDS, exists, readJSON } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { git } from './lease.mjs';
import { runOf } from './batch-status.mjs';
import { trusted } from './measures.mjs';
import { briefsOf, finalOf } from './review-judge.mjs';
import { keptOf, reviewStateOf } from './review-dialogue.mjs';
import { archivedCommits } from './review-periodic.mjs';
import { currentClaim } from './external-call-state.mjs';
import { routedSetting } from './external-setting.mjs';
import { failuresAtBriefs, verdictsRead } from './review-resolve.mjs';
import { linkedEntries } from './review-entries.mjs';
import { unsavedIn } from './batch-left.mjs';
import { numberedEscalations } from './escalations.mjs';
import { monitoringOf, recordedAttestations } from './monitoring.mjs';
import { ownerAnswers } from './owner-step.mjs';
import { typed } from './chain-summary.mjs';

// What the records of one batch say, for the steps of chain-steps.mjs. Reads only.
// A part is { state: 'read', ... }, { state: 'absent' } or { state: 'unknown' }, whose record was changed or cannot be read.
const ABSENT = Object.freeze({ state: 'absent' }), UNKNOWN = Object.freeze({ state: 'unknown' });
const attempt = (read, otherwise) => { try { return read(); } catch { return otherwise; } };
const partOf = (raw, record, unfinished) => raw.state === 'missing' || (unfinished && raw.value?.stage === unfinished) ? ABSENT : record ? { state: 'read', record } : UNKNOWN;

function resolutionOf(path, after) {
  if (!exists(path)) return ABSENT;
  const record = readJSON(path);
  return partOf({ value: record }, attempt(() => intact(record, 'batch-resolved'), false) && after && record.afterDigest === after.digest ? record : null, 'batch-resolving');
}

// One reviewer's latest brief and verdict. `route`: who the brief is claimed for; a brief is dispatched to the internal reviewer
// only with routing off or an internal claim (ADR 0012, decision 17).
// `failedRuns`: the failed commands of its briefs that hold the batch, as resolve reads them. `calls`: the verdicts so far, by which attempts count.
// `judged`: the attempts that were calls; a finalization is none. `external`: those of them the external reviewer answered. `records`: the agent's record each was judged from.
function reviewOf({ instance, batch, briefs, holding, kept }, reviewer) {
  if (!briefs || !kept) return UNKNOWN;
  const brief = briefs.at(-1) ?? null, ids = { runId: batch.runId, reviewer, attempt: brief?.attempt };
  return attempt(() => ({ state: 'read', brief, failedRuns: holding.filter(run => run.reviewer === reviewer),
    route: !brief ? null : !routedSetting(batch.externalReviewer) ? 'internal' : currentClaim(instance, ids, brief.briefDigest)?.route ?? 'unclaimed',
    calls: kept.entries.filter(entry => entry.reviewer === reviewer).length,
    judged: kept.entries.filter(entry => entry.reviewer === reviewer && !entry.finalizes).map(entry => entry.attempt),
    external: kept.entries.filter(entry => entry.reviewer === reviewer && !entry.finalizes && entry.provider === 'codex').map(entry => entry.attempt),
    records: kept.entries.filter(entry => entry.reviewer === reviewer && !entry.finalizes && entry.transcript).map(entry => ({ attempt: entry.attempt, file: entry.transcript.file })),
    verdict: finalOf(kept.entries, reviewer) ?? kept.entries.filter(entry => entry.reviewer === reviewer).at(-1) ?? null,
    dialogue: { state: reviewStateOf(kept, reviewer), digest: kept.reviews[reviewer]?.digest ?? null } }), UNKNOWN);
}
// The reviewers `after` named, and each one an elective brief added.
function reviewsOf({ instance, run, batch, after, kept }) {
  const names = batch.review.reviewers;
  // briefsOf reads the root only: an archived batch is told by its verdicts.
  const briefs = Object.fromEntries(names.map(name => [name, run.open ? attempt(() => briefsOf(instance, name, run.runId), null) : []]));
  const needed = names.filter(name => after.reviews[name] || briefs[name] === null || briefs[name].length || kept?.entries.some(entry => entry.reviewer === name));
  const { holding } = failuresAtBriefs(Object.values(briefs).flatMap(list => list ?? []));
  return Object.fromEntries(needed.map(name => [name, reviewOf({ instance, batch, briefs: briefs[name], holding, kept }, name)]));
}

// reconcile-run.mjs writes the lifecycle block and the attestation line in one rename, then the message block.
export function reconciledOf(instance, runId, result) {
  if (monitoringOf(instance, runId).status === 'missing') return false;
  const block = result.mainSessionTodo.messagesLogBlock.trimEnd(), [, date] = /^## (\d{4}-\d{2}-\d{2}) /.exec(block);
  return `\n${readFileSync(join(instance, 'messages', `${date}.md`), 'utf8')}\n`.includes(`\n${block}\n`);
}

export const productOf = instance => readJSON(join(instance, 'profiles/team-mode.json'))?.spec?.project?.productRoot;
// The commit a remote-tracking branch of the product names now, or null when Git cannot say.
export const tipOf = (instance, ref) => attempt(() => git(productOf(instance), 'rev-parse', '--verify', '--quiet', `refs/remotes/${ref}^{commit}`)?.trim() || null, null);

// Each reviewer call of the batch with its lifecycle entry: 'closed', 'open as [NNN]' or 'no entry'.
export function reviewCallsOf(instance, s) {
  const entries = linkedEntries(instance).filter(entry => entry.id === s.runId);
  return Object.entries(s.reviews).flatMap(([reviewer, { judged = [], external = [] }]) => judged.map(attempt => {
    const text = entries.find(entry => entry.reviewer === reviewer && entry.attempt === attempt)?.text;
    return { reviewer, attempt, external: external.includes(attempt), entry: !text ? 'no entry' : /^- Status: (spawned|running)\b/m.test(text) ? `open as [${/^\d+/.exec(text)}]` : 'closed' };
  }));
}

// The tickets whose work an abort left in the product work tree, or null when that cannot be read. A batch settled since is left alone:
// what is in the tree now, the PM brought back.
function unsavedOf(instance, { runId }, { abandoned, settlement }) {
  if (!abandoned || (settlement && (settlement.settledAt ?? settlement.markedAt) > abandoned.archivedAt)) return [];
  return attempt(() => unsavedIn({ instance, productRoot: productOf(instance), runId }).tickets, null);
}

// The state of the batch `runId`, or of the latest one; { problem } when there is none or the batches cannot be listed.
export function chainState(instance, runId) {
  const found = attempt(() => runOf(instance, runId), { problem: 'The batches of this instance cannot be read' });
  if (found.problem) return { problem: found.problem };
  const { run, log } = found, open = run.open === true, sealed = attempt(() => trusted(run), {});
  // Every record is bound to the batch record: without it none can be trusted.
  const kept = sealed.batch ? sealed : {}, after = kept.after ?? null;
  const at = name => open ? join(instance, RECORDS[name]) : join(instance, ARCHIVE, run.runId, name);
  const verdicts = attempt(() => keptOf(instance, run.runId, at('reviews.json')), null);
  const reviews = after ? attempt(() => reviewsOf({ instance, run, batch: kept.batch, after, kept: verdicts }), Object.fromEntries(Object.keys(after.reviews).map(name => [name, UNKNOWN]))) : null;
  const inRootFiles = [BATCH_FILE, AFTER_FILE, PROGRESS_FILE].map(file => readJSON(join(instance, file))?.runId);
  return {
    runId: run.runId, open, aborted: Boolean(kept.abandoned), batch: kept.batch ?? null,
    // Commands that take no --run (review-brief, review, resolve, commit) act on the batch the root holds, whichever it is.
    inRoot: open || inRootFiles.includes(run.runId), rootRun: inRootFiles.find(Boolean) ?? null,
    after: partOf(run.records.after, after, 'batch-closing'),
    attestations: attempt(() => recordedAttestations(instance, run.runId), []),
    reconciled: attempt(() => reconciledOf(instance, run.runId, kept.result), false),
    reviewers: Object.keys(reviews ?? {}), reviews: reviews ?? {}, flagged: reviews && Object.keys(reviews).length > 0,
    // Of the same read as `reviews`: what resolve may finalize.
    verdictsRead: verdicts && verdictsRead(verdicts.entries),
    resolution: resolutionOf(at('resolution.json'), after),
    // Those the owner has not acknowledged: each blocks its ticket and every ticket related to it.
    escalations: attempt(() => numberedEscalations(instance).filter(item => item.open && item.entry.runIds?.includes(run.runId)).map(item => item.entry), []),
    // null: the to-do list or the limits in force cannot be read, and then no proposal of a limit has an answer.
    answers: attempt(() => ownerAnswers(instance), null),
    commit: partOf(run.records.commit, kept.commit),
    // null: the archive does not say. An abort that made no commit archives no list of them.
    committed: open ? 0 : attempt(() => kept.abandoned?.commitsMade.length === 0 ? 0 : archivedCommits(instance, run.runId).commits.length, null),
    unsaved: unsavedOf(instance, run, kept),
    settlement: partOf(run.records.settlement, kept.settlement),
    delivery: log.unreadable || log.broken ? UNKNOWN : log.last ? { state: 'read', record: log.last, pushedTip: log.lines.findLast(line => line.state === 'pushed')?.evidence?.tip ?? null } : ABSENT,
  };
}
// The external answers of the batch with no closed entry, and the command that writes each: review-brief said why it did not.
export const unwrittenLines = (calls, runId, root) => calls.filter(call => call.external && call.entry !== 'closed').map(({ reviewer, attempt, entry }) =>
  `${reviewer} attempt ${attempt} (${entry}): ${typed(['lifecycle-entry.mjs', 'external', '--instance', root, '--review'])} "${runId} ${reviewer} attempt ${attempt}"`);
