#!/usr/bin/env node
// Statusline command that keeps the account's plan limits where the dashboard reads them.
// Usage (settings.json "statusLine"): node <kit>/scripts/quota-statusline.mjs --instance <root>
// Claude Code pipes its statusline JSON on stdin; this writes its rate_limits
// with the sampling time to <instance>/.claude/quota.json and prints one line.
// It reads stdin only: no credential, token or keychain. Contract: docs/dashboard.md.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { QUOTA_FILE } from '../src/dashboard/quota.mjs'

const at = process.argv.indexOf('--instance')
const instance = at > 0 ? process.argv[at + 1] : undefined
if (!instance || process.argv.length !== 4) {
  console.error('quota-statusline: usage: node scripts/quota-statusline.mjs --instance <root>')
  process.exit(2)
}
if (!existsSync(instance) || !statSync(instance).isDirectory()) {
  console.error(`quota-statusline: instance root not found: ${resolve(instance)}; fix --instance in the statusLine command`)
  process.exit(2)
}

let input
try { input = JSON.parse(readFileSync(0, 'utf8')) } catch { input = null }
const pick = w => (Number.isFinite(w?.used_percentage) ? { used_percentage: w.used_percentage, resets_at: w.resets_at ?? null } : null)
const windows = Object.fromEntries(['five_hour', 'seven_day'].map(key => [key, pick(input?.rate_limits?.[key])]).filter(([, w]) => w))

// No window before the session's first reply, or with an API key: the last good sample stays.
if (Object.keys(windows).length) {
  const path = join(resolve(instance), QUOTA_FILE), tmp = `${path}.${process.pid}.tmp`
  mkdirSync(join(path, '..'), { recursive: true })
  try {
    writeFileSync(tmp, `${JSON.stringify({ source: 'statusline', sampled_at: new Date().toISOString(), windows })}\n`)
    renameSync(tmp, path)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}
const label = { five_hour: '5h', seven_day: '7d' }
process.stdout.write(`${Object.entries(windows).map(([key, w]) => `${label[key]} ${Math.round(w.used_percentage)}%`).join(' · ') || 'plan limits not reported yet'}\n`)
