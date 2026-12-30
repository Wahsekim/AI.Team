import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Refusal } from './batch-record.mjs';
import { reviewRowOf } from './batch-settle.mjs';
import { SCRIPTS, clip, typed } from './chain-summary.mjs';
import { causeOf } from './kit-error.mjs';
import { underLedger } from './ledger-lock.mjs';
import { closeEntry, openEntriesOf } from './lifecycle-entry.mjs';
import { beginsAsSealed } from './review-answer.mjs';
import { METER_BYTES } from './settlement.mjs';

// The lifecycle entry of an internal reviewer call, closed by `finish` from the verdict and the agent's own record.
const METER_MS = 120000, CODES = 4;

// The tokens settle counts for the call (batch-settle.mjs, reviewCalls), or why they are not known yet.
function measured({ session, agent, batch, verdict }) {
  const { reviewer, transcript } = verdict;
  if (!transcript) return { reason: 'the verdict was judged from no record' };
  const run = spawnSync(process.execPath, [join(SCRIPTS, 'measure-spawn.mjs'), session, '--agent', agent, '--json'], { encoding: 'utf8', maxBuffer: METER_BYTES, timeout: METER_MS, killSignal: 'SIGKILL' });
  if (run.error?.code === 'ETIMEDOUT') return { reason: `measure-spawn.mjs did not end within ${METER_MS / 1000} s` };
  if (run.status !== 0) return { reason: `measure-spawn.mjs could not measure agent ${agent}: ${run.error ? causeOf(run.error) : run.stderr.trim().split('\n').at(-1)}` };
  const row = reviewRowOf({ batch, meter: JSON.parse(run.stdout), reviewer, transcript });
  if (!row) return { reason: `the record of agent ${agent} is not the one the verdict was judged from, or not one of the reviewer's wrapper ${batch.reviewWrappers?.[reviewer]}` };
  if (!beginsAsSealed(readFileSync(transcript.file), transcript)) return { reason: `the record of agent ${agent} was changed since the verdict was judged from it` };
  // After a refused report finish does not start before the next brief is made, and would then judge this agent as the answer to it.
  if (row.finished === false || !row.entries) return { reason: `agent ${agent} has not finished${verdict.outcome === 'refused' ? ', so its tokens are not final' : `: once it has, run finish again with --review ${reviewer}=${agent}`}` };
  if (row.finished !== true) return { reason: `the runtime does not say that agent ${agent} finished: make sure of it` };
  return { tokens: row.harnessEq };
}
function outcomeOf({ outcome, tickets, refusals }) {
  if (outcome === 'accepted') { const passed = tickets.filter(item => item.verdict === 'passed').length; return `internal report accepted: ${passed} passed, ${tickets.length - passed} rejected`; }
  const codes = [...new Set(refusals.map(item => item.code))];
  return `internal report refused (${codes.slice(0, CODES).join(', ')}${codes.length > CODES ? ` and ${codes.length - CODES} more` : ''})`;
}

// What `finish` says of the entry of the call `verdict` judged, or null when the ledger holds no open one. It never throws: the verdict stands without it.
// `earlier`: the attempts before it that were judged from the same record.
export function closeReviewerEntry({ root, session, agent, batch, verdict, earlier }) {
  let open = [], tokens, outcome = '<one line>';
  const accepted = verdict.outcome === 'accepted', fields = { status: accepted ? 'completed' : 'failed', progress: accepted ? 'yes' : 'no' };
  const left = reason => `lifecycle entry ${open.map(number => `[${number}]`).join(', ')} not closed: ${clip(reason.replace(/\s+/g, ' '), 400)}. Close it by hand: ${typed(['lifecycle-entry.mjs', 'close', '--instance', root,
    '--entry', open.length === 1 ? open[0] : '<NNN>', '--status', fields.status, '--tokens', tokens === undefined ? '<measured>' : String(tokens), '--outcome', outcome, '--progress', fields.progress])}`;
  const several = () => `${open.length} open entries name this call`;
  try {
    open = openEntriesOf(root, verdict);
    if (!open.length) return null;
    outcome = outcomeOf(verdict);
    if (open.length > 1) return left(several());
    if (earlier.length) return left(`the record of agent ${agent} also holds attempt ${earlier.join(', ')}, so its tokens are not those of this call alone`);
    const meter = measured({ session, agent, batch, verdict });
    if (meter.reason) return left(meter.reason);
    ({ tokens } = meter);
    // Read again under the lock: another command may have closed it, or opened another, since.
    const [entry] = open, closed = underLedger(root, () => {
      open = openEntriesOf(root, verdict);
      if (!open.length) return null;
      if (open.length > 1 || open[0] !== entry) return { errors: [{ reason: open.length > 1 ? several() : `it took the place of [${entry}] while the agent was measured` }] };
      return closeEntry({ instanceRoot: root, entry, tokens: String(tokens), outcome, ...fields });
    });
    if (closed?.errors) return left(closed.errors[0].reason);
    return closed && `lifecycle entry [${closed.entry}] closed: ${closed.tokens} tokens, ${closed.variance} from its estimate`;
  } catch (error) { return left(error instanceof Refusal ? error.message : causeOf(error)); }
}
