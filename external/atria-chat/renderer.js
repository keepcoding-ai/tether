// @ts-check
// The window side: the pad with the conversation. Every text goes in through textContent.

/**
 * @typedef {import('../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherUi} TetherUi
 * @typedef {import('../../extensions/skills/library/tether-dev/references/api/tether-ext').PadView} PadView
 * @typedef {import('./lib/chat.js').Item} Item
 * @typedef {import('./main.js').Channels} Channels
 */

const PAD = 'atria-chat.pad'
const MAX_ITEMS = 500 // the same as main's
const NEAR_BOTTOM = 40

/** @param {string} tag @param {string} className */
function make(tag, className) {
  const element = document.createElement(tag)
  element.className = className
  return element
}

/** @param {string} at */
function shortTime(at) {
  const date = new Date(at)
  const time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date().toDateString()) return time
  return `${date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${time}`
}

/** One message; `update` draws a newer version of it. @param {Item} first */
function createMessage(first) {
  const element = make('div', 'atria-chat-item')
  element.dataset.from = first.from
  const head = element.appendChild(make('div', 'atria-chat-head'))
  head.appendChild(make('span', 'atria-chat-author')).textContent = first.from === 'person' ? 'Você' : 'Átria'
  if (first.unprompted) {
    element.dataset.unprompted = 'true'
    head.appendChild(make('span', 'atria-chat-label')).textContent = 'por conta própria'
  }
  head.appendChild(make('span', 'atria-chat-time')).textContent = shortTime(first.at)
  const text = element.appendChild(make('div', 'atria-chat-text'))
  const error = element.appendChild(make('div', 'atria-chat-error'))
  const update = (/** @type {Item} */ item) => {
    element.dataset.state = item.state
    text.textContent = item.state === 'waiting' ? 'pensando…' : item.text
    error.textContent = item.error ?? ''
    error.hidden = !item.error
  }
  update(first)
  return { element, update }
}

/** @param {TetherUi} ui @returns {PadView} */
function createView(ui) {
  /** @type {import('../../extensions/skills/library/tether-dev/references/api/tether-ext').UiIpc<Channels>} */
  const ipc = ui.ipc()
  const element = make('div', 'atria-chat')
  const list = element.appendChild(make('div', 'atria-chat-list'))
  list.setAttribute('role', 'log')
  list.setAttribute('aria-label', 'Conversa com a Átria')
  const notice = element.appendChild(make('div', 'atria-chat-notice'))
  notice.setAttribute('role', 'alert')
  notice.hidden = true
  const form = element.appendChild(make('div', 'atria-chat-form'))
  const input = /** @type {HTMLTextAreaElement} */ (form.appendChild(make('textarea', 'atria-chat-input')))
  input.rows = 3
  input.placeholder = 'Escreva para a Átria'
  input.setAttribute('aria-label', 'Mensagem para a Átria')
  const button = /** @type {HTMLButtonElement} */ (form.appendChild(make('button', 'atria-chat-send')))
  button.type = 'button'
  button.textContent = 'Enviar'

  /** @type {Map<string, ReturnType<typeof createMessage>>} */
  const messages = new Map()
  let atBottom = true // kept by the scroll event, so no measure is read between writes
  let disposed = false
  const follow = () => { if (atBottom) list.scrollTop = list.scrollHeight }
  list.addEventListener('scroll', () => { atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM })

  const tell = (/** @type {string} */ text) => { notice.textContent = text; notice.hidden = !text }
  const reason = (/** @type {unknown} */ err) => String(/** @type {Error} */ (err)?.message ?? err).replace(/^.*Error: /s, '')

  const changes = ipc.on('item', item => {
    const known = messages.get(item.id)
    if (known) known.update(item)
    else {
      const message = createMessage(item)
      messages.set(item.id, message)
      list.append(message.element)
      if (messages.size > MAX_ITEMS) {
        const [id, oldest] = /** @type {[string, ReturnType<typeof createMessage>]} */ (messages.entries().next().value)
        messages.delete(id)
        oldest.element.remove()
      }
    }
    follow()
  })

  // What an event already brought is at least as new as the list: the list only fills in what is missing, before it.
  ipc.invoke('list').then(items => {
    if (disposed) return
    const newer = [...messages]
    messages.clear()
    const arrived = new Map(newer)
    for (const item of items) messages.set(item.id, arrived.get(item.id) ?? createMessage(item))
    for (const [id, message] of newer) messages.set(id, message)
    list.replaceChildren(...[...messages.values()].map(message => message.element))
    follow()
  }, err => tell(`Não consegui carregar a conversa: ${reason(err)}`))

  let sending = false
  const send = async () => {
    const draft = input.value
    if (sending || !draft.trim()) return
    sending = true
    try {
      await ipc.invoke('send', draft)
      if (input.value === draft) input.value = ''
      tell('')
    } catch (err) {
      tell(reason(err)) // the draft stays
    } finally {
      sending = false
    }
  }
  button.addEventListener('click', () => { void send(); input.focus() })
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void send()
  })

  return {
    element,
    focus: () => input.focus(),
    setVisible: visible => { if (visible) follow() },
    dispose: () => { disposed = true; changes.dispose() },
  }
}

/** @param {TetherUi} ui */
export function activate(ui) {
  /** @type {PadView | undefined} */
  let view
  return [
    ui.commands.registerCommand('atria-chat.open', () => { ui.pads.open(PAD); view?.focus() }),
    ui.pads.register({ id: PAD, create: () => (view = createView(ui)) }),
  ]
}
