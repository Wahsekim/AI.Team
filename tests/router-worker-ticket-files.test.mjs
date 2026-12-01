// after's own check of each passed ticket: the files it planned exist and the relative links of the Markdown it changed resolve
// inside the product. A document ticket otherwise passes on a verification command that never reads it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { ticketFiles, linksOf } from '../src/router-worker/ticket-files.mjs';
import { ticket, live, changed, engineRun } from './fixtures/router-worker/review.mjs';

const GUIDE = [
  '# Guide', '', 'See [setup](setup.md), [the list](/src/list/b.js "title"), ![a chart](./img/chart.png) and [later](setup.md#run).',
  '[web](https://example.com/a.md), [mail](mailto:someone@example.com), [top](#guide), [forge](//example.com/x.md).',
  '[ref]: ./setup.md', '[^1]: A footnote, not a link.', '', '```md', '[an example](not-a-file.md)', '```', '', 'Inline `[code](nope.md)` is not a link.', '',
].join('\n');
const setupOf = links => `# Setup\n\n${links}\n`;

test('linksOf reads inline links, images and reference definitions, and skips footnotes and code', () => {
  assert.deepEqual(linksOf(GUIDE), ['setup.md', '/src/list/b.js', './img/chart.png', 'setup.md#run', 'https://example.com/a.md', 'mailto:someone@example.com', '#guide', '//example.com/x.md', './setup.md']);
});

test('ticketFiles: a planned file the batch deleted or moved away is not missing; a link that leaves the product does not resolve', t => {
  const base = mkdtempSync(join(tmpdir(), 'ticket-files-')), product = join(base, 'product');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(product, 'docs'), { recursive: true });
  writeFileSync(join(base, 'outside.md'), 'outside\n');
  writeFileSync(join(product, 'docs/new.md'), '[up](../../outside.md) [here](new.md) [space](my%20file.md)\n');
  writeFileSync(join(product, 'docs/my file.md'), 'x\n');
  const moved = { id: 'US-07', paths: ['docs/**'], expectedPaths: ['docs/old.md', 'docs/gone.md', 'docs/new.md'] };
  assert.deepEqual(ticketFiles(product, [moved], ['docs/old.md', 'docs/gone.md', 'docs/new.md']), [{ ticket: 'US-07', missing: [], brokenLinks: [{ file: 'docs/new.md', link: '../../outside.md' }] }]);
  assert.deepEqual(ticketFiles(product, [moved], ['docs/my file.md']), [{ ticket: 'US-07', missing: ['docs/old.md', 'docs/gone.md'], brokenLinks: [] }], 'an absent file the batch did not change was never written; only changed Markdown is read');
  assert.deepEqual(ticketFiles(product, [moved], ['src/other.js']), [], 'a ticket that changed nothing is not committed, so it is not checked');
});

test('after fails a passed ticket whose planned file is missing or whose Markdown links do not resolve, and the tickets that build on it; the others are committed', async t => {
  const f = live(t);
  const tickets = [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['src/list/b.js']), ticket('US-05', ['src/list/c.js'], { dependsOn: ['US-01'] })];
  const broken = GUIDE.replace('[later](setup.md#run)', '[later](missing.md#run)');
  const { result } = await engineRun(f, tickets, { 'docs/guide.md': broken, 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n' });
  const closed = afterBatch({ ...f.common, result, run: ({ commands }) => commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: 'sha256:run', tail: '' })) });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.deepEqual(closed.findings.find(finding => finding.code === 'TICKET_FILES_FAILED'), { code: 'TICKET_FILES_FAILED', tickets: [{ ticket: 'US-01', missing: ['docs/setup.md'],
    brokenLinks: [{ file: 'docs/guide.md', link: 'setup.md' }, { file: 'docs/guide.md', link: './img/chart.png' }, { file: 'docs/guide.md', link: 'missing.md#run' }, { file: 'docs/guide.md', link: './setup.md' }] }] });
  assert.deepEqual(closed.tickets.map(entry => [entry.id, entry.status, entry.ticketFiles ?? null, entry.waitsOn ?? null]), [['US-01', 'not-passed', 'failed', null], ['US-03', 'passed', null, null], ['US-05', 'not-passed', null, ['US-01']]]);
  assert.deepEqual(closed.commits.map(commit => commit.ticket), ['US-03']); assert.equal(closed.holdAll, false); assert.equal(closed.status, 'review');
  assert.deepEqual(closed.setAside.map(entry => [entry.ticket, entry.state]), [['US-01', 'patch'], ['US-05', 'patch']]);
  assert.deepEqual(closed.checkRuns.commands.map(entry => entry.needed), [3, 3], 'the checker still owed a run for every ticket the engine passed');
  assert.match(closed.next.join('\n'), /check of the files of US-01 \(planned file docs\/setup\.md missing, link setup\.md in docs\/guide\.md does not resolve inside the product.*\) failed: they, and US-05, which build on them, did not pass and are not committed/);
  assert.match(f.ledger(), /CLOSED \(review\): 1 of 3 ticket\(s\) passed.*findings: TICKET_FILES_FAILED/);
  assert.deepEqual(changed(f), ['src/list/b.js']);
  const done = f.commit();
  assert.equal(done.errors, undefined, JSON.stringify(done.errors)); assert.deepEqual(done.commits.map(commit => commit.ticket), ['US-03']);
});

test('after passes a document ticket whose planned files exist and whose links resolve', async t => {
  const f = live(t);
  const guide = GUIDE.replace('![a chart](./img/chart.png)', 'a chart');
  const { result } = await engineRun(f, [ticket('US-01', ['docs/guide.md', 'docs/setup.md']), ticket('US-03', ['src/list/b.js'])],
    { 'docs/guide.md': guide, 'docs/setup.md': setupOf('Back to [the guide](guide.md).'), 'src/list/b.js': '// b\n' });
  const closed = afterBatch({ ...f.common, result, run: ({ commands }) => commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: 'sha256:run', tail: '' })) });
  assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
  assert.ok(!closed.findings.some(finding => finding.code === 'TICKET_FILES_FAILED'), JSON.stringify(closed.findings));
  assert.deepEqual(closed.commits.map(commit => commit.ticket), ['US-01', 'US-03']);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-01', 'US-03']); assert.deepEqual(changed(f), []);
});
