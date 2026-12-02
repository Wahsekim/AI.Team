// The rules a standing batch's workers follow: one section per duty, between a begin and an end line, found again file by file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { rulesSection, lackingRules, DUTY_RULES, RULE_FILES, MAX_RULE_BYTES, WORKER_RULES_MAX, GUARD_RULES_MAX } from '../src/router-worker/worker-rules.mjs';
import { workerRulesFixture } from './fixtures/router-worker/input.mjs';

const recordOf = rules => Object.fromEntries(Object.entries(rules).map(([name, { path, digest, text }]) => [name, { path, digest, bytes: Buffer.byteLength(text) }]));

test('each duty\'s section holds its files in order between its begin and end lines, under the sentence on what takes precedence', () => {
  const rules = workerRulesFixture();
  for (const duty of ['exec', 'check', 'guard']) {
    const section = rulesSection(rules, duty), lines = section.split('\n');
    assert.equal(lines[0], `=== Rules files of the ${duty} duty: begin ===`); assert.equal(lines.at(-1), `=== Rules files of the ${duty} duty: end ===`);
    assert.match(lines[1], duty === 'guard' ? /the questions and the output format take precedence/ : /the brief and its limits take precedence/);
    const at = DUTY_RULES[duty].map(name => section.indexOf(`Rules file: ${rules[name].path} (${rules[name].digest}), ${Buffer.byteLength(rules[name].text)} bytes:\n${rules[name].text}\n`));
    assert.ok(at.every(i => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]), `${duty}: ${at}`);
    assert.deepEqual(lackingRules(section, duty, recordOf(rules)), []);
  }
  assert.deepEqual(DUTY_RULES, { exec: ['exec', 'contract', 'meta', 'verify'], check: ['check', 'contract', 'meta', 'verify'], guard: ['guard', 'chaos'] });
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
  assert.deepEqual(lackingRules(undefined, 'guard', record), ['guard', 'chaos']);
});

test('the bounds are each duty\'s files at their bound under their longest headers', () => {
  const big = 'x'.repeat(MAX_RULE_BYTES), atBound = Object.fromEntries(Object.keys(RULE_FILES).map(name => [name, { path: `kit/${RULE_FILES[name]}`, digest: bytesDigest(big), text: big }]));
  assert.equal(Math.max(rulesSection(atBound, 'exec').length, rulesSection(atBound, 'check').length), WORKER_RULES_MAX);
  assert.equal(rulesSection(atBound, 'guard').length, GUARD_RULES_MAX);
});
