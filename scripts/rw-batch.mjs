#!/usr/bin/env node
// The batch commands of a standing Router/Worker team (ADR 0010, decisions 8 to 12).
// before BATCH.json --instance <instance-root> [--start-as-is] [--receipt]
//   Checks and freezes the tickets, checks the product repository, computes the ceiling, takes the lock and
//   opens the write boundary. Prints the batch record and writes rw-batch-launch.js, the engine with the record's `args`
//   in it. --receipt prints only the run id, the record's digest and path, what the PM tells the owner, the launch
//   script's path, whether a live smoke is on record for this kit and Claude Code (rw-smoke.mjs), and the next step.
// BATCH.json: {"tickets": [{"id", "title", "goal", "acceptance": [...], "paths": [...], "estimate": {"execTokens", "checkTokens", "reworkTokens", "outputTokens"}, "size": "S" | "M" | "L"}],
//              "verificationCommands": [...], "sensitivePaths": [...], "nextLifecycleNumber"?: n, "runId"?, "date"?}
// abort --instance <instance-root> [--not-closed "<reason: one line, at most 200 characters>"]
//   Clears a batch that will not be run, or what a "before" that died left behind. Also ends a review; the periodic review a
//   smoke batch ran beside stays open, and a second abort ends it. A batch that
//   "after" closed is archived; each ticket flagged for review that no review passed is saved as a patch under
//   reviews/held/<run id>/ and taken out of the work tree, then the rest is saved as left --run <run id> does (`left` in the output).
//   Exit 2 when left refused or a ticket's work is still in the tree: standard error gives the left command to run. A batch "after" has not closed is refused while a ticket's work is in the
//   product tree: run after first, or give --not-closed: that work then stays there, unsaved, and the output names it per ticket.
// left --instance <instance-root> [--run <run id>]
//   For an archived batch (the newest by default), as abort does itself: saves the work each ticket left in the product work tree as a patch
//   under left/<run id>/, takes it out of the tree and prints the resume of each. Exit 2 when refused or a ticket is left.
// after RESULT.json --instance <instance-root> [--receipt]
//   RESULT.json is the engine's return, or the harness's task output file that holds it under `result`. Matches it against the frozen batch, compares the product with the
//   tickets' paths, closes the write boundary, releases the lock and plans the commits. Exit 2 when in review, the result of
//   every batch with a ticket to commit: the code reviewer judges each. Go on with review-brief for each reviewer `next` names.
//   --receipt prints what the PM decides from, with the paths of the record and of the return, in fewer bytes: the
//   engine's halt, budget and Guardian verdict, every finding and `next`, each ticket's status and reviewers, the
//   commits planned and the verification, without digests and with paths counted.
// close RESULT.json --instance <instance-root> --observer "<who>" --coverage <attended|partial|unknown> [--q3 "<event>" ...] [--q4 "<event>" ...] [--notes "<text>"] [--session <session-dir>] [--pass-amber] [--past <step>:<digest8> ...]
//   Runs after, attest, reconcile-run.mjs and each review-brief as the commands they are, skips what the records show as done, and ends with the prompts to
//   dispatch. Stops where a record needs the PM, exit 2, and at a failure, with that step's exit. Each --past goes on past the stop it names. Logs: .rw-chain/<run id>/.
// finish --run <run id> --instance <instance-root> --session <session-dir> [--review <reviewer>=<agent id> ...] [--not-verified "<reason>"] [--pass-amber] [--past <step>:<digest8> ...] [--pushed <remote>/<branch>] [--pipeline passed|failed] [--merged [<ref>] [--note "<text>"]]
//   Runs review for each agent named, resolve, commit, measure-spawn.mjs and settle in the same way, once every step of close is done. Same stops, exits and logs.
//   Closes the open lifecycle entry of each reviewer call named with --review, its tokens measured from the agent's record; names one it could not close, with the command.
//   Then runs deliver for what --pushed, --pipeline and --merged say has happened. A failed pipeline is recorded and stops it, exit 2. It never pushes, waits or merges.
// settle METER.json --instance <instance-root> [--run <run id>] [--receipt]
//   METER.json is `measure-spawn.mjs <session-dir> --json`. Sets each ticket's measured usage against its
//   authorization, for the batch that after closed or for an archived one. Exit 2 when it is in review.
//   The next "before" is refused until the batch is settled. Both forms print, beside the record, `monitoring`: the status
//   of the PM's attestation of the run, as the monitoring command below gives it; this one also prints `reviewRoutes`, who
//   answered each review. --receipt prints the record
//   without each ticket's journal, ledger and settlement (`ticketRecords`), and the path of the record.
// settle --not-metered "<reason: one line, at most 200 characters>" --instance <instance-root> [--run <run id>] [--receipt]
//   Marks a batch whose usage cannot be measured, with the reason, in the place of its settlement.
// deliver --instance <instance-root> --run <run id> --state <pushed|pipeline-passed|pipeline-failed|merged|abandoned> [--ref <branch or merge request>] [--note "<text>"] [--after <digest8|none>]
//   Records a step of an archived batch's delivery in batches/<run id>/delivery.jsonl. pushed (--ref <remote>/<branch>) and merged are
//   checked against the remote-tracking refs, read only, merged also as a rebase or squash merge; a pipeline's result, and a merge
//   the kit cannot match (--ref and --note required), is the PM's statement. The next "before" is refused
//   while the newest settled batch that committed is neither merged nor abandoned (--note required).
//   --after names the last record the caller read, by the start of its digest, or none: another one by now is a refusal.
//   With it, a push after a failed pipeline must hold another commit than the push that failed.
// review-brief --reviewer <reviewer> --instance <instance-root> [--ticket <id> ...]
//   For a batch in review: runs the confirmed verification commands, prints the reviewer's brief and records it,
//   sealed, in rw-batch-review-<reviewer>.json. --ticket adds an elective review, which binds like a required one.
//   With the external reviewer on for the batch, it writes the lifecycle entry of a call that reviewer answered. For an internal
//   call standard error names the entry the call needs and the command that opens it.
// review --reviewer <reviewer> --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [REPORT.json]
//   Judges the reviewer's report from its own session transcript and records the verdict in rw-batch-reviews.json.
//   --agent takes the agent id the Agent tool returned in the place of the file: <projects>/*/*/subagents/agent-<id>.jsonl, exactly one.
//   An accepted report is sealed as provisional (ADR 0012); resolve finalizes it. Exit 0 when the report is accepted
//   (its tickets passed or rejected), 2 when it is refused or the review not obtained.
//   On an objected review, judges the reviewer's second answer once, from the same transcript, and finalizes the review;
//   --accept <id> (repeatable) accepts a contested finding the answer kept or left unanswered, or a HIGH finding first raised in it;
//   any other of them goes to the owner.
// review --object OBJECTION.json --reviewer <reviewer> --instance <instance-root>
//   Objects once to HIGH findings of a provisional review and prints the message to send to the same reviewer agent.
//   When the first answer came from the external reviewer, the kit sends the message on that reviewer's thread itself.
// review --reviewer <reviewer> --instance <instance-root> [--accept <id> ...]
//   With no transcript: judges the external reviewer's second answer as the objection settled it, and finalizes the review.
// review --no-answer "<reason>" --reviewer <reviewer> --instance <instance-root> [--accept <id> ...]
//   Records an attempt that brought no answer. A second failed attempt means the review was not obtained. On an objected
//   review: no second answer came, and each contested finding not named with --accept goes to the owner. Refused while the
//   reviewer's transcript holds a valid second answer.
// resolve --instance <instance-root> [--read <digest8>]
//   Once every reviewer is judged: saves each ticket a review rejected or could not judge as a patch under
//   reviews/held/<run id>/, removes it from the work tree, runs the verification commands again when a later ticket
//   is still to be committed, and holds the rest if they fail. Ends the review. Exit 2 when a ticket is held.
//   --read names the verdicts the caller read, as finish gives it: another set by now is a refusal.
// commit --instance <instance-root> [--not-verified "<reason>"]
//   One commit per ticket that passed, on the batch's branch, then archives the batch under batches/<run id>/.
//   Refuses a tree the kit did not verify (commit.json's verification.committedTree) unless --not-verified gives the PM's
//   reason, which the record keeps; refuses --not-verified for any other tree. A reviewed batch commits what its resolution kept.
// periodic-brief --reviewer <reviewer> --instance <instance-root>
//   Between batches, when the reviewer's periodic review is due (ADR 0011, decision 7): prints and records its brief over
//   the tickets committed since its last periodic review that no triggered review of its passed. Enters the review state.
//   Material over one call's room is made in parts (reference/other-reviews.md, "A review in parts"): prints the parts and one
//   prompt for each part with no outcome. The parts of one reviewer may be dispatched together.
// periodic --reviewer <reviewer> [--part <k>] --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]
//   Judges the periodic report like a batch review and appends it to reviews/periodic.jsonl; holds nothing. Exit 0 when
//   accepted, 2 when refused or not obtained. --meter (measure-spawn.mjs --json) records the call's tokens.
//   --part names the part judged, and is required only when the review is in parts.
// periodic --no-answer "<reason>" --reviewer <reviewer> [--part <k>] --instance <instance-root>
//   Records an attempt that brought no answer: no transcript carries the brief, or each that does holds no report; the kit reads
//   them and refuses otherwise. Not obtained twice is reported to the owner and stops no batch.
// outside-brief [--reviewer <reviewer>] --instance <instance-root> [--commit <sha> ...]
//   Between batches (ADR 0011, amendments of 2026-12-01 and 2026-12-02): prints and records one brief, each commit's diff in it, over
//   the commits made on the product outside the kit that no accepted outside review of the reviewer judged and whose paths the review
//   list gives to the reviewer (every one before the first batch): those the batch records name, those since the newest batch, and each one --commit names (a commit made
//   before the first batch). Enters the review state. When no commit triggers the reviewer, makes no brief: records the commits as
//   not triggering it and prints that record. They count toward the periodic review.
//   Without --reviewer, while an outside review is open: records each reviewer that has nothing to review and prints the command of
//   each other one; makes no brief.
// outside --reviewer <reviewer> --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]
// outside --no-answer "<reason>" --reviewer <reviewer> --instance <instance-root>
//   Judges it like a periodic review and appends it to reviews/outside.jsonl; holds nothing.
// scan-brief --instance <instance-root>
//   Between batches, when the deepening scan is due, every 50 committed tickets (ADR 0011, amendment of 2026-12-15): prints and
//   records the Architect's brief over the modules the tickets since the last scan changed, with the kit's method excerpt
//   (config/router-worker/scan-method.md). Enters the review state. A due scan holds no batch; settle names it.
// scan --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]
// scan --no-answer "<reason>" --instance <instance-root>
//   Judges the Architect's report like a periodic one, checks each candidate (at most 5, every field, a location that
//   exists at the brief's commit) and appends it to reviews/scan.jsonl; holds nothing.
// scan-decide --instance <instance-root> --scan <scan id> --candidate C-<n> --outcome queued|rejected|shelved --reason "<why>"
//   Records the PM's decision on a candidate of an accepted scan in reviews/scan-decisions.jsonl; a later one on the same candidate
//   replaces it. queued also prints the ticket content to complete: title, goal, acceptance and `origin`. A ticket with an origin
//   is reviewed by the Architect on every path it changes; before refuses one whose candidate is not queued, and a fourth ticket of a scan.
// amber-decide --instance <instance-root> --run <run id> --reviewer <reviewer> --ticket <id> --outcome acted|declined --reason "<why>"
//   Records the PM's decision on an AMBER concern that --pass-amber of close or finish passed, in reviews/amber-concerns.jsonl; a later one replaces it.
// amber-decide --instance <instance-root> --list
//   Read only: the concerns with no decision.
// plan-check DRAFT.json --instance <instance-root>   (the draft may also come last)
//   Runs every check of before that needs only the draft, the team's profiles and the kit, and those for an open escalation and an unfinished review (batch-draft.mjs), and the plan checks of profiles/plan-checks.json (batch-reference.md, "Plan checks"), and prints each
//   rule's mode, whether it applied and its findings, `briefs`, the length of each ticket's briefs against the limit, and `review`, the estimate of each reviewer call the draft needs. Writes nothing. Its own exit codes, a contract: 0 no finding or hints
//   only, 1 a rule in refuse mode found something (each on stderr as "PLAN_CHECK_REFUSED <rule> <ticket>: ...") or before would refuse the draft (each on stderr as before's code and reason, "BATCH_REFUSED ..."), 2 wrong arguments, a draft that cannot be read or a malformed configuration.
// attest ATTESTATION.json --instance <instance-root> --observer "<who>" --coverage <attended|partial|unknown> [--q3 "<event>" ...] [--q4 "<event>" ...] [--notes "<text>"] [--run <run id>]
//   Writes the PM's attestation of the run for reconcile-run.mjs --monitoring: the run id and the interval, from before to after, from
//   the batch's records (the open batch once after closed it, or the archived batch --run names); the rest is the PM's word. Refuses,
//   writing nothing, what the reconciler would refuse.
// monitoring --instance <instance-root>
//   Read only: the newest 10 archived batches, each with the status of the PM's attestation of its run (reconcile-run.mjs
//   --monitoring): complete, partial, or missing when no one attested it. Missing never means that no stop occurred.
// status --instance <instance-root> [--run <run id>] [--json]
//   Read only: a batch's run id and its status in four lines, from its sealed records: each ticket's outcome, whether the committed tree was
//   verified, whether the batch is settled and metered, and what it committed with the last step of its delivery. The batch named, or the latest: the one still open,
//   else the archived batch opened last. A part whose record is missing or damaged reads unknown, with the reason. --json prints the data.
// Where a command names a step only the owner can run, it records an owner to-do and prints that as `ownerTodo`, outside every sealed record.
// No model or network. Exit 0 done and clean, 2 refused or in review (a refusal prints `errors`), 1 usage; plan-check has its own codes, above.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abortAndSave } from '../src/router-worker/batch-abort-left.mjs';
import { draftRefusals } from '../src/router-worker/batch-draft.mjs';
import { methodsNotice } from '../src/router-worker/batch-form.mjs';
import { BATCH_FILE, LAUNCH_FILE, AFTER_FILE, RETURN_FILE, SETTLE_FILE, ARCHIVE } from '../src/router-worker/batch-files.mjs';
import { beforeBatch } from '../src/router-worker/batch.mjs';
import { commitBatch } from '../src/router-worker/batch-commit.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { afterReceipt, settleReceipt, reviewRoutes } from '../src/router-worker/receipts.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { ownerStepsOf } from '../src/router-worker/owner-step.mjs';
import { settledStepsOf } from '../src/router-worker/settle-owner-steps.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { kitReviewers } from '../src/router-worker/review-triggers.mjs';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { judgeReview, recordNoAnswer } from '../src/router-worker/review-judge.mjs';
import { agentTranscript } from '../src/router-worker/agent-transcript.mjs';
import { resolveBatch } from '../src/router-worker/review-resolve.mjs';
import { objectExternal, judgeExternalSecond, externalReview } from '../src/router-worker/review-external.mjs';
import { saveLeftWork } from '../src/router-worker/batch-left.mjs';
import { decideConcern, listConcerns } from '../src/router-worker/amber-concerns.mjs';
import { decideCandidate } from '../src/router-worker/scan-decisions.mjs';
import { loadPlanChecks, runPlanChecks, refusedLines, hintLines, draftReadable, REFUSED } from '../src/router-worker/plan-checks.mjs';
import { periodicBrief, judgePeriodic, recordPeriodicNoAnswer, outsideBrief, judgeOutside, recordOutsideNoAnswer, scanBrief, judgeScan, recordScanNoAnswer } from '../src/router-worker/review-periodic.mjs';
import { outsideRest } from '../src/router-worker/review-outside-rest.mjs';
import { monitoringOf, archivedMonitoring, MEANING } from '../src/router-worker/monitoring.mjs';
import { writeAttestation } from '../src/router-worker/attest.mjs';
import { runClose } from '../src/router-worker/chain-run.mjs';
import { runFinish } from '../src/router-worker/chain-finish.mjs';
import { readStatus } from '../src/router-worker/batch-status.mjs';
import { smokeFor, smokeLine } from '../src/router-worker/smoke-evidence.mjs';
import { canSleep } from '../src/router-worker/host-awake.mjs';
import { engineReturn } from '../src/loop/task-output.mjs';

