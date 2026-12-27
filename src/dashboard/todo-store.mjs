// Changes to the owner to-do record, shared by scripts/owner-todo.mjs, the batch commands and the owner-todo-answer hook. Contract: docs/dashboard.md.
import { readFileSync, appendFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { TODO_FILE, readRecord } from './todo.mjs'
import { parseAnswers, resolveOutcomes } from './decision.mjs'
import { updateLocked } from '../record-file.mjs'

export const openItems = record => record.items.filter(item => !item.doneAt)
export const nextId = record => Math.max(0, ...record.items.map(entry => entry.id)) + 1

export function loadRecord(root) {
  try { return readRecord(root) } catch (error) { throw new Error(`${TODO_FILE} is not readable, fix or remove it: ${error.message}`) }
}

export const updateRecord = (root, change) =>
  updateLocked({ path: join(root, TODO_FILE), load: () => loadRecord(root), caller: 'owner-todo' }, change)

const sameSource = (a, b) => Boolean(a && b) && a.kind === b.kind && a.id === b.id

// Adds a checked to-do -> { record, id, added }; one whose `source` an open to-do has leaves the record as it is, with that to-do's id.
export function addTodo(record, item, now) {
  const open = openItems(record).find(entry => sameSource(entry.source, item.source))
  if (open) return { record, id: open.id, added: false }
  const id = nextId(record)
  return { record: { ...record, items: [...record.items, { id, ...item, askedAt: now, doneAt: null }] }, id, added: true }
}

// Closes to-do `id` with no answer, or names one more to-do that took its place.
export const supersede = (record, id, by, now) => ({ ...record, items: record.items.map(item => item.id !== id ? item : { ...item, doneAt: item.doneAt ?? now, supersededBy: [...new Set([...(item.supersededBy ?? []), by])] }) })

// Closes to-do `id` with no answer, for a question that no longer stands.
export const withdraw = (record, id, why, now) => ({ ...record, items: record.items.map(item => item.id !== id ? item : { ...item, doneAt: now, withdrawn: why }) })

// Why a superseded to-do takes no answer, with the open to-dos that stand in its place now, however often they were replaced: the kit gives those that decide the same thing one title.
export function supersededSaid(record, item) {
  const last = id => { const next = record.items.find(entry => entry.id === id); return next?.supersededBy ? next.supersededBy.flatMap(last) : next ? [next] : [] }
  const ends = last(item.id), open = openItems(record).filter(entry => ends.some(end => end.id === entry.id || (end.source && end.source.kind === entry.source?.kind && end.title === entry.title))).map(entry => entry.id)
  const s = list => list.length > 1 ? 's' : ''
  return `it was superseded by to-do${s(item.supersededBy)} ${item.supersededBy.join(', ')}; ${open.length ? `answer the open one${s(open)}: ${open.join(', ')}` : 'nothing in it waits for an answer'}`
}

// The record holds the commands of one machine. In a Git work tree, adding a to-do puts it in the instance's .gitignore when no
// rule covers it: check-ignore exits 1 for such a path, and 128 outside a work tree, where nothing is written.
// Returns what to tell the PM; a .gitignore that cannot be written does not stop the to-do.
// The helper's hand-back folder is kept out the same way; a folder's `local` ends with a slash.
export function keepOutOfGit(root, local = TODO_FILE) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args]).status
  const path = join(root, '.gitignore'), rule = `/${local}`, said = []
  if (git('check-ignore', '-q', '--no-index', local) === 1) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    try {
      if (stat && !stat.isFile()) throw new Error(stat.isSymbolicLink() ? `${path} is a symbolic link, which is not followed` : `${path} is not a regular file`)
      const text = stat ? readFileSync(path, 'utf8') : ''
      appendFileSync(path, `${text === '' || text.endsWith('\n') ? '' : '\n'}${rule}\n`)
      said.push(`ignored: added ${rule} to ${path}, the record is local to this machine. Commit that change`)
    } catch (error) {
      said.push(`not ignored: ${error.message}; add the line ${rule} to the .gitignore of the instance`)
    }
  }
  if (git('ls-files', '--error-unmatch', '--', local) === 0)
    said.push(`tracked: Git already tracks ${local}, and an ignore line does not apply to a tracked file. In the instance folder, run git rm ${local.endsWith('/') ? '-r ' : ''}--cached ${local}, then commit`)
  return said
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

// Whether closing the to-do takes a check of a result it names.
export const namesOutput = item => Boolean(item.steps?.some(step => step.expect))

// Closes to-do `id` -> { record, found, closed, again, waiting }; `found.doneAt` set means it was already closed and nothing changed.
export function closeTodo(record, id, close, now) {
  const found = record.items.find(item => item.id === id)
  if (!found) throw new Error(`no to-do ${id}; open ones: ${openItems(record).map(item => item.id).join(', ') || 'none'}`)
  if (found.supersededBy) throw new Error(`to-do ${id} not closed: ${supersededSaid(record, found)}`)
  if (found.doneAt) return { record, found }
  const { closed, added, waiting } = decide(record, found, close, now)
  return { record: { ...record, items: [...record.items.map(item => (item === found ? closed : item)), ...added] }, found, closed, again: added[0], waiting }
}

export const waitingNote = (waiting, again) => `item${waiting.length > 1 ? 's' : ''} ${waiting.join(', ')} wait${waiting.length > 1 ? '' : 's'}: recorded again as owner to-do ${again.id}`
