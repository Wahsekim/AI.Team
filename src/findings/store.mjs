// The findings register of one instance: confirmed problems, who found each first, and the signal that detects it.
// scripts/finding.mjs writes it; the validator, and later the dashboard and settle, read it. Contract: docs/findings.md.
// This file holds the lock; the checks and the reader are in record.mjs, which a batch imports.
import { join } from 'node:path'
import { updateLocked } from '../record-file.mjs'
import { FINDINGS_FILE, readFindings } from './record.mjs'

export * from './record.mjs'

export function loadFindings(root) {
  try { return readFindings(root) } catch (error) { throw new Error(`${FINDINGS_FILE} is not readable, fix it: ${error.message}`) }
}

export const updateFindings = (root, change) =>
  updateLocked({ path: join(root, FINDINGS_FILE), load: () => loadFindings(root), caller: 'finding' }, change)
