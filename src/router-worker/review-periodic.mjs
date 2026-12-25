import { readFileSync, writeFileSync, renameSync, appendFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { git, gitRun } from './lease.mjs';
import { readBoundary, reviewBoundary, closeBoundary, stateOf, reviewersOf } from './write-boundary.mjs';
import { BATCH_FILE, AFTER_FILE, ARCHIVE, plain } from './batch-files.mjs';
import { contentOf } from './product-state.mjs';
import { outsideNow, NO_BATCH_ON_BRANCH } from './outside-commits.mjs';
import { guards } from './path-grants.mjs';
import { intact, Refusal } from './batch-record.mjs';
import { loadReview, flagPaths, triggerChanges, KIT_REVIEW } from './review-triggers.mjs';
import { rosterWrapper } from './switch.mjs';
import { finalOf, evidenceOf, derive, said, projectsOf, judgeFirst, changedSince, madeBefore, briefFileOf, AS_NEW } from './review-judge.mjs';
import { fenced, lines, REPORT, protocolOf, OPEN_RULE, toOpen, bounded, keepBrief, wrapperReading, cutContext, overCap, DIFF_CAP } from './review-brief.mjs';
import { linksOf } from './read-coverage.mjs';
import { renderScan, deriveScan, scanSaid } from './scan.mjs';
import { decisionsOf } from './scan-decisions.mjs';
import { isSmoke } from './smoke-verify.mjs';
import { isSmokeNote } from './smoke-plan.mjs';
import { LEDGER, BRIEF_FILE, need, exists, readJSON, sealed, linesOf, briefsOf, append, completeLedger } from './review-periodic-records.mjs';
import { waitingText } from './review-waiting.mjs';
import { deliveryOf } from './batch-deliver.mjs';

// ADR 0011, decision 7: every HARDENING_INTERVAL committed tickets, Security once and Architect once read what was
// committed since their last periodic review and that no triggered review of theirs passed, under the evidence rules
// of a batch review. The count is derived from the batch archives and reviews/periodic.jsonl, never stored. A periodic
// review holds no commit: its findings go to the PM as tickets. Owner answer of 2026-11-20: one not obtained twice is
// recorded and reported, and does not stop the next batch.
// ADR 0011, amendment of 2026-12-01: the commits made on the product outside the kit's batches are read the same way, on the
// PM's demand, by `outside-brief` and `outside`, and count toward the periodic interval like committed tickets.
// Amendment of 2026-12-02: an outside brief holds each commit's diff and goes only to the reviewers the commit's paths trigger.
// Amendment of 2026-12-15: every SCAN_INTERVAL committed tickets the Architect scans what they changed for Strong deepening
// candidates (`scan-brief`, `scan`). A due scan holds no batch; one briefed holds the next until it has an outcome.
const KIT = fileURLToPath(new URL('../../', import.meta.url));
export const PERIODIC_FILE = 'reviews/periodic.jsonl', OUTSIDE_FILE = 'reviews/outside.jsonl', SCAN_FILE = 'reviews/scan.jsonl', SCAN_INTERVAL = 50;
const SCANNER = 'architect';
const MODE_FILE = 'profiles/team-mode.json', ATTEMPTS = 2, DEFAULT_INTERVAL = 25, MAX_INTERVAL = 100;
const FINAL = ['accepted', 'not-obtained', 'nothing-to-review', 'not-triggered'], SHA = /^[a-f0-9]{40}$/;
const commandsOf = name => `rw-batch.mjs ${name}-brief --reviewer <reviewer> --instance <instance-root>, dispatch the reviewer with that brief, then rw-batch.mjs ${name} --reviewer <reviewer> --transcript <agent-*.jsonl> --instance <instance-root> (or ${name} --no-answer "<reason>" --reviewer <reviewer> --instance <instance-root>)`;
// The reviews between batches. Each keeps its own lines, briefs and ledger word; all run under the review state of the
// boundary armed with `periodic: true`, told apart by the prefix of their id. `reviewers`: the only reviewer a kind takes, which
// its commands then do not name; `untilDue`: it waits for each reviewer still due, not for each with no outcome under its id;
// `besideSmoke`: a smoke batch may run while it is open.
const KINDS = {
  periodic: { name: 'periodic', file: PERIODIC_FILE, line: 'periodic-review', briefStage: 'periodic-brief', title: 'Periodic review brief', unit: 'period', word: 'PERIODIC REVIEW', noun: 'committed ticket(s)',
    label: 'periodic review', opener: 'A periodic review', waits: 'each due reviewer', still: 'due', untilDue: true, besideSmoke: true, readCoverage: true, intervalOf: hardeningInterval, scopeOf: periodicScope, render },
  outside: { name: 'outside', file: OUTSIDE_FILE, line: 'outside-review', briefStage: 'outside-brief', title: 'Outside review brief', unit: 'review', word: 'OUTSIDE REVIEW', noun: 'commit(s) made outside the kit',
    label: 'outside review', opener: 'An outside review', waits: 'each reviewer', still: 'to review', readCoverage: true, intervalOf: hardeningInterval, scopeOf: outsideScopeOf, render },
  scan: { name: 'scan', file: SCAN_FILE, line: 'scan-review', briefStage: 'scan-brief', title: 'Deepening scan brief', unit: 'scan', word: 'DEEPENING SCAN', noun: 'committed ticket(s)',
    label: 'deepening scan', opener: 'A deepening scan', waits: 'the architect', still: 'to review', reviewers: [SCANNER], readCoverage: false, recordsHead: true,
    intervalOf: () => ({ value: SCAN_INTERVAL, source: 'kit', note: "the kit's constant" }), scopeOf: scanScope, contextOf: instance => ({ decided: decisionsOf(instance) }), render: renderScan, derive: deriveScan, said: scanSaid },
};
const kindOf = id => Object.values(KINDS).find(kind => String(id).startsWith(`${kind.name}-`)) ?? KINDS.periodic;
// The reviewer flag of a command of this kind: none when the kind takes one reviewer only.
const by = (kind, reviewer) => kind.reviewers ? '' : ` --reviewer ${reviewer}`;
const takersOf = (kind, review) => kind.reviewers ?? (kind === KINDS.periodic ? review.periodic : review.reviewers);
export const refuse = (kind, error) => ({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: error instanceof Refusal ? error.message : `The ${kind.label} could not be recorded: ${error?.code ?? error?.message}`, ...(error?.detail?.recorded ? { recorded: error.detail.recorded } : {}) }] });
const heading = (kind, reviewer, id, attempt) => `# ${kind.title}: ${reviewer}, ${kind.unit} ${id}, attempt ${attempt}`;
const COMMANDS = commandsOf('periodic');
// Why no batch opens while a review between batches is open.
export const betweenOpen = (instance, id, smoke = false) => { const kind = kindOf(id); return `${kind.opener} (${plain(id)}) is not over: no batch${kind.besideSmoke ? ' but a smoke' : ''} opens until ${kind.waits} has an outcome. Brief it with: rw-batch.mjs ${kind.name}-brief${by(kind, '<reviewer>')} --instance <instance-root>, and judge it with: rw-batch.mjs ${kind.name}${by(kind, '<reviewer>')} --transcript <agent-*.jsonl> --instance <instance-root>${smoke ? ` A smoke batch waits for it too: it runs beside a periodic review only. rw-batch.mjs ${kind.name} --no-answer "<reason>"${by(kind, '<reviewer>')} --instance <instance-root> records one failed attempt and does not end the review: brief again after it, and a second failed attempt of the same reviewer is recorded as not obtained, which is an outcome.` : ''}${waitingOn(kind, instance, id, smoke)}`; };
function waitsOf(kind, instance, id) {
  const review = loadReview({ instance }), mine = linesOf(instance, kind).filter(line => line.id === id);
  return stillOf(kind, instance, review, id).map(reviewer => {
    const latest = briefsOf(instance, kind, reviewer, id).at(-1), briefed = latest && !mine.some(line => line.reviewer === reviewer && line.briefAttempt === latest.attempt);
    return { reviewer, flag: by(kind, reviewer), briefed };
  });
}
// Each reviewer the open review waits for, with its command. A damaged record takes the place of the list.
function waitingOn(kind, instance, id, smoke) {
  try { return waitingText({ name: kind.name, still: kind.still, smoke, waits: waitsOf(kind, instance, id), byCommit: kind === KINDS.outside }); } catch (error) { return error instanceof Refusal ? `${smoke ? '' : '.'} ${error.message}` : ''; }
}

