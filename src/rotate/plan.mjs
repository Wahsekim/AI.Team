import { Refusal } from '../router-worker/batch-record.mjs';
import { ARCHIVE, LOGS } from './caps.mjs';
import { cutLifecycle } from './lifecycle.mjs';
import { cutDecisions } from './decisions.mjs';
import { cutMemory } from './memory.mjs';
import { RECORD } from './names.mjs';

// One log as a rotation sees it. A cut, made by the module of the log, is
// { from: the first line that may move, keeps: a Set of the later lines that stay, said: [why lines stay], held: what alone keeps the log whole, or null,
//   endsAt(at): whether what moves may end just before that line, archiveOf(moved): the archive's name from the moved lines alone, unit(moved): what moves in words, check(moved): refuses lines no archive may take,
//   record(moved, archive): the line that names the archive in the live file (none for the lifecycle, whose entry numbers never come back), notices(moved): [text] }.
// The plan is { name, path, cap, before, moves: { unit, lines, bytes } | null, archive: { path, text, exists } | null, live, said, held, notices, refusal }.
const CUTS = { lifecycle: cutLifecycle, decisions: cutDecisions, memory: cutMemory };
const PREFIX = { lifecycle: 'lifecycle-', decisions: 'pm-decisions-archive-', memory: 'pm-archive-' };
export const linesOf = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const sizeOf = text => ({ bytes: Buffer.byteLength(text), lines: linesOf(text).length });

export function standsIn(lines, from, wanted) {
  let next = 0;
  for (let at = from; at < lines.length && next < wanted.length; at++) if (lines[at] === wanted[next]) next++;
  return wanted.length > 0 && next === wanted.length;
}
// The lines of a rotation that stopped before it replaced the log, or null when this command would not have written that archive:
// it leaves no line that may move above the last one it takes. The log may have grown since, so the plan of today can name another archive.
function cutOff(lines, cut, { name, text }) {
  const wanted = linesOf(text), moved = [];
  let at = cut.from;
  for (; at < lines.length && moved.length < wanted.length; at++) { if (cut.keeps.has(at)) continue; if (lines[at] !== wanted[moved.length]) return null; moved.push(at); }
  return moved.length === wanted.length && (at === lines.length || cut.endsAt(at)) && cut.archiveOf(wanted) === name ? moved : null;
}

// The archives a record names, in the log or in another archive of it: their rotations finished, so lines like theirs in the log are new ones.
const finishedOf = (lines, archives) => new Set([...lines, ...archives.flatMap(file => linesOf(file.text))].map(line => RECORD.exec(line)?.[1]).filter(Boolean));

function movesOf(name, lines, cut, archives) {
  const own = archives.filter(file => file.name.startsWith(PREFIX[name])), finished = finishedOf(lines, own);
  const [archive, second] = own.filter(file => !finished.has(file.name) && standsIn(lines, cut.from, linesOf(file.text)));
  if (!archive) return { moved: lines.flatMap((_, at) => at >= cut.from && !cut.keeps.has(at) ? [at] : []), archive: null };
  const moved = second ? null : cutOff(lines, cut, archive);
  if (!moved) throw new Refusal(`${ARCHIVE}/${(second ?? archive).name} exists with other content than this command would have written, or holds lines that must now stay. The log still has every line of it: remove that archive, then run this command again`);
  return { moved, archive };
}

function rotated(name, text, state) {
  const { path } = LOGS[name], lines = linesOf(text), cut = CUTS[name](lines, state), { moved, archive: unfinished } = movesOf(name, lines, cut, state.archives);
  const said = { said: cut.said, held: cut.held };
  if (!moved.length) return { ...said, moves: null, archive: null, live: text, notices: [] };
  const taken = moved.map(at => lines[at]), content = taken.join('');
  cut.check(taken);
  const file = unfinished?.name ?? cut.archiveOf(taken), there = state.archives.find(entry => entry.name === file);
  if (there && there.text !== content) throw new Refusal(`${ARCHIVE}/${file} exists with other content. An archive is never rewritten: compare the two, then rename that file so that it still sorts in time order, and run this command again`);
  const gone = new Set(moved), record = cut.record?.(taken, `${ARCHIVE}/${file}`) ?? '';
  const live = `${lines.slice(0, cut.from).join('')}${record}${lines.filter((_, at) => at >= cut.from && !gone.has(at)).join('')}`;
  return { ...said, moves: { unit: cut.unit(taken), ...sizeOf(content) }, archive: { path: `${ARCHIVE}/${file}`, text: content, exists: Boolean(there) }, live, notices: cut.notices?.(taken) ?? [], path };
}

// Pure. `text`: the log as it stands. `state`: what the records of the team say of it (state.mjs).
export function planLog(name, text, state) {
  const { path, cap } = LOGS[name], before = sizeOf(text), plan = { name, path, cap, before, moves: null, archive: null, live: text, said: [], held: null, notices: [], refusal: null };
  if (before.bytes <= cap) return plan;
  try { return { ...plan, ...rotated(name, text, state) }; }
  catch (error) { if (!(error instanceof Refusal)) throw error; return { ...plan, refusal: `${path}: ${error.message}` }; }
}
