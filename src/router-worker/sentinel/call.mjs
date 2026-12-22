import { pathToFileURL } from 'node:url';
import { firstCall, continueCall } from '../codex-calls.mjs';
import { FIRST_SCHEMA, SECOND_SCHEMA, validFirst, validSecond, payloadOf } from './probe.mjs';

// One of the sentinel's two calls, in a kit process of its own: the sentinel can end it on an interrupt, and the
// continuation runs as a review's does after a restart. The thread claim, the seal and the permission comparison are the
// kit's. It prints its pid and the kit's words only.
const KINDS = {
  first: { call: firstCall, schema: FIRST_SCHEMA, validate: validFirst },
  second: { call: continueCall, schema: SECOND_SCHEMA, validate: validSecond },
};
export async function callSentinel({ kind, prompt, ...input }, identify) {
  // An interrupt of the terminal reaches this process too; the sentinel ends it once it has seen what runs.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
  // Its end closes the supervisor's lifeline, so no reviewer outlives a sentinel that was killed.
  process.stdin.on('end', () => process.exit(1)).resume().unref();
  const { call, schema, validate } = KINDS[kind];
  const result = await call({ ...input, payload: payloadOf(prompt), schema, validate, testOnlyIdentify: identify });
  return { pid: process.pid, outcome: result.outcome, session: result.session ?? null, failure: result.failure ?? null, condition: result.condition ?? null, detail: result.detail ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(JSON.stringify(await callSentinel(JSON.parse(process.argv[2]))) + '\n');
