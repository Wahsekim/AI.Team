#!/usr/bin/env node
// Keeps the findings register of one instance: confirmed problems, who found each first, and the signal that detects each.
// Usage:
//   node <kit>/scripts/finding.mjs add --instance <root> < finding.json                              record one, print its id
//   node <kit>/scripts/finding.mjs detect <id> (--signal <id> | --undetectable <reason>) --instance <root>
//   node <kit>/scripts/finding.mjs adopt <id> --change <text> --signal <id> [--run <run id>] --instance <root>
//   node <kit>/scripts/finding.mjs list [--json | --unadopted] --instance <root>
//     --unadopted: for the Coach's brief, the findings no change was adopted against, the newest first, 20 at most
// A finding is never closed or deleted. Record and fields: docs/findings.md.
import { readFileSync, existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadFindings, updateFindings, addFinding, detectFinding, adoptFinding, countsOf } from '../src/findings/store.mjs'

const USAGE = 'usage: node scripts/finding.mjs add --instance <root> < finding.json | detect <id> (--signal <id> | --undetectable <reason>) --instance <root> | adopt <id> --change <text> --signal <id> [--run <run id>] --instance <root> | list [--json | --unadopted] --instance <root>'
const OPTIONS = { detect: ['--signal', '--undetectable'], adopt: ['--change', '--signal', '--run'], add: [], list: [] }

function die(message) {
  console.error(`finding: ${message}`)
  process.exit(2)
}

function parse(argv) {
  const [mode, ...args] = argv
  if (!Object.hasOwn(OPTIONS, mode)) die(USAGE)
  const given = {}, rest = []
  let json = false, unadopted = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && mode === 'list') json = true
    else if (args[i] === '--unadopted' && mode === 'list') {
      if (unadopted) die(`--unadopted is given twice\n${USAGE}`)
      unadopted = true
    }
    else if (args[i] === '--instance' || OPTIONS[mode].includes(args[i])) {
      if (args[i + 1] === undefined || args[i + 1].startsWith('--')) die(`${args[i]} needs a value\n${USAGE}`)
      if (args[i] in given) die(`${args[i]} is given twice\n${USAGE}`)
      given[args[i]] = args[++i]
    } else rest.push(args[i])
  }
  if (given['--instance'] === undefined) die(`--instance is required\n${USAGE}`)
  const root = resolve(given['--instance'])
  if (!existsSync(root) || !statSync(root).isDirectory()) die(`instance root not found: ${root}`)
  if (rest.length !== (mode === 'detect' || mode === 'adopt' ? 1 : 0) || json && unadopted) die(USAGE)
  return { mode, root, id: rest[0], given, json, unadopted }
}

function detection(given) {
  const signal = given['--signal'], undetectable = given['--undetectable']
  if ((signal === undefined) === (undetectable === undefined)) die(`detect takes one of --signal <signal id> or --undetectable <reason>\n${USAGE}`)
  return signal !== undefined ? { signal } : { undetectable }
}

function adoption(given) {
  for (const key of ['--change', '--signal']) if (given[key] === undefined) die(`adopt needs ${key}\n${USAGE}`)
  return { change: given['--change'], signal: given['--signal'], run: given['--run'] ?? null }
}

const detectionLabel = item => item.detection === null ? 'pending' : item.detection.signal ? `signal ${item.detection.signal}` : 'undetectable'
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const summary = ({ total, system, owner, pending }) =>
  `${plural(total, 'finding')}: ${system} found by the system first, ${owner} by the owner first, ${plural(pending, 'owner finding')} without a detection`

const SHOWN = 20, LINE = 200
const lineOf = item => `${item.id}  ${item.foundBy}  ${detectionLabel(item)}  ${item.title}`
const cut = line => line.length > LINE ? `${line.slice(0, LINE - 1).toWellFormed().replace(/\uFFFD$/, '')}…` : line

function unadoptedList(record) {
  const open = record.items.filter(item => !item.adoptions.length).reverse()
  if (!open.length) return 'No finding without an adoption.'
  const count = `${plural(open.length, 'finding')} without an adoption${open.length > SHOWN ? `, the ${SHOWN} newest shown` : ''}`
  return [...open.slice(0, SHOWN).map(item => cut(lineOf(item))), count].join('\n')
}

function list(record, json) {
  if (json) return JSON.stringify(record, null, 2)
  const lines = record.items.map(lineOf)
  return [...(lines.length ? lines : ['No finding recorded.']), summary(countsOf(record))].join('\n')
}

const { mode, root, id, given, json, unadopted } = parse(process.argv.slice(2))
const now = () => new Date().toISOString()

try {
  if (mode === 'list') console.log(unadopted ? unadoptedList(loadFindings(root)) : list(loadFindings(root), json))
  else if (mode === 'add') {
    let input
    try { input = JSON.parse(readFileSync(0, 'utf8')) } catch (error) { throw new Error(`the finding on stdin is not valid JSON: ${error.message}`) }
    console.log(updateFindings(root, record => {
      const { record: next, item } = addFinding(record, input, now())
      return { record: next, said: `Finding ${item.id} recorded (${item.foundBy} first): ${item.title}${item.detection === null ? `. Resolve its detection: finding.mjs detect ${item.id} --signal <id> | --undetectable <reason> --instance <root>` : ''}` }
    }))
  } else if (mode === 'detect') {
    const wanted = detection(given)
    console.log(updateFindings(root, record => ({ record: detectFinding(record, id, wanted), said: `Finding ${id} detection: ${wanted.signal ? `signal ${wanted.signal}` : `undetectable, ${wanted.undetectable}`}` })))
  } else {
    const wanted = adoption(given)
    console.log(updateFindings(root, record => {
      const { record: next, adoption: added } = adoptFinding(record, id, wanted, now())
      return { record: next, said: `Adoption ${added.id} recorded on finding ${id}: ${added.change} (should move ${added.signal})` }
    }))
  }
} catch (error) {
  die(error.message)
}
