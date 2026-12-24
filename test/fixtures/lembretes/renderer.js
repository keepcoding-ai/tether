// @ts-check
// Window half: the "Lembrete" pad. The list lives in main.js.

const PAD = 'lembretes.pad'
// Same limit as lib/reminders.js, which cuts again on the app side.
const MAX_TEXT = 200

export function activate(ui) {
  const ipc = ui.ipc()
  let focusInput = () => {}
  let wantsFocus = false

  const newReminder = () => {
    wantsFocus = true
    ui.pads.open(PAD)
    queueMicrotask(() => focusInput())
  }

  const createView = () => {
    const element = document.createElement('div')
    element.className = 'lembretes'

    const form = element.appendChild(document.createElement('form'))
    form.className = 'lembretes-form'
    const input = form.appendChild(document.createElement('input'))
    input.className = 'lembretes-input'
    input.type = 'text'
    input.maxLength = MAX_TEXT
    input.placeholder = 'Anote um lembrete'
    input.setAttribute('aria-label', 'Novo lembrete')
    const addButton = form.appendChild(document.createElement('button'))
    addButton.className = 'lembretes-add'
    addButton.type = 'submit'
    addButton.title = 'Adicionar lembrete'
    addButton.setAttribute('aria-label', 'Adicionar lembrete')
    addButton.append(ui.kit.icon('plus'))

    const list = element.appendChild(document.createElement('ul'))
    list.className = 'lembretes-list'
    const empty = element.appendChild(document.createElement('p'))
    empty.className = 'lembretes-empty'
    empty.textContent = 'Nenhum lembrete.'
    empty.hidden = true

    /** @type {Map<string, { row: HTMLElement, bar: any }>} */
    const rows = new Map()
    let items = []
    let disposed = false

    const call = async (channel, ...args) => {
      try {
        const next = await ipc.invoke(channel, ...args)
        if (!disposed) draw(next)
        return true
      } catch {
        ui.toast.show({ text: 'Não foi possível salvar ou ler os lembretes.' })
        return false
      }
    }

    const erase = async (item) => {
      const index = items.findIndex((other) => other.id === item.id)
      if (!(await call('remove', item.id))) return
      ui.toast.show({
        text: 'Lembrete apagado.',
        action: { label: 'Desfazer', run: () => void call('restore', item, index) },
      })
    }

    const actions = (item) => [
      { id: 'lembretes.remove', icon: 'trash', label: 'Apagar', pin: 'icon', run: () => void erase(item) },
    ]

    const makeRow = (item) => {
      const row = document.createElement('li')
      row.className = 'lembretes-item'
      const text = row.appendChild(document.createElement('span'))
      text.className = 'lembretes-text'
      text.textContent = item.text
      const bar = ui.kit.actionBar({
        menu: 'item',
        menuLabel: 'Lembrete',
        label: 'Ações do lembrete',
        entries: () => actions(item),
      })
      row.append(bar.element)
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        ui.menus.context(event.clientX, event.clientY, actions(item), row, { menu: 'item', label: 'Lembrete' })
      })
      return { row, bar }
    }

    // Only what changed is built or dropped; the text of a reminder never changes.
    function draw(next) {
      items = next
      const ids = new Set(items.map((item) => item.id))
      for (const [id, entry] of rows) {
        if (ids.has(id)) continue
        entry.bar.dispose()
        entry.row.remove()
        rows.delete(id)
      }
      items.forEach((item, index) => {
        let entry = rows.get(item.id)
        if (!entry) {
          entry = makeRow(item)
          rows.set(item.id, entry)
          list.insertBefore(entry.row, list.children[index] ?? null)
        }
      })
      empty.hidden = items.length > 0
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const typed = input.value
      if (!typed.trim()) return
      input.value = ''
      if (!(await call('add', typed))) input.value = typed
      else list.lastElementChild?.scrollIntoView({ block: 'nearest' })
    })

    focusInput = () => {
      wantsFocus = false
      input.focus()
    }
    if (wantsFocus) queueMicrotask(() => focusInput())
    void call('list')

    return {
      element,
      focus: () => input.focus(),
      menu: () => [{ id: 'lembretes.new', icon: 'plus', label: 'Novo lembrete', run: () => input.focus() }],
      dispose: () => {
        disposed = true
        focusInput = () => {}
        for (const { bar } of rows.values()) bar.dispose()
        rows.clear()
      },
    }
  }

  return [
    ui.commands.registerCommand('lembretes.new', newReminder),
    ui.pads.register({ id: PAD, create: createView }),
  ]
}