// The default of a `{{NAME | default:X}}` placeholder that bootstrap left unfilled, or undefined when the value is not one.
export const placeholderDefault = (value, name = '[A-Z0-9_]+') => new RegExp(`^\\{\\{${name} \\| default:([^}]*)\\}\\}$`).exec(value ?? '')?.[1];

// The charter's hardening interval, which the PM can edit: trusted from 1 to MAX_INTERVAL, clamped above, the kit's
// default otherwise. `source` is charter, clamped or default; `note` says why, for the refusal and the brief.
export function hardeningInterval(instance, kit = KIT) {
  let text; try { text = readFileSync(join(instance, 'charter.md'), 'utf8'); } catch { text = readFileSync(join(kit, 'charter.template.md'), 'utf8'); }
  const raw = /At counter = `([^`\n]*)`/.exec(text)?.[1], filled = placeholderDefault(raw, 'HARDENING_INTERVAL'), placeholder = /^\d+$/.test(filled ?? '') ? filled : undefined;
  const digits = placeholder ?? (/^\d+$/.test(raw ?? '') ? raw : null), value = digits === null ? NaN : Number(digits);
  if (value > MAX_INTERVAL) return { value: MAX_INTERVAL, source: 'clamped', note: `charter.md gives ${digits}; the kit trusts at most ${MAX_INTERVAL}` };
  if (value >= 1) return placeholder ? { value, source: 'default', note: "the placeholder's default in charter.md" } : { value, source: 'charter', note: 'set in charter.md' };
  return { value: DEFAULT_INTERVAL, source: 'default', note: raw === undefined ? "charter.md names no interval; the kit's default" : `charter.md gives ${JSON.stringify(plain(raw))}, not a whole number from 1 to ${MAX_INTERVAL}; the kit's default` };
}

