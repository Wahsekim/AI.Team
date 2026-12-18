// ADR 0012 decision 20: the disclosure check on the exact bytes that would leave the machine. Every secret below is
// synthetic and built at run time, so no line of this file looks like a real credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { builtInFindings, checkBytes, runScanner, exposureOf, matchedTexts } from '../src/router-worker/external-disclosure.mjs';
import { SYNTHETIC, at } from './support/external-synthetic.mjs';


test('the built-in check finds each kind of private key, token, header, credential and personal data, by kind and line, never echoing the value', () => {
  for (const [name, value] of Object.entries(SYNTHETIC)) {
    const found = builtInFindings(`first line\nsome text ${value} more\n`);
    assert.equal(found.length >= 1, true, `${name} not found`);
    assert.equal(found[0].kind, name.split('#')[0], name);
    assert.equal(found[0].line, 2, name);
    assert.equal(JSON.stringify(found).includes(value), false, `${name} echoed`);
  }
});

test('the built-in check passes ordinary code, documentation addresses, invalid card digits, timestamps, versions and dates', () => {
  const clean = ['const token = getToken();', 'password: process.env.DB_PASSWORD', 'Authorization: Bearer ${token}', at('jo', '@', 'example.com'),
    at('git', '@', 'github.com:org/repo.git'), '4111 1111 1111 1112', 'created 1734400000000', 'version 1.2.3 of 2026-12-17', 'see line 42 of 3 files',
    'export const DIFF_CAP = 60000;', 'in 2 places on the road'];
  for (const text of clean) assert.deepEqual(builtInFindings(text), [], text);
});

test('a credential only in a removed diff line and one printed by a passing command are found', () => {
  const deleted = `diff --git a/src/db.js b/src/db.js\n@@ -1,2 +1,1 @@\n-${SYNTHETIC['credential-assignment']}\n const pool = open();\n`;
  assert.equal(builtInFindings(deleted)[0].kind, 'credential-assignment');
  assert.equal(builtInFindings(`### \`npm test\`: exit 0\n\`\`\`\`\nconnecting with ${SYNTHETIC['credential-assignment#env']}\n\`\`\`\`\n`)[0].kind, 'credential-assignment');
});

function scratch(t) { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-disc-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
// A team scanner: copies the file it is given next to it, then exits with the code its name asks for.
function scanner(dir, code, { sleep = 0 } = {}) {
  const script = join(dir, `scan-${code}.mjs`);
  writeFileSync(script, `import { copyFileSync } from 'node:fs';\nconst [file] = process.argv.slice(2);\nif (process.argv.length !== 3) process.exit(3);\ncopyFileSync(file, ${JSON.stringify(join(dir, 'seen.bin'))});\nconst until = Date.now() + ${sleep}; while (Date.now() < until);\nprocess.exit(${code});\n`);
  return { command: [process.execPath, script], timeoutMs: 2000 };
}

test('the team scanner reads one file path holding exactly the buffer checked: exit 0 clean, 1 a finding, any other exit, a timeout or a missing executable an error', t => {
  const dir = scratch(t), buffer = Buffer.from('payload bytes é\n');
  const clean = checkBytes(buffer, { scanner: scanner(dir, 0), scratch: dir });
  assert.equal(clean.sha256, `sha256:${createHash('sha256').update(buffer).digest('hex')}`);
  assert.deepEqual(readFileSync(join(dir, 'seen.bin')), buffer);
  assert.deepEqual([clean.clean, clean.scanner.result, clean.bytes], [true, 'clean', buffer.length]);
  assert.deepEqual([checkBytes(buffer, { scanner: scanner(dir, 1), scratch: dir }).clean, runScanner(scanner(dir, 1), join(dir, 'seen.bin')).result], [false, 'finding']);
  assert.equal(runScanner(scanner(dir, 2), join(dir, 'seen.bin')).result, 'error');
  assert.equal(checkBytes(buffer, { scanner: scanner(dir, 2), scratch: dir }).clean, false);
  const slow = runScanner({ ...scanner(dir, 0, { sleep: 5000 }), timeoutMs: 300 }, join(dir, 'seen.bin'));
  assert.deepEqual([slow.result, /timed out/.test(slow.detail)], ['error', true]);
  assert.equal(runScanner({ command: [join(dir, 'no-such-scanner')], timeoutMs: 1000 }, join(dir, 'seen.bin')).result, 'error');
  assert.deepEqual([checkBytes(buffer, { scratch: dir }).scanner.result, checkBytes(buffer, { scratch: dir }).clean], ['not-configured', true]);
});

test('a built-in finding fails the check whatever the scanner says, and binary bytes are scanned too', t => {
  const dir = scratch(t);
  const flagged = checkBytes(Buffer.from(`text ${SYNTHETIC['access-token#github']}\n`), { scanner: scanner(dir, 0), scratch: dir });
  assert.deepEqual([flagged.clean, flagged.findings[0].kind], [false, 'access-token']);
  const binary = Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(SYNTHETIC['private-key'])]);
  assert.equal(checkBytes(binary, {}).findings[0].kind, 'private-key');
});

