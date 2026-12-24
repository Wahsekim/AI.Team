// ADR 0012 decision 20: an absolute path of this machine is found in what would leave it, and masked in what the kit shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { exposureOf, maskOf } from '../src/router-worker/external-disclosure.mjs';

const ROOTS = ['/synthetic/product', '/synthetic/team'];

test('absolute paths of the roots or the home folder are exposures, each line once', () => {
  assert.deepEqual(exposureOf('see src/a.js\n', ROOTS), []);
  assert.deepEqual(exposureOf('x\nat /synthetic/product/src/a.js:3 and /synthetic/team/b\n', ROOTS), [{ kind: 'absolute-path', line: 2 }]);
  assert.deepEqual(exposureOf(`in ${homedir()}/notes\n`, []), [{ kind: 'absolute-path', line: 1 }]);
});

test('a name is shown with each absolute path replaced by its kind, a root inside another as one', () => {
  const mask = maskOf([...ROOTS, '/synthetic/team/reviews']);
  assert.equal(mask('cat /synthetic/product/a /synthetic/team/reviews/b src/c'), 'cat [absolute-path]/a [absolute-path]/b src/c');
  assert.equal(maskOf()(`ls ${homedir()}/x`), 'ls [absolute-path]/x');
});
