import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { flat } from './chain-summary.mjs';
import { linesOf } from './escalations.mjs';
import { appendToLedger } from './ledger-append.mjs';

// The stops `close` and `finish` went past with --past. A line only tells an old value from a wrong one: it passes no stop.
const PASSED_STOPS = 'reviews/passed-stops.jsonl';

export const passedIn = (root, runId, chain) => new Set(linesOf(join(root, PASSED_STOPS)).filter(line => line.runId === runId && line.chain === chain).map(line => line.past));

export function recordPast(root, { runId, chain, past, why }) {
  if (passedIn(root, runId, chain).has(past)) return;
  mkdirSync(join(root, 'reviews'), { recursive: true });
  appendToLedger(join(root, PASSED_STOPS), `${JSON.stringify({ runId, chain, past, why: flat(why), at: new Date().toISOString() })}\n`);
}