// The commits of one archived batch: its sealed commit record, or, for a batch archived without commit, the commits the
// kit made before it stopped, each named in the sealed abandon note.
export function archivedCommits(instance, id) {
  const committed = readJSON(join(instance, ARCHIVE, id, 'commit.json'));
  if (intact(committed, 'batch-committed') && committed.runId === id && Array.isArray(committed.commits)) return { at: committed.committedAt, commits: committed.commits };
  const note = readJSON(join(instance, ARCHIVE, id, 'abandoned.json')), made = readJSON(join(instance, ARCHIVE, id, 'commits.json'));
  if (!intact(note, 'batch-archived-without-commit') || note.runId !== id || made?.runId !== id || !Array.isArray(made.commits) || !Array.isArray(note.commitsMade)) return null;
  return { at: note.archivedAt, commits: made.commits.filter(commit => typeof commit?.sha === 'string' && note.commitsMade.includes(`${commit.ticket} ${commit.sha.slice(0, 8)}`)) };
}
const archivesOf = instance => { try { return readdirSync(join(instance, ARCHIVE)).filter(id => !id.startsWith('.')); } catch { return []; } };
// An entry for a commit made outside the kit, which no ticket names.
const outsideEntry = sha => ({ ticket: `commit-${sha.slice(0, 12)}`, sha, runId: null });
// The commits made outside the kit that the kit knows of, oldest first: those each archived batch froze when it opened, those on
// the branch since the newest archived batch, and those the PM named for an outside review that reached an outcome.
function outsideOf(instance, kitShas = new Set()) {
  const frozen = archivesOf(instance).map(id => readJSON(join(instance, ARCHIVE, id, 'batch.json'))).filter(record => intact(record, 'batch-open') && Array.isArray(record.outsideCommits?.commits))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt)).flatMap(record => record.outsideCommits.commits);
  const product = readJSON(join(instance, MODE_FILE))?.spec?.project?.productRoot, now = typeof product === 'string' ? outsideNow(instance, product) : { commits: [] };
  need(now.commits || now.reason === NO_BATCH_ON_BRANCH, `The commits made on the product outside the kit since the newest batch cannot be counted (${now.reason}), and none may go uncounted for the periodic review. Fix that, then run the command again`);
  const since = now.commits ?? [];
  const named = linesOf(instance, KINDS.outside).filter(line => FINAL.includes(line.outcome)).flatMap(line => line.counted);
  return [...new Set([...frozen, ...since, ...named])].filter(sha => SHA.test(sha) && !kitShas.has(sha)).map(outsideEntry);
}
// Every ticket the kit committed, oldest batch first, each commit once; then every commit made outside the kit.
function committedOf(instance) {
  const seen = new Set();
  const kit = archivesOf(instance).map(id => ({ id, record: archivedCommits(instance, id) })).filter(({ record }) => record)
    .sort((a, b) => a.record.at.localeCompare(b.record.at))
    .flatMap(({ id, record }) => record.commits.map(commit => ({ ticket: commit.ticket, sha: commit.sha, runId: id })))
    .filter(entry => !seen.has(entry.sha) && seen.add(entry.sha));
  return [...kit, ...outsideOf(instance, seen)];
}
// The commits made outside the kit that this reviewer's accepted outside reviews judged, found with no file to read or found
// not to trigger it, and those it passed.
function outsideJudged(instance, reviewer) {
  const mine = linesOf(instance, KINDS.outside).filter(line => line.reviewer === reviewer && ['accepted', 'nothing-to-review', 'not-triggered'].includes(line.outcome));
  return { judged: new Set(mine.flatMap(line => line.counted)), passed: new Set(mine.flatMap(line => line.passed ?? [])) };
}
// A line that is no judgment: the commits made outside the kit before this reviewer was staffed, which it has not reviewed.
const BEFORE_REVIEWER = 'before-reviewer';
const baselineOf = (instance, reviewer) => linesOf(instance, KINDS.outside).find(line => line.reviewer === reviewer && line.outcome === BEFORE_REVIEWER);
// The commits that line leaves out of an outside brief unless the PM names them.
function beforeReviewer(instance, product, reviewer) {
  const line = baselineOf(instance, reviewer);
  if (!line) return new Set();
  const listed = gitRun(product, ['rev-list', line.productHead]);
  return new Set([...line.counted, ...(listed.status === 0 && !listed.error ? listed.stdout.split('\n').filter(Boolean) : [])]);
}
// What the line of a reviewer staffed now would say, and its writing; null when this reviewer has a line already.
export function planOutsideBaseline({ instance, product, reviewer }) {
  if (linesOf(instance, KINDS.outside).some(line => line.reviewer === reviewer)) return null;
  const kit = new Set(committedOf(instance).filter(entry => entry.runId).map(entry => entry.sha)), counted = outsideOf(instance, kit).map(entry => entry.sha);
  const productHead = git(product, 'rev-parse', 'HEAD')?.trim();
  need(SHA.test(productHead ?? ''), 'The commit the product is on cannot be read');
  const words = `NOT REVIEWED: the commits made outside the kit up to ${productHead.slice(0, 8)} (${counted.length} known) predate this reviewer; it read none of them and passed none`;
  return { file: OUTSIDE_FILE, words, write() {
    const at = new Date().toISOString();
    append(instance, KINDS.outside, { schemaVersion: 1, stage: KINDS.outside.line, id: `outside-${at.replace(/[:.]/g, '-')}`, reviewer, attempt: null, briefAttempt: null, briefDigest: null, outcome: BEFORE_REVIEWER,
      reviewed: false, productHead, counted, scope: [], passed: [], findings: [], at }, words);
  } };
}
// The tickets of an archived batch that this reviewer's triggered review passed.
function passedOf(instance, runId, reviewer) {
  const entries = (readJSON(join(instance, ARCHIVE, runId, 'reviews.json'))?.entries ?? []).filter(entry => intact(entry, 'review-verdict') && entry.runId === runId);
  return new Set((finalOf(entries, reviewer)?.tickets ?? []).filter(item => item.verdict === 'passed').map(item => item.id));
}
export const scanLines = instance => linesOf(instance, KINDS.scan);
// The lines of each kind of review between batches, or why its file cannot be read.
export const linesByKind = instance => Object.values(KINDS).map(kind => { try { return { file: kind.file, lines: linesOf(instance, kind) }; } catch (error) { return { file: kind.file, problem: error.message }; } });
// Owner decision of 2026-12-18: a smoke batch tests the kit, not the product; its commits are never counted, and its before is
// not held by a due periodic review. A smoke writes only smoke notes.
export const smokeBatch = record => isSmoke(record) && Array.isArray(record.tickets[0].paths) && record.tickets[0].paths.every(isSmokeNote);
// The boundary holds an open periodic review that this batch, a smoke, may run beside: the smoke writes no file the review
// reads, its commits are not counted, and the boundary keeps the review's id and its reviewers until the smoke is over.
export const runsBeside = (record, boundary) => boundary?.periodic === true && kindOf(boundary.runId).besideSmoke === true && smokeBatch(record);
// The committed tickets the periodic review and the deepening scan count: not a smoke batch's, nor a batch's whose delivery was recorded abandoned.
function countedOf(instance) {
  const skipped = new Set(archivesOf(instance).filter(id => {
    const record = readJSON(join(instance, ARCHIVE, id, 'batch.json')), { last, broken } = deliveryOf(instance, id);
    return (intact(record, 'batch-open') && record.runId === id && smokeBatch(record)) || (!broken && last?.state === 'abandoned');
  }));
  return committedOf(instance).filter(entry => !skipped.has(entry.runId));
}
// The committed tickets that no final periodic review of this reviewer counted.
function pendingOf(committed, kept, reviewer) {
  const counted = new Set(kept.filter(line => line.reviewer === reviewer && FINAL.includes(line.outcome)).flatMap(line => line.counted));
  return committed.filter(entry => !counted.has(entry.sha));
}
// This reviewer's refused attempts at the same pending commits, whatever period id an abort gave them.
const sameShas = (a, b) => a.length === b.length && a.every(sha => b.includes(sha));
const triedOf = (kept, reviewer, counted) => kept.filter(line => line.reviewer === reviewer && line.outcome === 'refused' && sameShas(line.counted, counted));
export function periodicDue({ instance, reviewers, kit = KIT }) {
  const interval = hardeningInterval(instance, kit), committed = countedOf(instance), kept = linesOf(instance, KINDS.periodic);
  return { interval, due: reviewers.map(reviewer => ({ reviewer, pending: pendingOf(committed, kept, reviewer).length })).filter(entry => entry.pending >= interval.value) };
}
export const periodicDueReason = ({ interval, due }) => `A periodic review is due, every ${interval.value} committed tickets (${interval.note}; ADR 0011, decision 7): ${due.map(entry => `${entry.reviewer} (${entry.pending} committed tickets since its last)`).join(', ')}. No batch but a smoke opens until each is recorded: ${COMMANDS}. A review not obtained twice is recorded, reported to the owner, and stops nothing`;

