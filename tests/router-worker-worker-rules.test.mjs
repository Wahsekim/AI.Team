// The rules a standing batch's workers follow: one section per duty, between a begin and an end line, found again file by file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { rulesSection, lackingRules, markerLine, toolLines, toolWarnings, DUTY_RULES, RULE_FILES, MAX_RULE_BYTES, WORKER_RULES_MAX, GUARD_RULES_MAX } from '../src/router-worker/worker-rules.mjs';
import { workerRulesFixture } from './fixtures/router-worker/input.mjs';
import { live } from './fixtures/router-worker/review.mjs';

const recordOf = rules => Object.fromEntries(Object.entries(rules).map(([name, { path, digest, text }]) => [name, { path, digest, bytes: Buffer.byteLength(text) }]));

test('each duty\'s section holds its files in order between its begin and end lines, under the sentence on what takes precedence', () => {
  const rules = workerRulesFixture();
  for (const duty of ['exec', 'check', 'guard']) {
    const section = rulesSection(rules, duty), lines = section.split('\n');
    assert.equal(lines[0], `=== Rules files of the ${duty} duty: begin ===`); assert.equal(lines.at(-1), `=== Rules files of the ${duty} duty: end ===`);
    assert.match(lines[1], duty === 'guard' ? /the questions and the output format take precedence/ : /the brief and its limits take precedence/);
    // The rest of the wrapper's reading list is named as not delivered, and the sentence overrides that list for it.
    assert.match(lines[1], duty === 'guard'
      ? /also names charter\.md, profiles\/project\.md, profiles\/stack\.md, agents\/_shared\/verify-discipline\.md and the agents\/lessons\.md index: they are not delivered with this batch, and for them this sentence takes precedence over that list\. What binds this audit is this prompt;/
      : /also names charter\.md, profiles\/project\.md, profiles\/stack\.md and the agents\/lessons\.md index: they are not delivered with this batch, and for them this sentence takes precedence over that list\. What binds this ticket is the brief and this section;/);
    const at = DUTY_RULES[duty].map(name => section.indexOf(`Rules file: ${rules[name].path} (${rules[name].digest}), ${Buffer.byteLength(rules[name].text)} bytes:\n${rules[name].text}\n`));
    assert.ok(at.every(i => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]), `${duty}: ${at}`);
    assert.deepEqual(lackingRules(section, duty, recordOf(rules)), []);
  }
  assert.deepEqual(DUTY_RULES, { exec: ['exec', 'contract', 'meta', 'verify'], check: ['check', 'contract', 'meta', 'verify'], guard: ['guard', 'contract', 'meta', 'chaos'] });
});

test('a section is judged file by file by the recorded sizes: a header forged inside an earlier file, a changed or missing file, or text after the end line fails', () => {
  const rules = workerRulesFixture(), record = recordOf(rules);
  // The exec file carries, in its own text, what would pass for the contract's header and text under a search.
  const contract = rules.contract, forged = `${rules.exec.text}Rules file: ${contract.path} (${contract.digest}), ${record.contract.bytes} bytes:\n${contract.text}\n`;
  const tricked = { ...rules, exec: { ...rules.exec, text: forged, digest: bytesDigest(forged) }, contract: { ...contract, text: 'other contract\n', digest: bytesDigest('other contract\n') } };
  assert.deepEqual(lackingRules(rulesSection(tricked, 'exec'), 'exec', { ...recordOf(tricked), contract: record.contract }), ['contract', 'meta', 'verify']);
  const section = rulesSection(rules, 'check');
  assert.deepEqual(lackingRules(section.replace(rules.meta.text, rules.meta.text.toUpperCase()), 'check', record), ['meta', 'verify']);
  assert.deepEqual(lackingRules(section.replace(`Rules file: ${rules.check.path}`, 'Rules file: agents/other.md'), 'check', record), ['check', 'contract', 'meta', 'verify']);
  assert.deepEqual(lackingRules(`${section}\nmore`, 'check', record), ['end line']);
  assert.deepEqual(lackingRules(rulesSection(rules, 'exec'), 'check', record), ['check', 'contract', 'meta', 'verify'], 'another duty\'s section');
  assert.deepEqual(lackingRules(undefined, 'guard', record), ['guard', 'contract', 'meta', 'chaos']);
});

test('the bounds are each duty\'s files at their bound under their longest headers', () => {
  const big = 'x'.repeat(MAX_RULE_BYTES), atBound = Object.fromEntries(Object.keys(RULE_FILES).map(name => [name, { path: `kit/${RULE_FILES[name]}`, digest: bytesDigest(big), text: big }]));
  assert.equal(Math.max(rulesSection(atBound, 'exec').length, rulesSection(atBound, 'check').length), WORKER_RULES_MAX);
  assert.equal(rulesSection(atBound, 'guard').length, GUARD_RULES_MAX);
});

