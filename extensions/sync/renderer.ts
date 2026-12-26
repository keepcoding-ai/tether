// The sync extension's renderer side: the status icon on the top bar while there is a link (registered while statusVisible,
// disposed otherwise: a function that is off takes no room), its popover (remote, machine, when, the result in one line and
// what needs a look; "Sincronizar agora", the passphrase, "Desconectar…"), and the palette commands, each registered with its
// `when` in code so it shows only when it serves. The sync passphrase's wizard (passphrase-form.ts) opens once after a
// connection (create it on the first machine, type it on a new one) and from the popover or "Senha da sincronização…". The state comes from main's `state` event: no polling here. The texts and rules
// are rules.ts (unit-tested).
import type { PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import type { StatusHandle } from '../../app/renderer/status-rules.ts'
import { icon } from '../../app/renderer/icons.ts'
import { commandFromContribution } from '../../app/renderer/commands.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { withInput } from '../command-input.ts'
import { syncActs } from './agent-acts.ts'
import type { SyncChannels } from './ipc.ts'
import { TRAVELS_LAYOUT } from './layouts.ts'
import { CMD, EXT_ID, STATUS_ID, TRAVEL_KEY, manifest } from './manifest.ts'
import { travelFeed } from './renderer/travel-feed.ts'
import { TravelNotice, Travels } from './renderer/travels.ts'
import { offDialog } from './renderer/travels-rules.ts'
import { TravelsPane, travelsTab } from './renderer/travels-view.ts'
import { EMPTY_VIEW, URL_PICK, askAfterConnect, connectAvailable, disconnectDialog, failedDialog, keyringOf, looksLikeGitUrl, newPassphraseProblem, nowAvailable, passDoneDialog, passFormOf, passphraseAvailable, passphraseButton, passphraseFlowOf, popoverOf, stateOf, statusVisible, titleOf, urlRow, type PassphraseOp, type PassphraseRequest, type SyncView } from './rules.ts'
import { openPassForm, type PassSubmit, type PassValues } from './passphrase-form.ts'

export { manifest } from './manifest.ts'

/** Set from a connection until its passphrase step ends; in sessionStorage because the connection may reload the window. */
const ASK_KEY = 'tether.sync.askAfterConnect'
/** What the notice of what travels already told, in localStorage: it holds from one start to the next. */
const TOLD_KEY = 'tether.sync.travels.told'
/** How long the rows have to answer before the one notice speaks for all. */
const NOTICE_AFTER = 1500

export function activate(ui: TetherUi): IDisposable[] {
  const ipc = ui.ipc<SyncChannels>()
  let view: SyncView = { ...EMPTY_VIEW }
  /** Main said how the link is. */
  let known = false
  let handle: StatusHandle | undefined
  let acting = false
  let asking = false

  const el = (tag: string, className?: string, text?: string): HTMLElement => {
    const e = document.createElement(tag)
    if (className) e.className = className
    if (text !== undefined) e.textContent = text
    return e
  }
  /** The status popover has no close call of its own: the core closes it on Escape. */
  const closePopover = (): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }

  const render = (pop: HTMLElement): void => {
    const now = Date.now()
    const m = popoverOf(view, now)
    pop.classList.add('sync-pop')
    pop.dataset.state = m.state

    const head = el('div', 'sync-pop-head')
    head.append(icon('arrows-clockwise'), el('span', 'sync-pop-title', 'Sincronização'), el('span', 'sync-pop-when', m.when))
    pop.append(head)

    const facts = el('dl', 'sync-facts')
    facts.append(el('dt', '', 'Repositório'), el('dd', 'sync-remote', m.remote), el('dt', '', 'Esta máquina'), el('dd', 'sync-machine', m.machine))
    pop.append(facts)

    if (m.headline) { const h = el('p', `sync-result ${m.tone}`, m.headline); h.setAttribute('role', 'status'); pop.append(h) }
    if (m.details.length) {
      const ul = el('ul', 'sync-details')
      for (const d of m.details) { const li = el('li', `sync-detail ${d.kind}`, d.text); ul.append(li) }
      pop.append(ul)
    }

    const foot = el('div', 'sync-foot')
    const now$ = el('button', 'sync-now', view.running ? 'Sincronizando…' : 'Sincronizar agora') as HTMLButtonElement
    now$.type = 'button'
    now$.dataset.action = 'now'
    now$.disabled = view.running || acting
    now$.addEventListener('click', ev => { ev.stopPropagation(); void syncNow() })
    const off = el('button', 'sync-disconnect', 'Desconectar…') as HTMLButtonElement
    off.type = 'button'
    off.dataset.action = 'disconnect'
    off.disabled = view.running || acting
    off.addEventListener('click', ev => { ev.stopPropagation(); closePopover(); void disconnect() })
    const pass = el('button', 'sync-passphrase', passphraseButton(view)) as HTMLButtonElement
    pass.type = 'button'
    pass.dataset.action = 'passphrase'
    pass.disabled = view.running || acting
    pass.addEventListener('click', ev => { ev.stopPropagation(); closePopover(); void passphrase() })
    foot.append(now$, pass, off)
    pop.append(foot)
  }

  const syncIcon = (): void => {
    if (statusVisible(view)) {
      handle ??= ui.status.register({ id: STATUS_ID, title: () => titleOf(view, Date.now()), state: () => stateOf(view), render })
      handle.update()
    } else if (handle) { handle.dispose(); handle = undefined }
  }

  const apply = (v: SyncView): void => {
    const linked = known && view.connected
    view = v
    known = true
    syncIcon()
    if (linked !== v.connected) travels.changed()
    void askPending()
  }

  const act = async <T>(fn: () => Promise<T>): Promise<T> => {
    acting = true
    handle?.update()
    try { return await fn() } finally { acting = false; handle?.update() }
  }

  const syncNow = async (): Promise<void> => {
    const r = await act(() => ipc.invoke('now'))
    if (r.ok) apply(r.view)
    else await ui.dialogs.ask(failedDialog('Não deu para sincronizar', r.message))
  }

  const connect = async (): Promise<void> => {
    const url = await ui.pick.list<string>({ title: URL_PICK.title, placeholder: URL_PICK.placeholder, emptyText: URL_PICK.empty, items: [], create: urlRow })
    if (url === undefined) return
    if (!looksLikeGitUrl(url)) { await ui.dialogs.ask(failedDialog('Endereço não reconhecido', 'Isso não parece o endereço de um repositório git: use https://…, ssh://… ou git@servidor:caminho.')); return }
    sessionStorage.setItem(ASK_KEY, '1')
    const r = await act(() => ipc.invoke('connect', url))
    if (!r.ok) { sessionStorage.removeItem(ASK_KEY); await ui.dialogs.ask(failedDialog('Não deu para conectar', r.message)); return }
    apply(r.view)
  }

  /**
   * The wizard's second step, once per connection: create the passphrase on the first machine, type it on a new one. The
   * mark goes only when the step ends, so a reload that takes the page with the step open brings it back.
   */
  const askPending = async (): Promise<void> => {
    if (asking || acting || !sessionStorage.getItem(ASK_KEY)) return
    const step = askAfterConnect(view)
    if (step === 'wait') return
    asking = true
    try {
      if (step !== 'none') await passphrase(step)
      sessionStorage.removeItem(ASK_KEY)
    } finally { asking = false }
  }

  /** One request to main; a refusal stays in the step (a wrong passphrase empties its field for another try). */
  const sendPassphrase = async (op: PassphraseOp, values: PassValues): Promise<PassSubmit & { message?: string }> => {
    if (values.next !== undefined && values.again !== undefined) {
      const problem = newPassphraseProblem(values.next, values.again)
      if (problem) return { error: problem, clear: ['again'] }
    }
    if (values.passphrase !== undefined && values.passphrase === '') return { error: 'Digite a senha da sincronização.', clear: [] }
    const req: PassphraseRequest = { op, ...(values.passphrase !== undefined ? { passphrase: values.passphrase } : {}), ...(values.next !== undefined ? { next: values.next } : {}) }
    const r = await act(() => ipc.invoke('passphrase', req))
    if (r.ok) { apply(r.view); return { done: true, message: r.message } }
    return { error: r.message.replace(/^./, c => c.toUpperCase()), clear: r.code === 'wrong-passphrase' ? ['passphrase'] : [] }
  }

  /** The passphrase wizard, on the step the repo's state asks for (or `start`); "Esqueci a senha" and "Voltar" move between steps. */
  const passphrase = async (start?: PassphraseOp): Promise<void> => {
    let op = start ?? passphraseFlowOf(view)
    const first = op
    for (;;) {
      let message = ''
      const end = await openPassForm(ui, passFormOf(op, keyringOf(view)?.changed ?? false), async values => {
        const r = await sendPassphrase(op, values)
        if ('done' in r) message = r.message ?? ''
        return r
      })
      if (end === 'forgot') { op = 'forgot'; continue }
      if (end === 'back') { op = first === 'forgot' ? 'unlock' : first; continue }
      if (end === 'done') await ui.dialogs.ask(passDoneDialog(op, message))
      return
    }
  }

  const disconnect = async (): Promise<void> => {
    const a = await ui.dialogs.ask(disconnectDialog(view))
    if (a.choice !== 'disconnect') return
    const r = await act(() => ipc.invoke('disconnect'))
    if (r.ok) apply(r.view)
    else await ui.dialogs.ask(failedDialog('Não deu para desconectar', r.message))
  }

  // What she creates, going to her other machines: the rows are the extensions' (renderer/travel-feed.ts).
  let on = ui.settings.get<boolean>(TRAVEL_KEY) === true
  const travels = new Travels({
    feed: travelFeed,
    on: () => on,
    save: async (key, value) => {
      const r = await ui.configuration.set(`extensions.${EXT_ID}.${key}`, value)
      if (!r.ok) throw new Error(r.message)
      if (key === TRAVEL_KEY) on = value
    },
    linked: () => (known ? view.connected : undefined),
    connect: () => { void connect() },
    sureOff: async () => (await ui.dialogs.ask(offDialog())).choice === 'off',
    wait: ms => new Promise(r => { setTimeout(r, ms) }),
  })
  const panes = new Map<string, TravelsPane>()
  const showTravels = (): void => {
    const id = ui.panes.peekScreen(TRAVELS_LAYOUT.id)
    if (id) requestAnimationFrame(() => ui.panes.focus(id))
  }
  const notice = new TravelNotice({
    travels,
    told: {
      read: () => { try { const v: unknown = JSON.parse(localStorage.getItem(TOLD_KEY) ?? '[]'); return Array.isArray(v) ? v.map(String) : [] } catch { return [] } },
      write: keys => { try { localStorage.setItem(TOLD_KEY, JSON.stringify(keys)) } catch { /* storage unavailable: told again at the next start */ } },
    },
    watched: () => [...panes.values()].some(p => p.shown),
    show: text => { ui.toast.show({ text, ms: 12_000, action: { label: 'Ver', run: showTravels } }) },
    later: run => { const t = setTimeout(run, NOTICE_AFTER); return () => { clearTimeout(t) } },
  })
  const travelsType: PaneType = {
    ...TRAVELS_LAYOUT, hasSlot: false, icon: 'arrows-left-right',
    create: () => {
      const pane = new TravelsPane(travels)
      const init = pane.init.bind(pane), dispose = pane.dispose.bind(pane)
      pane.init = p => { init(p); panes.set(pane.id, pane) }
      pane.dispose = () => { dispose(); if (panes.get(pane.id) === pane) panes.delete(pane.id) }
      return pane
    },
    tab: travelsTab(id => { ui.panes.close(id) }),
    has: id => panes.has(id),
    work: { none: 'what the extensions say of their own things, asked again when it is seen; each answer is saved as it is given' },
    tabMenu: (id, x, y) => {
      ui.menus.context(x, y, [
        { id: 'sync.travels-move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
        'sep',
        { id: 'sync.travels-close', sameAs: 'pane.close', icon: 'x', label: 'Fechar', run: () => ui.panes.close(id) },
      ])
    },
    focus: id => panes.get(id)?.focus(),
  }
  /** With the setting off not one request is made for the notice; the screen asks when it is opened. */
  const lookIfOn = (): void => { if (on) void travels.look() }
  const travelSubs = [
    ui.panes.register(travelsType),
    ui.daemon.onConnected?.(lookIfOn),
    ui.settings.onChange(TRAVEL_KEY, v => { if ((v === true) === on) return; on = v === true; travels.changed(); lookIfOn() }),
  ]

  const taken = <T extends { ok: true; view: SyncView } | { ok: false }>(r: T): T => { if (r.ok) apply(r.view); return r }
  const acts = syncActs({
    view: () => view,
    connect: async url => taken(await act(() => ipc.invoke('connect', url))),
    passphrase: async req => taken(await act(() => ipc.invoke('passphrase', req))),
    askForgot: () => passphrase('forgot'),
  })

  // Each command is shown only when it serves: the manifest's title/category/icon with a `when` over the link's state.
  const declared = (id: string) => manifest.contributes!.commands!.find(c => c.command === id)!
  const commands = ui.commands.register(
    { ...commandFromContribution(declared(CMD.connect), withInput(acts.connect, () => connect())), when: () => connectAvailable(view) },
    { ...commandFromContribution(declared(CMD.now), () => syncNow()), when: () => nowAvailable(view) },
    {
      ...commandFromContribution(declared(CMD.passphrase), withInput(acts.passphrase, () => {
        if (view.connected) return passphrase()
        return ui.dialogs.ask(failedDialog('A sincronização está desligada', 'Conecte primeiro a um repositório (Sincronização: Conectar a um repositório…); a senha da sincronização vem logo depois.'))
      })),
      when: () => passphraseAvailable(view),
    },
    commandFromContribution(declared(CMD.travels), showTravels),
  )

  const onState = ipc.on('state', apply)
  void ipc.invoke('state').then(apply).catch(() => undefined)

  ui.test.expose('sync', { view: (): SyncView => view, visible: (): boolean => handle !== undefined })

  return [commands, onState, ...travelSubs.filter(s => s !== undefined), notice, toDisposable(() => { travels.dispose() }), toDisposable(() => { handle?.dispose(); handle = undefined })]
}
