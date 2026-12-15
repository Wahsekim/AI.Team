// The lesson clauses a check enforces in place of standing rule text, and whether each check still does.
// The validator runs it (scripts/validate-team.sh); contract: docs/lessons-enforced.md.
import { readFileSync, existsSync, realpathSync, lstatSync, statSync, mkdtempSync, openSync, readSync, closeSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve, isAbsolute, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { text, only } from '../dashboard/decision.mjs'

export const ENFORCED_FILE = 'agents/lessons-enforced.json'
export const RUN_LIMIT_MS = 10_000
const OUTPUT_READ = 1 << 20
const INDEX_FILE = 'agents/lessons.md'
const DOC = 'docs/lessons-enforced.md'
const KEYS = ['lesson', 'clause', 'owningFile', 'check', 'refuses', 'passes', 'says']
const INTERPRETERS = { node: process.execPath, bash: 'bash' }
const RETIRED = /^(obsolete|archived|superseded-.*)$/

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() === true

function readRecord(root) {
  let record
  if (!isFile(join(root, ENFORCED_FILE))) throw new Error(`${ENFORCED_FILE} is not a file`)
  try { record = JSON.parse(readFileSync(join(root, ENFORCED_FILE), 'utf8')) } catch { throw new Error(`${ENFORCED_FILE} is not JSON`) }
  if (record?.schemaVersion !== 1) throw new Error(`${ENFORCED_FILE}: schemaVersion must be 1`)
  only(record, ['schemaVersion', 'enforced'], ENFORCED_FILE)
  if (!Array.isArray(record.enforced)) throw new Error(`${ENFORCED_FILE}: enforced must be a list`)
  return record.enforced
}

function indexStatuses(root) {
  let index = ''
  try { if (isFile(join(root, INDEX_FILE))) index = readFileSync(join(root, INDEX_FILE), 'utf8') } catch { /* no readable index holds no lesson */ }
  return new Map([...index.matchAll(/^- (L\d+) - (\S+) - /gm)].map(match => [match[1], match[2]]))
}

// A relative path to a file whose real location stays inside the team root.
function insideRoot(root, rel, field) {
  if (!text(rel) || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error(`${field} must be a relative path inside the team root, without ..`)
  if (!existsSync(join(root, rel))) throw new Error(`${rel} does not exist`)
  const real = realpathSync(join(root, rel)), base = realpathSync(root)
  if (!real.startsWith(base + sep)) throw new Error(`${rel} leads outside the team root`)
  if (!statSync(real).isFile()) throw new Error(`${rel} is not a file`)
}

function checkEntry(entry, statuses, root) {
  only(entry, KEYS, 'the entry')
  if (!text(entry.clause)) throw new Error('clause must be the retired rule text')
  if (!text(entry.says)) throw new Error('says must be the text the check prints when it refuses')
  const status = statuses.get(entry.lesson)
  if (!status) throw new Error(`the lesson is not on the index ${INDEX_FILE}`)
  if (RETIRED.test(status)) throw new Error(`the lesson is ${status} on the index, so its clause has no rule to stand for`)
  if (!Array.isArray(entry.check) || entry.check.length < 2 || !entry.check.every(text)) throw new Error('check must be [interpreter, script, ...arguments]')
  if (!Object.hasOwn(INTERPRETERS, entry.check[0])) throw new Error('check[0] must be node or bash')
  for (const field of ['owningFile', 'refuses', 'passes']) insideRoot(root, entry[field], field)
  insideRoot(root, entry.check[1], 'check[1]')
}

// Only PATH and HOME of the caller's environment, no shell. The script goes by absolute path, so no name reads as an option.
// Output goes to a file: a pipe would keep the validator waiting on a process the check left behind.
function outcomeOf(root, check, sample, timeoutMs) {
  const [interpreter, script, ...args] = check, dir = mkdtempSync(join(tmpdir(), 'lessons-enforced-')), streams = ['out', 'err'].map(name => openSync(join(dir, name), 'w+'))
  try {
    const run = spawnSync(INTERPRETERS[interpreter], [resolve(root, script), ...args, sample], { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['ignore', ...streams], timeout: timeoutMs, killSignal: 'SIGKILL' })
    if (run.error?.code === 'ETIMEDOUT') throw new Error(`the check timed out after ${timeoutMs} ms on ${sample}`)
    if (run.error) throw new Error(`the check could not run: ${run.error.message}`)
    if (run.status === null) throw new Error(`the check was ended by ${run.signal} on ${sample}`)
    const read = Buffer.alloc(OUTPUT_READ)
    return { status: run.status, lines: streams.flatMap(stream => read.toString('utf8', 0, readSync(stream, read, 0, OUTPUT_READ, 0)).split('\n')) }
  } finally { streams.forEach(closeSync); rmSync(dir, { recursive: true, force: true }) }
}

function runEntry(root, entry, timeoutMs) {
  const refused = outcomeOf(root, entry.check, entry.refuses, timeoutMs)
  if (refused.status === 0) throw new Error(`the check accepted its counter-example ${entry.refuses}`)
  if (!refused.lines.some(line => line.startsWith(entry.says) && !/^\w/.test(line.slice(entry.says.length)))) throw new Error(`the check refused its counter-example ${entry.refuses} without a line that starts with "${entry.says}", so something else refused it`)
  const { status } = outcomeOf(root, entry.check, entry.passes, timeoutMs)
  if (status !== 0) throw new Error(`the check refused its control ${entry.passes} (exit ${status})`)
}

function restoreMessage(entry, i, problem) {
  const label = /^L\d+$/.test(entry?.lesson) ? entry.lesson : `enforced[${i}]`
  const clause = text(entry?.clause) ? `, in ${text(entry.owningFile) ? entry.owningFile : 'its owning file'}: ${entry.clause.replace(/\s+/g, ' ').trim()}` : ''
  return `${label}: ${problem}; until the check is repaired this rule is in force as text again${clause}`
}

// { count, failures }: one message per entry whose check does not hold, each with the clause it restores.
export function enforcedFailures(root, { timeoutMs = RUN_LIMIT_MS } = {}) {
  if (!lstatSync(join(root, ENFORCED_FILE), { throwIfNoEntry: false })) return { count: 0, failures: [] }
  let entries
  try { entries = readRecord(root) } catch (error) {
    return { count: 0, failures: [`${error.message}; fix it to the shape of ${DOC}: until it reads, every clause it lists is in force as text again`] }
  }
  const statuses = indexStatuses(root), failures = []
  entries.forEach((entry, i) => {
    try {
      if (!/^L\d+$/.test(entry?.lesson)) throw new Error('lesson must be an index id such as L26')
      checkEntry(entry, statuses, root)
      runEntry(root, entry, timeoutMs)
    } catch (error) { failures.push(restoreMessage(entry, i, error.message)) }
  })
  return { count: entries.length, failures }
}
