import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Refusal } from './batch-record.mjs';
import { SCRIPTS, clip, typed } from './chain-summary.mjs';
import { causeOf } from './kit-error.mjs';
import { underLedger } from './ledger-lock.mjs';
import { closeEntry, openEntriesOf } from './lifecycle-entry.mjs';

// The lifecycle entry of an internal reviewer call, closed by `finish` from the verdict and the agent's own record.
const METER_BYTES = 64 * 1024 * 1024, CODES = 4;
const real = file => { try { return realpathSync(file); } catch { return null; } };

// The tokens settle counts for the call (batch-settle.mjs, reviewCalls), or why they are not known yet.
function measured({ session, agent, verdict }) {
  const run = spawnSync(process.execPath, [join(SCRIPTS, 'measure-spawn.mjs'), session, '--agent', agent, '--json'], { encoding: 'utf8', maxBuffer: METER_BYTES });
  if (run.status !== 0) return { reason: `measure-spawn.mjs could not measure agent ${agent}: ${run.error ? causeOf(run.error) : run.stderr.trim().split('\n').at(-1)}` };
  const row = JSON.parse(run.stdout).subagents.find(entry => !entry.workflowRunId && real(entry.file) === verdict.transcript?.file);
  if (!row) return { reason: `the verdict was not judged from the record of agent ${agent}` };
  if (row.finished === false || !row.entries) return { reason: `agent ${agent} has not finished: once it has, run finish again with --review ${verdict.reviewer}=${agent}` };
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
export function closeReviewerEntry({ root, session, agent, verdict, earlier }) {
  let open = [], tokens;
  const accepted = verdict.outcome === 'accepted', fields = { status: accepted ? 'completed' : 'failed', outcome: outcomeOf(verdict), progress: accepted ? 'yes' : 'no' };
  const left = reason => `lifecycle entry ${open.map(number => `[${number}]`).join(', ')} not closed: ${clip(reason.replace(/\s+/g, ' '), 400)}. Close it by hand: ${typed(['lifecycle-entry.mjs', 'close', '--instance', root,
    '--entry', open.length === 1 ? open[0] : '<NNN>', '--status', fields.status, '--tokens', tokens === undefined ? '<measured>' : String(tokens), '--outcome', fields.outcome, '--progress', fields.progress])}`;
  try {
    open = openEntriesOf(root, verdict);
    if (!open.length) return null;
    if (open.length > 1) return left(`${open.length} open entries name this call`);
    if (earlier.length) return left(`the record of agent ${agent} also holds attempt ${earlier.join(', ')}, so its tokens are not those of this call alone`);
    const meter = measured({ session, agent, verdict });
    if (meter.reason) return left(meter.reason);
    ({ tokens } = meter);
    // Read again under the lock: another command may have closed it since.
    const closed = underLedger(root, () => openEntriesOf(root, verdict).includes(open[0]) ? closeEntry({ instanceRoot: root, entry: open[0], tokens: String(tokens), ...fields }) : null);
    if (closed?.errors) return left(closed.errors[0].reason);
    return closed && `lifecycle entry [${closed.entry}] closed: ${closed.tokens} tokens, ${closed.variance} from its estimate`;
  } catch (error) { return left(error instanceof Refusal ? error.message : causeOf(error)); }
}
