import { writeFileSync, rmSync, mkdirSync, renameSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { disposeRun } from './external-call-state.mjs';
import { need } from './refusals.mjs';
import { ARCHIVE, exists, readJSON } from './batch-files.mjs';

// The archive of the closed batches: how a batch enters it and how its records are read back.

// The records of a batch leave the team's root in one move, so a batch is either open or archived.
// What disposal skipped is returned for the command's output.
export function archiveBatch(instance, runId, records, sources, testOnlyBase) {
  const final = join(instance, ARCHIVE, runId), staging = join(instance, ARCHIVE, `.${runId}.tmp`);
  rmSync(staging, { recursive: true, force: true }); mkdirSync(staging, { recursive: true });
  for (const [name, record] of Object.entries(records)) writeFileSync(join(staging, name), JSON.stringify(record, null, 2) + '\n');
  for (const [name, file] of Object.entries(sources)) if (exists(join(instance, file))) copyFileSync(join(instance, file), join(staging, name));
  renameSync(staging, final);
  for (const file of Object.values(sources)) rmSync(join(instance, file), { recursive: true, force: true });
  return disposeRun(instance, runId, testOnlyBase);
}

function archivesOf(instance) {
  try { return readdirSync(join(instance, ARCHIVE), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); } catch (error) { need(error.code === 'ENOENT', `${ARCHIVE}/ cannot be listed (${error.code}): no archived batch could be checked. Nothing was started`); return []; }
}
const recordsOf = (instance, archives) => archives.filter(id => !id.startsWith('.')).map(id => ({ id, record: readJSON(join(instance, ARCHIVE, id, 'batch.json')) }));
const ticketsOf = records => records.flatMap(({ record }) => Array.isArray(record?.tickets) ? record.tickets : []).filter(entry => typeof entry?.id === 'string');

export { archivesOf, recordsOf, ticketsOf };
