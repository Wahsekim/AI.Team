import { pathToFileURL } from 'node:url';
import { continueCall } from '../codex-calls.mjs';
import { SECOND_PROMPT, SECOND_SCHEMA, validSecond, payloadOf } from './probe.mjs';

// The sentinel's continuation, run in a kit process of its own as a review's continuation runs after a restart: the
// thread claim, the seal and the permission comparison are continueCall's. It prints its pid and the kit's words only.
export async function continueSentinel(input, identify) {
  const result = await continueCall({ ...input, payload: payloadOf(SECOND_PROMPT), schema: SECOND_SCHEMA, validate: validSecond, testOnlyIdentify: identify });
  return { pid: process.pid, outcome: result.outcome, condition: result.condition ?? null, detail: result.detail ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(JSON.stringify(await continueSentinel(JSON.parse(process.argv[2]))) + '\n');
