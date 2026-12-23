// The hand-backs of the helper session: what the owner settled with it, kept in the instance until the PM reads it
// when the owner names it (agents/pm.md, "Helper Session"). `<id>.md` is not read yet, `<id>.read.md` is.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { keepOutOfGit } from '../dashboard/todo-store.mjs';

export const HANDBACKS = 'helper-handbacks', HANDBACK_BYTES = 4000;
const ID = /^[0-9a-f]{6}$/, UNREAD = /^([0-9a-f]{6})\.md$/, FIRST_LINE = 120;
const unreadPath = (instance, id) => join(instance, HANDBACKS, `${id}.md`), readPath = (instance, id) => join(instance, HANDBACKS, `${id}.read.md`);

// Keeps a hand-back -> { id, said }; `said` is what keeping the folder out of git has to tell.
export function writeHandback(instance, text) {
  const bytes = Buffer.byteLength(text);
  if (bytes > HANDBACK_BYTES) throw new Error(`the hand-back is ${bytes} bytes, over the limit of ${HANDBACK_BYTES} bytes (one page): shorten it`);
  mkdirSync(join(instance, HANDBACKS), { recursive: true });
  const said = keepOutOfGit(instance, `${HANDBACKS}/`);
  // Random, so that an id with a typing error does not name another hand-back.
  let id; do id = randomBytes(3).toString('hex'); while (existsSync(unreadPath(instance, id)) || existsSync(readPath(instance, id)));
  writeFileSync(unreadPath(instance, id), text, { flag: 'wx' });
  return { id, said };
}

// The text of an unread hand-back, which is marked read.
export function readHandback(instance, id) {
  if (!ID.test(id)) throw new Error(`not a hand-back id: ${id}; an id is six characters, 0-9 and a-f`);
  if (existsSync(readPath(instance, id))) throw new Error(`hand-back ${id} was already read; its text is kept in ${readPath(instance, id)}`);
  if (!existsSync(unreadPath(instance, id))) throw new Error(`there is no hand-back ${id} in ${join(instance, HANDBACKS)}`);
  const text = readFileSync(unreadPath(instance, id), 'utf8');
  renameSync(unreadPath(instance, id), readPath(instance, id));
  return text;
}

// The unread hand-backs, oldest first: [{ id, date, line }].
export function unreadHandbacks(instance) {
  let names;
  try { names = readdirSync(join(instance, HANDBACKS)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return names.flatMap(name => UNREAD.exec(name)?.[1] ?? []).map(id => {
    const line = readFileSync(unreadPath(instance, id), 'utf8').trim().split(/\r?\n/)[0];
    return { id, at: statSync(unreadPath(instance, id)).mtime.toISOString(), line: line.length > FIRST_LINE ? `${line.slice(0, FIRST_LINE)}...` : line };
  }).sort((a, b) => a.at.localeCompare(b.at)).map(({ id, at, line }) => ({ id, date: at.slice(0, 10), line }));
}