// The team between batches, the reviewer, and the review of this kind open in the boundary, if any.
function periodOf({ teamRoot, instanceRoot, reviewer }, kind) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  need(!exists(join(instance, BATCH_FILE)) && !exists(join(instance, AFTER_FILE)), `A batch is open; the ${kind.label} runs between batches, once the batch is committed or aborted`);
  const boundary = readBoundary(instance), state = boundary ? stateOf(boundary) : null;
  need(state === 'closed' || (state === 'review' && boundary.periodic === true), 'The write boundary is missing, was changed, or a batch is in review');
  if (state !== 'closed' && kindOf(boundary.runId) !== kind) need(false, betweenOpen(instance, boundary.runId));
  let review; try { review = loadReview({ instance }); } catch (error) { need(false, error.message); }
  need(review.reviewers.includes(reviewer), `${plain(reviewer)} is not a reviewer of the kit (${review.reviewers.join(', ')})`);
  need(!kind.reviewers || kind.reviewers.includes(reviewer), `The ${kind.label} is ${kind.reviewers?.join(', ')}'s only`);
  need(takersOf(kind, review).includes(reviewer), `${plain(reviewer)} takes no ${kind.label}: the kit's review list (kit/${KIT_REVIEW}) names ${review.periodic.join(' and ')} under periodic`);
  const staffed = review.reviewers.map(name => [name, rosterWrapper(instance, name)]), unstaffed = staffed.find(([, found]) => !found.name);
  need(!unstaffed, `The reviewer ${unstaffed?.[0]} is not staffed (${unstaffed?.[1].gap})`);
  const id = state === 'review' ? boundary.runId : null, kept = linesOf(instance, kind), mine = id ? kept.filter(line => line.id === id && line.reviewer === reviewer) : [];
  const final = mine.find(line => FINAL.includes(line.outcome));
  need(!final, `${reviewer}'s ${kind.label} of ${id} is over (${final?.outcome})`);
  return { instance, review, product: boundary.productRoot, wrappers: Object.fromEntries(staffed.map(([name, found]) => [name, found.name])), opened: id ? reviewersOf(boundary) : null, id, kept, mine };
}

function render({ kind, reviewer, id, attempt, interval, tickets, diff, product, rules, adrs, protocol, reading, retryReason }) {
  const outside = kind === KINDS.outside;
  const ticketText = tickets.map(item => [`### ${item.id}: ${plain(item.title)}`,
    ...(item.runs.length ? [`Committed as ${item.shas.join(', ')} (run ${item.runs.join(', ')})`, `Goal: ${plain(item.goal)}`, 'Acceptance:', lines(item.acceptance.map(plain))]
      : [`Committed as ${item.shas.join(', ')}, outside the kit: no ticket states its goal or acceptance; judge the change by the rules`]),
    ...(outside ? [`Review: required (${item.because.length ? item.because.map(entry => `${entry.trigger ?? `declared ${plain(entry.declared)}`} on ${plain(entry.path)}`).join(', ') : 'no archived batch has frozen the review list yet, so every commit goes to each reviewer asked'})`] : []),
    `Files to open with your Read tool, every one, as they stand now, and to report in filesRead. ${OPEN_RULE}:`, toOpen(product, item, 'deleted since'),
    ...(outside ? [`Changed paths of the commit: ${item.changedPaths.join(', ')}`] : [])].join('\n')).join('\n\n');
  return bounded([heading(kind, reviewer, id, attempt),
    outside ? `You review as ${reviewer} commits made on the product outside the kit's batches: no ticket froze them and no batch review read them. Each commit's diff is below, after the commits; this brief holds no verification output. The diff shows what a commit changed; the rules are judged on the files as they stand now, so open every file listed. You write nothing in the product and run no shell command. Follow the protocol.`
      : `You review as ${reviewer} what the team committed since your last periodic review (one every ${interval} committed tickets), less what a triggered review of yours passed. This brief holds no diff and no verification output: open the files. You write nothing in the product and run no shell command. Follow the protocol.`,
    ...(retryReason ? ['## Why you are dispatched again', `Your earlier attempt was refused by the kit: ${retryReason}. This attempt is the last one.`] : []),
    '## Protocol', protocol.trim(), "## Your wrapper's reading list", reading, outside ? '## Commits made outside the kit' : '## Committed tickets', ticketText, ...(outside ? ['## Diff of each commit, against its first parent', diff] : []),
    '## Rules to check, for each ticket: pass, fail or not-checked, with file and line', lines(rules.map(rule => `${rule.id}: ${rule.text}`)),
    '## ADRs to check the change against', adrs.length ? lines(adrs) : 'None listed.',
    '## Report', 'Return your report as JSON in this shape; return it as the last fenced json block of your final message.',
    fenced(JSON.stringify(REPORT(reviewer, '<the briefDigest below>'), null, 2), 'json')]);
}

// The reviewers this review still waits for; with none, it is over and the boundary closes. A periodic review waits for each
// reviewer still due, an outside review for each reviewer with no outcome under its id.
function stillOf(kind, instance, review, id) {
  const reviewers = takersOf(kind, review);
  return kind.untilDue ? periodicDue({ instance, reviewers }).due.map(entry => entry.reviewer)
    : reviewers.filter(reviewer => !linesOf(instance, kind).some(line => line.id === id && line.reviewer === reviewer && FINAL.includes(line.outcome)));
}
function closeIfOver(kind, instance, review, id) {
  const still = stillOf(kind, instance, review, id);
  if (!still.length && readBoundary(instance)?.periodic) closeBoundary({ teamRoot: instance, periodic: true });
  return still;
}
const afterwards = (kind, still) => still.length ? `Still ${kind.still}: ${still.join(', ')}; brief with: rw-batch.mjs ${kind.name}-brief${by(kind, '<reviewer>')} --instance <instance-root>` : `The ${kind.label} is over; the next batch may open`;

