// A ticket names the lessons the PM applied when planning it; before checks them against the index and freezes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { live, ticket, batchOf, refusal } from './fixtures/router-worker/review.mjs';

const INDEX = '# Lessons Index\n\n## Index\n\n- L01 - active - estimate before dispatch (owning file: agents/pm.md)\n- L02 - candidate - cite exact exit codes (owning file: agents/qa.md)\n';
const indexed = f => { writeFileSync(join(f.root, 'agents/lessons.md'), INDEX); return f; };

test('a ticket\'s lessons are frozen in its record entry and kept out of its briefs; a ticket without them records none', async t => {
  const f = indexed(live(t));
  const open = await f.before(batchOf(ticket('T-1', ['docs/a.md'], { lessons: ['L02', 'L01'] }), ticket('T-2', ['src/b.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.tickets[0].lessons, ['L02', 'L01']);
  assert.equal(Object.hasOwn(open.tickets[1], 'lessons'), false);
  for (const item of open.args.plan) for (const brief of [item.brief, item.verifierBrief]) assert.doesNotMatch(brief, /L02/);
});

test('lessons must be 1 to 10 distinct ids written as the index writes them', async t => {
  const f = indexed(live(t)), many = Array.from({ length: 11 }, (_, i) => `L${String(i + 10)}`);
  for (const lessons of [[], ['l01'], ['L1'], ['L01', 'L01'], 'L01', [7], many])
    assert.match(refusal(await f.before(batchOf(ticket('T-1', ['docs/a.md'], { lessons }))))?.reason ?? '',
      /Ticket T-1: lessons must list 1 to 10 lesson ids as agents\/lessons\.md writes them \("L07"\), each named once/, JSON.stringify(lessons));
});

test('a lesson the index does not hold is refused by name, before anything starts', async t => {
  const f = indexed(live(t));
  const said = refusal(await f.before(batchOf(ticket('T-1', ['docs/a.md'], { lessons: ['L01', 'L77'] }), ticket('T-2', ['src/b.js'], { lessons: ['L88'] }))));
  assert.match(said?.reason ?? '', /not in the index agents\/lessons\.md: T-1: L77; T-2: L88\./);
  assert.equal(f.state(), 'closed', 'the write boundary stays closed');
  assert.equal(existsSync(join(f.root, 'rw-batch.json')), false, 'no batch was opened');
});
