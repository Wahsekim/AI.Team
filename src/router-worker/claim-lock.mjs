import { mkdirSync, writeFileSync, readdirSync, readFileSync, lstatSync, unlinkSync, rmdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { VERDICTS_FILE } from './batch-files.mjs';
import { Refusal } from './batch-record.mjs';

// The lock on a record is the folder <file>.lock, and a claim is an empty file in it named <pid>.<token>. A command claims,
// then lists: it holds the lock when its own claim is there and no other living process has one, and withdraws otherwise.
// Of two that claim at once, the later one lists the earlier, so both never hold it. No name is used by two processes, so
// removing the claim of a process that is gone removes nothing else. The earlier kit's lock, one file at the folder's path,
// is never removed here: a command of that kit may have made it anew since it was read.
const CLAIM = /^([1-9]\d*)\.[0-9a-f-]{36}$/;
// Longer than any hold: a hold reads files, runs four git commands of at most 20 s for the lease, and may run a git show.
const WAIT_MS = 300000;
// The earlier kit's lock holds "<pid> <time> <random>", and is empty while it is being written.
const UNWRITTEN_MS = 60000;
const POLL_MS = 20;
const own = new Set();
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const attempt = (step, ...expected) => { try { step(); return true; } catch (error) { if (expected.includes(error?.code)) return false; throw error; } };
const running = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; } };

function claimsAt(folder) {
  try { return readdirSync(folder).filter(name => CLAIM.test(name)).sort().map(name => ({ name, file: join(folder, name), pid: Number(CLAIM.exec(name)[1]) })); }
  catch (error) { if (error?.code === 'ENOENT') return []; if (error?.code !== 'ENOTDIR') throw error; }
  let text = ''; attempt(() => { text = readFileSync(folder, 'utf8'); }, 'ENOENT', 'EISDIR');
  return [{ name: null, earlier: true, file: folder, pid: Number(/^([1-9]\d*) /.exec(text)?.[1]) || null }];
}
function leftBehind({ name, file, pid }) {
  // A claim with this process's id that this process did not make is an ended one's, whose id was used again.
  if (pid !== null) return pid === process.pid ? !own.has(name) : !running(pid);
  return Math.abs(Date.now() - (lstatSync(file, { throwIfNoEntry: false })?.mtimeMs ?? NaN)) > UNWRITTEN_MS;
}
const removed = ({ file }) => { try { unlinkSync(file); return true; } catch (error) { return error?.code === 'ENOENT'; } };
const inTheWay = claims => claims.find(claim => claim.earlier || !(leftBehind(claim) && removed(claim))) ?? null;

// Null when this process holds the lock, else the claim it waits for.
function claimed(folder, mine) {
  const other = inTheWay(claimsAt(folder)), again = { file: folder, pid: null };
  if (other) return other;
  attempt(() => mkdirSync(folder), 'EEXIST');
  // The folder may go with the last claim in it (macOS then answers EINVAL), or be the earlier kit's file, before this claim is made.
  if (!attempt(() => writeFileSync(join(folder, mine), '', { flag: 'wx' }), 'ENOENT', 'ENOTDIR', 'EINVAL')) return again;
  const claims = claimsAt(folder), rival = inTheWay(claims.filter(claim => claim.name !== mine)) ?? (claims.some(claim => claim.name === mine) ? null : again);
  if (rival) release(folder, mine);
  return rival;
}
// Neither step may hide what the judge returned or threw. An empty folder holds nobody, and a claim that could not be removed ends with its process.
function release(folder, mine) {
  for (const step of [() => unlinkSync(join(folder, mine)), () => rmdirSync(folder)]) try { step(); } catch { /* see above */ }
}

// Runs `judge`, which is synchronous, while no other command of the team runs one on `file`.
export function lockedIn(instance, judge, file = VERDICTS_FILE, { waitMs = WAIT_MS } = {}) {
  const folder = join(instance, `${file}.lock`), mine = `${process.pid}.${randomUUID()}`;
  own.add(mine);
  try {
    // The wait is counted in polls: a machine that slept held up the holder too.
    for (let waitedFor = null, waited = 0, other; (other = claimed(folder, mine));) {
      if (other.earlier && leftBehind(other)) throw new Refusal(`The lock ${relative(instance, other.file)} of this team was left by an earlier kit${other.pid === null ? ' and names no process' : ', and its process is gone'}. When no kit command is running, remove that file under the instance root, then run this command again`);
      if (other.file !== waitedFor) { waitedFor = other.file; waited = 0; }
      if (waited >= waitMs) throw new Refusal(held(relative(instance, other.file), other.pid, waited));
      const poll = POLL_MS * (1 + Math.random());
      sleep(poll); waited += poll;
    }
    return judge();
  } finally { release(folder, mine); own.delete(mine); }
}
const held = (file, pid, waited) => pid === null
  ? `The lock ${file} of this team names no process and was not released in ${Math.round(waited / 1000)} s. When no kit command is running, remove that file under the instance root, then run this command again`
  : `Process ${pid} holds the lock ${file} of this team and did not release it in ${Math.round(waited / 1000)} s. Wait for that command to end, then run this one again. When process ${pid} is not a kit command, remove that file under the instance root`;
