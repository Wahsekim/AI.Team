// The reviewer table (review-yield.mjs) -> HTML. Draws only; every word comes from strings.mjs.
import { STRINGS } from './strings.mjs'
import { esc } from './escape.mjs'

const S = STRINGS.first.yield
const NONE = '–'
const int = n => new Intl.NumberFormat('en-US').format(n)
const named = text => text[0].toUpperCase() + text.slice(1)
const beside = (value, n, words) => (n ? `${value}<span class="muted">, ${words(n)}</span>` : value)

function rowHtml(row) {
  const cells = [
    beside(int(row.calls), row.notObtained, S.notObtained),
    beside(row.tokens === null ? NONE : int(row.tokens), row.unmeasured, S.unmeasured),
    beside(int(row.raised), row.low, S.low),
    beside(row.upheld === null ? `<span class="muted">${S.notRecorded}</span>` : int(row.upheld), row.pending, S.pending[row.kind]),
    row.perUpheld === null ? NONE : `${row.unmeasured ? `${S.atLeast} ` : ''}${int(row.perUpheld)}`,
  ]
  return `<tr data-yield="${esc(row.reviewer)}"><th scope="row">${esc(named(row.reviewer))}${row.external ? `<span class="muted">, ${S.external}</span>` : ''}</th><td>${S.kind[row.kind]}</td>${cells.map(cell => `<td class="num">${cell}</td>`).join('')}</tr>`
}

export function reviewYieldBlock({ rows, problems }) {
  if (!rows.length && !problems.length) return ''
  const table = rows.length ? `<div class="yield-scroll"><table><thead><tr>${S.columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>` : ''
  const notes = [...(rows.length ? [S.upheld] : []), ...(rows.some(row => row.external) ? [S.externalUnit] : []), ...(problems.length ? [S.problems(problems.map(esc).join(', '))] : [])]
  return `<div class="review-yield"><div class="section-label">${S.title}</div>${table}<div class="muted">${notes.map(note => `<p>${note}</p>`).join('')}</div></div>`
}
