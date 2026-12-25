import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { contextReading } from './context-reading.mjs';
import { FINDINGS_FILE, readFindings } from '../findings/record.mjs';

// The dispatch reading a batch seals when it opens (docs/kit-signals.md, "tokens-per-dispatch"): the completed Coach and Auditor
// dispatches of the lifecycle log and its rotated archives, `{ coach: [{ entry, tokens }], auditor: [...] }`, or `{ problem }`.
const LIFECYCLE = 'agents/lifecycle.md', LIFECYCLE_ARCHIVE = 'agents/archive';
const ROLES = ['coach', 'auditor'];
// A team may prefix its wrapper names: `<team>-coach` is the Coach.
const roleOf = id => ROLES.find(role => id === role || id.endsWith(`-${role}`)) ?? null;
const problem = text => ({ problem: text.replace(/\s+/g, ' ').trim().slice(0, 200) });

// The dispatch entries of one log: `## [NNN] <Name> (<role id>) - <time>` with its `- Status:` and `- Tokens:` lines, either of
// which may carry a note after its value. The engine's one-line entries under a `### BATCH` header hold neither line.
function entriesOf(text) {
  const entries = [];
  let open = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) {
      const head = line.match(/^## \[(\d+)\].*\(([^()\s]+)\) - /);
      open = head ? { entry: Number(head[1]), role: roleOf(head[2]), completed: false, tokens: null } : null;
      if (open) entries.push(open);
    } else if (open) {
      if (/^- Status:\s*completed(\s|$)/.test(line)) open.completed = true;
      const tokens = line.match(/^- Tokens:\s*(\d+)(\s|$)/)?.[1];
      if (tokens !== undefined && Number.isSafeInteger(Number(tokens))) open.tokens = Number(tokens);
    }
  }
  return entries;
}
const usable = found => found.role && found.completed && found.tokens > 0 && Number.isSafeInteger(found.entry) && found.entry > 0;

const readText = (instance, path) => { try { return { text: readFileSync(join(instance, path), 'utf8') }; } catch (error) { return { error: `${path} cannot be read (${error.code ?? error.message})` }; } };
function archivesOf(instance) {
  try { return readdirSync(join(instance, LIFECYCLE_ARCHIVE)).filter(name => /^lifecycle-.*\.md$/.test(name)).sort().map(name => join(LIFECYCLE_ARCHIVE, name)); }
  catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
}

// The texts of the lifecycle log and its rotated archives, `{ texts }`, or `{ problem }` when one cannot be read.
export function lifecycleTexts(instance) {
  let archives; try { archives = archivesOf(instance); } catch (error) { return problem(`${LIFECYCLE_ARCHIVE} cannot be listed (${error.code ?? error.message})`); }
  // The active log first: a dispatch found whole twice is its. A rotation leaves it one line of an entry the archive holds whole.
  const read = [LIFECYCLE, ...archives].map(path => readText(instance, path)), failed = read.find(file => file.error);
  return failed ? problem(failed.error) : { texts: read.map(file => file.text) };
}

export function dispatchReading(instance) {
  const log = lifecycleTexts(instance);
  if (log.problem) return log;
  const seen = new Set(), kept = log.texts.flatMap(entriesOf).filter(usable).filter(found => !seen.has(found.entry) && seen.add(found.entry)).sort((a, b) => a.entry - b.entry);
  return Object.fromEntries(ROLES.map(role => [role, kept.filter(found => found.role === role).map(({ entry, tokens }) => ({ entry, tokens }))]));
}

// The adoptions a batch seals when it opens (docs/kit-signals.md, "Effect of an adoption"): every adoption of every finding, in the
// register's order, `{ items: [{ id, finding, signal }] }`, or `{ problem }`. Sealed so that settling again gives the same effects.
export function adoptionReading(instance) {
  let record; try { record = readFindings(instance); } catch (error) { return problem(`${FINDINGS_FILE}: ${error.message}`); }
  return { items: record.items.flatMap(item => item.adoptions.map(entry => ({ id: entry.id, finding: item.id, signal: entry.signal }))) };
}

// The readings a batch seals as it opens; none ever refuses it.
export const readingsAtOpen = instance => ({ context: contextReading(instance), dispatches: dispatchReading(instance), adoptions: adoptionReading(instance) });
