// One instance -> its page. The last resort stands here: whatever no batch's own containment took still leaves a page that says why.
import { collect } from './collect.mjs'
import { render, unshownPage } from './render.mjs'
import { contain } from './contain.mjs'

export function page(inst, opts = {}, { refresh = null, kitChanged = false } = {}) {
  const { report } = opts
  return contain(report, 'The dashboard', () => render(collect(inst, opts), { refresh, kitChanged, report }), problem => {
    // The option itself may be what cannot be used: then the page takes the defaults.
    try { return unshownPage(problem, { ...opts, refresh, kitChanged }) } catch { return unshownPage(problem, { refresh, kitChanged }) }
  })
}
