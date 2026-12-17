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
// command of the shared project settings and of the user settings. Contract: docs/dashboard.md.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, chmodSync, existsSync, statSync, lstatSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { QUOTA_FILE, QUOTA_SCRIPT as SCRIPT, shellQuote as quote } from '../src/dashboard/quota.mjs'

const LOCAL_SETTINGS = '.claude/settings.local.json'
const THEN_TIMEOUT_MS = 3000
const BACKGROUND_GRACE_MS = 100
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
  if (!opts.instance || opts.then?.trim() === '') fail(USAGE, 2)
  if (!existsSync(opts.instance) || !statSync(opts.instance).isDirectory())
    fail(`instance root not found: ${resolve(opts.instance)}; fix --instance${mode === 'sample' ? ' in the statusLine command' : ''}`, 2)
  return { mode, root: resolve(opts.instance), opts }
}

const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
const KIT = `node ${quote(SCRIPT)}`, WORD = String.raw`'(?:[^']|'\\'')*'`
const INSTALLED = new RegExp(`^ --instance ${WORD}(?: --then ${WORD})?$`)
// Only the whole command that install writes is the kit's to replace or remove. Anything before or after it makes the line the owner's.
const ours = command => typeof command === 'string' && command.startsWith(KIT) && INSTALLED.test(command.slice(KIT.length))
// The line an earlier doc had owners write by hand: this script alone, so there is nothing to chain.
const byHand = command => /^node\s+(\S+)\s+--instance\s+[\w./~-]+$/.exec(command.trim())?.[1].replace(/^(['"])(.*)\1$/, '$2') === SCRIPT

function regularOrAbsent(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) fail(`${path} is not a regular file (a symbolic link is not followed); put a regular file there, then run this again`, 1)
  return stat
}

function writeAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`, stat = regularOrAbsent(path), mode = stat ? stat.mode & 0o7777 : 0o666
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, text, { mode })
    if (stat) chmodSync(tmp, mode)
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

// The status line the owner sees without the kit's: the shared project one hides the user one.
function ownerLine(root) {
  const levels = [
    ['shared project settings', join(root, '.claude/settings.json')],
    ['user settings', join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json')],
  ]
  for (const [level, path] of levels) {
    const command = readJSON(path)?.statusLine?.command
    if (typeof command === 'string' && command.trim() !== '') return { level, path, command }
  }
  return null
}

// The owner's answer stays in the quota file until a sample replaces it. A repeated answer
// keeps its date, and `wired` never replaces a sample.
function recordDecision(root, source) {
  const path = join(root, QUOTA_FILE), current = readJSON(path)
  if (current?.source === source || (source === 'wired' && current?.windows)) return
  writeAtomic(path, `${JSON.stringify({ source, decided_at: new Date().toISOString() })}\n`)
}

// Both files are local to this machine. check-ignore exits 1 for a path no rule covers,
// and 128 outside a Git work tree, where nothing is written. The write is returned, so that
// a .gitignore this script will not write refuses the command before any other file changes.
function ignoreInGit(root, files) {
  const git = (...args) => spawnSync('git', ['-C', root, ...args]).status
  const missing = files.filter(file => git('check-ignore', '-q', '--no-index', file) === 1)
  const tracked = files.filter(file => git('ls-files', '--error-unmatch', '--', file) === 0)
  const path = join(root, '.gitignore')
  if (missing.length) regularOrAbsent(path)
  return () => {
    if (missing.length) {
      const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
      writeAtomic(path, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${missing.map(file => `${file}\n`).join('')}`)
    }
    return (missing.length ? `ignored: added ${missing.join(' and ')} to ${path}, they are local to this machine. Commit that change\n` : '')
      + (tracked.length ? `tracked: Git already tracks ${tracked.join(' and ')}, and an ignore line does not apply to a tracked file. Run git -C ${quote(root)} rm --cached ${tracked.join(' ')}, then commit\n` : '')
  }
}

