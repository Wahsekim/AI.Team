// The findings register of one instance, pure and read-only: its checks, its reader and the operations that return a changed record.
// Node built-ins only: a batch reads the register as it opens, so this file is in the runtime boundary. Contract: docs/findings.md.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

export const FINDINGS_FILE = 'findings.json'
export const FOUND_BY = ['owner', 'system']
export const FIRST_SEEN = ['owner-report', 'lifecycle', 'settlement', 'signal']

const text = value => typeof value === 'string' && value.trim() !== ''
const only = (object, keys, where) => {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${where} must be an object`)
  const extra = Object.keys(object).filter(key => !keys.includes(key))
  if (extra.length) throw new Error(`${where} has an unknown key: ${extra.join(', ')} (allowed: ${keys.join(', ')})`)
}
const FINDING_ID = /^F-\d{3,9}$/, ADOPTION_ID = /^A-\d{3,9}$/
const isId = (value, pattern) => typeof value === 'string' && pattern.test(value)
const isTime = value => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value
const line = (value, where) => {
  if (!text(value) || /[\n\r]/.test(value)) throw new Error(`${where} must be one line of text`)
  return value.trim()
}
// Signal ids are not checked against a list: the list of signals grows.
const signalId = (value, where) => {
  if (!text(value) || /\s/.test(value)) throw new Error(`${where} must be a signal id, without a space or a line break`)
  return value
}

export function checkDetection(detection, where = 'detection') {
  if (detection === null) return null
  only(detection, ['signal', 'undetectable'], where)
  const keys = Object.keys(detection)
  if (keys.length !== 1) throw new Error(`${where} must be one of {"signal": "<signal id>"} or {"undetectable": "<reason>"}`)
  return keys[0] === 'signal' ? { signal: signalId(detection.signal, `${where}.signal`) } : { undetectable: line(detection.undetectable, `${where}.undetectable`) }
}

// The fields the PM gives at add -> the stored fields. Throws with the field that is wrong.
export function checkFinding(input) {
  only(input, ['title', 'foundBy', 'firstSeen', 'detection'], 'the finding')
  const title = line(input.title, 'title')
  if (!FOUND_BY.includes(input.foundBy)) throw new Error(`foundBy must be ${FOUND_BY.join(' or ')}`)
  only(input.firstSeen, ['kind', 'ref'], 'firstSeen')
  if (!FIRST_SEEN.includes(input.firstSeen.kind)) throw new Error(`firstSeen.kind must be one of ${FIRST_SEEN.join(', ')}`)
  const firstSeen = { kind: input.firstSeen.kind, ref: line(input.firstSeen.ref, 'firstSeen.ref') }
  const detection = checkDetection(input.detection ?? null)
  // Settle writes the batch's own problems, which no signal counts: the settlement found them.
  if (input.foundBy === 'system' && !detection?.signal && !(firstSeen.kind === 'settlement' && detection === null)) throw new Error('a system finding names the signal that found it: detection {"signal": "<signal id>"}')
  return { title, foundBy: input.foundBy, firstSeen, detection }
}

function checkAdoption(entry, where) {
  only(entry, ['id', 'at', 'change', 'signal', 'run'], where)
  if (!isId(entry.id, ADOPTION_ID)) throw new Error(`${where}.id must be A-<number>, as the script writes it`)
  if (!isTime(entry.at)) throw new Error(`${where}.at must be an ISO time, as the script writes it`)
  if (entry.run !== null && !text(entry.run)) throw new Error(`${where}.run must be a run id or null`)
  return { id: entry.id, at: entry.at, change: line(entry.change, `${where}.change`), signal: signalId(entry.signal, `${where}.signal`), run: entry.run }
}

function checkStored(item) {
  only(item, ['id', 'recordedAt', 'title', 'foundBy', 'firstSeen', 'detection', 'adoptions'], 'the finding')
  const { id, recordedAt, adoptions, ...given } = item
  if (!isId(id, FINDING_ID)) throw new Error('id must be F-<number>, as the script writes it')
  if (!isTime(recordedAt)) throw new Error('recordedAt must be an ISO time, as the script writes it')
  if (given.detection === undefined) throw new Error('detection must be given, null while pending')
  if (!Array.isArray(adoptions)) throw new Error('adoptions must be a list')
  return { id, recordedAt, ...checkFinding(given), adoptions: adoptions.map((entry, i) => checkAdoption(entry, `adoptions[${i}]`)) }
}

const twice = ids => ids.find((id, i) => ids.indexOf(id) !== i)

// The record, checked; an empty record when the file is absent. Throws with what is wrong.
export function readFindings(root) {
  const path = join(root, FINDINGS_FILE)
  if (!existsSync(path)) return { schemaVersion: 1, items: [] }
  const record = JSON.parse(readFileSync(path, 'utf8'))
  if (record?.schemaVersion !== 1) throw new Error(`schemaVersion must be 1, found ${JSON.stringify(record?.schemaVersion)}`)
  only(record, ['schemaVersion', 'items'], 'the record')
  if (!Array.isArray(record.items)) throw new Error('no items list')
  const items = record.items.map((item, i) => {
    try { return checkStored(item) } catch (error) { throw new Error(`items[${i}]: ${error.message}`) }
  })
  const finding = twice(items.map(item => item.id)), adoption = twice(items.flatMap(item => item.adoptions.map(entry => entry.id)))
  if (finding) throw new Error(`two findings have the id ${finding}`)
  if (adoption) throw new Error(`two adoptions have the id ${adoption}`)
  return { schemaVersion: 1, items }
}

export const countsOf = record => ({
  total: record.items.length,
  system: record.items.filter(item => item.foundBy === 'system').length,
  owner: record.items.filter(item => item.foundBy === 'owner').length,
  pending: record.items.filter(item => item.foundBy === 'owner' && item.detection === null).length,
})

const nextId = (prefix, ids) => `${prefix}-${String(Math.max(0, ...ids.map(id => Number(id.slice(2)))) + 1).padStart(3, '0')}`
const folded = title => title.trim().replace(/\s+/g, ' ').toLowerCase()
const sameTitle = (a, b) => folded(a) === folded(b)

function find(record, id) {
  const found = record.items.find(item => item.id === id)
  if (!found) throw new Error(`no finding ${id}; recorded: ${record.items.map(item => item.id).join(', ') || 'none'}`)
  return found
}
const replace = (record, found, changed) => ({ ...record, items: record.items.map(item => (item === found ? changed : item)) })

// `input` as the PM gives it -> { record, item }. A recurrence of a recorded problem is not a new finding.
export function addFinding(record, input, now) {
  const finding = checkFinding(input)
  const same = record.items.find(item => sameTitle(item.title, finding.title))
  if (same) throw new Error(`${same.id} already has this title; a recurrence keeps its first finder (${same.foundBy}): use detect or adopt on ${same.id}`)
  const id = nextId('F', record.items.map(entry => entry.id))
  if (!isId(id, FINDING_ID)) throw new Error(`no finding id is left after ${record.items.map(entry => entry.id).sort().at(-1)}`)
  const item = { id, recordedAt: now, ...finding, adoptions: [] }
  return { record: { ...record, items: [...record.items, item] }, item }
}

export const findingSeenAt = (record, { kind, ref }) => record.items.find(item => item.firstSeen.kind === kind && item.firstSeen.ref === ref) ?? null

export function detectFinding(record, id, detection) {
  const found = find(record, id)
  if (found.detection !== null) throw new Error(`${id} is already resolved: ${JSON.stringify(found.detection)}`)
  if (detection === null) throw new Error('detect takes {"signal": "<signal id>"} or {"undetectable": "<reason>"}')
  return replace(record, found, { ...found, detection: checkDetection(detection) })
}

// `adoption`: { change, signal, run } -> { record, adoption }.
export function adoptFinding(record, id, { change, signal, run }, now) {
  const found = find(record, id)
  const adoption = checkAdoption({ id: nextId('A', record.items.flatMap(item => item.adoptions.map(entry => entry.id))), at: now, change, signal, run: run ?? null }, 'the adoption')
  return { record: replace(record, found, { ...found, adoptions: [...found.adoptions, adoption] }), adoption }
}
