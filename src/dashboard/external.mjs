// ADR 0012, decisions 16 and 23, for the page: the setting frozen with a batch, its external calls' usage in the provider's
// unit, and who answered each review. Read-only.
import { join } from 'node:path'
import { externalOf } from '../router-worker/batch-settle.mjs'
import { routedSetting, settingLine } from '../router-worker/external-setting.mjs'
import { NO_USAGE, UNAVAILABLE } from '../router-worker/external-call-shapes.mjs'
import { available, notApplicable, unavailable } from './model.mjs'

export const USAGE_UNIT = NO_USAGE.unit
const sumOf = (calls, name) => (calls.some(call => call.usage[name] === UNAVAILABLE) ? UNAVAILABLE : calls.reduce((total, call) => total + call.usage[name], 0))

// A settled batch's usage is the settlement's; until then it is read from the batch's file, open or archived, only when the batch was frozen routed.
export function externalOfBatch(inst, { batch, settlement, path }) {
  const { external: read, claims } = externalOf(join(inst, path), batch.runId, routedSetting(batch.externalReviewer))
  const external = settlement ? settlement.external : read
  const source = settlement ? 'settlement.json external' : path
  const frozen = batch.externalReviewer?.setting
  return {
    claims,
    setting: frozen ? available(settingLine(frozen, frozen.released), 'batch.json externalReviewer') : notApplicable('no externalReviewer in batch.json'),
    usage: external?.problem ? unavailable(`external reviewer records not read: ${external.problem}`, source)
      : external?.calls?.length ? available({ input: sumOf(external.calls, 'input'), output: sumOf(external.calls, 'output') }, `${source} calls[].usage`)
      : notApplicable('no external call'),
  }
}

// The reviewer item's provider and fallback, from the entry its verdict was judged in: a finalization names none itself.
export function answeredBy(verdicts, claims, entry) {
  const judged = entry.finalizes ? verdicts.find(e => e.reviewer === entry.reviewer && e.attempt === entry.attempt && e.provisional === true) ?? entry : entry
  const claim = claims[`${entry.reviewer}-${judged.briefAttempt}`]?.at(-1)
  return {
    ...(judged.provider === 'codex' ? { provider: 'codex' } : {}),
    ...(claim?.route === 'internal' && claim.reason && claim.reason.code !== 'role' ? { fallback: { code: claim.reason.code, row: claim.reason.row } } : {}),
  }
}