// Printed beside a settlement, not sealed in it: the PM may attest the run after settling it.
const attested = (record, root) => record.errors ? record : { ...record, monitoring: (m => ({ ...m, meaning: MEANING[m.status] }))(monitoringOf(resolve(root), record.runId)) };
const print = result => { if (result.errors) { console.error(JSON.stringify(result)); process.exitCode = 2; } else process.stdout.write(JSON.stringify(result, null, 2) + '\n'); };
// A pipe may take the text later than the write returns: leave once it has it all. A reader that left is no failure.
process.stdout.on('error', error => { if (error.code !== 'EPIPE') console.error(`${process.argv[2]} could not write its output: ${error.code}`); process.exit(error.code === 'EPIPE' ? process.exitCode ?? 0 : 1); });
async function leave(code = process.exitCode) {
  process.exitCode = code;
  await Promise.all([process.stdout, process.stderr].map(stream => new Promise(written => stream.write('', written))));
  process.exit(code);
}
// --receipt is the last word of a command that takes it.
const receiptAsked = argv => argv.at(-1) === '--receipt' ? [argv.slice(0, -1), true] : [argv, false];
// A settlement is kept with its batch: in the archive once the batch is there.
const settledAs = (record, root, short) => { if (!short || record.errors) return record; const archived = join(resolve(root), ARCHIVE, record.runId, 'settlement.json'); return settleReceipt(record, existsSync(archived) ? archived : join(resolve(root), SETTLE_FILE)); };
const usage = () => 'usage:node scripts/rw-batch.mjs before BATCH.json --instance <instance-root> [--start-as-is] [--receipt]\n       node scripts/rw-batch.mjs after RESULT.json --instance <instance-root> [--receipt]\n       node scripts/rw-batch.mjs close RESULT.json --instance <instance-root> --observer "<who>" --coverage <attended|partial|unknown> [--q3 "<event>" ...] [--q4 "<event>" ...] [--notes "<text>"] [--session <session-dir>] [--pass-amber] [--past <step>:<digest8> ...]\n       node scripts/rw-batch.mjs finish --run <run id> --instance <instance-root> --session <session-dir> [--review <reviewer>=<agent id> ...] [--not-verified "<reason>"] [--pass-amber] [--past <step>:<digest8> ...] [--pushed <remote>/<branch>] [--pipeline passed|failed] [--merged [<ref>] [--note "<text>"]]\n       node scripts/rw-batch.mjs settle METER.json --instance <instance-root> [--run <run id>] [--receipt]\n       node scripts/rw-batch.mjs settle --not-metered "<reason: one line, at most 200 characters>" --instance <instance-root> [--run <run id>] [--receipt]\n       node scripts/rw-batch.mjs deliver --instance <instance-root> --run <run id> --state <pushed|pipeline-passed|pipeline-failed|merged|abandoned> [--ref <branch or merge request>] [--note "<text>"] [--after <digest8|none>]\n       node scripts/rw-batch.mjs review-brief --reviewer <REVIEWERS> --instance <instance-root> [--ticket <id> ...] [--dispatch]\n       node scripts/rw-batch.mjs review --reviewer <REVIEWERS> --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--accept <id> ...] [REPORT.json]\n       node scripts/rw-batch.mjs review --object OBJECTION.json --reviewer <REVIEWERS> --instance <instance-root>\n       node scripts/rw-batch.mjs review --no-answer "<reason>" --reviewer <REVIEWERS> --instance <instance-root> [--accept <id> ...]\n       node scripts/rw-batch.mjs resolve --instance <instance-root> [--read <digest8>]\n       node scripts/rw-batch.mjs commit --instance <instance-root> [--not-verified "<reason>"]\n       node scripts/rw-batch.mjs periodic-brief --reviewer <REVIEWERS> --instance <instance-root>\n       node scripts/rw-batch.mjs periodic --reviewer <REVIEWERS> [--part <k>] --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]\n       node scripts/rw-batch.mjs periodic --no-answer "<reason>" --reviewer <REVIEWERS> [--part <k>] --instance <instance-root>\n       node scripts/rw-batch.mjs outside-brief [--reviewer <REVIEWERS>] --instance <instance-root> [--commit <sha> ...]\n       node scripts/rw-batch.mjs outside --reviewer <REVIEWERS> --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]\n       node scripts/rw-batch.mjs outside --no-answer "<reason>" --reviewer <REVIEWERS> --instance <instance-root>\n       node scripts/rw-batch.mjs scan-brief --instance <instance-root>\n       node scripts/rw-batch.mjs scan --transcript <agent-*.jsonl> | --agent <agent id> --instance <instance-root> [--meter METER.json] [REPORT.json]\n       node scripts/rw-batch.mjs scan --no-answer "<reason>" --instance <instance-root>\n       node scripts/rw-batch.mjs scan-decide --instance <instance-root> --scan <scan id> --candidate C-<n> --outcome queued|rejected|shelved --reason "<why>"\n       node scripts/rw-batch.mjs amber-decide --instance <instance-root> --run <run id> --reviewer <REVIEWERS> --ticket <id> --outcome acted|declined --reason "<why>"\n       node scripts/rw-batch.mjs amber-decide --instance <instance-root> --list\n       node scripts/rw-batch.mjs abort --instance <instance-root> [--not-closed "<reason: one line, at most 200 characters>"]\n       node scripts/rw-batch.mjs left --instance <instance-root> [--run <run id>]\n       node scripts/rw-batch.mjs attest ATTESTATION.json --instance <instance-root> --observer "<who>" --coverage <attended|partial|unknown> [--q3 "<event>" ...] [--q4 "<event>" ...] [--notes "<text>"] [--run <run id>]\n       node scripts/rw-batch.mjs monitoring --instance <instance-root>\n       node scripts/rw-batch.mjs status --instance <instance-root> [--run <run id>] [--json]\n       node scripts/rw-batch.mjs plan-check DRAFT.json --instance <instance-root>'.replaceAll('<REVIEWERS>', `<${kitReviewers().join('|')}>`);
if (['abort', 'commit', 'resolve'].includes(process.argv[2])) {
  const [flag, root, ...extra] = process.argv.slice(3), notVerified = process.argv[2] === 'commit' && extra.length === 2 && extra[0] === '--not-verified' ? extra[1] : undefined, read = process.argv[2] === 'resolve' && extra.length === 2 && extra[0] === '--read' ? extra[1] : undefined;
  const notClosed = process.argv[2] === 'abort' && extra.length === 2 && extra[0] === '--not-closed' ? extra[1] : undefined;
  if (flag !== '--instance' || !root || (extra.length && notVerified === undefined && read === undefined && notClosed === undefined)) { console.error(usage()); process.exit(1); }
  const { unsaved, ...done } = { abort: abortAndSave, commit: commitBatch, resolve: resolveBatch }[process.argv[2]]({ teamRoot: join(resolve(root), 'kit'), instanceRoot: resolve(root), notVerified, read, notClosed });
  print({ ...done, ...ownerStepsOf(done, resolve(root)) });
  if (unsaved) console.error(unsaved);
  if (!done.errors && (done.removed?.length || unsaved)) process.exitCode = 2;
  await leave();
}
if (process.argv[2] === 'plan-check') {
  const given = process.argv.slice(3), at = given.indexOf('--instance'), root = at < 0 ? undefined : given[at + 1], [file, ...extra] = given.filter((_, i) => i !== at && i !== at + 1);
  const fail = async reason => { console.error(reason); await leave(2); };
  if (!file || !root || root.startsWith('--') || extra.length) await fail(usage());
  let draft; try { draft = JSON.parse(readFileSync(file, 'utf8')); } catch { await fail(`${file} is not readable JSON`); }
  const { refusals, briefs, review, notChecked } = await draftRefusals(resolve(root), draft);
  for (const refusal of refusals) console.error(`${refusal.code} ${refusal.message}`);
  if (!draftReadable(draft)) await fail(`${file} is not a batch draft: tickets, each with an id, a goal, acceptance, paths and optionally dependsOn`);
  const loaded = loadPlanChecks(resolve(root));
  if (loaded.problem) await fail(loaded.problem);
  // The product root, as before finds it; a profile that cannot be read leaves only the rules that need it out.
  let productRoot; try { productRoot = JSON.parse(readFileSync(join(resolve(root), 'profiles/team-mode.json'), 'utf8')).spec?.project?.productRoot; } catch { productRoot = undefined; }
  const checks = runPlanChecks(draft.tickets, loaded.config, typeof productRoot === 'string' ? productRoot : undefined, resolve(root), draft.verificationCommands);
  print({ planChecks: checks, ...(briefs ? { briefs } : {}), ...(review ? { review } : {}), ...(notChecked ? { notChecked } : {}), ...methodsNotice(draft) });
  for (const line of refusedLines(checks)) console.error(`${REFUSED} ${line}`);
  await leave(refusals.length || refusedLines(checks).length ? 1 : 0);
}
if (process.argv[2] === 'close') await leave(await runClose(process.argv.slice(3), usage));
if (process.argv[2] === 'finish') await leave(await runFinish(process.argv.slice(3), usage));
if (process.argv[2] === 'attest') {
  const argv = process.argv.slice(3), FLAGS = ['--instance', '--observer', '--coverage', '--q3', '--q4', '--notes', '--run'], options = { '--q3': [], '--q4': [] }, files = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { files.push(argv[i]); continue; }
    const repeated = ['--q3', '--q4'].includes(argv[i]);
    if (!FLAGS.includes(argv[i]) || argv[i + 1] === undefined || (!repeated && options[argv[i]] !== undefined)) { console.error(`attest takes ${FLAGS.join(', ')}, each once but --q3 and --q4, and each with a value: not ${argv[i]}\n${usage()}`); process.exit(1); }
    if (repeated) options[argv[i]].push(argv[++i]); else options[argv[i]] = argv[++i];
  }
  if (files.length !== 1 || !options['--instance'] || options['--observer'] === undefined || options['--coverage'] === undefined) { console.error(usage()); process.exit(1); }
  print(writeAttestation({ instanceRoot: resolve(options['--instance']), runId: options['--run'], file: resolve(files[0]), observer: options['--observer'], coverage: options['--coverage'], q3Events: options['--q3'], q4Events: options['--q4'], notes: options['--notes'] }));
  await leave();
}
if (process.argv[2] === 'monitoring') {
  const [flag, root, ...extra] = process.argv.slice(3);
  if (flag !== '--instance' || !root || extra.length) { console.error(usage()); process.exit(1); }
  print({ batches: archivedMonitoring(resolve(root)), meaning: MEANING });
  await leave();
}
if (process.argv[2] === 'status') {
  const argv = process.argv.slice(3), json = argv.at(-1) === '--json', [flag, root, runFlag, runId, ...extra] = json ? argv.slice(0, -1) : argv;
  if (flag !== '--instance' || !root || root.startsWith('--') || (runFlag !== undefined && (runFlag !== '--run' || !runId || runId.startsWith('--'))) || extra.length) { console.error(usage()); process.exit(1); }
  const found = readStatus(resolve(root), runId);
  if (found.problem) { console.error(found.problem); process.exit(1); }
  process.stdout.write(`${json ? JSON.stringify(found.status, null, 2) : found.lines.join('\n')}\n`);
  await leave();
}
if (process.argv[2] === 'left') {
  const [flag, root, runFlag, runId, ...extra] = process.argv.slice(3);
  if (flag !== '--instance' || !root || (runFlag !== undefined && (runFlag !== '--run' || !runId)) || extra.length) { console.error(usage()); process.exit(1); }
  const saved = saveLeftWork({ teamRoot: join(resolve(root), 'kit'), instanceRoot: resolve(root), ...(runId ? { runId } : {}) });
  print(saved);
  if (!saved.errors && saved.tickets.some(entry => entry.state === 'in-tree')) process.exitCode = 2;
  await leave();
}
if (process.argv[2] === 'review-brief') {
  const dispatch = process.argv.at(-1) === '--dispatch', argv = process.argv.slice(3, dispatch ? -1 : undefined), options = { '--ticket': [] };
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--reviewer', '--instance', '--ticket'].includes(argv[i]) || argv[i + 1] === undefined || (argv[i] !== '--ticket' && options[argv[i]] !== undefined)) { console.error(usage()); process.exit(1); }
    if (argv[i] === '--ticket') options['--ticket'].push(argv[i + 1]); else options[argv[i]] = argv[i + 1];
  }
  if (!options['--reviewer'] || !options['--instance']) { console.error(usage()); process.exit(1); }
  const root = resolve(options['--instance']), made = await routeBrief({ teamRoot: join(root, 'kit'), instanceRoot: root, reviewer: options['--reviewer'], tickets: options['--ticket'], dispatch });
  for (const line of [made.notice, made.unclaimed, made.fallback, made.entry]) if (line) console.error(line);
  // An external first answer is judged here: its verdict is printed as review prints one. A brief kept unclaimed prints nothing to dispatch.
  if (made.errors) print(made); else if (made.verdict) { print(made.verdict); if (made.verdict.outcome !== 'accepted') process.exitCode = 2; }
  else if (made.prompt) await new Promise(done => process.stdout.write(made.prompt, done)); else process.exitCode = 2;
  await leave();
}
// The scan is the Architect's only: its commands name no reviewer, and take --reviewer architect, which the kit's messages may give.
const scanReviewer = (scan, options) => !scan || options['--reviewer'] === undefined || options['--reviewer'] === 'architect';
if (['periodic-brief', 'outside-brief', 'scan-brief'].includes(process.argv[2])) {
  const outside = process.argv[2] === 'outside-brief', scan = process.argv[2] === 'scan-brief', argv = process.argv.slice(3), options = {}, commits = [];
  for (let i = 0; i < argv.length; i += 2) {
    if (![...['--reviewer', '--instance'], ...(outside ? ['--commit'] : [])].includes(argv[i]) || argv[i + 1] === undefined || (argv[i] !== '--commit' && options[argv[i]] !== undefined)) { console.error(usage()); process.exit(1); }
    if (argv[i] === '--commit') commits.push(argv[i + 1]); else options[argv[i]] = argv[i + 1];
  }
  if ((!scan && !outside && !options['--reviewer']) || !scanReviewer(scan, options) || !options['--instance']) { console.error(usage()); process.exit(1); }
  const common = { teamRoot: join(resolve(options['--instance']), 'kit'), instanceRoot: resolve(options['--instance']), reviewer: options['--reviewer'] };
  const made = scan ? scanBrief(common) : outside ? (common.reviewer ? outsideBrief : outsideRest)({ ...common, commits }) : periodicBrief(common);
  if (made.notice) console.error(made.notice);
  // With nothing to review, the record is printed.
  const text = made.prompt ?? made.listing;
  if (text) await new Promise(done => process.stdout.write(text, done)); else print(made);
  await leave();
}
if (['review', 'periodic', 'outside', 'scan'].includes(process.argv[2])) {
  const periodic = process.argv[2] !== 'review', argv = process.argv.slice(3), options = {}, files = [], accept = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { files.push(argv[i]); continue; }
    if (![...['--reviewer', '--transcript', '--agent', '--instance', '--no-answer'], ...(periodic ? ['--meter'] : ['--object', '--accept']), ...(process.argv[2] === 'periodic' ? ['--part'] : [])].includes(argv[i]) || argv[i + 1] === undefined || (argv[i] !== '--accept' && options[argv[i]] !== undefined)) { console.error(usage()); process.exit(1); }
    if (argv[i] === '--accept') { accept.push(argv[++i]); continue; }
    options[argv[i]] = argv[++i];
  }
  if (options['--object'] !== undefined) {
    if (!options['--reviewer'] || !options['--instance'] || files.length || accept.length || Object.keys(options).length !== 3) { console.error(usage()); process.exit(1); }
    let objection; try { objection = JSON.parse(readFileSync(options['--object'], 'utf8')); } catch { print({ errors: [{ code: 'OBJECTION_REFUSED', field: 'objection', reason: `${options['--object']} is not readable JSON` }] }); process.exit(); }
    const root = resolve(options['--instance']), objected = await objectExternal({ teamRoot: join(root, 'kit'), instanceRoot: root, reviewer: options['--reviewer'], objection });
    print(objected);
    await leave();
  }
  // An empty --transcript or --agent names nothing.
  const silent = options['--no-answer'] !== undefined, named = ['--transcript', '--agent'].filter(flag => options[flag] !== undefined).length, empty = ['--transcript', '--agent'].some(flag => options[flag] === '');
  const scan = process.argv[2] === 'scan';
  // An objected review whose first answer was external: its settled continuation is judged, with no transcript.
  if (process.argv[2] === 'review' && !silent && !named && !files.length && options['--reviewer'] && options['--instance']) {
    const root = resolve(options['--instance']), common = { teamRoot: join(root, 'kit'), instanceRoot: root, reviewer: options['--reviewer'] };
    if (externalReview(common)) {
      const judged = await judgeExternalSecond({ ...common, accept });
      print(judged);
      if (!judged.errors && judged.outcome !== 'accepted') process.exitCode = 2;
      await leave();
    }
  }
  if ((!scan && !options['--reviewer']) || !scanReviewer(scan, options) || !options['--instance'] || empty || (silent ? named || files.length : named !== 1 || files.length > 1)) { console.error(usage()); process.exit(1); }
  const root = resolve(options['--instance']), common = { teamRoot: join(root, 'kit'), instanceRoot: root, reviewer: options['--reviewer'] };
  if (silent && options['--meter'] !== undefined) { console.error(usage()); process.exit(1); }
  const part = options['--part'] === undefined ? {} : { part: options['--part'] };
  let report, meter;
  for (const [file, set] of [[files[0], value => { report = value; }], [options['--meter'], value => { meter = value; }]]) if (file !== undefined)
    try { set(JSON.parse(readFileSync(file, 'utf8'))); } catch { print({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: `${file} is not readable JSON` }] }); process.exit(); }
  const [judge, silence] = { review: [judgeReview, recordNoAnswer], periodic: [judgePeriodic, recordPeriodicNoAnswer], outside: [judgeOutside, recordOutsideNoAnswer], scan: [judgeScan, recordScanNoAnswer] }[process.argv[2]];
  const found = options['--agent'] === undefined ? { file: options['--transcript'] } : agentTranscript(options['--agent']);
  if (found.problem) { print({ errors: [{ code: 'REVIEW_REFUSED', field: 'review', reason: found.problem }] }); process.exit(); }
  const judged = silent ? silence({ ...common, ...part, reason: options['--no-answer'], ...(accept.length ? { accept } : {}) }) : judge({ ...common, ...part, transcript: resolve(found.file), ...(files.length ? { report } : {}), ...(meter ? { meter } : {}), ...(accept.length ? { accept } : {}) });
  print(judged);
  if (!judged.errors && judged.outcome !== 'accepted') process.exitCode = 2;
  await leave();
}
if (process.argv[2] === 'scan-decide') {
  const argv = process.argv.slice(3), options = {}, FLAGS = ['--instance', '--scan', '--candidate', '--outcome', '--reason'];
  for (let i = 0; i < argv.length; i += 2) {
    if (!FLAGS.includes(argv[i]) || argv[i + 1] === undefined || options[argv[i]] !== undefined) { console.error(usage()); process.exit(1); }
    options[argv[i]] = argv[i + 1];
  }
  if (FLAGS.some(flag => options[flag] === undefined)) { console.error(usage()); process.exit(1); }
  const root = resolve(options['--instance']);
  print(decideCandidate({ teamRoot: join(root, 'kit'), instanceRoot: root, scan: options['--scan'], candidate: options['--candidate'], outcome: options['--outcome'], reason: options['--reason'] }));
  await leave();
}
if (process.argv[2] === 'amber-decide') {
  const all = process.argv.slice(3), argv = all.filter(word => word !== '--list'), list = argv.length < all.length, options = {}, FLAGS = ['--instance', '--run', '--reviewer', '--ticket', '--outcome', '--reason'];
  for (let i = 0; i < argv.length; i += 2) {
    if (!FLAGS.includes(argv[i]) || argv[i + 1] === undefined || options[argv[i]] !== undefined) { console.error(usage()); process.exit(1); }
    options[argv[i]] = argv[i + 1];
  }
  if (list ? Object.keys(options).join() !== '--instance' : FLAGS.some(flag => options[flag] === undefined)) { console.error(usage()); process.exit(1); }
  const root = resolve(options['--instance']), roots = { teamRoot: join(root, 'kit'), instanceRoot: root };
  print(list ? listConcerns(roots) : decideConcern({ ...roots, runId: options['--run'], reviewer: options['--reviewer'], ticket: options['--ticket'], outcome: options['--outcome'], reason: options['--reason'] }));
  await leave();
}
if (process.argv[2] === 'deliver') {
  const argv = process.argv.slice(3), options = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--instance', '--run', '--state', '--ref', '--note', '--after'].includes(argv[i]) || argv[i + 1] === undefined || options[argv[i]] !== undefined) { console.error(usage()); process.exit(1); }
    options[argv[i]] = argv[i + 1];
  }
  if (!options['--instance'] || !options['--run'] || !options['--state']) { console.error(usage()); process.exit(1); }
  const root = resolve(options['--instance']);
  print(recordDelivery({ teamRoot: join(root, 'kit'), instanceRoot: root, runId: options['--run'], state: options['--state'], ref: options['--ref'], note: options['--note'], after: options['--after'] }));
  await leave();
}
if (process.argv[2] === 'settle' && process.argv[3] === '--not-metered') {
  const [[reason, flag, root, runFlag, runId, ...extra], short] = receiptAsked(process.argv.slice(4));
  if (reason === undefined || flag !== '--instance' || !root || (runFlag !== undefined && (runFlag !== '--run' || !runId)) || extra.length) { console.error(usage()); process.exit(1); }
  const marked = markNotMetered({ teamRoot: join(resolve(root), 'kit'), instanceRoot: resolve(root), reason, ...(runId ? { runId } : {}) });
  print({ ...settledAs(attested(marked, root), root, short), ...settledStepsOf(marked, resolve(root)) });
  await leave();
}
if (process.argv[2] === 'settle') {
  const [[meterFile, flag, root, runFlag, runId, ...extra], short] = receiptAsked(process.argv.slice(3));
  if (!meterFile || flag !== '--instance' || !root || (runFlag !== undefined && (runFlag !== '--run' || !runId)) || extra.length) { console.error(usage()); process.exit(1); }
  let meter, rules; try { meter = JSON.parse(readFileSync(meterFile, 'utf8')); } catch { print({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: `${meterFile} is not readable JSON` }] }); process.exit(); }
  // The retry rules are the team's own charter, read through the kit that serves this command.
  try { rules = loadRetryRules({ instanceRoot: resolve(root) }); } catch (error) { print({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: `The retry rules of the team could not be read: ${error?.message}` }] }); process.exit(); }
  const settled = settleBatch({ teamRoot: join(resolve(root), 'kit'), instanceRoot: resolve(root), meter, rules, ...(runId ? { runId } : {}) });
  print({ ...settledAs(attested(settled, root), root, short), ...reviewRoutes(settled), ...settledStepsOf(settled, resolve(root)) });
  if (!settled.errors && settled.status !== 'clear') process.exitCode = 2;
  await leave();
}
if (process.argv[2] === 'after') {
  const [[resultFile, flag, root, ...extra], short] = receiptAsked(process.argv.slice(3));
  if (!resultFile || flag !== '--instance' || !root || extra.length) { console.error(usage()); process.exit(1); }
  let result; try { result = JSON.parse(readFileSync(resultFile, 'utf8')); } catch { result = undefined; }
  const unwrapped = engineReturn(result, resultFile);
  if (unwrapped.refused) { print({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: unwrapped.refused }] }); process.exit(); }
  result = unwrapped.result;
  const closed = afterBatch({ teamRoot: join(resolve(root), 'kit'), instanceRoot: resolve(root), result });
  print({ ...(short && !closed.errors ? afterReceipt(closed, { result, recordFile: join(resolve(root), AFTER_FILE), returnFile: join(resolve(root), RETURN_FILE) }) : closed), ...ownerStepsOf(closed, resolve(root)) });
  if (!closed.errors && closed.status !== 'clean') process.exitCode = 2;
  await leave();
}
const [command, file, ...rest] = process.argv.slice(2), at = rest.indexOf('--instance'), instance = at === -1 ? undefined : rest[at + 1];
const others = rest.filter((_, i) => i !== at && i !== at + 1);
if (command !== 'before' || !file || !instance || others.some(flag => !['--start-as-is', '--receipt'].includes(flag)) || new Set(others).size !== others.length) { console.error(usage()); process.exit(1); }
// The engine's static launch preflight, run on the frozen arguments; its digest goes into them.
function manifest(args, { teamRoot, productRoot, allowDirty }) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-batch-manifest-'));
  try {
    const argsFile = join(dir, 'args.json'); writeFileSync(argsFile, JSON.stringify(args));
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./preflight-run.mjs', import.meta.url)), argsFile, '--team-root', teamRoot, '--product-root', productRoot, ...(allowDirty ? ['--allow-dirty-product'] : [])], { encoding: 'utf8' });
    let found; try { found = JSON.parse(run.stdout).launchManifestDigest; } catch { found = null; }
    if (run.status === 0 && /^sha256:[a-f0-9]{64}$/.test(found ?? '')) return { digest: found };
    const failures = (run.stderr ?? '').split('\n').filter(line => line.startsWith('FAIL - ')).map(line => line.slice(0, 200)).join('; ');
    return { errors: [{ code: 'PREFLIGHT_FAILED', field: 'batch', reason: `The launch preflight did not pass: ${failures || 'no manifest produced'}` }] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
let batch; try { batch = JSON.parse(readFileSync(file, 'utf8')); } catch { batch = undefined; }
const instanceRoot = resolve(instance);
const result = batch === undefined ? { errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: `${file} is not readable JSON` }] }
  : await beforeBatch({ teamRoot: join(instanceRoot, 'kit'), instanceRoot, batch, startAsIs: others.includes('--start-as-is'), manifest, canSleep });
