import { openSync, fstatSync, readSync, writeFileSync, closeSync } from 'node:fs';

// `text`: whole lines, each with its line end. A last line cut short by a hand edit or a write that died is left as it is.
export function appendToLedger(path, text) {
  const fd = openSync(path, 'a+');
  try {
    const { size } = fstatSync(fd), last = Buffer.alloc(1);
    if (size) readSync(fd, last, 0, 1, size - 1);
    writeFileSync(fd, `${size && last.toString() !== '\n' ? '\n' : ''}${text}`);
  } finally { closeSync(fd); }
}
