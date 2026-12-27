// The hand-backs of the helper session: what the owner settled with it, kept in the instance until the PM reads it,
// on the helper's message or at its next start (agents/pm.md, "Helper Session"). `<id>.md` is not read yet, `<id>.read.md` is.
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { keepOutOfGit } from '../dashboard/todo-store.mjs';

export const HANDBACKS = 'helper-handbacks', HANDBACK_BYTES = 4000;
const ID = /^[0-9a-f]{6}$/, UNREAD = /^([0-9a-f]{6})\.md$/;
const unreadPath = (instance, id) => join(instance, HANDBACKS, `${id}.md`), readPath = (instance, id) => join(instance, HANDBACKS, `${id}.read.md`);
const entryAt = path => lstatSync(path, { throwIfNoEntry: false });

// charter.md is what scripts/validate-team.sh tells a deployment by.
function needTeam(instance) {
  if (!['charter.md', 'profiles/team-mode.json'].some(path => entryAt(join(instance, path))?.isFile())) throw new Error(`not the instance of a team: ${instance} has no charter.md and no profiles/team-mode.json`);
}

// Whether the instance has its hand-back folder; anything else in its place is refused.
function hasFolder(instance) {
  const path = join(instance, HANDBACKS), entry = entryAt(path);
  if (entry && !entry.isDirectory()) throw new Error(entry.isSymbolicLink() ? `${path} is a symbolic link, which is not followed` : `${path} is not a folder`);
  return Boolean(entry);
}

// Keeps a hand-back -> { id, said }; `said` is what keeping the folder out of git has to tell.
export function writeHandback(instance, text) {
  needTeam(instance);
  const bytes = Buffer.byteLength(text);
  if (bytes > HANDBACK_BYTES) throw new Error(`the hand-back is ${bytes} bytes, over the limit of ${HANDBACK_BYTES} bytes (one page): shorten it`);
  if (!hasFolder(instance)) mkdirSync(join(instance, HANDBACKS), { recursive: true });
  const said = keepOutOfGit(instance, `${HANDBACKS}/`);
  // Random, so that an id with a typing error does not name another hand-back.
  let id; do id = randomBytes(3).toString('hex'); while (entryAt(unreadPath(instance, id)) || entryAt(readPath(instance, id)));
  writeFileSync(unreadPath(instance, id), text, { flag: 'wx' });
  return { id, said };
}

// The text of an unread hand-back, which is marked read.
export function readHandback(instance, id) {
  needTeam(instance);
  if (!ID.test(id)) throw new Error(`not a hand-back id: ${id}; an id is six characters, 0-9 and a-f`);
  hasFolder(instance);
  if (entryAt(readPath(instance, id))) throw new Error(`hand-back ${id} was already read; its text is kept in ${readPath(instance, id)}`);
  const entry = entryAt(unreadPath(instance, id));
  if (!entry) throw new Error(`there is no hand-back ${id} in ${join(instance, HANDBACKS)}`);
  if (!entry.isFile()) throw new Error(`${unreadPath(instance, id)} is not a regular file`);
  const text = readFileSync(unreadPath(instance, id), 'utf8');
  renameSync(unreadPath(instance, id), readPath(instance, id));
  return text;
}

// The unread hand-backs, oldest first: [{ id, date, bytes }]. None of their text is read here: reading one marks it read.
export function unreadHandbacks(instance) {
  if (!hasFolder(instance)) return [];
  return readdirSync(join(instance, HANDBACKS)).flatMap(name => UNREAD.exec(name)?.[1] ?? []).flatMap(id => {
    const entry = entryAt(unreadPath(instance, id));
    return entry?.isFile() ? [{ id, at: entry.mtime.toISOString(), bytes: entry.size }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at)).map(({ id, at, bytes }) => ({ id, date: at.slice(0, 10), bytes }));
}