// The first entries of each list and their counts; the whole lists stay in the record.
const SHOWN = 5, shortChanges = ({ previous, added, removed }) => {
  const more = Math.max(0, added.length - SHOWN) + Math.max(0, removed.length - SHOWN);
  return { previous, addedCount: added.length, removedCount: removed.length, added: added.slice(0, SHOWN), removed: removed.slice(0, SHOWN), ...(more ? { more: `...and ${more} more in ${BATCH_FILE}` } : {}) };
};
// The receipt: how the PM launches the engine and what it tells the owner. The record, its `args` with it, stays whole in rw-batch.json.
const receiptOf = record => ({ runId: record.runId, digest: record.digest, record: join(instanceRoot, BATCH_FILE), ceiling: record.ceiling, scriptPath: join(instanceRoot, LAUNCH_FILE),
  ...(record.startedAsIs ? { startedAsIs: true, preexisting: record.preexisting } : {}), ...(record.runsAgain ? { runsAgain: record.runsAgain } : {}),
  ...(record.tickets.some(ticket => ticket.resume) ? { resumes: record.tickets.filter(ticket => ticket.resume).map(ticket => ({ ticket: ticket.id, patch: ticket.resume.patch })) } : {}),
  ...(hintLines(record.planChecks).length ? { planHints: hintLines(record.planChecks) } : {}), reviewEstimate: record.reviewEstimate, triggerChanges: shortChanges(record.triggerChanges), outsideCommits: record.outsideCommits, ...(record.notVouchedFor ? { notVouchedFor: record.notVouchedFor.note } : {}), smoke: smokeLine(smokeFor({ instance: instanceRoot })), ...(record.notice ? { notice: record.notice } : {}),
  next: `Call the Workflow tool with ${JSON.stringify({ scriptPath: join(instanceRoot, LAUNCH_FILE) })} and no args, then: rw-batch.mjs after RESULT.json --instance <instance-root> --receipt` });
print(result.errors || !others.includes('--receipt') ? result : receiptOf(result));