// The commits made outside the kit that this reviewer's accepted outside reviews have not judged, with those the PM names:
// each must be a commit of the product's current branch that the kit did not make in a batch.
function outsideScope(instance, product, reviewer, named) {
  const kit = new Set(committedOf(instance).filter(entry => entry.runId).map(entry => entry.sha));
  const shas = named.map(given => {
    need(/^[0-9a-f]{7,40}$/i.test(given), `${plain(given)} is not a commit id; name a commit by its hexadecimal id`);
    const sha = git(product, 'rev-parse', '--verify', '-q', `${given}^{commit}`)?.trim();
    need(SHA.test(sha ?? ''), `${plain(given)} names no commit of the product repository`);
    need(!kit.has(sha), `${sha.slice(0, 8)} was committed by the kit in a batch; its review is the batch's, and the periodic one's`);
    need(gitRun(product, ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 0, `${sha.slice(0, 8)} is not on the branch the product is on`);
    return sha;
  });
  const { judged } = outsideJudged(instance, reviewer), before = beforeReviewer(instance, product, reviewer);
  return [...new Set([...outsideOf(instance, kit).map(entry => entry.sha).filter(sha => !before.has(sha)), ...shas])].filter(sha => !judged.has(sha)).map(outsideEntry);
}

// A merge is diffed against its first parent on its own paths (--cc) only: the commits it merges are read apart.
function patchesOf(product, commits) {
  const failed = sha => `The diff of the commit ${sha.slice(0, 8)} could not be made, so no brief was; run the command again`;
  const patch = ({ sha, parents }, renames, paths) => {
    const run = gitRun(product, ['--literal-pathspecs', 'diff-tree', '--root', '--no-commit-id', '-r', '-p', '--no-color', '--no-ext-diff', '--no-textconv', renames, ...parents.slice(0, 1), sha, ...(paths.length ? ['--', ...paths] : [])]);
    need(run.status === 0 && !run.error, failed(sha));
    return cutContext(run.stdout);
  };
  const read = commits.map(commit => { const listed = git(product, 'rev-list', '--parents', '-n', '1', commit.sha); need(listed, failed(commit.sha)); return { ...commit, parents: listed.trim().split(' ').slice(1) }; });
  const whole = read.map(commit => commit.parents.length > 1 ? `${commit.id}, a merge: shown against its first parent, on the paths it leaves unlike every parent\n${fenced(patch(commit, '-M', commit.paths), 'diff')}`
    : `${commit.id}\n${fenced(patch(commit, '-M', []), 'diff')}`).join('\n\n');
  return whole.length <= DIFF_CAP ? whole : overCap({ whole, files: read.flatMap(commit => commit.paths.map(path => ({ path: `${commit.id} ${path}`, diff: patch(commit, '--no-renames', [path]) }))) }, []);
}

// What a review of each kind reads, `scope`, and the commits it counts once it has an outcome, `counted`.
function periodicScope({ instance, kept, reviewer, interval, note }) {
  const pending = pendingOf(countedOf(instance), kept, reviewer), passed = new Map(), outside = outsideJudged(instance, reviewer).passed;
  need(pending.length >= interval, `No periodic review by ${reviewer} is due: ${pending.length} committed ticket(s) since its last, of ${interval} (${note})`);
  return { counted: pending.map(entry => entry.sha), scope: pending.filter(entry => {
    if (!entry.runId) return !outside.has(entry.sha);
    if (!passed.has(entry.runId)) passed.set(entry.runId, passedOf(instance, entry.runId, reviewer));
    return !passed.get(entry.runId).has(entry.ticket);
  }) };
}
const predating = (instance, reviewer) => baselineOf(instance, reviewer) ? `, or predates ${reviewer} and was not reviewed by it` : '';
function outsideScopeOf({ instance, product, reviewer, named, id }) {
  const scope = outsideScope(instance, product, reviewer, named);
  need(scope.length || id, `No commit made outside the kit is left for ${reviewer} to review: each one the kit knows of was judged by an accepted outside review of ${reviewer}, or recorded as not triggering it${predating(instance, reviewer)}. Name another with --commit <sha>`);
  return { counted: scope.map(entry => entry.sha), scope };
}
function scanScope({ instance, kept, reviewer, interval }) {
  const pending = pendingOf(countedOf(instance), kept, reviewer);
  need(pending.length >= interval, `No deepening scan is due: ${pending.length} committed ticket(s) since the last, of ${interval}`);
  return { counted: pending.map(entry => entry.sha), scope: pending };
}
// The deepening scan's count: the committed tickets no final scan line counted.
export function scanDue(instance) {
  const pending = pendingOf(countedOf(instance), linesOf(instance, KINDS.scan), SCANNER).length;
  return { interval: SCAN_INTERVAL, pending, due: pending >= SCAN_INTERVAL };
}

// The commits among these that only --commit brings.
function byHandOf(instance, product, reviewer, commits) {
  const found = outsideScope(instance, product, reviewer, []).map(entry => entry.sha);
  return commits.filter(sha => !found.includes(sha));
}
function filesOf(product, sha) {
  const names = git(product, 'diff-tree', '--root', '--cc', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', sha);
  need(names !== null, `Git could not list the files of ${sha}; no outcome was recorded. Run the command again`);
  return names.split('\0').filter(Boolean);
}
// `recordOnly`: a needed brief is not written; its commits are returned, with those only --commit brings.
function briefOf(kind, { teamRoot, instanceRoot, reviewer }, named = [], recordOnly = false) {
  try {
    const period = periodOf({ teamRoot, instanceRoot, reviewer }, kind), { instance, review, product, kept } = period, briefs = briefsOf(instance, kind, reviewer, period.id);
    const { value: interval, source: intervalSource, note } = kind.intervalOf(instance);
    const found = kind.scopeOf({ instance, product, reviewer, named, kept, interval, note, id: period.id }), { counted } = found;
    let { scope } = found;
    const id = period.id ?? `${kind.name}-${new Date().toISOString().replace(/[:.]/g, '-')}`, at = new Date().toISOString();
    const latest = briefs.at(-1), unjudged = latest && !period.mine.some(line => line.briefAttempt === latest.attempt), judgeFirst =
      `${reviewer}'s ${kind.name} brief ${latest?.attempt} has no judged transcript and no recorded no-answer; judge it first with: rw-batch.mjs ${kind.name}${by(kind, reviewer)} --transcript <agent-*.jsonl> --instance <instance-root>, or ${kind.name} --no-answer "<reason>"${by(kind, reviewer)} --instance <instance-root> if the dispatch left no transcript`;
    // ADR 0011, decision 4, as in a batch review: a brief whose pinned files changed, or one the earlier kit made, may be made again,
    // since its dispatch could not be judged.
    need(!unjudged || changedSince(product, latest).length || madeBefore(latest), judgeFirst);
    // No record but the brief itself holds a commit the PM named. One that left the branch, after an amend for example, is read
    // through the commit that replaced it: the kit finds that one itself, or the PM names it too.
    const missing = kind === KINDS.outside && latest ? latest.counted.filter(sha => !counted.includes(sha)) : [], gone = missing.filter(sha => gitRun(product, ['merge-base', '--is-ancestor', sha, 'HEAD']).status === 1);
    const dropped = missing.filter(sha => !gone.includes(sha)), lost = gone.filter(sha => (latest.byHand ?? latest.counted).includes(sha)), replaced = counted.filter(sha => latest && !latest.counted.includes(sha) && named.some(name => sha.startsWith(name)));
    need(!dropped.length, `${reviewer}'s brief ${latest?.attempt} of this review holds commits this call leaves out; brief it again with ${dropped.map(sha => `--commit ${sha}`).join(' ')}`);
    need(lost.length <= replaced.length, `${reviewer}'s brief ${latest?.attempt} of this review holds ${lost.join(', ')}, named by hand and no longer on the branch; brief it again with --commit <sha> for each commit that replaced one, or end this review with: rw-batch.mjs abort --instance <instance-root>`);
    const noBrief = (outcome, words, more = {}, first = '') => {
      need(!unjudged, judgeFirst);
      const line = append(instance, kind, { schemaVersion: 1, stage: kind.line, id, reviewer, attempt: 1, briefAttempt: null, briefDigest: null, interval, intervalSource, outcome, counted, scope: [],
        refusals: [], transcript: null, reportDigest: null, tokens: null, authorizedTokens: null, overrun: null, findings: [], ...(kind === KINDS.outside ? { passed: [] } : {}), ...more, at }, words);
      return { ...line, next: `${first}${afterwards(kind, closeIfOver(kind, instance, review, id))}` };
    };
    if (!scope.length) return noBrief('nothing-to-review', kind === KINDS.periodic ? `NOTHING TO REVIEW: the ${counted.length} committed ticket(s) since its last were passed by its triggered reviews`
      : `NOTHING TO REVIEW: every commit made outside the kit that the kit knows of was judged by its accepted outside reviews or recorded as not triggering it${predating(instance, reviewer)}`);
    // A commit made outside the kit that changes no file of its own is counted and has nothing to read. A merge's own files are
    // those it leaves unlike every parent (--cc): what its resolution brought; the commits it merges are listed apart.
    const listed = new Map(), changedOf = sha => listed.get(sha) ?? listed.set(sha, filesOf(product, sha)).get(sha);
    scope = scope.filter(entry => entry.runId || changedOf(entry.sha).length);
    if (!scope.length) return noBrief('nothing-to-review', `NOTHING TO REVIEW: the ${counted.length} ${kind.noun} counted change no file`);
    let decided = {}, notice, spotReview = () => {};
    const frozen = kind === KINDS.outside ? archivesOf(instance).map(run => readJSON(join(instance, ARCHIVE, run, 'batch.json'))).filter(record => intact(record, 'batch-open')).sort((a, b) => a.openedAt.localeCompare(b.openedAt)) : [];
    // Before the first batch nobody has audited the list and no sensitive path is declared, so no reviewer is spared a commit.
    if (kind === KINDS.outside && !frozen.length) notice = `Every commit is in this brief: no archived batch has frozen the review list or declared sensitive paths yet, so each reviewer asked reads every commit made outside the kit that it has not judged.`;
    if (frozen.length) {
      // Decision 10: no batch freezes the list here, so what it lost since the newest batch froze it is named for the owner, once
      // the call records something.
      const lost = triggerChanges(frozen.at(-1).review, review).removed;
      if (lost.length) spotReview = () => appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} ${kind.word} ${id} ${reviewer} REVIEW TRIGGERS REMOVED OR NARROWED since the newest batch (owner spot review): ${lost.slice(0, 20).map(plain).join(', ')}${lost.length > 20 ? `, ... (${lost.length} in all)` : ''}.\n`);
      // A path a batch froze as sensitive sends the commit that changes it to Security, as it sends a ticket granted it (decision 6).
      const sensitive = [...new Set(frozen.flatMap(record => record.sensitivePaths ?? []))];
      const triggers = scope.map(({ sha }) => {
        const paths = changedOf(sha), { required, because } = flagPaths(review, paths, sensitive.filter(guarded => paths.some(path => guards(guarded, path))).map(guarded => `sensitivePath:${guarded}`));
        return { sha, required, because };
      });
      const spared = triggers.filter(entry => !entry.required.includes(reviewer)).map(entry => entry.sha), some = (list, by) => `${list.slice(0, 10).join(by)}${list.length > 10 ? `${by}...` : ''}`;
      const why = `${spared.length} commit(s) made outside the kit change no path that the review list gives to ${reviewer}: ${some(spared.map(sha => `${sha.slice(0, 8)} (${changedOf(sha).slice(0, 3).map(plain).join(', ')}${changedOf(sha).length > 3 ? ', ...' : ''})`), '; ')}`;
      const later = review.periodic.includes(reviewer) ? `they stay in ${reviewer}'s periodic review` : `${reviewer} takes no periodic review, so no later review of its reads them`;
      decided = { triggers, reviewList: review.digest };
      scope = scope.filter(entry => !spared.includes(entry.sha));
      if (!scope.length) { spotReview(); return noBrief('not-triggered', `NOT TRIGGERED: no brief; the review list gives ${reviewer} no path of ${spared.length} commit(s) made outside the kit (${some(spared.map(sha => sha.slice(0, 8)), ', ')}); ${later}`,
        decided, `No brief was made for ${reviewer}, and it is not to be dispatched: ${why}. The kit recorded it in ${kind.file}; ${later}. `); }
      if (spared.length) notice = `Not in this brief: ${why}. The kit records it with this review; ${later}.`;
    }
    if (recordOnly) {
      const needed = scope.map(entry => entry.sha);
      return { needed, byName: byHandOf(instance, product, reviewer, needed) };
    }
    // One entry per ticket id; a ticket committed in two batches is read once, with both commits.
    const byTicket = new Map();
    for (const entry of scope) {
      const changedPaths = changedOf(entry.sha);
      need(changedPaths.length, `The commit ${entry.sha.slice(0, 8)} of ticket ${plain(entry.ticket)} cannot be read in the product repository`);
      const unsafe = changedPaths.filter(path => plain(path) !== path);
      need(!unsafe.length, `${entry.runId ? 'Ticket' : 'Commit'} ${plain(entry.ticket)} changed ${unsafe.slice(0, 5).map(path => JSON.stringify(path)).join(', ')}, a path holding a control character; it cannot be put in a brief`);
      const frozen = entry.runId ? readJSON(join(instance, ARCHIVE, entry.runId, 'batch.json')) : null, ticket = intact(frozen, 'batch-open') ? frozen.tickets.find(item => item.id === entry.ticket) : null;
      const title = entry.runId ? ticket?.title ?? '(the batch record cannot be read)' : (git(product, 'log', '-1', '--format=%s', entry.sha) ?? '').trim().slice(0, 200) || '(no subject)';
      const item = byTicket.get(entry.ticket) ?? { id: entry.ticket, title, goal: ticket?.goal ?? '', acceptance: ticket?.acceptance ?? [], runs: [], shas: [], changedPaths: [] };
      byTicket.set(entry.ticket, { ...item, runs: entry.runId ? [...item.runs, entry.runId] : item.runs, shas: [...item.shas, entry.sha], changedPaths: [...new Set([...item.changedPaths, ...changedPaths])] });
    }
    const tickets = [...byTicket.values()].map(item => ({ ...item, flaggedFiles: kind.readCoverage ? item.changedPaths : [], content: contentOf(product, item.changedPaths), links: linksOf(product, item.changedPaths),
      because: (decided.triggers ?? []).filter(entry => item.shas.includes(entry.sha)).flatMap(entry => entry.because.filter(cause => cause.reviewer === reviewer)) }));
    const diff = kind === KINDS.outside ? patchesOf(product, tickets.flatMap(item => item.shas.map(sha => ({ id: item.id, sha, paths: changedOf(sha) })))) : null;
    // Read before the boundary opens: a refusal here leaves no review open.
    const context = kind.contextOf?.(instance) ?? {};
    if (!period.id) reviewBoundary({ teamRoot: instance, runId: id, reviewers: period.wrappers, periodic: true });
    const refused = triedOf(kept, reviewer, counted).at(-1), retryReason = refused ? refused.refusals.map(item => `${item.code}: ${item.detail}`).join('; ') : null;
    const attempt = briefs.length + 1, rules = review.rules.filter(rule => rule.reviewer === reviewer);
    // The boundary holds the names the review was opened with, and the hook bounds no other.
    const wrapper = period.wrappers[reviewer], held = period.opened?.[reviewer];
    need(!period.id || held === wrapper, `The roster names ${reviewer}'s wrapper ${wrapper}, and the open review ${id} holds ${held ?? 'none'} for it: the write boundary would not bound ${wrapper}, so no brief was made. Restore ${held ? `the name ${held}` : 'the earlier staffing'} in the roster and its wrapper file, or end this review with: rw-batch.mjs abort --instance <instance-root>, and brief again, which opens a new review with the roster's names`);
    // A scan's report names lines of the product as it stood at its brief, which may lie outside the files the brief pins.
    const productHead = kind.recordsHead ? git(product, 'rev-parse', 'HEAD')?.trim() : null;
    need(!kind.recordsHead || SHA.test(productHead ?? ''), 'The commit the product is on cannot be read; no brief was made');
    const body = kind.render({ kind, instance, heading: heading(kind, reviewer, id, attempt), reviewer, id, attempt, interval, tickets, diff, product, productHead, rules, adrs: review.adrs.map(path => join(instance, path)),
      protocol: protocolOf(instance), reading: wrapperReading(instance, wrapper), retryReason, kept, ...context }), briefDigest = digest(body);
    const record = sealed({ schemaVersion: 1, stage: kind.briefStage, id, reviewer, wrapper, attempt, briefDigest, madeAt: at, interval, intervalSource, counted, ...(kind === KINDS.outside ? { byHand: byHandOf(instance, product, reviewer, counted) } : {}), ...(productHead ? { productHead } : {}),
      tickets: tickets.map(({ id: ticket, runs, shas, changedPaths, flaggedFiles, content, links }) => ({ id: ticket, runs, shas, changedPaths, flaggedFiles, content, links })),
      ruleIds: rules.map(rule => rule.id), adrs: review.adrs, ...decided, ...(retryReason ? { retryReason } : {}) });
    spotReview();
    const made = keepBrief(briefFileOf(instance, id, reviewer, attempt), body, briefDigest), path = join(instance, BRIEF_FILE(kind, reviewer));
    writeFileSync(`${path}.tmp`, JSON.stringify({ schemaVersion: 1, id, reviewer, entries: [...briefs, record] }, null, 2) + '\n'); renameSync(`${path}.tmp`, path);
    return { ...made, record, ...(notice ? { notice } : {}) };
  } catch (error) { return refuse(kind, error); }
}
export const periodicBrief = options => briefOf(KINDS.periodic, options);
// `commits`: commit ids the PM names, such as those made before the first batch, which no batch record names.
export const outsideBrief = ({ commits = [], recordOnly = false, ...options }) => briefOf(KINDS.outside, options, commits, recordOnly);
// Whom an open outside review waits for, and the commits it holds.
export function outsideOpen(instance, id) {
  const kind = KINDS.outside, kept = [...linesOf(instance, kind).filter(line => line.id === id), ...loadReview({ instance }).reviewers.flatMap(reviewer => briefsOf(instance, kind, reviewer, id))];
  return { waits: waitsOf(kind, instance, id), commits: kept.flatMap(entry => entry.counted) };
}
export const completeOutsideLedger = (instance, id) => completeLedger(instance, KINDS.outside, id);
export const scanBrief = options => briefOf(KINDS.scan, { ...options, reviewer: SCANNER });

// The open review and this reviewer's latest brief, which no line has judged yet.
function judging(options, kind) {
  const period = periodOf(options, kind), { reviewer } = options;
  need(period.id, `No ${kind.label} is open; make ${reviewer}'s brief first with: rw-batch.mjs ${kind.name}-brief${by(kind, reviewer)} --instance <instance-root>`);
  const brief = briefsOf(period.instance, kind, reviewer, period.id).at(-1);
  need(brief, `${reviewer} has no brief for ${period.id}; make one with: rw-batch.mjs ${kind.name}-brief${by(kind, reviewer)} --instance <instance-root>`);
  need(brief.attempt > (period.mine.at(-1)?.briefAttempt ?? 0), `${reviewer}'s last ${kind.name} brief was already judged; brief again with: rw-batch.mjs ${kind.name}-brief${by(kind, reviewer)} --instance <instance-root>, and dispatch the reviewer once more`);
  return { ...period, brief };
}

// Records one judgment; the second failed attempt is final, not obtained. `meter` is measure-spawn.mjs --json, or absent.
function record(kind, { instance, review, id, kept, brief }, reviewer, judged, meter) {
  const attempt = triedOf(kept, reviewer, brief.counted).length + 1, outcome = !judged.refusals.length ? 'accepted' : attempt >= ATTEMPTS ? 'not-obtained' : 'refused', at = new Date().toISOString();
  const real = file => { try { return realpathSync(file); } catch { return null; } };
  const row = judged.transcript && Array.isArray(meter?.subagents) ? meter.subagents.find(candidate => !candidate?.workflowRunId && candidate?.agentType === brief.wrapper
    && typeof candidate.file === 'string' && real(candidate.file) === judged.transcript.file && Number.isSafeInteger(candidate.harnessEq)) : null;
  const limit = readJSON(join(instance, MODE_FILE))?.limits?.authorizationPerReviewerCall, authorizedTokens = Number.isSafeInteger(limit) ? limit : null, tokens = row?.harnessEq ?? null;
  const shasOf = ticket => brief.tickets.find(item => item.id === ticket)?.shas ?? [];
  const findings = outcome !== 'accepted' ? [] : judged.tickets.filter(item => item.verdict === 'rejected' || item.item === 'AMBER')
    .map(item => ({ ticket: item.id, shas: shasOf(item.id), verdict: item.item, fails: item.fails, finding: item.finding, ...(item.fix !== undefined ? { fix: item.fix, control: item.control } : {}) }));
  // An outside line names the commits its reviewer passed: that reviewer's later periodic review leaves them out of its scope.
  const passed = outcome !== 'accepted' ? [] : judged.tickets.filter(item => item.verdict === 'passed').flatMap(item => shasOf(item.id));
  const line = { schemaVersion: 1, stage: kind.line, id, reviewer, attempt, briefAttempt: brief.attempt, briefDigest: brief.briefDigest, interval: brief.interval, intervalSource: brief.intervalSource, outcome,
    counted: brief.counted, scope: brief.tickets.map(item => ({ ticket: item.id, runs: item.runs, shas: item.shas })), refusals: judged.refusals, transcript: judged.transcript ?? null,
    reportDigest: judged.reportDigest ?? null, tokens, authorizedTokens, overrun: tokens === null || authorizedTokens === null ? null : tokens > authorizedTokens, findings,
    ...(kind === KINDS.outside ? { passed, ...(brief.triggers ? { triggers: brief.triggers, reviewList: brief.reviewList } : {}) } : {}),
    ...(kind.derive ? (outcome === 'accepted' ? judged.scan : { result: null, candidates: [] }) : {}), at };
  const codes = judged.refusals.map(item => item.code).join(', '), cost = tokens === null ? '' : `; ${tokens} token(s) of ${authorizedTokens ?? 'no'} authorized${line.overrun ? ', over' : ''}`;
  const recorded = append(instance, kind, line, { accepted: kind.said ? `ACCEPTED (attempt ${line.attempt}): ${kind.said(line)}${cost}; nothing is held` : `ACCEPTED (attempt ${line.attempt}): ${brief.tickets.length} ${kind.noun} reviewed, ${findings.length ? `${findings.length} finding(s) for the PM to file as tickets: ${findings.map(item => `${item.ticket} ${item.verdict}${item.fails.length ? ` (${item.fails.join(', ')})` : ''}`).join(', ')}` : 'no finding'}${cost}; nothing is held`,
    refused: `REFUSED (attempt ${line.attempt}): ${codes}${cost}`,
    'not-obtained': `NOT OBTAINED (attempt ${line.attempt}): ${codes}${cost}; reported to the owner; the next batch is not stopped` }[outcome]);
  const reason = judged.refusals.map(item => `${item.code}: ${item.detail}`).join('; ');
  if (outcome === 'refused') return { ...recorded, next: `The report was refused (${reason}). Brief ${reviewer} again with: rw-batch.mjs ${kind.name}-brief${by(kind, reviewer)} --instance <instance-root>, and dispatch it once more with that brief ${AS_NEW}` };
  const still = closeIfOver(kind, instance, review, id);
  return { ...recorded, next: `${outcome === 'not-obtained' ? `The ${kind.label} by ${reviewer} was not obtained: report it to the owner. ` : findings.length ? 'File each finding as a ticket. ' : line.candidates?.length ? 'Decide on each candidate. ' : ''}${afterwards(kind, still)}` };
}

function judgeOf(kind, { teamRoot, instanceRoot, reviewer, transcript, report: given, meter, projectsRoot = projectsOf() }) {
  try {
    const context = judging({ teamRoot, instanceRoot, reviewer }, kind), { brief, product, id, kept } = context;
    const briefFile = briefFileOf(context.instance, id, reviewer, brief.attempt), title = heading(kind, reviewer, id, brief.attempt);
    let text, file; try { text = readFileSync(transcript, 'utf8'); file = realpathSync(transcript); } catch { need(false, `${plain(transcript)} cannot be read; nothing was recorded`); }
    const fileDigest = bytesDigest(text);
    need(!kept.some(line => line.id === id && line.transcript?.digest === fileDigest), 'This transcript was already judged; nothing was recorded');
    judgeFirst({ projectsRoot, wrapper: brief.wrapper, heading: title, briefFile, since: brief.madeAt, file, reviewer, command: kind.name });
    const moved = changedSince(product, brief);
    need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since the brief; brief again with: rw-batch.mjs ${kind.name}-brief${by(kind, reviewer)} --instance <instance-root>`);
    const evidence = evidenceOf({ transcript, text, projectsRoot, wrapper: brief.wrapper, reviewer, heading: title, briefFile, brief, product });
    const refusals = [...evidence.refusals];
    if (evidence.report && given !== undefined && digest(given) !== digest(evidence.report)) refusals.push({ code: 'REVIEW_REPORT_MISMATCH', detail: 'The report file given is not the last report the transcript holds' });
    const derived = evidence.report ? (kind.derive ?? derive)(evidence.report, brief, reviewer, product) : { refusals: [], tickets: [] };
    return record(kind, context, reviewer, { refusals: [...refusals, ...derived.refusals], tickets: derived.tickets, scan: derived.scan,
      transcript: { file: evidence.file, digest: fileDigest, agentType: evidence.agentType }, reportDigest: evidence.report ? digest(evidence.report) : null }, meter);
  } catch (error) { return refuse(kind, error); }
}
export const judgePeriodic = options => judgeOf(KINDS.periodic, options);
export const judgeOutside = options => judgeOf(KINDS.outside, options);
export const judgeScan = options => judgeOf(KINDS.scan, { ...options, reviewer: SCANNER });

function noAnswerOf(kind, { teamRoot, instanceRoot, reviewer, reason, projectsRoot = projectsOf() }) {
  try {
    need(said(reason), 'Give the reason there is no answer');
    const context = judging({ teamRoot, instanceRoot, reviewer }, kind), { brief, id } = context;
    const stopped = judgeFirst({ projectsRoot, wrapper: brief.wrapper, heading: heading(kind, reviewer, id, brief.attempt), briefFile: briefFileOf(context.instance, id, reviewer, brief.attempt), since: brief.madeAt, reviewer, command: kind.name, reportless: true });
    return record(kind, context, reviewer, { refusals: [{ code: 'REVIEW_NO_ANSWER', detail: said(reason) }], tickets: [], transcript: stopped && { ...stopped, agentType: brief.wrapper } });
  } catch (error) { return refuse(kind, error); }
}
export const recordPeriodicNoAnswer = options => noAnswerOf(KINDS.periodic, options);
export const recordOutsideNoAnswer = options => noAnswerOf(KINDS.outside, options);
export const recordScanNoAnswer = options => noAnswerOf(KINDS.scan, { ...options, reviewer: SCANNER });
