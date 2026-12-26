import { Refusal } from '../router-worker/batch-record.mjs';
import { LOGS } from './caps.mjs';
import { cutLifecycle } from './lifecycle.mjs';
import { cutDecisions } from './decisions.mjs';
import { cutMemory } from './memory.mjs';

// One log as a rotation sees it. A cut, made by the module of the log, is
// { from: the first line that may move, keeps: a Set of the later lines that stay, said: [why lines stay], held: what alone keeps the log whole, or null,
//   archiveOf(moved): the archive's name from the moved lines alone, unit(moved): what moves in words, check(moved): refuses lines no archive may take,
//   record(moved, archive): a line for the live file, notices(moved): [text] }.
// The plan is { path, cap, before, moves: { unit, lines, bytes } | null, archive: { path, text, exists } | null, live, said, held, notices, refusal }.
export const ARCHIVE = 'agents/archive';
const CUTS = { lifecycle: cutLifecycle, decisions: cutDecisions, memory: cutMemory };
const PREFIX = { lifecycle: 'lifecycle-', decisions: 'pm-decisions-archive-', memory: 'pm-archive-' };
export const linesOf = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const sizeOf = text => ({ bytes: Buffer.byteLength(text), lines: linesOf(text).length });

// The lines of an archive found in order among those that may move: a rotation that stopped before it replaced the log. The log
// may have grown since, so the plan of today can name another archive for lines this one already holds.
function stillLive(lines, from, archive) {
  const wanted = linesOf(archive), found = [];
  for (let at = from; at < lines.length && found.length < wanted.length; at++) if (lines[at] === wanted[found.length]) found.push(at);
  return wanted.length > 0 && found.length === wanted.length ? found : null;
}

function movesOf(name, lines, cut, archives) {
  for (const archive of archives.filter(file => file.name.startsWith(PREFIX[name]))) {
    const found = stillLive(lines, cut.from, archive.text);
    if (!found) continue;
    if (found.some(at => cut.keeps.has(at))) throw new Refusal(`a rotation was cut off after it wrote ${ARCHIVE}/${archive.name}, and that archive holds lines that must now stay in the log. The log still has every line of it: remove that archive, then run this command again`);
    return { moved: found, archive };
  }
  return { moved: lines.flatMap((_, at) => at >= cut.from && !cut.keeps.has(at) ? [at] : []), archive: null };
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
  const { path, cap } = LOGS[name], before = sizeOf(text), plan = { path, cap, before, moves: null, archive: null, live: text, said: [], held: null, notices: [], refusal: null };
  if (before.bytes <= cap) return plan;
  try { return { ...plan, ...rotated(name, text, state) }; }
  catch (error) { if (!(error instanceof Refusal)) throw error; return { ...plan, refusal: `${path}: ${error.message}` }; }
}
