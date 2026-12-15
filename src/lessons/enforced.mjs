// The lesson clauses a check enforces in place of standing rule text, and whether each check still does.
// The validator runs it (scripts/validate-team.sh); contract: docs/lessons-enforced.md.
import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, isAbsolute, sep } from 'node:path'
import { text, only } from '../dashboard/decision.mjs'

export const ENFORCED_FILE = 'agents/lessons-enforced.json'
export const RUN_LIMIT_MS = 10_000
const INDEX_FILE = 'agents/lessons.md'
const DOC = 'docs/lessons-enforced.md'
const KEYS = ['lesson', 'clause', 'owningFile', 'check', 'refuses', 'passes']
const INTERPRETERS = { node: process.execPath, bash: 'bash' }
const RETIRED = /^(obsolete|archived|superseded-.*)$/

function readRecord(root) {
  let record
  try { record = JSON.parse(readFileSync(join(root, ENFORCED_FILE), 'utf8')) } catch { throw new Error(`${ENFORCED_FILE} is not JSON`) }
  if (record?.schemaVersion !== 1) throw new Error(`${ENFORCED_FILE}: schemaVersion must be 1`)
  only(record, ['schemaVersion', 'enforced'], ENFORCED_FILE)
  if (!Array.isArray(record.enforced)) throw new Error(`${ENFORCED_FILE}: enforced must be a list`)
  return record.enforced
}

function indexStatuses(root) {
  const path = join(root, INDEX_FILE)
  if (!existsSync(path)) return new Map()
  return new Map([...readFileSync(path, 'utf8').matchAll(/^- (L\d+) - (\S+) - /gm)].map(match => [match[1], match[2]]))
}

// A relative path whose real location stays inside the team root.
function insideRoot(root, rel, field) {
  if (!text(rel) || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error(`${field} must be a relative path inside the team root, without ..`)
  if (!existsSync(join(root, rel))) throw new Error(`${rel} does not exist`)
  const real = realpathSync(join(root, rel)), base = realpathSync(root)
  if (!real.startsWith(base + sep)) throw new Error(`${rel} leads outside the team root`)
}

function checkEntry(entry, statuses, root) {
  only(entry, KEYS, 'the entry')
  if (!text(entry.clause)) throw new Error('clause must be the retired rule text')
  const status = statuses.get(entry.lesson)
  if (!status) throw new Error(`the lesson is not on the index ${INDEX_FILE}`)
  if (RETIRED.test(status)) throw new Error(`the lesson is ${status} on the index, so its clause has no rule to stand for`)
  if (!Array.isArray(entry.check) || entry.check.length < 2 || !entry.check.every(text)) throw new Error('check must be [interpreter, script, ...arguments]')
  if (!Object.hasOwn(INTERPRETERS, entry.check[0])) throw new Error('check[0] must be node or bash')
  for (const field of ['owningFile', 'refuses', 'passes']) insideRoot(root, entry[field], field)
  insideRoot(root, entry.check[1], 'check[1]')
}

// Only PATH and HOME of the caller's environment, no shell, no output kept.
function exitOf(root, check, sample, timeoutMs) {
  const [interpreter, ...args] = check
  const run = spawnSync(INTERPRETERS[interpreter], [...args, sample], { cwd: root, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: 'ignore', timeout: timeoutMs })
  if (run.error?.code === 'ETIMEDOUT') throw new Error(`the check timed out after ${timeoutMs} ms on ${sample}`)
  if (run.error) throw new Error(`the check could not run: ${run.error.message}`)
  if (run.status === null) throw new Error(`the check was ended by ${run.signal} on ${sample}`)
  return run.status
}

function runEntry(root, entry, timeoutMs) {
  if (exitOf(root, entry.check, entry.refuses, timeoutMs) === 0) throw new Error(`the check accepted its counter-example ${entry.refuses}`)
  const status = exitOf(root, entry.check, entry.passes, timeoutMs)
  if (status !== 0) throw new Error(`the check refused its control ${entry.passes} (exit ${status})`)
}

function restoreMessage(entry, i, problem) {
  const label = /^L\d+$/.test(entry?.lesson) ? entry.lesson : `enforced[${i}]`
  const clause = text(entry?.clause) ? `, in ${text(entry.owningFile) ? entry.owningFile : 'its owning file'}: ${entry.clause.replace(/\s+/g, ' ').trim()}` : ''
  return `${label}: ${problem}; until the check is repaired this rule is in force as text again${clause}`
}

// { count, failures }: one message per entry whose check does not hold, each with the clause it restores.
export function enforcedFailures(root, { timeoutMs = RUN_LIMIT_MS } = {}) {
  if (!existsSync(join(root, ENFORCED_FILE))) return { count: 0, failures: [] }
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
