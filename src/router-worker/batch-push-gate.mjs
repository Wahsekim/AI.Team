import { join } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { bytesDigest } from '../loop/contracts.mjs';
import { gitRun } from './lease.mjs';
import { confirmedGate, envField } from './run-commands.mjs';
import { candidateCommits, runGate, scannerFile } from './push-gate.mjs';
import { treeEntriesOf } from './product-state.mjs';
import { plain } from './batch-files.mjs';
import { LEDGER, ABANDON, Refusal, need } from './batch-record.mjs';
import { ending } from './batch-verify.mjs';
import { limitsNotConfirmed } from './owner-step.mjs';

// The push gate on the commits that a batch would make.

// The paths of `commit` whose content in commit `sha` is not what after pinned.
const unlikeOf = (product, after) => (sha, commit) => {
  const { entries, content = {} } = after.tickets.find(ticket => ticket.id === commit.ticket) ?? {}, now = entries ? treeEntriesOf(product, sha, commit.paths) : null;
  const blob = path => { const shown = gitRun(product, ['cat-file', 'blob', `${sha}:${path}`], { encoding: 'buffer' }); return shown.status === 0 ? bytesDigest(shown.stdout) : null; };
  return commit.paths.filter(path => entries ? now[path] !== entries[path] : typeof content[path] === 'string' && blob(path) !== content[path]);
};

// What a refusal of the check says was not done, at commit and before a review brief.
const AT_COMMIT = { none: 'nothing was committed', frozen: 'the kit commits nothing without it', again: 'run commit again', makes: 'commit would make', ledger: '; nothing was committed', moved: 'nothing was committed and HEAD did not move' };
export const AT_BRIEF = { none: 'no brief was made', frozen: 'no brief is made without it', again: 'run review-brief again', makes: 'the batch would make', ledger: ' before review; no brief was made', moved: 'no brief was made' };

// The push-gate check frozen at "before", or one the owner declared since, on the commits still to make over `tip`; the range
// starts at the batch's start, so a resumed commit judges the commits already made too. Null when the team declares none.
export function checkPushGate(instance, batch, after, todo, tip, declared, { words = AT_COMMIT, locked = run => run() } = {}) {
  const frozen = batch.limits?.pushGateCheck ?? null, confirmed = confirmedGate(instance), unlike = unlikeOf(batch.productRoot, after);
  need(confirmed, `No line of ${LEDGER} binds the limits in profiles/team-mode.json, so the kit cannot tell which push-gate check the owner confirms for this team; ${words.none}. If the limits were edited by hand, the owner re-confirms them at an interactive terminal with: node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} re-confirms them as they stand)`, undefined, () => limitsNotConfirmed(instance));
  need(!frozen || confirmed.command === frozen, `The push-gate check frozen when the batch opened (${plain(frozen)}) is not the one the owner confirms for this team now; ${words.frozen}. If the owner changed the check, ${ABANDON}`);
  const command = frozen ?? confirmed.command, scanner = [...new Set([...batch.limits?.pushGatePaths ?? [], ...confirmed.paths])];
  if (!command) return null;
  const read = todo.flatMap(commit => commit.paths.filter(path => scannerFile(scanner, path)).map(path => `${commit.ticket}: ${plain(path)}`));
  need(!read.length, `The planned commits change files the push-gate check reads (${read.slice(0, 5).join(', ')}; pushGatePaths: ${scanner.map(plain).join(', ')}); ${words.none}. The check runs from the commits it judges, so the scanner's files change through an owner-reviewed commit outside the batch. ${ABANDON}`);
  // Under the caller's lock on the product: the run clears and adds a work tree of it.
  return locked(() => {
    let shas;
    try { shas = candidateCommits(batch.productRoot, tip, todo); } catch (error) { need(false, `The kit could not build the planned commits to run the push-gate check on them (${plain(error.message)}); ${words.none}. Fix the cause and ${words.again}. ${ABANDON}`); }
    const unbound = todo.flatMap((commit, i) => unlike(shas[i], commit).map(path => `${commit.ticket}: ${plain(path)}`));
    need(!unbound.length, `The commits the kit built to run the push-gate check on do not hold what after saw (${unbound.slice(0, 5).join(', ')}); ${words.none}. ${ABANDON}`);
    let gate;
    try { gate = runGate(batch.productRoot, command, batch.productHead, shas.at(-1), undefined, declared); } catch (error) { need(false, `The kit could not check out the planned commits to run the push-gate check (${plain(error.message)}); ${words.none}. Fix the cause and ${words.again}`); }
    if (gate.exit === 0 && !gate.timedOut) return { command, base: gate.base, head: gate.head, exit: gate.exit, outputDigest: gate.outputDigest, ...envField(declared) };
    const ended = ending(gate).replace(/^exit /, 'exited with ');
    try { appendToLedger(join(instance, LEDGER), `${new Date().toISOString().slice(0, 10)} BATCH ${batch.runId} PUSH GATE FAILED: ${plain(command)} ${ended} on the planned commits${words.ledger}.\n`); } catch { /* the refusal says it all */ }
    throw new Refusal(`The push-gate check ${plain(command)} ${ended} on the ${todo.length} commit(s) ${words.makes} (${String(batch.productHead ?? '').slice(0, 8)}..${gate.head.slice(0, 8)}): ${words.moved}. The last 2000 characters of its output are in tail. Fix the finding in a ticket of a later batch, or have the owner decide an exception in the product's own scanner configuration. ${ABANDON}`,
      { code: 'PUSH_GATE_FAILED', field: 'pushGate', command, exit: gate.exit, timedOut: gate.timedOut, tail: gate.tail.slice(-2000) });
  });
}

export { unlikeOf };
