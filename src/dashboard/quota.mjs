// The account's plan limits, as scripts/quota-statusline.mjs samples them from
// Claude Code's statusline JSON. The quota is account-wide: one file per instance.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { available, stale, unavailable } from './model.mjs'

export const QUOTA_FILE = '.claude/quota.json'
const STALE_MS = 5 * 60 * 1000
const WINDOWS = ['five_hour', 'seven_day']

// `path` is --quota; without it the instance's own file, which the statusline script writes.
export function readQuota(inst, path, now) {
  const file = path ?? join(inst, QUOTA_FILE)
  if (!path && !existsSync(file)) return unavailable('no sample yet: the statusline script writes one while a Claude Code session runs (docs/dashboard.md)')
  let raw
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { return unavailable(`quota file unreadable: ${error.message}`) }
  const sampledAt = Date.parse(raw?.sampled_at)
  if (!Number.isFinite(sampledAt)) return unavailable('quota file has no valid sampled_at')
  const windows = WINDOWS.flatMap(key => {
    const w = raw.windows?.[key]
    if (!w || !Number.isFinite(w.used_percentage) || w.used_percentage < 0 || w.used_percentage > 100) return []
    const resets = typeof w.resets_at === 'number' ? new Date(w.resets_at * 1000).toISOString() : Number.isFinite(Date.parse(w.resets_at)) ? w.resets_at : null
    return [{ key, usedPercentage: w.used_percentage, resetsAt: resets }]
  })
  if (!windows.length) return unavailable('quota file has no valid window')
  const value = { accountId: raw.account_id ?? null, sampledAt: new Date(sampledAt).toISOString(), windows }
  const source = path ? 'quota file (--quota)' : QUOTA_FILE
  return now - sampledAt > STALE_MS ? stale(value, source, `sampled more than ${STALE_MS / 60000} min before collection`) : available(value, source)
}
