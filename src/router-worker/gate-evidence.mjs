import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { ARCHIVE, RETURN_FILE, readJSON } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { engineRunSettled } from './batch-settle.mjs';
import { linesOf } from './escalations.mjs';
import { causeOf } from './kit-error.mjs';
import { Refusal } from './launch-settle.mjs';
import { appendToLedger } from './ledger-append.mjs';
import { loadRetryRules } from './retries.mjs';

// What the transcripts say of the output gate of a run that was cut and resumed, whose engine counted its last turn only.
// Evidence for the PM beside the Guardian's finding: it passes no stop and makes none.
const EVIDENCE = 'reviews/gate-evidence.jsonl', STAGE = 'gate-evidence', NAMED = 3;
const count = value => Number.isSafeInteger(value) ? value : 0;

export const gateUnverified = ({ after }) => after.state === 'read' && after.record.findings.some(finding => finding.code === 'GUARDIAN_ATTENTION' && finding.budgetGateUnverified === 'resumed-run');

// The Guardian's call consults no gate. Where an output is not whole, each sum is a lower bound, so a call counted did start after the line.
function startedAfter({ order, guardType, stopLine }) {
  const before = order.map((_, i) => order.slice(0, i).reduce((sum, row) => sum + count(row.output), 0));
  return order.filter((row, i) => row.agentType !== guardType && before[i] >= stopLine).length;
}
function gateOf({ run: { wholeOutput }, findings, order }, guardType) {
  const { spentTokens, measuredTokens, stopLine, reached } = wholeOutput, notWhole = findings.find(finding => finding.code === 'OUTPUT_NOT_MEASURED')?.readings;
  return { outputTokens: spentTokens ?? measuredTokens, stopLine, reached, complete: !notWhole, dispatchedAfter: reached === null ? null : reached ? startedAfter({ order, guardType, stopLine }) : 0, ...(notWhole ? { notWhole } : {}) };
}

function saidOf({ outputTokens, stopLine, reached, complete, dispatchedAfter, notWhole = [] }) {
  const least = complete ? '' : 'at least ', names = `${notWhole.slice(0, NAMED).map(entry => entry.agentId).join(', ')}${notWhole.length > NAMED ? ` and ${notWhole.length - NAMED} more` : ''}`;
  const whole = complete ? '' : `the output of ${names} is not known whole`;
  return `output gate, by the transcripts: ${least}${outputTokens} output tokens, ${reached === null ? `stop line ${stopLine ?? 'not on record'}; whether it was reached is not known${whole && `, since ${whole}`}`
    : reached ? `at or over the stop line of ${stopLine}; ${least}${dispatchedAfter} call(s) were started after the line was reached${whole && `; ${whole}`}` : `below the stop line of ${stopLine}`}`;
}

async function meterOf({ o, commands }) {
  const ran = await commands.run('measure-gate', ['measure-spawn.mjs', o.session, '--json'], join(commands.claim(), 'METER.json'));
  if (ran.code) return { problem: ran.stderr.split('\n').find(line => line.startsWith('FAIL')) ?? `measure-spawn.mjs ended with exit ${ran.code}` };
  return { meter: readJSON(ran.out) };
}

// One line for the summary of `close`: the figures, or why there are none. They are read from the transcripts each time:
// the record keeps a reading and gives none back, so a line of it that was changed shows nowhere.
export async function gateEvidence({ s, o, commands }) {
  const { runId, batch, after: { record: after } } = s, file = join(o.root, EVIDENCE);
  try {
    const { meter, problem } = await meterOf({ o, commands });
    if (problem) return `no evidence on the output gate: ${problem}`;
    const result = readJSON(s.open ? join(o.root, RETURN_FILE) : join(o.root, ARCHIVE, runId, 'return.json'));
    if (digest(result) !== after.returnDigest) return 'no evidence on the output gate: the engine return kept for this batch is missing or was changed';
    const gate = gateOf(engineRunSettled({ batch, after, result, meter, rules: loadRetryRules({ instanceRoot: o.root }) }), batch.args.guardianAgentType);
    const kept = line => { try { return intact(line, STAGE) && line.runId === runId && line.afterDigest === after.digest && digest(line.gate) === digest(gate); } catch { return false; } };
    if (!linesOf(file).some(kept)) {
      const body = { stage: STAGE, runId, afterDigest: after.digest, finding: 'GUARDIAN_ATTENTION', gate, at: new Date().toISOString() };
      mkdirSync(join(o.root, 'reviews'), { recursive: true });
      appendToLedger(file, `${JSON.stringify({ ...body, digest: digest(body) })}\n`);
    }
    return saidOf(gate);
  } catch (error) { return `no evidence on the output gate: ${error instanceof Refusal ? error.message : causeOf(error)}`; }
}
