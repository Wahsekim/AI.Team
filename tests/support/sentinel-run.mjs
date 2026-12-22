// The sentinel in a process of its own, for the tests that interrupt it: argv[2] is the JSON of its input. `unconfirmed`
// replaces the group probe with one that never shows a group ended.
import { runSentinel } from '../../src/router-worker/sentinel/run.mjs';

const input = JSON.parse(process.argv[2]), { outbound, ...machine } = input.machine;
const outcome = await runSentinel({ teamRoot: input.teamRoot, base: input.base, runId: input.runId, timeoutSeconds: 60,
  machine: { ...machine, lookup: () => 1, outbound: () => outbound }, testOnly: { callMain: input.callMain, outboundBind: input.outboundBind, ...(input.unconfirmed ? { groupGone: () => false } : {}) } });
process.stdout.write(JSON.stringify({ ok: outcome.ok ?? null, refusal: outcome.refusal ?? null }) + '\n');
