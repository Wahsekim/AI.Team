import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';

// The rules a standing batch's workers follow, frozen once per batch in the engine's arguments (workerRules, guardRules)
// and appended by the engine to each prompt of that duty: a worker that skips its wrapper's reading list still has them.
export const RULE_FILES = { exec: 'agents/worker-exec.md', check: 'agents/worker-check.md', guard: 'agents/worker-guard.md', contract: 'agents/router-worker-contract.md',
  meta: 'agents/_shared/meta-rules.md', verify: 'agents/_shared/verify-discipline.md', chaos: 'agents/chaos.md' };
// What each duty's role file defers to: the contract and M1-M6 for all three, how to verify for exec and check (exec runs
// the verification commands too), the chaos role for the guard.
export const DUTY_RULES = { exec: ['exec', 'contract', 'meta', 'verify'], check: ['check', 'contract', 'meta', 'verify'], guard: ['guard', 'contract', 'meta', 'chaos'] };
// Twice the bound of a package's conventions: a team's own chaos role or verify discipline can pass 8192 bytes (the kit's chaos.md holds 5365).
export const MAX_RULE_BYTES = 16384;
// The one sentence a standing batch's exec and check briefs say about them.
export const RULES_NOTE = 'Your rules files follow this brief, between a begin line and an end line, and bind you.';

// Named by every wrapper's reading list and carried by no section, for their size: each section says so in plain words.
const NOT_DELIVERED = 'charter.md, profiles/project.md, profiles/stack.md';
const INTRO = {
  worker: `These files are your rules: your role file and the files it defers to, each whole, as the kit read them when the PM opened this batch. Where one differs from the brief above, the brief and its limits take precedence. Your wrapper's reading list also names ${NOT_DELIVERED} and the agents/lessons.md index: they are not delivered with this batch, and for them this sentence takes precedence over that list. What binds this ticket is the brief and this section; read one of those files only when the two do not answer a question.`,
  guard: `These files are your rules: your role file and the files it defers to, each whole, as the kit read them when the PM opened this batch. Where one differs from the questions or the output format below, the questions and the output format take precedence. Your wrapper's reading list also names ${NOT_DELIVERED}, agents/_shared/verify-discipline.md and the agents/lessons.md index: they are not delivered with this batch, and for them this sentence takes precedence over that list. What binds this audit is this prompt; read one of those files only when it does not answer a question.`,
};
const SECTION_MARK = '=== Rules files of the ', FILE_MARK = 'Rules file: ';
const begin = duty => `${SECTION_MARK}${duty} duty: begin ===\n${INTRO[duty === 'guard' ? 'guard' : 'worker']}\n`;
const end = duty => `${SECTION_MARK}${duty} duty: end ===`;
const header = ({ path, digest, bytes }) => `${FILE_MARK}${path} (${digest}), ${bytes} bytes:\n`;

// The first line of a rules file that begins as a marker line of the section does, or null: between the begin and end lines a
// worker would take it for the end of its rules or the start of another file. Indented too, as the runtime relays a prompt indented.
export function markerLine(text) {
  const markOf = line => [SECTION_MARK, FILE_MARK].find(mark => line.trimStart().startsWith(mark));
  const lines = text.split(/\r\n|\r|\n/), at = lines.findIndex(markOf);
  return at < 0 ? null : { line: at + 1, mark: markOf(lines[at]) };
}

// rules: { name: { path, digest, text } }, as before read them.
export const rulesSection = (rules, duty) => `${begin(duty)}${DUTY_RULES[duty].map(name => `${header({ ...rules[name], bytes: Buffer.byteLength(rules[name].text) })}${rules[name].text}\n`).join('')}${end(duty)}`;

// Every file of the duty at its bound, under its longest header: the bound the engine holds each section to.
const atBound = duty => rulesSection(Object.fromEntries(DUTY_RULES[duty].map(name => [name, { path: `kit/${RULE_FILES[name]}`, digest: `sha256:${'0'.repeat(64)}`, text: 'x'.repeat(MAX_RULE_BYTES) }])), duty).length;
export const WORKER_RULES_MAX = Math.max(atBound('exec'), atBound('check')), GUARD_RULES_MAX = atBound('guard');

// The files of the duty the section does not hold as recorded, walked in order by their recorded sizes, so a header inside an
// earlier file's text is never taken for a file. recorded: { name: { path, digest, bytes } }. Empty when the section holds them all.
export function lackingRules(section, duty, recorded) {
  const names = DUTY_RULES[duty];
  if (typeof section !== 'string' || !names.every(name => recorded?.[name] && Number.isSafeInteger(recorded[name].bytes))) return names;
  const all = Buffer.from(section);
  let at = 0;
  const take = text => { const want = Buffer.from(text), ok = all.subarray(at, at + want.length).equals(want); if (ok) at += want.length; return ok; };
  if (!take(begin(duty))) return names;
  for (const [i, name] of names.entries()) {
    const { bytes, digest } = recorded[name];
    if (!take(header(recorded[name])) || bytesDigest(all.subarray(at, at + bytes)) !== digest) return names.slice(i);
    at += bytes;
    if (!take('\n')) return names.slice(i);
  }
  return take(end(duty)) && at === all.length ? [] : ['end line'];
}

// A worker of a standing batch holds Bash, and the runtime gives a subagent that holds Bash no Grep and no Glob: a rules line
// that sends it to them sends it nowhere. A mention that says they are missing is the team's own way of saying so.
const TOOLS = '(?:Grep|Glob)(?:\\s*(?:,|and|or|nor)\\s*(?:no\\s+|the\\s+)?(?:Grep|Glob))*';
const TOOL = /\b(?:Grep|Glob)\b/, DENIED = new RegExp(`\\b(?:no|not|never|neither|without)\\s+(?:(?:the|use|using|call|run|reach for)\\s+){0,2}${TOOLS}\\b|\\b${TOOLS}\\s+(?:is|are)\\s+(?:unavailable|missing|absent|not available)\\b`, 'gi');
export const toolLines = text => text.split(/\r\n|\r|\n/).flatMap((line, i) => TOOL.test(line.replace(DENIED, '')) ? [i + 1] : []);
// The files a Bash-holding duty reads: the guard holds Grep and Glob and no Bash, so what only it reads is left alone.
const BASH_RULES = [...new Set([...DUTY_RULES.exec, ...DUTY_RULES.check])].map(name => RULE_FILES[name]);
// One line for the validator per rules file of the team's own that holds such lines, read as a batch reads it: the file itself,
// under no linked folder. The kit's copies are the kit's to keep clean.
export const toolWarnings = root => BASH_RULES.flatMap(file => {
  const at = join(root, file);
  try {
    if (!lstatSync(at, { throwIfNoEntry: false })?.isFile() || realpathSync(at) !== join(realpathSync(root), file)) return [];
    const lines = toolLines(readFileSync(at, 'utf8')), many = lines.length > 1;
    return lines.length ? [`${file} line${many ? 's' : ''} ${lines.join(', ')} send${many ? '' : 's'} a worker to Grep or Glob; a worker of a batch holds Bash and so has neither: point it at the search line of its brief`] : [];
  } catch (error) { return [`${file} could not be read for lines that name Grep or Glob (${error.code ?? error.message})`]; }
});
