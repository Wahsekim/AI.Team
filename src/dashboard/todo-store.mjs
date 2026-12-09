// Changes to the owner to-do record, shared by scripts/owner-todo.mjs and the owner-todo-answer hook. Contract: docs/dashboard.md.
import { writeFileSync, renameSync, rmSync, mkdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { TODO_FILE, readRecord } from './todo.mjs'
import { parseAnswers, resolveOutcomes } from './decision.mjs'

const LOCK_WAIT_MS = 5000

export const openItems = record => record.items.filter(item => !item.doneAt)
export const nextId = record => Math.max(0, ...record.items.map(entry => entry.id)) + 1

export function loadRecord(root) {
  try { return readRecord(root) } catch (error) { throw new Error(`${TODO_FILE} is not readable, fix or remove it: ${error.message}`) }
}

// A reader never sees a half-written record: write beside the target, then rename over it.
function save(root, record) {
  const path = join(root, TODO_FILE), tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw new Error(`could not write ${path}: ${error.message}`)
  }
}

// Two calls at once would each read the list, and the last to write would drop the other's to-do.
// `change(record)` returns { record, said }; a record left as it is is not rewritten.
export function updateRecord(root, change) {
  const lock = join(root, `${TODO_FILE}.lock`), giveUp = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try { mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST') throw new Error(`could not lock ${lock}: ${error.message}`)
      if (Date.now() > giveUp) throw new Error(`another owner-todo call holds ${lock}; when none is running, remove that folder and run this again`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    const before = loadRecord(root), { record, said } = change(before)
    if (record !== before) save(root, record)
    return said
  } finally { rmdirSync(lock) }
}

// A decision is closed with the owner's words and an outcome per item; the items that wait come back as a new to-do.
// `close`: null for any other kind, else { quote, accept, answers: ['<number>=<answer>', ...] }.
function decide(record, found, close, now) {
  if (found.kind !== 'decision') {
    if (close) throw new Error('only a decision to-do takes --quote, --accept or --answer')
    return { closed: { ...found, doneAt: now }, added: [], waiting: [] }
  }
  if (!close?.quote?.trim()) throw new Error(`a decision is closed with --quote "<the owner's words>", and --accept or --answer <number>=<answer>`)
  const outcomes = resolveOutcomes(found.decisions, parseAnswers(close.answers), close.accept)
  const waiting = outcomes.filter(outcome => outcome.answer === 'wait').map(outcome => outcome.number)
  const closed = { ...found, doneAt: now, quote: close.quote, outcomes }
  if (!waiting.length) return { closed, added: [], waiting }
  const again = { ...found, id: nextId(record), decisions: waiting.map(number => found.decisions[number - 1]), askedAt: now, doneAt: null }
  return { closed, added: [again], waiting }
}

// Closes to-do `id` -> { record, found, closed, again, waiting }; `found.doneAt` set means it was already closed and nothing changed.
export function closeTodo(record, id, close, now) {
  const found = record.items.find(item => item.id === id)
  if (!found) throw new Error(`no to-do ${id}; open ones: ${openItems(record).map(item => item.id).join(', ') || 'none'}`)
  if (found.doneAt) return { record, found }
  const { closed, added, waiting } = decide(record, found, close, now)
  return { record: { ...record, items: [...record.items.map(item => (item === found ? closed : item)), ...added] }, found, closed, again: added[0], waiting }
}

export const waitingNote = (waiting, again) => `item${waiting.length > 1 ? 's' : ''} ${waiting.join(', ')} wait${waiting.length > 1 ? '' : 's'}: recorded again as owner to-do ${again.id}`