function install(root, { replace }) {
  const path = join(root, LOCAL_SETTINGS), settings = readLocalSettings(path), kept = ours(settings.statusLine?.command)
  if (settings.statusLine !== undefined && !kept && !replace)
    fail(`${path} already sets another status line; run install again with --replace to put the quota line in its place`, 1)
  const own = ownerLine(root), chained = own !== null && !ours(own.command) && !byHand(own.command)
  const command = `${KIT} --instance ${quote(root)}${chained ? ` --then ${quote(own.command)}` : ''}`
  const ignore = ignoreInGit(root, [LOCAL_SETTINGS, QUOTA_FILE])
  writeAtomic(path, `${JSON.stringify({ ...settings, statusLine: { ...(kept ? settings.statusLine : {}), type: 'command', command } }, null, 2)}\n`)
  recordDecision(root, 'wired')
  process.stdout.write(`wired: statusLine in ${path} runs this script for ${root}\n`
    + (chained ? `chained: the status line of the ${own.level} (${own.path}) still prints the line (--then). It is copied as it is now: run install again after you change it\n`
      : own ? `not chained: the status line of the ${own.level} (${own.path}) is this script already\n` : '')
    + ignore()
    + `next: start a new Claude Code session in ${root} (one that already runs there also works), accept the workspace trust dialog, send one message. The dashboard shows the limits after the first reply.\n`)
}

function decline(root) {
  const path = join(root, LOCAL_SETTINGS), { statusLine, ...rest } = readLocalSettings(path), unwired = ours(statusLine?.command)
  const ignore = ignoreInGit(root, [QUOTA_FILE])
  if (unwired) writeAtomic(path, `${JSON.stringify(rest, null, 2)}\n`)
  recordDecision(root, 'declined')
  process.stdout.write(`declined: ${join(root, QUOTA_FILE)} records it, the dashboard leaves the quota band out\n`
    + (unwired ? `unwired: removed the statusLine that install wrote from ${path}\n` : '')
    + ignore()
    + 'To show the limits later, run install.\n')
}

// The command gets its own process group, so the timeout and a cancelled run kill everything it started.
function runChained(command, input) {
  return new Promise(done => {
    let child, out = ''
    const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* nothing left to kill */ } }
    // Before the spawn: a signal that lands between the two would end this script and leave the group running.
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => { killGroup(); process.kill(process.pid, signal) })
    child = spawn(command, { shell: true, detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
    setTimeout(() => { killGroup(); done(null) }, THEN_TIMEOUT_MS)
    child.on('error', () => done(null))
    child.stdin.on('error', () => {}) // a command that never reads stdin closes the pipe before the write
    child.stdin.end(input)
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
    child.once('exit', code => {
      if (code !== 0) return done(null)
      // A job the command left in the background holds stdout open: it is not waited for.
      child.stdout.once('close', () => done(out))
      setTimeout(() => done(out), BACKGROUND_GRACE_MS)
    })
  })
}

async function sample(root, { then }) {
  const raw = readFileSync(0)
  let input
  try { input = JSON.parse(raw.toString('utf8')) } catch { input = null }
  const pick = w => (Number.isFinite(w?.used_percentage) ? { used_percentage: w.used_percentage, resets_at: w.resets_at ?? null } : null)
  const windows = Object.fromEntries(['five_hour', 'seven_day'].map(key => [key, pick(input?.rate_limits?.[key])]).filter(([, w]) => w))

  // No window before the session's first reply, or with an API key: the last good sample stays.
  if (Object.keys(windows).length) writeAtomic(join(root, QUOTA_FILE), `${JSON.stringify({ source: 'statusline', sampled_at: new Date().toISOString(), windows })}\n`)
  const label = { five_hour: '5h', seven_day: '7d' }
  const line = `${Object.entries(windows).map(([key, w]) => `${label[key]} ${Math.round(w.used_percentage)}%`).join(' · ') || 'plan limits not reported yet'}\n`
  const chained = then === undefined ? null : await runChained(then, raw)
  // Exit here: a background job of the chained command may still hold its pipe.
  process.stdout.write(chained ?? line, () => process.exit(0))
}

const { mode, root, opts } = parse(process.argv.slice(2))
try {
  await ({ sample, install, decline })[mode](root, opts)
} catch (error) {
  if (!error?.syscall) throw error
  fail(`${error.message}; the instance root and its .claude folder must be folders this user can write to. Fix that, then run this again`, 1)
}
