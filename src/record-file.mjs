// A JSON record that one script call at a time changes: a lock folder beside it, and an atomic write.
// Used by the owner to-do (src/dashboard/todo-store.mjs) and the findings register (src/findings/store.mjs).
import { writeFileSync, renameSync, rmSync, mkdirSync, rmdirSync } from 'node:fs'

const LOCK_WAIT_MS = 5000

// A reader never sees a half-written record: write beside the target, then rename over it.
function save(path, record) {
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw new Error(`could not write ${path}: ${error.message}`)
  }
}

// Two calls at once would each read the record, and the last to write would drop the other's change.
// `load()` reads the record; `change(record)` returns { record, said }; a record left as it is is not rewritten.
// `caller` names the script in the message when the lock is held too long.
export function updateLocked({ path, load, caller }, change) {
  const lock = `${path}.lock`, giveUp = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try { mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST') throw new Error(`could not lock ${lock}: ${error.message}`)
      if (Date.now() > giveUp) throw new Error(`another ${caller} call holds ${lock}; when none is running, remove that folder and run this again`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    const before = load(), { record, said } = change(before)
    if (record !== before) save(path, record)
    return said
  } finally { rmdirSync(lock) }
}
