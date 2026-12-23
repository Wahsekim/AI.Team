// A reviewer's wrapper names files to read before work; the kit's brief holds each whole, so the read coverage the
// judging already demands of the brief covers them, and the brief's size is the reviewer's real reading.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { periodicBrief, judgePeriodic } from '../src/router-worker/review-periodic.mjs';
import { live, ticket, runBatch, edits, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';

const NAMED = [['charter.md', 'charter.md'], ['profiles/project.md', 'profiles/project.md'], ['agents/_shared/meta-rules.md', 'kit/agents/_shared/meta-rules.md']];
const holdsWhole = (f, made) => {
  const wrapper = f.read(`.claude/agents/${made.record.wrapper}.md`);
  for (const [named, at] of NAMED) {
    assert.ok(wrapper.includes(named), `the wrapper names ${named}`);
    assert.ok(made.brief.includes(`### ${at}\n`) && made.brief.includes(f.read(at)), `${at} is in the brief whole`);
  }
  assert.match(made.brief, /## Your wrapper's reading list\n\nYour wrapper, \.claude\/agents\/\S+\.md, names the files below to read before work/);
};

test('a review brief holds whole each file the reviewer\'s wrapper names and says which it cannot find; a reviewer who reads the brief is accepted', async t => {
  const f = live(t), paths = ['src/authz.js'];
  await runBatch(f, [ticket('US-01', paths)], edits(paths));
  const wrapper = f.read('agents/roster.md').match(/\.claude\/agents\/[\w.-]+-security\.md/)[0];
  appendFileSync(join(f.root, wrapper), '\nAlso read agents/absent-notes.md.\n');
  const made = f.brief('security');
  holdsWhole(f, made);
  assert.match(made.brief, /Named by your wrapper and found neither in the team folder nor under kit\/: agents\/absent-notes\.md/);
  assert.match(made.prompt, new RegExp(`\\(\\d+ lines, about ${Math.ceil(Buffer.byteLength(made.brief) / 4)} tokens\\)`), 'the prompt gives the reading the brief asks for');
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
});

test('a periodic brief holds the wrapper\'s reading list whole too', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replace(/At counter = `[^`]*`/, 'At counter = `2`'));
  const paths = ['src/authz.js', 'src/list/view.js'], { open } = await runBatch(f, paths.map((path, i) => ticket(`US-0${i + 1}`, [path])), edits(paths));
  assert.equal(f.judge('security', transcriptOf(f, f.brief('security'))).outcome, 'accepted');
  codePassed(f);
  assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  const made = periodicBrief({ ...f.common, reviewer: 'security' });
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  holdsWhole(f, made);
  assert.equal(judgePeriodic({ ...f.common, reviewer: 'security', transcript: transcriptOf(f, made), projectsRoot: f.projectsRoot }).outcome, 'accepted');
});

test('from a seed-made wrapper the brief holds only its "Read before work" list, finds _shared/ under agents/, and names the base persona for the reviewer to read', async t => {
  const f = live(t), paths = ['src/authz.js'];
  await runBatch(f, [ticket('US-01', paths)], edits(paths));
  const wrapper = f.read('agents/roster.md').match(/\.claude\/agents\/[\w.-]+-security\.md/)[0], head = f.read(wrapper).match(/^---\n[\s\S]*?\n---\n/)[0];
  const seed = readFileSync(new URL('../agents/_seeds/role-wrapper.template.md', import.meta.url), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
  writeFileSync(join(f.root, wrapper), head + seed.replace('{{BASE_AGENT_ABSOLUTE_PATH | or:synthetic}}', '/opt/personas/security-engineer.md')
    .replaceAll('{{ROLE_ID}}', 'security').replace(/\{\{[^}]*\}\}/g, 'x'));
  const made = f.brief('security'), held = [...made.brief.matchAll(/^### (\S+\.md)$/gm)].map(m => m[1]);
  const listed = ['agents/security.md', 'profiles/project.md', 'profiles/stack.md', 'agents/templates.md', 'agents/_shared/meta-rules.md', 'agents/_shared/verify-discipline.md', 'agents/lessons.md'];
  assert.deepEqual(held, listed.map(path => [path, `kit/${path}`].find(at => existsSync(join(f.root, at)))), 'each file on the list, nothing else');
  for (const mentioned of ['pm.md', 'roster.md', 'SECURITY.md']) assert.ok(!held.some(at => at.endsWith(mentioned)), `${mentioned} is only mentioned, not on the list`);
  assert.match(made.brief, /Your wrapper also names \/opt\/personas\/security-engineer\.md to read before work, which this brief does not hold: read it from your wrapper/);
  assert.doesNotMatch(made.brief, /found neither in the team folder nor under kit\/: [^\n]*verify-discipline/);
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
});
