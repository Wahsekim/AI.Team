(() => {
  const views = [...document.querySelectorAll('.ticket-view')]
  const ticketButtons = [...document.querySelectorAll('[data-select-ticket]')]
  const selectTicket = id => {
    for (const v of views) v.hidden = v.dataset.ticket !== id
    for (const b of ticketButtons) {
      const on = b.dataset.selectTicket === id
      b.classList.toggle('selected', on)
      b.setAttribute('aria-pressed', String(on))
    }
  }
  const selectNode = (view, index) => {
    for (const b of view.querySelectorAll('[data-select-node]')) {
      const on = Number(b.dataset.selectNode) === index
      b.classList.toggle('selected', on)
      b.setAttribute('aria-pressed', String(on))
    }
    for (const p of view.querySelectorAll('[data-panel]')) p.hidden = Number(p.dataset.panel) !== index
  }
  // The selection rides in the URL fragment so that a reload (--watch with --refresh) keeps it.
  const remember = (id, index) => history.replaceState(null, '', `#${new URLSearchParams({ ticket: id, ...(index === undefined ? {} : { step: index }) })}`)
  const saved = new URLSearchParams(location.hash.slice(1)), savedView = views.find(v => v.dataset.ticket === saved.get('ticket'))
  if (savedView) {
    selectTicket(savedView.dataset.ticket)
    if (saved.has('step')) selectNode(savedView, Number(saved.get('step')))
  }
  document.addEventListener('click', event => {
    const ticket = event.target.closest('[data-select-ticket]')
    if (ticket) {
      selectTicket(ticket.dataset.selectTicket)
      return remember(ticket.dataset.selectTicket)
    }
    const node = event.target.closest('[data-select-node]')
    if (!node) return
    const view = node.closest('.ticket-view')
    selectNode(view, Number(node.dataset.selectNode))
    remember(view.dataset.ticket, Number(node.dataset.selectNode))
  })
})()
