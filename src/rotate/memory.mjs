import { Refusal } from '../router-worker/batch-record.mjs';
import { DATED_BLOCK, MEMORY_BLOCKS } from '../pm-start/digest.mjs';
import { datedName } from './names.mjs';

const HEADING = /^## /, DATE = /^## (\d{4}-\d{2}-\d{2})/;

// Only dated blocks move: an undated section among them, such as a hand-off still in use, stays where it is. `state`: { counterNames }.
export function cutMemory(lines, { counterNames }) {
  const heads = lines.flatMap((line, at) => HEADING.test(line) ? [at] : []), dated = heads.filter(at => DATED_BLOCK.test(lines[at]));
  if (!dated.length) throw new Refusal('no block starts with "## YYYY-MM-DD": give each block that heading, then run this command again');
  const older = new Set(dated.slice(0, -MEMORY_BLOCKS)), keeps = new Set();
  let stays = true;
  lines.forEach((line, at) => { if (HEADING.test(line)) stays = !older.has(at); if (stays) keeps.add(at); });
  return { from: dated[0], keeps, said: [`the counters and the last ${Math.min(dated.length, MEMORY_BLOCKS)} dated blocks`], held: null, endsAt: at => HEADING.test(lines[at]),
    unit: moved => `${moved.filter(line => DATED_BLOCK.test(line)).length} dated blocks`, archiveOf: moved => datedName('pm-archive-', moved, DATE),
    check: () => {
      // Readers take the first line of a counter's name.
      const counter = counterNames.find(name => { const at = lines.findIndex(line => line.startsWith(`${name}:`)); return at >= 0 && !keeps.has(at); });
      if (counter) throw new Refusal(`the counter ${counter} stands in a dated block that would move: put it under "## Counters", then run this command again`);
    } };
}