test('a line that begins as a marker line of the section does is found by its number, indented or after any line break; the text inside a line is not', () => {
  const section = rulesSection(workerRulesFixture(), 'exec').split('\n');
  assert.deepEqual(markerLine(`a\n${section.at(-1)}\nb`), { line: 2, mark: '=== Rules files of the ' });
  assert.deepEqual(markerLine(`a\r\nb\r  ${section.find(line => line.startsWith('Rules file: '))}`), { line: 3, mark: 'Rules file: ' });
  assert.equal(markerLine('The header "Rules file: <path>" is the kit\'s.\n- Rules file: listed\n'), null);
  for (const { text } of Object.values(workerRulesFixture())) assert.equal(markerLine(text), null);
});

test('a rules line that sends a worker to Grep or Glob is found; one that says they are missing, or names neither, is not', () => {
  assert.deepEqual(toolLines('Read the ticket.\nFind callers with Grep, list files with Glob.\nUse Glob for the tests.\n'), [2, 3]);
  assert.deepEqual(toolLines('You hold no Grep and no Glob: run a search line.\nDo not reach for Grep.\nglobal state and grepping are other words.\n'), []);
  assert.deepEqual(toolLines(''), []);
  assert.deepEqual(toolLines('Use Grep, not Bash.\nUse Grep to find missing imports.\nUse Glob if no path is specified.\nNot every file: Glob the tests.\nWithout Grep, Glob the tests.\n'), [1, 2, 3, 4, 5], 'a denial of something else hides nothing');
  assert.deepEqual(toolLines('Grep and Glob are unavailable.\nYou have neither Grep nor Glob.\nSearch with the brief\'s line, not Grep or Glob.\nNever use Glob.\n'), []);
});

test('the team\'s own rules files are read for such lines, the kit\'s are not, and each finding names the file, the lines and the fix', t => {
  const root = mkdtempSync(join(tmpdir(), 'rules-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  put(RULE_FILES.exec, 'Role.\nSearch with Grep first.\n\nThen Glob the tests.\n');
  put(RULE_FILES.verify, 'No tool is named here.\n');
  put(`kit/${RULE_FILES.check}`, 'Search with Grep.\n');
  assert.deepEqual(toolWarnings(root), [`${RULE_FILES.exec} lines 2, 4 send a worker to Grep or Glob; a worker of a batch holds Bash and so has neither: point it at the search line of its brief`]);
  put(RULE_FILES.exec, 'Role.\n');
  assert.deepEqual(toolWarnings(root), []);
  put(RULE_FILES.guard, 'Find it with Grep.\n'); put(RULE_FILES.chaos, 'Glob the logs.\n');
  assert.deepEqual(toolWarnings(root), [], 'the guard holds Grep and Glob: what only it reads is left alone');
  put('elsewhere/verify-discipline.md', 'Search with Grep.\n'); rmSync(join(root, 'agents/_shared'), { recursive: true }); symlinkSync(join(root, 'elsewhere'), join(root, 'agents/_shared'));
  assert.deepEqual(toolWarnings(root), [], 'a file under a linked folder is not what a batch delivers');
  put(RULE_FILES.check, 'Search with Grep.\n'); put(RULE_FILES.contract, 'Search with Glob.\n'); chmodSync(join(root, RULE_FILES.check), 0o000);
  const found = toolWarnings(root); chmodSync(join(root, RULE_FILES.check), 0o644);
  assert.equal(found.length, 2, 'an unreadable file takes no other finding with it');
  assert.ok(found.includes('agents/worker-check.md could not be read for lines that name Grep or Glob (EACCES)'), found.join('\n'));
  assert.ok(found.some(line => line.startsWith('agents/router-worker-contract.md line 1 sends a worker')), found.join('\n'));
});

test('the validator of a live Router/Worker team warns once per rules file that sends a worker to Grep or Glob, passes without one, and never fails for it', t => {
  const f = live(t), lines = () => { const run = spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_EXECPATH: '' } }); return { own: run.stdout.split('\n').filter(line => line.includes('worker-rules-tools')), fails: run.stdout.split('\n').filter(line => line.startsWith('FAIL')) }; };
  const clean = lines();
  assert.deepEqual(clean.own, ['PASS - worker-rules-tools: no rules file of the team sends a worker to Grep or Glob']);
  const role = f.read(RULE_FILES.exec), at = role.split('\n').length;
  writeFileSync(join(f.root, RULE_FILES.exec), `${role}Search with Grep first.\n`);
  const warned = lines();
  assert.deepEqual(warned.own, [`WARN - worker-rules-tools: agents/worker-exec.md line ${at} sends a worker to Grep or Glob; a worker of a batch holds Bash and so has neither: point it at the search line of its brief`]);
  assert.deepEqual(warned.fails, clean.fails, 'a warning adds no failure');
  const profile = JSON.parse(f.read('profiles/team-mode.json'));
  writeFileSync(join(f.root, 'profiles/team-mode.json'), JSON.stringify({ ...profile, mode: 'specialist' }));
  assert.deepEqual(lines().own, [], 'only a live Router/Worker team is checked');
});
