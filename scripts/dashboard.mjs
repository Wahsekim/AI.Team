#!/usr/bin/env node
// Writes a read-only, self-contained HTML dashboard of one team instance to stdout,
// or to --out, which --watch rewrites every <seconds> (--refresh makes the page reload itself).
// Usage: node scripts/dashboard.mjs --instance <root> [--transcripts <session-dir>]
//          [--quota <quota.json>] [--now <iso>] [--out <file> [--watch <seconds> [--refresh]]]
// Reads only; nothing is written into the instance. Contract: docs/dashboard.md.
import { existsSync, statSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { page } from '../src/dashboard/page.mjs'
import { kitMarker } from '../src/dashboard/kit-marker.mjs'

const USAGE = 'usage: node scripts/dashboard.mjs --instance <root> [--transcripts <session-dir>] [--quota <quota.json>] [--now <iso>] [--out <file> [--watch <seconds> [--refresh]]]'
const FLAGS = { '--instance': 'instance', '--transcripts': 'transcripts', '--quota': 'quota', '--now': 'now', '--out': 'out', '--watch': 'watch' }

function die(message) {
  console.error(`dashboard: ${message}`)
  process.exit(2)
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--refresh') { opts.refresh = true; i -= 1; continue }
    const key = FLAGS[argv[i]]
    if (!key) die(`unknown argument ${argv[i]}\n${USAGE}`)
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) die(`${argv[i]} needs a value\n${USAGE}`)
    opts[key] = argv[i + 1]
  }
  if (!opts.instance) die(`--instance is required\n${USAGE}`)
  opts.instance = resolve(opts.instance)
  if (!existsSync(opts.instance) || !statSync(opts.instance).isDirectory()) die(`instance root not found: ${opts.instance}`)
  if (opts.out) {
    opts.out = resolve(opts.out)
    if (!existsSync(dirname(opts.out))) die(`--out folder not found: ${dirname(opts.out)}; create it first`)
  }
  if (opts.now) {
    const now = new Date(opts.now)
    if (Number.isNaN(now.getTime())) die(`--now is not a date: ${opts.now}`)
    opts.now = now
  }
  if (opts.watch !== undefined) {
    const seconds = Number(opts.watch)
    if (!Number.isInteger(seconds) || seconds < 1) die(`--watch takes whole seconds, 1 or more: ${opts.watch}`)
    if (!opts.out) die(`--watch rewrites a file: give it with --out <file>\n${USAGE}`)
    if (opts.now) die('--now fixes the clock, so --watch would rewrite the same page: drop one of them')
    opts.watch = seconds
  }
  if (opts.refresh && !opts.watch) die('--refresh reloads a page that --watch rewrites: add --watch <seconds>')
  return opts
}

const { instance, out, watch, refresh, ...opts } = parseArgs(process.argv.slice(2))
// One line per failure the page contains; --watch meets the same one on every pass.
const told = new Set()
function report(folder, error) {
  const line = `dashboard: ${folder} cannot be shown: ${String(error.stack).replace(/\s*\n\s*/g, ' | ')}`
  if (!told.has(line)) console.error(line)
  told.add(line)
}
const startedWith = watch ? kitMarker() : null
const drawn = () => page(instance, { ...opts, report }, { refresh: refresh ? watch : null, kitChanged: Boolean(watch) && kitMarker() !== startedWith })

// A reader never sees a half-written page: write beside the target, then rename over it.
// The pid keeps two writers of the same page off each other's temporary file.
function write() {
  const tmp = `${out}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, drawn())
    renameSync(tmp, out)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

if (!out) process.stdout.write(drawn())
else if (!watch) {
  try { write() } catch (error) { die(`could not write ${out}: ${error.message}`) }
}
else {
  // A page that cannot be written fails one pass; the last page stays and the next pass retries.
  const pass = () => {
    try { write() } catch (error) { console.error(`dashboard: pass skipped, the last page stays: ${error.message}`) }
  }
  pass()
  setInterval(pass, watch * 1000)
}
