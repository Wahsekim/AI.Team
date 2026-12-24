import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const moduleOf = name => JSON.stringify(new URL(`../../../src/router-worker/${name}`, import.meta.url).href);
// A command that holds the lease for 1.5 s, runs `last`, records under the team's verdict lock as review-brief does, then releases the lease and ends.
export async function leaseHolder(t, f, last = '') {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { acquireLease, releaseLease } from ${moduleOf('lease.mjs')}; import { lockedIn } from ${moduleOf('claim-lock.mjs')};
const productRoot = ${JSON.stringify(f.product)}, taken = acquireLease({ teamRoot: ${JSON.stringify(f.root)}, productRoot, command: true }); process.stdout.write(taken.status + '\\n');
setTimeout(async () => { try { ${last} lockedIn(${JSON.stringify(f.root)}, () => {}, undefined, { waitMs: 500 }); } catch (error) { console.error(error.message); process.exitCode = 3; } releaseLease({ productRoot, lease: taken.lease.digest }); }, 1500);`], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let said = ''; child.stderr.on('data', data => { said += data; });
  const exit = once(child, 'exit');
  assert.equal(String((await once(child.stdout, 'data'))[0]).trim(), 'held');
  return async () => { const [code] = await exit; assert.equal(code, 0, said); };
}
// `last` that ends the review of the batch, as resolve does.
export const endsReview = f => `(await import(${moduleOf('write-boundary.mjs')})).closeBoundary({ teamRoot: ${JSON.stringify(f.root)} });`;
