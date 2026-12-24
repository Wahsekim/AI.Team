// A sentence or a record of an external review holds only words the kit composed. Text another program wrote (a child's
// output, a system error's message) is reduced to a code in one place, causeOf of src/router-worker/kit-error.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { KitError, causeOf } from '../src/router-worker/kit-error.mjs';
import { Refusal } from '../src/router-worker/batch-record.mjs';

const FOLDER = fileURLToPath(new URL('../src/router-worker/', import.meta.url));
const MODULES = readdirSync(FOLDER).filter(name => /^(?:external-.*|codex-.*|review-route|review-external)\.mjs$/.test(name));
// Each read of a `message`, `stderr` or `stdout` in these modules that is no text for a sentence. Another one fails the test.
const ALLOWED = {
  'review-route.mjs': ['answer.message'], // the reviewer's parsed report
  'review-external.mjs': ['result.message', 'objected.message'], // the parsed second answer; the kit's own objection message
  'external-payload.mjs': ['{message}=input'], // the kit's own objection message
  'codex-calls.mjs': ['{message}=judged'], // the parsed final message
  'codex-process.mjs': ['files.stderr', 'fds.stderr'], // a path and a descriptor; its text is matched against signatures only
  'codex-executable.mjs': ['event.error?.message', 'event.message', 'run.stdout'], // matched against signatures or the version form only
  'external-snapshot.mjs': ['run.stdout'], // the file listing, read as names
};
const FIX = 'print causeOf(error, mask) of src/router-worker/kit-error.mjs, and throw a KitError for words of the kit';
function foreignText(name, source) {
  const code = source.split('\n').map(line => line.replace(/^\s*\/\/.*|\s\/\/ .*$/, '')).join('\n');
  const reads = [...code.matchAll(/((?:[\w$]+(?:\([^()]*\)|\[[^\]]*\])?\??\.)+)(message|stderr|stdout|stack)\b/g)].map(([text]) => text);
  const taken = [...code.matchAll(/\{([^{}]*)\}\s*=\s*([\w$]+)/g)].flatMap(([, names, from]) => [...names.matchAll(/\b(message|stderr|stdout|stack)\b/g)].map(([word]) => `{${word}}=${from}`));
  const caught = [...new Set([...code.matchAll(/catch \((\w+)\)/g)].map(([, error]) => error))]
    .flatMap(error => [`\${${error}}`, `String(${error})`, `${error}.toString`].filter(text => code.includes(text)));
  const opened = [...code.matchAll(/catch \(\{[^)]*\)|\bexec(?:File)?Sync\(|\b(?:Type|Range)?Error\(|stdio: 'inherit'/g)].map(([text]) => text);
  return [...reads, ...taken, ...caught, ...opened].filter(text => !(ALLOWED[name] ?? []).includes(text)).map(text => `src/router-worker/${name} uses ${text}: ${FIX}`);
}

test('no module of the external payload or its call uses the text another program wrote, outside causeOf', () => {
  assert.ok(MODULES.includes('external-snapshot.mjs') && MODULES.includes('review-external.mjs') && MODULES.includes('review-route.mjs'));
  assert.deepEqual(MODULES.flatMap(name => foreignText(name, readFileSync(`${FOLDER}${name}`, 'utf8'))), []);
});

test('the check names the file and the fix for each way to use such text, and stays silent on the kit\'s own', () => {
  const planted = ['catch (error) { return `x: ${error.code ?? error.message}`; }', 'catch (error) { return `x: ${mask(error?.message)}`; }', 'catch (error) { return `x: ${error}`; }', 'catch (error) { return String(error); }',
    'catch ({ message }) { return message; }', 'const { message } = error;', 'const { stderr } = ran;', 'need(ran.status === 0, `git failed: ${ran.stderr}`);', 'need(ok, gitRun(root, args).stderr);', 'const listed = execFileSync(\'git\', args);', 'throw new Error(`${path} is gone`);'];
  for (const line of planted) assert.match(foreignText('external-snapshot.mjs', line)[0] ?? '', /^src\/router-worker\/external-snapshot\.mjs uses .*: print causeOf/, line);
  for (const line of ['catch (error) { return `x: ${causeOf(error, mask)}`; }', 'catch (error) { return `x (${error.code ?? \'unknown\'})`; }', 'throw new KitError(`${path} is gone`);', '// the error.message of the system'])
    assert.deepEqual(foreignText('external-snapshot.mjs', line), [], line);
});

test('causeOf gives the kit\'s own words masked, a system error\'s code, and of any other error its kind alone', () => {
  const mask = text => text.replaceAll('planted', '[masked]');
  assert.equal(causeOf(new KitError('planted is not a file'), mask), '[masked] is not a file');
  assert.equal(causeOf(new Refusal('no batch is open')), 'no batch is open');
  assert.equal(causeOf(Object.assign(new Error('ENOENT: planted'), { code: 'ENOENT' }), mask), 'ENOENT');
  assert.equal(causeOf(Object.assign(new Error('planted'), { code: 'planted text' })), 'an unexpected Error');
  assert.equal(causeOf(new TypeError('planted is not a function')), 'an unexpected TypeError');
  assert.equal(causeOf('planted'), 'an unexpected error');
  assert.equal(causeOf(undefined), 'an unexpected error');
});
