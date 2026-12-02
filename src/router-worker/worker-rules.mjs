import { bytesDigest } from '../loop/contracts.mjs';

// The rules a standing batch's workers follow, frozen once per batch in the engine's arguments (workerRules, guardRules)
// and appended by the engine to each prompt of that duty: a worker that skips its wrapper's reading list still has them.
export const RULE_FILES = { exec: 'agents/worker-exec.md', check: 'agents/worker-check.md', guard: 'agents/worker-guard.md', contract: 'agents/router-worker-contract.md',
  meta: 'agents/_shared/meta-rules.md', verify: 'agents/_shared/verify-discipline.md', chaos: 'agents/chaos.md' };
// What each duty's role file defers to: the role, the contract, M1-M6 and how to verify; the guard's role defers to the chaos role. Exec runs the verification commands too.
export const DUTY_RULES = { exec: ['exec', 'contract', 'meta', 'verify'], check: ['check', 'contract', 'meta', 'verify'], guard: ['guard', 'chaos'] };
// A rules file is frozen whole; the real chaos role is over the 8192 bytes of a package's conventions.
export const MAX_RULE_BYTES = 16384;
// The one sentence a standing batch's exec and check briefs say about them.
export const RULES_NOTE = 'Your rules files follow this brief, between a begin line and an end line, and bind you.';

const INTRO = {
  worker: 'These files are your rules: your role file and the files it defers to, each whole, as the kit read them when the PM opened this batch. Where one differs from the brief above, the brief and its limits take precedence. The reading list in your wrapper is reference: read a file from it only when the brief and these files do not answer a question.',
  guard: 'These files are your rules: your role file and the file it defers to, each whole, as the kit read them when the PM opened this batch. Where one differs from the questions or the output format below, the questions and the output format take precedence. The reading list in your wrapper is reference: read a file from it only when this prompt does not answer a question.',
};
const begin = duty => `=== Rules files of the ${duty} duty: begin ===\n${INTRO[duty === 'guard' ? 'guard' : 'worker']}\n`;
const end = duty => `=== Rules files of the ${duty} duty: end ===`;
const header = ({ path, digest, bytes }) => `Rules file: ${path} (${digest}), ${bytes} bytes:\n`;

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
