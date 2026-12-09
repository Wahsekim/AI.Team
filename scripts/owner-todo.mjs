#!/usr/bin/env node
// Keeps the owner to-do list of one instance: steps only the owner can run, which the dashboard shows.
// Usage:
//   node <kit>/scripts/owner-todo.mjs add --instance <root> < todo.json     record one to-do, print its number
//   node <kit>/scripts/owner-todo.mjs done <number> --instance <root>      close it once the owner has done it
//     a decision: add --quote "<the owner's words>" and --accept and/or --answer <number>=<answer> (repeatable)
//   node <kit>/scripts/owner-todo.mjs list --instance <root>               the open to-dos
// A to-do holds commands, never a password, token or key value: the owner types those at the prompt.
// Record and fields: docs/dashboard.md, "Owner to-do".
import { readFileSync, appendFileSync, existsSync, statSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { TODO_FILE, checkItem } from '../src/dashboard/todo.mjs'
import { loadRecord, updateRecord, closeTodo, openItems, nextId, waitingNote } from '../src/dashboard/todo-store.mjs'

const USAGE = 'usage: node scripts/owner-todo.mjs add --instance <root> < todo.json | done <number> [--quote <text> --accept --answer <number>=<answer>] --instance <root> | list --instance <root>'

function die(message) {
  console.error(`owner-todo: ${message}`)
  process.exit(2)
}

// done's own options: --quote <text>, --accept, --answer <n>=<answer> (repeatable). Returns the rest.
function closeOptions(args) {
  const close = { quote: undefined, accept: false, answers: [] }, rest = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--accept') close.accept = true
    else if (args[i] === '--quote' || args[i] === '--answer') {
      if (args[i + 1] === undefined) die(`${args[i]} needs a value\n${USAGE}`)
      if (args[i] === '--quote') close.quote = args[++i]
      else close.answers.push(args[++i])
    } else rest.push(args[i])
  }
  return { close, rest }
}

function parse(argv) {
  const [mode, ...rest] = argv
  if (!['add', 'done', 'list'].includes(mode)) die(USAGE)
  const at = rest.indexOf('--instance')
  if (at < 0 || rest[at + 1] === undefined) die(`--instance is required\n${USAGE}`)
  const root = resolve(rest[at + 1]), { close, rest: others } = closeOptions(rest.filter((_, i) => i !== at && i !== at + 1))
  if (!existsSync(root) || !statSync(root).isDirectory()) die(`instance root not found: ${root}`)
  const closing = close.quote !== undefined || close.accept || close.answers.length > 0
  if (others.length !== (mode === 'done' ? 1 : 0) || (closing && mode !== 'done')) die(USAGE)
  return { mode, root, id: mode === 'done' ? Number(others[0]) : null, asked: others[0], close: closing ? close : null }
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

const recorded = (next, item) => item.kind === 'decision'
  ? `Owner to-do ${next} recorded: ${item.title}. Tell the owner to send, as a message of its own in this session, "todo ${next}: accept", "todo ${next}: 1=yes 2=no" for each item, or "todo ${next}: accept 2=no" for the items that differ; in a Router/Worker team the owner-todo hook then closes it and says so. When no hook line says it closed, run: owner-todo.mjs done ${next} --quote "<the owner's words>" --accept and/or --answer <number>=<answer> --instance <root>`
  : `Owner to-do ${next} recorded: ${item.title}. Tell the owner to send "todo ${next}: done" as a message of its own in this session; in a Router/Worker team the owner-todo hook then closes it and says so. When no hook line says it closed, run: owner-todo.mjs done ${next} --instance <root>`

const { mode, root, id, asked, close } = parse(process.argv.slice(2))

try {
  if (mode === 'list') {
    const items = openItems(loadRecord(root))
    console.log(items.length ? items.map(item => `${item.id}  ${item.kind}  ${item.title}`).join('\n') : 'No open owner to-do.')
  } else if (mode === 'add') {
    let item
    try { item = checkItem(JSON.parse(readFileSync(0, 'utf8'))) } catch (error) { throw new Error(`the to-do on stdin is not valid: ${error.message}`) }
    console.log(updateRecord(root, record => {
      const next = nextId(record)
      return {
        record: { ...record, items: [...record.items, { id: next, ...item, askedAt: new Date().toISOString(), doneAt: null }] },
        said: [recorded(next, item), ...keepOutOfGit(root)].join('\n'),
      }
    }))
  } else {
    console.log(updateRecord(root, record => {
      if (!record.items.some(item => item.id === id)) throw new Error(`no to-do ${asked}; open ones: ${openItems(record).map(item => item.id).join(', ') || 'none'}`)
      const { record: next, found, again, waiting } = closeTodo(record, id, close, new Date().toISOString())
      if (next === record) return { record, said: `Owner to-do ${id} was already closed at ${found.doneAt}.` }
      return { record: next, said: [`Owner to-do ${id} closed: ${found.title}`, ...(again ? [waitingNote(waiting, again)] : [])].join('\n') }
    }))
  }
} catch (error) {
  die(error.message)
}
