import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intact, Refusal } from './batch-record.mjs';

const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };

// The lines of an append-only record whose every line is sealed with `stage`; none when the file is missing. A changed or cut file is refused.
export function sealedLines(instance, file, stage) {
  let text; try { text = readFileSync(join(instance, file), 'utf8'); } catch (error) { need(error?.code === 'ENOENT', `${file} could not be read (${error?.code})`); return []; }
  const kept = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  // A number JSON reads and the seal cannot write (1e999) is a changed line like any other.
  const whole = line => { try { return intact(line, stage); } catch { return false; } };
  need(kept.at(-1) !== null || kept.slice(0, -1).some(line => !whole(line)), `The last line of ${file} is incomplete, a write that did not finish; remove that line and decide again`);
  need(!text || text.endsWith('\n'), `The last line of ${file} has no line end; add it, so that the next decision starts a line of its own`);
  need(kept.every(whole), `${file} was changed; restore it`);
  return kept;
}
