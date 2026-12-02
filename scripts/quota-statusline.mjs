#!/usr/bin/env node
// Statusline command that keeps the account's plan limits where the dashboard reads them,
// and the two commands that record an owner's answer for one instance.
// Usage:
//   node <kit>/scripts/quota-statusline.mjs --instance <root> [--then '<command>']   the statusLine command
//   node <kit>/scripts/quota-statusline.mjs install --instance <root> [--replace]    set it in <root>/.claude/settings.local.json
//   node <kit>/scripts/quota-statusline.mjs decline --instance <root>                record that the band is not wanted
// As the status line, Claude Code pipes its statusline JSON on stdin; this writes its rate_limits
// with the sampling time to <instance>/.claude/quota.json and prints one line.
// It reads no credential, token or keychain: stdin, and for install the statusLine
// command of the user settings. Contract: docs/dashboard.md.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { QUOTA_FILE } from '../src/dashboard/quota.mjs'

const SCRIPT = fileURLToPath(import.meta.url)
const LOCAL_SETTINGS = '.claude/settings.local.json'
const THEN_TIMEOUT_MS = 3000
const USAGE = 'usage: node scripts/quota-statusline.mjs [install|decline] --instance <root>   (status line: [--then \'<command>\']; install: [--replace])'
// mode -> flag -> whether it takes a value
const FLAGS = {
  sample: { '--instance': true, '--then': true },
  install: { '--instance': true, '--replace': false },
  decline: { '--instance': true },
}

function fail(message, code) {
  console.error(`quota-statusline: ${message}`)
  process.exit(code)
}

function parse(argv) {
  const mode = ['install', 'decline'].includes(argv[0]) ? argv[0] : 'sample'
  const args = mode === 'sample' ? argv : argv.slice(1), opts = {}
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!Object.hasOwn(FLAGS[mode], flag) || (FLAGS[mode][flag] && args[i + 1] === undefined)) fail(USAGE, 2)
    opts[flag.slice(2)] = FLAGS[mode][flag] ? args[++i] : true
  }
  if (!opts.instance) fail(USAGE, 2)
  if (!existsSync(opts.instance) || !statSync(opts.instance).isDirectory())
    fail(`instance root not found: ${resolve(opts.instance)}; fix --instance${mode === 'sample' ? ' in the statusLine command' : ''}`, 2)
  return { mode, root: resolve(opts.instance), opts }
}

const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
const quote = text => `'${text.replaceAll("'", "'\\''")}'`
// A command that only pipes into this script is the owner's own line, not the one install writes.
const ours = settings => /^node \S.*quota-statusline\.mjs'? --instance /.test(settings.statusLine?.command ?? '')

function writeAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, text)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

function readLocalSettings(path) {
  if (!existsSync(path)) return {}
  const settings = readJSON(path)
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) fail(`${path} is not a JSON object; fix it by hand, then run this again`, 1)
  return settings
}

// The owner's answer stays in the quota file until a sample replaces it. A repeated answer
// keeps its date, and `wired` never replaces a sample.
function recordDecision(root, source) {
  const path = join(root, QUOTA_FILE), current = readJSON(path)
  if (current?.source === source || (source === 'wired' && current?.windows)) return
  writeAtomic(path, `${JSON.stringify({ source, decided_at: new Date().toISOString() })}\n`)
}

// Both files are local to this machine. check-ignore exits 1 for a path no rule covers,
// and 128 outside a Git work tree, where nothing is written.
function ignoreInGit(root, files) {
  const missing = files.filter(file => spawnSync('git', ['-C', root, 'check-ignore', '-q', '--no-index', file]).status === 1)
  if (!missing.length) return ''
  const path = join(root, '.gitignore'), text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  writeAtomic(path, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${missing.map(file => `${file}\n`).join('')}`)
  return `ignored: added ${missing.join(' and ')} to ${path}, they are local to this machine\n`
}

function install(root, { replace }) {
  const path = join(root, LOCAL_SETTINGS), settings = readLocalSettings(path)
  if (settings.statusLine !== undefined && !ours(settings) && !replace)
    fail(`${path} already sets another status line (${settings.statusLine?.command ?? JSON.stringify(settings.statusLine)}); run install again with --replace to put the quota line in its place`, 1)
  const userSettings = join(homedir(), '.claude/settings.json'), own = readJSON(userSettings)?.statusLine?.command
  const chained = typeof own === 'string' && own.trim() !== ''
  const command = `node ${quote(SCRIPT)} --instance ${quote(root)}${chained ? ` --then ${quote(own)}` : ''}`
  writeAtomic(path, `${JSON.stringify({ ...settings, statusLine: { type: 'command', command } }, null, 2)}\n`)
  recordDecision(root, 'wired')
  process.stdout.write(`wired: statusLine in ${path} runs this script for ${root}\n`
    + (chained ? `chained: the status line command of ${userSettings} still prints the line (--then)\n` : '')
    + ignoreInGit(root, [LOCAL_SETTINGS, QUOTA_FILE])
    + `next: start a new Claude Code session in ${root} (one that already runs there also works), accept the workspace trust dialog, send one message. The dashboard shows the limits after the first reply.\n`)
}

function decline(root) {
  const path = join(root, LOCAL_SETTINGS), settings = readLocalSettings(path), unwired = ours(settings)
  if (unwired) writeAtomic(path, `${JSON.stringify(Object.fromEntries(Object.entries(settings).filter(([key]) => key !== 'statusLine')), null, 2)}\n`)
  recordDecision(root, 'declined')
  process.stdout.write(`declined: ${join(root, QUOTA_FILE)} records it, the dashboard leaves the quota band out\n`
    + (unwired ? `unwired: removed the statusLine that install wrote from ${path}\n` : '')
    + ignoreInGit(root, [QUOTA_FILE])
    + 'To show the limits later, run install.\n')
}

function sample(root, { then }) {
  const raw = readFileSync(0)
  let input
  try { input = JSON.parse(raw.toString('utf8')) } catch { input = null }
  const pick = w => (Number.isFinite(w?.used_percentage) ? { used_percentage: w.used_percentage, resets_at: w.resets_at ?? null } : null)
  const windows = Object.fromEntries(['five_hour', 'seven_day'].map(key => [key, pick(input?.rate_limits?.[key])]).filter(([, w]) => w))

  // No window before the session's first reply, or with an API key: the last good sample stays.
  if (Object.keys(windows).length) writeAtomic(join(root, QUOTA_FILE), `${JSON.stringify({ source: 'statusline', sampled_at: new Date().toISOString(), windows })}\n`)
  const label = { five_hour: '5h', seven_day: '7d' }
  const line = `${Object.entries(windows).map(([key, w]) => `${label[key]} ${Math.round(w.used_percentage)}%`).join(' · ') || 'plan limits not reported yet'}\n`
  const chained = then === undefined ? null : spawnSync(then, { shell: true, input: raw, timeout: THEN_TIMEOUT_MS, stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8' })
  process.stdout.write(chained?.status === 0 ? chained.stdout : line)
}

const { mode, root, opts } = parse(process.argv.slice(2))
;({ sample, install, decline })[mode](root, opts)
