import { openSync, fstatSync, readSync, appendFileSync, closeSync } from 'node:fs';

function endsMidLine(path) {
  let fd;
  try { fd = openSync(path, 'r'); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  try {
    const { size } = fstatSync(fd), last = Buffer.alloc(1);
    return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
  } finally { closeSync(fd); }
}

// `text`: whole lines, each with its line end. A last line cut short by a hand edit or a write that died is left as it is.
export function appendToLedger(path, text) {
  appendFileSync(path, `${endsMidLine(path) ? '\n' : ''}${text}`);
}
