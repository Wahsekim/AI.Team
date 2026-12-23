// A batch ticket names, per duty that has a kit method, a method id or "none": before injects the method into the
// frozen brief, refuses a ticket that names nothing, and records the choice, which settle counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { settleBatch } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { live, ticket, batchOf, refusal, runBatch, edits, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';

const METHOD = 'pstack-blast-radius';
const untouched = f => { assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(existsSync(join(f.root, BATCH_FILE)), false); };

test('before refuses a ticket that names no method choice, or one the catalog does not hold for that duty, and names the valid ids', async t => {
  const f = live(t), { methods: _skipped, ...bare } = ticket('US-01', ['src/a.js']);
  const valid = /Ticket US-01: methods must name, for each duty that has a kit method, one method id or "none": \{"check": "pstack-blast-radius" \| "none"\}/;
  assert.match(refusal(await f.before(batchOf(bare))).reason, valid); untouched(f);
  for (const methods of [{ check: 'unknown-method' }, { exec: METHOD }, { check: METHOD, exec: 'none' }, { check: '' }, [], 'none'])
    assert.match(refusal(await f.before(batchOf(ticket('US-01', ['src/a.js'], { methods })))).reason, valid, JSON.stringify(methods));
  untouched(f);
});

test('a selected method is rendered into the frozen checker brief and its receipt recorded; "none" injects nothing', async t => {
  const f = live(t), open = await f.before(batchOf(ticket('US-01', ['src/a.js'], { methods: { check: METHOD } }), ticket('US-02', ['src/b.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const [chosen, none] = open.args.plan;
  assert.match(chosen.verifierBrief, /^Selected method: pstack-blast-radius \(sha256:[a-f0-9]{64}\)\. Method only; no new permissions\.$/m);
  assert.doesNotMatch(chosen.brief, /Selected method:/, 'the method is for the checker, not the worker');
  assert.doesNotMatch(none.verifierBrief, /Selected method:/); assert.doesNotMatch(none.brief, /Selected method:/);
  const receipt = open.tickets[0].methods.check;
  assert.equal(receipt.id, METHOD); assert.equal(receipt.duty, 'check');
  assert.ok(chosen.verifierBrief.includes(`Selected method: ${METHOD} (${receipt.renderedDigest})`), 'the record names the excerpt the brief carries');
  assert.ok(chosen.verifierBrief.length <= 20000, 'the brief stays under the batch cap');
  assert.deepEqual(open.tickets[1].methods, { check: 'none' });
});

test('settle counts the tickets frozen with a method, in its record and its ledger line', async t => {
  const f = live(t), { open, guardianBrief } = await runBatch(f, [ticket('US-01', ['src/a.js'], { methods: { check: METHOD } }), ticket('US-02', ['src/b.js'])], edits(['src/a.js', 'src/b.js']));
  const settled = settleBatch({ ...f.common, meter: withRow(meterOf({ ...f, open, guardianBrief }, [12000, 6000, 12000, 6000, 5000]), codeReviewed(f)), rules: loadRetryRules(f.common) });
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.equal(settled.methods, 'methods selected: 1 of 2 tickets');
  assert.match(f.ledger(), /SETTLED \(clear\): .*; methods selected: 1 of 2 tickets; coaching (not due|due \([^)]*\)); hardening \d+ of \d+ committed ticket\(s\)[^.]*\.\n/);
});
