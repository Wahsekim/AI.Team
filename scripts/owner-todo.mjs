#!/usr/bin/env node
// Keeps the owner to-do list of one instance: steps only the owner can run, which the dashboard shows.
// Usage:
//   node <kit>/scripts/owner-todo.mjs add --instance <root> < todo.json     record one to-do, print its number
//   node <kit>/scripts/owner-todo.mjs done <number> --instance <root>      close it once the owner has done it
//   node <kit>/scripts/owner-todo.mjs list --instance <root>               the open to-dos
// A to-do holds commands, never a password, token or key value: the owner types those at the prompt.
// Record and fields: docs/dashboard.md, "Owner to-do".
import { readFileSync, writeFileSync, appendFileSync, renameSync, rmSync, mkdirSync, rmdirSync, existsSync, statSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { TODO_FILE, checkItem, readRecord } from '../src/dashboard/todo.mjs'

const LOCK_WAIT_MS = 5000
const USAGE = 'usage: node scripts/owner-todo.mjs add --instance <root> < todo.json | done <number> --instance <root> | list --instance <root>'

function die(message) {
  console.error(`owner-todo: ${message}`)
  process.exit(2)
}

function parse(argv) {
  const [mode, ...rest] = argv
  if (!['add', 'done', 'list'].includes(mode)) die(USAGE)
  const at = rest.indexOf('--instance')
  if (at < 0 || rest[at + 1] === undefined) die(`--instance is required\n${USAGE}`)
  const root = resolve(rest[at + 1]), others = rest.filter((_, i) => i !== at && i !== at + 1)
  if (!existsSync(root) || !statSync(root).isDirectory()) die(`instance root not found: ${root}`)
  if (others.length !== (mode === 'done' ? 1 : 0)) die(USAGE)
  return { mode, root, id: mode === 'done' ? Number(others[0]) : null, asked: others[0] }
}

function load(root) {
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

// The record holds the commands of one machine. In a Git work tree, add puts it in the instance's .gitignore when no
// rule covers it: check-ignore exits 1 for such a path, and 128 outside a work tree, where nothing is written.
// Returns what to tell the PM; a .gitignore that cannot be written does not stop the to-do.
function keepOutOfGit(root) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args]).status
  const path = join(root, '.gitignore'), rule = `/${TODO_FILE}`, said = []
  if (git('check-ignore', '-q', '--no-index', TODO_FILE) === 1) {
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
  if (git('ls-files', '--error-unmatch', '--', TODO_FILE) === 0)
    said.push(`tracked: Git already tracks ${TODO_FILE}, and an ignore line does not apply to a tracked file. In the instance folder, run git rm --cached ${TODO_FILE}, then commit`)
  return said
}

// Two calls at once would each read the list, and the last to write would drop the other's to-do.
// `change(record)` returns { record, said }; a record left as it is is not rewritten.
function update(root, change) {
  const lock = join(root, `${TODO_FILE}.lock`), giveUp = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try { mkdirSync(lock); break } catch (error) {
      if (error.code !== 'EEXIST') die(`could not lock ${lock}: ${error.message}`)
      if (Date.now() > giveUp) die(`another owner-todo call holds ${lock}; when none is running, remove that folder and run this again`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    const before = load(root), { record, said } = change(before)
    if (record !== before) save(root, record)
    return said
  } finally { rmdirSync(lock) }
}

const { mode, root, id, asked } = parse(process.argv.slice(2))
const open = record => record.items.filter(item => !item.doneAt)

try {
  if (mode === 'list') {
    const items = open(load(root))
    console.log(items.length ? items.map(item => `${item.id}  ${item.kind}  ${item.title}`).join('\n') : 'No open owner to-do.')
  } else if (mode === 'add') {
    let item
    try { item = checkItem(JSON.parse(readFileSync(0, 'utf8'))) } catch (error) { throw new Error(`the to-do on stdin is not valid: ${error.message}`) }
    console.log(update(root, record => {
      const next = Math.max(0, ...record.items.map(entry => entry.id)) + 1
      return {
        record: { ...record, items: [...record.items, { id: next, ...item, askedAt: new Date().toISOString(), doneAt: null }] },
        said: [`Owner to-do ${next} recorded: ${item.title}. The owner answers "done ${next}" in this session; then run: owner-todo.mjs done ${next} --instance <root>`, ...keepOutOfGit(root)].join('\n'),
      }
    }))
  } else {
    console.log(update(root, record => {
      const found = record.items.find(item => item.id === id)
      if (!found) throw new Error(`no to-do ${asked}; open ones: ${open(record).map(item => item.id).join(', ') || 'none'}`)
      if (found.doneAt) return { record, said: `Owner to-do ${id} was already closed at ${found.doneAt}.` }
      return {
        record: { ...record, items: record.items.map(item => (item === found ? { ...item, doneAt: new Date().toISOString() } : item)) },
        said: `Owner to-do ${id} closed: ${found.title}`,
      }
    }))
  }
} catch (error) {
  die(error.message)
}
