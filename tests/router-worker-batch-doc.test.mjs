// The batch runbook was split from its reference, and the reference into topic files behind an index: no section may be
// lost, and every link into the index must lead to a section that exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const at = path => new URL(`../docs/design/router-worker/${path}`, import.meta.url);
const read = path => readFileSync(at(path), 'utf8');
const headings = text => text.split('\n').filter(line => /^#{2,3} /.test(line)).map(line => line.replace(/^#+ /, ''));
const slug = heading => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const parts = () => readdirSync(at('reference/')).filter(name => name.endsWith('.md'));
const entries = () => [...read('batch-reference.md').matchAll(/^ *- <a id="([^"]+)"><\/a>\[(.+)\]\(reference\/([^)#]+)#([^)]+)\)$/gm)]
  .map(([, id, title, file, anchor]) => ({ id, title, file, anchor }));

const TITLES = [
  'The order of a batch', 'What the PM writes', 'What "before" does, in order', 'After', 'The workers\' shell', 'Moves and deletions',
  'Settle', 'Commit', 'Review triggers', 'Review state and brief', 'Review verdict, commit gate and escalation', 'Resolve',
  'Periodic review', 'The lock of a command', 'When the kit will not commit a batch', 'Commit hooks', 'What these commands trust',
  'Abort', 'What decides the limits', 'Start as is', 'Resuming left work', 'Refusals (`BATCH_REFUSED`)', 'Not covered',
];

test('every section of the batch document before its split is in the runbook or the reference', () => {
  const held = new Set([read('batch.md'), ...parts().map(name => read(`reference/${name}`))].flatMap(headings));
  assert.deepEqual(TITLES.filter(title => !held.has(title)), []);
});

test('the index lists every section of the topic files once, and each entry leads to its section', () => {
  const listed = entries().map(({ title, file }) => `${file}: ${title}`);
  const held = parts().flatMap(file => headings(read(`reference/${file}`)).map(title => `${file}: ${title}`));
  assert.deepEqual([...listed].sort(), [...held].sort());
  assert.deepEqual(entries().filter(({ id, title, anchor }) => id !== slug(title) || anchor !== id), []);
});

test('every link from the runbook into the reference names a section of the reference', () => {
  const anchors = new Set(entries().map(entry => entry.id));
  const links = [...read('batch.md').matchAll(/\]\(batch-reference\.md#([^)]+)\)/g)].map(match => match[1]);
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter(anchor => !anchors.has(anchor)), []);
});
