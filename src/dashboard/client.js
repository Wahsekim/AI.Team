(() => {
  // What the owner chose rides in the URL fragment, so that a reload (--watch with --refresh) keeps it:
  // node (selected step) with run (its batch), todo (panel|full), item (opened to-do), sort and area (of the to-do list), figures (open), more (opened sections), theme, y and ty (scroll).
  const root = document.documentElement
  const saved = new URLSearchParams(location.hash.slice(1))
  const remember = (key, value) => {
    if (value) saved.set(key, value)
    else saved.delete(key)
    history.replaceState(null, '', `#${saved}`)
  }
  // Theme and to-do layout are set before the body is parsed, so a reload does not flash the default.
  root.dataset.theme = saved.get('theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  root.dataset.todo = ['panel', 'full'].includes(saved.get('todo')) ? saved.get('todo') : 'hidden'

  document.addEventListener('DOMContentLoaded', () => {
    const all = selector => [...document.querySelectorAll(selector)]
    const press = (button, on) => {
      button.classList.toggle('selected', on)
      button.setAttribute('aria-pressed', String(on))
    }
    const selectNode = id => {
      for (const button of all('[data-select-node]')) press(button, button.dataset.selectNode === id)
      for (const panel of all('[data-panel]')) panel.hidden = panel.dataset.panel !== id
    }
    const openItem = id => {
      for (const item of all('[data-todo-item]')) {
        const on = item.dataset.todoItem === id
        item.classList.toggle('open', on)
        item.querySelector('.todo-head').setAttribute('aria-expanded', String(on))
        item.querySelector('.todo-detail').hidden = !on
      }
      remember('item', id)
    }
    const openedItem = () => document.querySelector('[data-todo-item].open')?.dataset.todoItem ?? null
    const firstShown = () => document.querySelector('[data-todo-item]:not([hidden])')?.dataset.todoItem ?? null
    // The page is written in priority order; data-newest is the place of an item in the other one.
    const byPriority = all('[data-todo-item]')
    const sortItems = order => {
      const newest = order === 'newest', control = document.querySelector('[data-todo-sort]')
      if (control) control.value = newest ? 'newest' : 'priority'
      if (byPriority.length) document.querySelector('.todo-list').append(...(newest ? [...byPriority].sort((a, b) => a.dataset.newest - b.dataset.newest) : byPriority))
      remember('sort', newest ? 'newest' : null)
    }
    const showArea = wanted => {
      const area = all('[data-todo-area]').some(button => button.dataset.todoArea === wanted && !button.disabled) ? wanted : 'all'
      for (const button of all('[data-todo-area]')) press(button, button.dataset.todoArea === area)
      for (const item of byPriority) item.hidden = area !== 'all' && item.dataset.area !== area
      if (all('[data-todo-area]').length) remember('area', area === 'all' ? null : area)
      if (byPriority.some(item => item.hidden && item.dataset.todoItem === openedItem())) openItem(root.dataset.todo === 'full' ? firstShown() : null)
    }
    const todoMode = mode => {
      root.dataset.todo = mode
      remember('todo', mode === 'hidden' ? null : mode)
      for (const button of all('[data-todo-toggle]')) button.setAttribute('aria-expanded', String(mode !== 'hidden'))
      // The full page always shows one to-do beside the list.
      if (mode === 'full' && !openedItem()) openItem(firstShown())
    }
    const openMore = keys => {
      for (const button of all('[data-more]')) button.setAttribute('aria-expanded', String(keys.includes(button.dataset.more)))
      for (const panel of all('[data-more-panel]')) panel.hidden = !keys.includes(panel.dataset.morePanel)
      remember('more', keys.join(','))
    }
    const opened = () => all('[data-more][aria-expanded=true]').map(button => button.dataset.more)
    const showFigures = open => {
      for (const section of all('[data-figures]')) section.dataset.figures = open ? 'open' : 'closed'
      for (const button of all('[data-figures-toggle]')) button.setAttribute('aria-expanded', String(open))
      remember('figures', open ? 'open' : null)
    }
    // Runs just after each full second, so no second is skipped; duration and tickText come from tick.mjs.
    const tick = () => {
      const now = Date.now()
      for (const time of all('[data-tick]')) time.textContent = tickText(time.dataset.tick, Number(time.dataset.at), now, time.dataset.passed)
      setTimeout(tick, 1000 - now % 1000)
    }
    const copy = async button => {
      const text = button.previousElementSibling.textContent
      let copied = true
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        const area = document.createElement('textarea')
        area.value = text
        document.body.append(area)
        try {
          area.select()
          copied = document.execCommand('copy') === true
        } catch {
          copied = false
        } finally {
          area.remove()
        }
      }
      const state = copied ? 'copied' : 'copyFailed'
      delete button.dataset[copied ? 'copyFailed' : 'copied']
      button.dataset[state] = ''
      setTimeout(() => delete button.dataset[state], 1500)
    }

    tick()
    showFigures(saved.get('figures') === 'open')
    // A step chosen in an earlier batch is not this batch's: the page opens on the step at work again.
    const run = document.querySelector('.dash').dataset.run
    if (saved.get('run') === run && all('[data-select-node]').some(button => button.dataset.selectNode === saved.get('node'))) selectNode(saved.get('node'))
    else remember('node', null)
    if (all('[data-todo-item]').some(item => item.dataset.todoItem === saved.get('item'))) openItem(saved.get('item'))
    else remember('item', null)
    sortItems(saved.get('sort'))
    showArea(saved.get('area'))
    openMore((saved.get('more') ?? '').split(',').filter(key => all('[data-more]').some(button => button.dataset.more === key)))
    // The last to-do was closed while it had the full page: give the page back.
    todoMode(root.dataset.todo === 'full' && !document.querySelector('[data-todo-item]') ? 'panel' : root.dataset.todo)
    const panes = all('[data-scroll]'), keepScroll = pane => remember(pane.dataset.scroll, String(Math.round(pane.scrollTop) || ''))
    for (const pane of panes) {
      let timer
      pane.scrollTop = Number(saved.get(pane.dataset.scroll)) || 0
      pane.addEventListener('scroll', () => {
        clearTimeout(timer)
        timer = setTimeout(() => keepScroll(pane), 150)
      })
    }
    // A title on two lines moves its ticket's steps down, and the wires to the tail follow them (style.css --wire).
    const wires = new ResizeObserver(entries => entries.forEach(({ target: head }) => {
      if (!head.offsetHeight) return
      const lane = head.parentElement, wire = `${104 + head.offsetHeight - 22}px`
      lane.style.setProperty('--wire', wire)
      if (!lane.previousElementSibling) lane.closest('.graph').style.setProperty('--wire', wire)
    }))
    all('.lane-head').forEach(head => wires.observe(head))
    // A reload tag would go back to the address the page was opened with and drop the fragment, so the page reloads itself.
    const every = Number(root.dataset.refresh)
    if (every) setTimeout(() => {
      panes.forEach(keepScroll)
      location.reload()
    }, every * 1000)

    const actions = [
      ['[data-theme-switch]', () => {
        root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'
        remember('theme', root.dataset.theme)
      }],
      ['[data-todo-toggle]', () => todoMode(root.dataset.todo === 'hidden' ? 'panel' : 'hidden')],
      ['[data-todo-mode]', button => todoMode(button.dataset.todoMode)],
      ['[data-todo-area]', button => showArea(button.dataset.todoArea)],
      ['[data-copy]', copy],
      ['[data-figures-toggle]', button => showFigures(button.getAttribute('aria-expanded') !== 'true')],
      ['.todo-head', head => {
        const id = head.closest('[data-todo-item]').dataset.todoItem
        openItem(id === openedItem() && root.dataset.todo !== 'full' ? null : id)
      }],
      ['[data-more]', button => openMore(opened().includes(button.dataset.more) ? opened().filter(key => key !== button.dataset.more) : [...opened(), button.dataset.more])],
      ['[data-more-open]', button => {
        openMore([...new Set([...opened(), button.dataset.moreOpen])])
        document.querySelector(`[data-more-panel="${button.dataset.moreOpen}"]`).scrollIntoView({ block: 'nearest' })
      }],
      ['[data-select-node]', button => {
        selectNode(button.dataset.selectNode)
        remember('node', button.dataset.selectNode)
        remember('run', run)
        if (!button.dataset.openTodo) return
        if (root.dataset.todo === 'hidden') todoMode('panel')
        if (byPriority.some(item => item.hidden && item.dataset.todoItem === button.dataset.openTodo)) showArea('all')
        openItem(button.dataset.openTodo)
      }],
    ]
    document.addEventListener('change', event => {
      const control = event.target.closest('[data-todo-sort]')
      if (control) sortItems(control.value)
    })
    document.addEventListener('click', event => {
      for (const [selector, act] of actions) {
        const target = event.target.closest(selector)
        if (target) return act(target)
      }
    })
  })
})()