test('absolute paths of the roots or the home folder and declared environment values are exposures', () => {
  const roots = ['/synthetic/product', '/synthetic/team'];
  assert.deepEqual(exposureOf('see src/a.js\n', { paths: roots, values: ['s3cr3t-value'] }), []);
  assert.deepEqual(exposureOf('x\nat /synthetic/product/src/a.js:3\n', { paths: roots, values: [] }), [{ kind: 'absolute-path', line: 2 }]);
  assert.deepEqual(exposureOf(`in ${homedir()}/notes\n`, { paths: [], values: [] }), [{ kind: 'absolute-path', line: 1 }]);
  assert.deepEqual(exposureOf('a\nb\nuses s3cr3t-value here\n', { paths: [], values: ['s3cr3t-value'] }), [{ kind: 'environment-value', line: 3 }]);
});

// Review of slice X, round 2: the credential a recognized header or key carries is kept alone too, so a text that
// repeats it without its label is still found in a message.
test('matchedTexts keeps each credential alone beside the text matched; a kind whose match is the value adds nothing', () => {
  const texts = text => matchedTexts(Buffer.from(`${text}\n`)), aloneOf = kind => SYNTHETIC[kind].split(/[ =]/).at(-1);
  const token = aloneOf('authorization-header'), session = aloneOf('cookie-header');
  assert.deepEqual(texts(SYNTHETIC['authorization-header']), [SYNTHETIC['authorization-header'], `Bearer ${token}`, token]);
  assert.deepEqual(texts(`${SYNTHETIC['cookie-header']}; theme=darkblue`), [SYNTHETIC['cookie-header'], session, 'darkblue']);
  assert.deepEqual(texts(at('Set-', SYNTHETIC['cookie-header'], '; Path=/; Domain=example.com')), [at('Set-', SYNTHETIC['cookie-header']), session]);
  const folded = SYNTHETIC['cookie-header'].replace(': ', ':\n ');
  assert.deepEqual(texts(`${folded}; theme=darkblue`), [folded, session, 'darkblue'], 'a header folded over a line break keeps its values');
  assert.deepEqual(texts(SYNTHETIC['credential-assignment']), [SYNTHETIC['credential-assignment'].replace('const ', ''), 'w'.repeat(12)]);
  assert.deepEqual(texts(SYNTHETIC['credential-assignment#env']), [SYNTHETIC['credential-assignment#env'], 'v'.repeat(16)]);
  assert.deepEqual(texts(SYNTHETIC['private-key']), [SYNTHETIC['private-key'].split('\n')[0], SYNTHETIC['private-key'].split('\n')[1]]);
  for (const kind of Object.keys(SYNTHETIC).filter(kind => !/^(?:authorization-header|cookie-header|credential-assignment|private-key)/.test(kind)))
    assert.equal(texts(SYNTHETIC[kind]).length, 1, kind);
});
