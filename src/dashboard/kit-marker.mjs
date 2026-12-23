// Which code of the kit a dashboard runs: a digest of its entry script and of every file under src/, which it takes its modules from.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = fileURLToPath(new URL('../..', import.meta.url))

// null when a file goes away while it is read: an update is being written.
function kitMarker() {
  const hash = createHash('sha256')
  try {
    const modules = readdirSync(join(KIT, 'src'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()
    for (const path of [join(KIT, 'scripts/dashboard.mjs'), ...modules]) hash.update(`${path}\0`).update(readFileSync(path)).update('\0')
  } catch { return null }
  return hash.digest('hex')
}

// Asked on each pass: did the kit change since the start? A scan that failed says nothing, so the last answer stays.
export function kitWatch(scan = kitMarker) {
  let start = scan(), changed = false
  return () => {
    const now = scan()
    if (now === null) return changed
    start ??= now
    changed = now !== start
    return changed
  }
}
