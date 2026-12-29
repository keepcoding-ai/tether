// "Aparelhos" (proposal v3), the view the Regency's "Sistema" embeds and the extension's own screen shows: the state first, in
// one coloured sentence with its one or two buttons ("Ligar de novo" remembers the server; "Desligar" asks first); the
// devices ("N de até 32"), each with a "⋯" that opens what it may do, "Encerrar sessão" and "Desconectar" (asked first);
// the server under "Avançado" ("Trocar servidor…" opens the form, filled with the address in force; "Usar o Relay da Keep"
// opens its text and "Aceitar e ligar"). The first time, the Keep's relay is the choice and the own server a link below it. "Adicionar aparelho"
// opens a sheet over the screen with four ways of the same weight (QR, the browser, the link, the 15-digit code), and only
// once the device arrived the steps to check it and the field where the person TYPES the six digits the device shows (never
// a "they match" button). When it pairs, the sheet closes by itself and the list shows the new device. Each device's "⋯" also
// says how it unlocks the editing (code-rules.ts), and the authenticator code has its section and its sheet (code-view.ts). The words and states
// are devices-screen.ts and rules.ts; what the daemon and the portal decide (origin, tries, burning, the SAS) is never
// decided here.
import { ICON_NAMES, icon, type IconName } from '../../../app/renderer/icons.ts'
import { devicesModel, pairScreen, sasDigits, scopeWords, PAIR_SCOPES, SAS_WARNING, type DeviceRow, type DevicesModel, type PairScreen, type PairViewInput } from '../rules.ts'
import {
  ARRIVED_STEPS, askOf, canWords, deviceLine, devicesTitle, KEEP_LINE, KEEP_NAME, keepPlan, pairWays, screenState, serverDraft, serverPlan, STALE_DAEMON_HINT, STALE_DAEMON_RESTART, staleDaemonRefusal,
  type KeepPlan, type ScreenState, type ScreenStatus, type ServerDraft,
} from './devices-screen.ts'
import { waysAfterFlip, waysSection, type AskWords } from './code-rules.ts'
import { CodeView } from './code-view.ts'
import type { Way } from '../../../src/remote/ways.ts'
import { encodeQr, qrPath } from './qr.ts'
import { scopeSection, scopesAfterFlip } from './scopes-rules.ts'

export interface DevicesHost {
  status(): ScreenStatus | undefined
  /** Asks the daemon half; rejects with an error whose `message` is the daemon's sentence (pt-BR) and `code` its code. */
  request<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>
  /** Status asked again now (after an act). */
  refresh(): Promise<void>
  /** The phone page's address, when one is known: the QR, the link and "Abrir no navegador" carry it. */
  webUrl(): string | undefined
  /** Opens an address in the machine's default browser. */
  openExternal(url: string): void
  /** The window out of every screen capture and share (true), or back in them. */
  shield(on: boolean): Promise<void>
  copy(text: string): void
  /** Runs a command of the app by id (the tetherd's restart asks before it ends the agents). */
  runCommand(id: string): void
  now(): number
  /** How often the open pairing is asked about (ms). */
  pairTickMs: number
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** An icon that says what it is (its tooltip), or a decorative one inside a button that says it. */
function glyph(name: string, tip?: string): HTMLElement {
  const cell = el('span', 'rg-ic')
  cell.append(icon((ICON_NAMES as readonly string[]).includes(name) ? name as IconName : 'circle'))
  if (tip) { cell.title = tip; cell.setAttribute('role', 'img'); cell.setAttribute('aria-label', tip) } else cell.setAttribute('aria-hidden', 'true')
  return cell
}

type Look = 'sec' | 'pri' | 'danger' | 'link'

/** A button of its own size (never stretched): its words, a tooltip that says what it does, a look. */
function button(id: string, label: string, tip: string, look: Look = 'sec', key?: string): HTMLButtonElement {
  const b = el('button', look === 'link' ? 'rr-link' : `rg-sys-btn rr-btn${look === 'pri' ? ' pri' : look === 'danger' ? ' danger' : ''}`)
  b.type = 'button'
  b.dataset.rr = id
  b.dataset.key = key ?? id
  b.title = tip
  b.append(el('span', '', label))
  return b
}

/** A button with an icon alone: its name is the tooltip. */
function iconButton(id: string, iconName: string, tip: string, key?: string): HTMLButtonElement {
  const b = el('button', 'rr-ib')
  b.type = 'button'
  b.dataset.rr = id
  b.dataset.key = key ?? id
  b.title = tip
  b.setAttribute('aria-label', tip)
  b.append(glyph(iconName))
  return b
}

/**
 * An error as a line. An old tetherd's refusal of the Keep's relay is not a break, only news (the screen is newer than the
 * tetherd): it reads in the normal text colour, and its button ("Reiniciar o tetherd…") is the caller's, on the actions line.
 */
function errorBox(text: string): HTMLElement {
  const stale = staleDaemonRefusal(text)
  const e = el('p', stale ? 'rr-stale' : 'rr-err', stale ? STALE_DAEMON_HINT : text)
  e.setAttribute('role', stale ? 'status' : 'alert')
  return e
}

const restartButton = (): HTMLButtonElement => button('restart-daemon', STALE_DAEMON_RESTART, 'Reinicia o tetherd com o código novo; pergunta antes de encerrar os agentes', 'pri')

const errText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e)
  return m.trim() !== '' ? m : 'Não deu certo.'
}

interface Pairing {
  view: PairViewInput
  /** When this screen first saw `waiting-sas` (the 2-minute window of the digits starts there). */
  sasSince?: number
  error?: string
  busy: boolean
  /** The devices listed when it began: the one that arrives is the one not among them. */
  before: Set<string>
  /** The last thing copied, said in the sheet's status line. */
  copied?: string
}

type Ask = { act: 'off' | 'revoke' | 'end' | 'server'; device?: string; name?: string; opener?: string; keep?: true }
  | { act: 'own'; words: AskWords; go: () => void; opener: string }

export class DevicesView {
  readonly element: HTMLElement
  private readonly host: DevicesHost
  /** Everything but the sheet and the dialog: made inert while the dialog asks. */
  private readonly main = el('div', 'rr-main')
  private readonly head = el('section', 'rr-head')
  /** The Keep's relay: the choice of the first time, and what "Usar o Relay da Keep" opens. */
  private readonly keep = el('section', 'rr-server')
  /** The server form: its two fields are built once (typing never redraws them); `serverDyn` follows the draft. */
  private readonly server = el('section', 'rr-server')
  private readonly serverUrlIn = el('input')
  private readonly serverWebIn = el('input')
  private readonly serverDyn = el('div', 'rr-server-dyn')
  private readonly devices = el('section', 'rr-devices')
  private readonly list = el('div', 'rr-list')
  private readonly code: CodeView
  private readonly adv = el('section', 'rr-adv')
  private readonly foot = el('div', 'rr-foot')
  private readonly sheet = el('section', 'rr-sheet')
  private readonly dialog = el('div', 'rr-dialog')
  private model: DevicesModel | undefined
  private state: ScreenState | undefined
  private signature = ''
  private serverSig = ''
  /** The server form is open ("Trocar servidor…", "Usar servidor próprio…"). */
  private editing = false
  /** The Keep's relay is open ("Usar o Relay da Keep"); the first time it is open by itself. */
  private keepOpen = false
  private keepError = ''
  /** What is typed in the server form, not sent yet; undefined follows the status. */
  private draft: ServerDraft | undefined
  private serverError = ''
  /** Switched on the first time: "Adicionar aparelho" opens by itself once the server answers. */
  private pairWhenUp = false
  private pairing: Pairing | undefined
  private asking: Ask | undefined
  private busy = new Set<string>()
  /** Devices whose "⋯" is open, and those whose "O que ele pode fazer" is open: only in this view, never saved. */
  private openMore = new Set<string>()
  private openScopes = new Set<string>()
  private scopeErrors = new Map<string, string>()
  private wayErrors = new Map<string, string>()
  private headError = ''
  /** The device that just arrived: highlighted, with the toast, until the toast goes. */
  private fresh: { ids: string[]; text: string } | undefined
  private freshTimer: ReturnType<typeof setTimeout> | undefined
  /** The web app's address was just copied: said under the head until the timer goes. */
  private webCopied = false
  private webCopiedTimer: ReturnType<typeof setTimeout> | undefined
  private clock: ReturnType<typeof setInterval> | undefined
  private poll: ReturnType<typeof setTimeout> | undefined
  private sheetSig = ''
  private dialogSig = ''
  private sasInput: HTMLInputElement | undefined
  /** What the QR on screen carries (for the E2E's snapshot). */
  private qrText: string | undefined
  paints = 0

  constructor(host: DevicesHost) {
    this.host = host
    this.element = el('div', 'rr-dev')
    this.element.setAttribute('aria-label', 'Acesso pelo celular')
    this.sheet.hidden = true
    this.sheet.setAttribute('aria-label', 'Adicionar aparelho')
    this.dialog.hidden = true
    this.list.setAttribute('role', 'list')
    this.list.setAttribute('aria-label', 'Seus aparelhos')
    this.buildServer()
    this.keep.setAttribute('aria-label', KEEP_NAME)
    this.code = new CodeView({
      host, button, errText,
      close: (id, tip) => iconButton(id, 'x', tip),
      ask: (words, go, opener) => this.openAsk({ act: 'own', words, go, opener }),
      onSheet: () => { this.main.hidden = this.code.open || this.pairing !== undefined },
    })
    this.main.append(this.head, this.keep, this.server, this.devices, this.code.section, this.adv, this.foot)
    this.element.append(this.main, this.sheet, this.code.sheet, this.dialog)
    this.element.addEventListener('click', ev => this.onClick(ev))
    this.element.addEventListener('keydown', ev => this.onKey(ev))
    this.element.addEventListener('input', ev => this.onInput(ev))
  }

  dispose(): void {
    clearInterval(this.clock)
    clearTimeout(this.poll)
    clearTimeout(this.freshTimer)
    clearTimeout(this.webCopiedTimer)
    this.code.dispose()
  }

  // ---------------------------------------------------------------- the server form

  private buildServer(): void {
    this.server.setAttribute('aria-label', 'Servidor')
    const field = (input: HTMLInputElement, key: string, label: string, placeholder: string): HTMLElement => {
      const wrap = el('label', 'rr-field')
      input.type = 'url'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.placeholder = placeholder
      input.dataset.field = key
      wrap.append(el('span', '', label), input)
      return wrap
    }
    const web = el('details', 'rr-more-web')
    web.append(el('summary', '', 'Avançado: página aberta no celular'), field(this.serverWebIn, 'server-web', 'Endereço da página do celular', 'https://…'))
    this.server.append(field(this.serverUrlIn, 'server-url', 'Endereço do servidor', 'wss://…'), web, this.serverDyn)
  }

  private currentDraft(): ServerDraft { return this.draft ?? serverDraft(this.host.status()) }

  private paintServer(st: ScreenState): void {
    // The first time the Keep's relay is the choice; without it (withdrawn), the form is the only way.
    const alone = st.kind === 'first' && !keepPlan(this.host.status())
    const open = alone || this.editing
    this.server.hidden = !open
    if (!open) { this.serverSig = ''; return }
    const d = this.currentDraft()
    // The fields follow what is in force until the person types; the one with the caret is never rewritten.
    if (document.activeElement !== this.serverUrlIn && this.serverUrlIn.value !== d.relayUrl) this.serverUrlIn.value = d.relayUrl
    if (document.activeElement !== this.serverWebIn && this.serverWebIn.value !== d.webUrl) this.serverWebIn.value = d.webUrl
    const plan = serverPlan(this.host.status(), d)
    // A sentence of why only once something is typed (an empty field the first time is not a mistake yet).
    const why = this.serverError || (d.relayUrl.trim() !== '' ? plan.error ?? '' : '')
    const sig = JSON.stringify([st.kind, st.keep, alone, this.keepOffered(st), why, this.busy.has('server')])
    if (sig === this.serverSig) return
    this.serverSig = sig
    const parts: HTMLElement[] = []
    if (why) { const e = el('p', 'rr-err', why); e.setAttribute('role', 'alert'); e.dataset.role = 'server-why'; parts.push(e) }
    if (!st.keep) parts.push(el('p', 'rr-note', 'O servidor é seu: a confiança fica com quem o hospeda.'))
    const btns = el('div', 'rr-acts')
    const label = st.kind === 'first' ? 'Testar e ligar' : st.kind === 'on' ? 'Salvar' : 'Salvar e ligar'
    const go = button('server-go', label, st.kind === 'on' ? 'Passa a usar este servidor' : 'Liga o acesso pelo celular por este servidor', 'pri')
    go.disabled = this.busy.has('server')
    btns.append(go)
    if (!alone) btns.append(button('server-cancel', 'Cancelar', 'Fecha sem mudar nada'))
    if (this.keepOffered(st)) btns.append(this.keepOpenButton('form'))
    parts.push(btns)
    if (st.kind === 'first') parts.push(el('p', 'rr-note', 'Ao ligar, a tela de adicionar aparelho abre sozinha.'))
    this.serverDyn.replaceChildren(...parts)
  }

  // ---------------------------------------------------------------- the Keep's relay

  /** Whoever uses a server of their own may change to the Keep's relay. */
  private keepOffered(st: ScreenState): boolean {
    return st.kind !== 'first' && st.kind !== 'unknown' && !st.keep && keepPlan(this.host.status()) !== undefined
  }

  private keepOpenButton(where: string): HTMLButtonElement {
    return button('keep-open', `Usar o ${KEEP_NAME}`, KEEP_LINE, 'sec', `keep-open:${where}`)
  }

  private paintKeep(st: ScreenState, plan: KeepPlan | undefined): void {
    const first = st.kind === 'first'
    this.keep.hidden = !plan || st.kind === 'unknown' || this.editing || !(first || this.keepOpen)
    if (!plan || this.keep.hidden) { this.keep.replaceChildren(); return }
    const parts: HTMLElement[] = [el('h3', 'rr-title', KEEP_NAME), el('p', 'rr-text', KEEP_LINE)]
    if (plan.terms) { const t = el('p', 'rr-note', plan.terms); t.dataset.role = 'keep-terms'; parts.push(t) }
    if (this.keepError) parts.push(errorBox(this.keepError))
    const acts = el('div', 'rr-acts')
    // An old tetherd refused: clicking "Aceitar e ligar" again only repeats it, so the restart takes its place.
    if (staleDaemonRefusal(this.keepError)) acts.append(restartButton())
    else {
      const go = button('keep-go', plan.label, plan.terms ? `Grava que você aceitou este texto e liga o acesso pelo ${KEEP_NAME}` : `Liga o acesso pelo ${KEEP_NAME}`, 'pri')
      go.disabled = this.busy.has('server')
      acts.append(go)
    }
    if (!first) acts.append(button('keep-cancel', 'Cancelar', 'Fecha sem mudar nada'))
    parts.push(acts)
    if (first) {
      const own = el('div', 'rr-acts')
      own.append(button('server-edit', 'Usar servidor próprio…', 'Para quem hospeda o próprio servidor', 'link'))
      parts.push(own)
    }
    this.keep.replaceChildren(...parts)
  }

  private async keepGo(confirmed: boolean): Promise<void> {
    const plan = keepPlan(this.host.status())
    if (!plan || this.busy.has('server')) return
    if (plan.voids && !confirmed) { this.openAsk({ act: 'server', opener: 'keep-go', keep: true }); return }
    const first = this.state?.kind === 'first'
    this.keepError = ''
    this.headError = ''
    this.busy.add('server')
    this.paint()
    try {
      await this.host.request('remote.on', plan.args)
      this.keepOpen = false
      if (first) this.pairWhenUp = true
    } catch (e) { this.keepError = errText(e) } finally {
      this.busy.delete('server')
      await this.host.refresh().catch(() => undefined)
      this.paint()
    }
  }

  /** "Ligar de novo" / "Tentar agora": the server of before. Refused because the Keep's text changed, the text is shown to accept. */
  private async onAgain(): Promise<void> {
    await this.act('on', () => this.host.request('remote.on', {}))
    if (!this.headError || !this.state?.keep || !keepPlan(this.host.status())?.terms) return
    this.headError = ''
    this.openKeep()
  }

  private openKeep(): void {
    this.keepOpen = true
    this.keepError = ''
    this.editing = false
    this.draft = undefined
    this.serverError = ''
    this.paint()
    this.keep.querySelector<HTMLElement>('[data-rr="keep-go"]')?.focus({ preventScroll: true })
  }

  private async serverGo(confirmed: boolean): Promise<void> {
    const s = this.host.status()
    const plan = serverPlan(s, this.currentDraft())
    if (plan.error || !plan.args) { this.serverError = plan.error ?? ''; this.paint(); this.serverUrlIn.focus({ preventScroll: true }); return }
    if (plan.voids && !confirmed) { this.openAsk({ act: 'server', opener: 'server-go' }); return }
    const first = this.state?.kind === 'first'
    this.serverError = ''
    this.busy.add('server')
    this.paint()
    try {
      await this.host.request('remote.on', plan.args)
      this.editing = false
      this.draft = undefined
      if (first) this.pairWhenUp = true
    } catch (e) { this.serverError = errText(e) } finally {
      this.busy.delete('server')
      await this.host.refresh().catch(() => undefined)
      this.paint()
    }
  }

  // ---------------------------------------------------------------- the screen

  /** Draws the head, the list and "Avançado" from the status; nothing changes on screen when the model did not. */
  paint(): void {
    const s = this.host.status()
    const st = screenState(s)
    this.state = st
    const keep = keepPlan(s)
    // Already on the Keep's relay with its text accepted (from here or elsewhere): nothing left to choose.
    if (this.keepOpen && st.keep && !keep?.terms) this.keepOpen = false
    this.paintServer(st)
    const m = devicesModel(s as Parameters<typeof devicesModel>[0], this.host.now())
    this.model = m
    this.code.paint(st.kind !== 'first' && st.kind !== 'unknown')
    // How each device unlocks, for the signature: its ways, and what of the code's state its words follow.
    const ways = m.rows.map(r => this.waysOf(r.id))
    if (this.pairWhenUp && st.kind === 'on' && !this.pairing && !this.busy.has('pair')) { this.pairWhenUp = false; queueMicrotask(() => { void this.beginPair() }) }
    if (st.kind === 'off' || st.kind === 'unknown') this.pairWhenUp = false
    const sig = JSON.stringify([st, m.rows, ways, [...this.wayErrors], m.revoked, m.fingerprint, this.editing, this.keepOpen, this.keepError, keep, [...this.busy], [...this.openMore], [...this.openScopes], [...this.scopeErrors], this.headError, this.fresh, this.asking, this.host.webUrl(), this.webCopied])
    if (sig === this.signature) return
    this.signature = sig
    this.paints++
    const active = document.activeElement
    const focusKey = active instanceof HTMLElement && this.main.contains(active) && !this.server.contains(active) ? active.dataset.key : undefined
    this.paintHead(st)
    this.paintKeep(st, keep)
    this.paintDevices(st, m)
    this.paintAdv(st, m)
    this.foot.replaceChildren(...(m.revoked > 0 ? [el('p', 'rr-note', m.revoked === 1 ? '1 aparelho desconectado some da lista quando a admissão dele vencer.' : `${m.revoked} aparelhos desconectados somem da lista quando a admissão deles vencer.`)] : []))
    this.paintDialog()
    if (focusKey) [...this.main.querySelectorAll<HTMLElement>('[data-key]')].find(e => e.dataset.key === focusKey)?.focus({ preventScroll: true })
  }

  private paintHead(st: ScreenState): void {
    const line = el('div', 'rr-state')
    line.dataset.kind = st.kind
    const dot = el('i', `rr-dot ${st.intent}`)
    dot.setAttribute('aria-hidden', 'true')
    const words = el('div', 'rr-state-w')
    const h = el('h2', 'rr-title', st.title)
    h.dataset.role = 'state'
    const p = el('p', 'rr-text', st.text)
    p.dataset.role = 'state-text'
    words.append(h, p)
    line.append(dot, words)
    const parts: HTMLElement[] = [line]
    const web = st.kind === 'on' ? this.host.webUrl() : undefined
    if (web) parts.push(this.webRow(web))
    const acts = el('div', 'rr-acts')
    const busy = this.busy.has('on') || this.busy.has('off')
    const add = (b: HTMLButtonElement): void => { b.disabled = busy; acts.append(b) }
    const choosing = this.editing || this.keepOpen
    // With the Keep's new text open, "Aceitar e ligar" is the one way on.
    const stale = staleDaemonRefusal(this.headError)
    if (stale) acts.append(restartButton())
    if (st.kind === 'off' && !stale && !(this.keepOpen && st.keep)) add(button('on-again', 'Ligar de novo', st.server ? `Liga pelo ${st.keep ? '' : 'servidor '}${st.server}, sem digitar nada` : 'Liga pelo servidor de antes', 'pri'))
    if (st.kind === 'down') add(button('retry', 'Tentar agora', 'Tenta alcançar o servidor agora', 'pri'))
    if ((st.kind === 'down' || st.kind === 'refused') && !choosing) add(button('server-edit', 'Trocar servidor…', 'Escolhe outro servidor'))
    if (st.kind === 'on' || st.kind === 'down' || st.kind === 'refused') add(button('off', 'Desligar', 'Derruba todos os aparelhos agora; os pareamentos continuam'))
    if (acts.childElementCount > 0) parts.push(acts)
    if (st.kind === 'off' && st.server && !choosing) {
      const n = el('p', 'rr-note rr-srv')
      n.append(el('span', '', `Usa o ${st.keep ? '' : 'servidor '}${st.server} · `), button('server-edit', 'Trocar', 'Escolhe outro servidor', 'link'))
      parts.push(n)
    }
    if (this.headError) parts.push(errorBox(this.headError))
    this.head.replaceChildren(...parts)
  }

  /** The web app's fixed address (never the pairing link): for a browser already paired to come back to. */
  private webRow(url: string): HTMLElement {
    const row = el('div', 'rr-web')
    const address = el('span', 'rr-way-tr rr-web-url', url)
    address.title = url
    address.dataset.role = 'web-url'
    const acts = el('div', 'rr-web-acts')
    acts.append(button('web-open', 'Abrir ↗', 'Abre o app web no navegador deste computador'), iconButton('web-copy', 'copy', 'Copiar endereço'))
    row.append(address, acts)
    if (this.webCopied) {
      const said = el('span', 'rr-web-said', 'Endereço copiado.')
      said.setAttribute('role', 'status')
      row.append(said)
    }
    return row
  }

  private copyWeb(): void {
    const url = this.host.webUrl()
    if (!url) return
    this.host.copy(url)
    this.webCopied = true
    clearTimeout(this.webCopiedTimer)
    this.webCopiedTimer = setTimeout(() => { this.webCopied = false; this.paint() }, 2000)
    this.paint()
  }

  private paintDevices(st: ScreenState, m: DevicesModel): void {
    if (st.kind === 'first' || st.kind === 'unknown') { this.devices.hidden = true; this.devices.replaceChildren(); return }
    this.devices.hidden = false
    const sh = el('div', 'rr-sh')
    const t = el('h3', '', devicesTitle(st.paired, st.kind === 'on'))
    t.dataset.role = 'count'
    sh.append(t)
    if (st.kind === 'on') {
      const b = button('pair', '+ Adicionar aparelho', 'Mostra um QR, um link e um código para o celular chegar aqui', 'link')
      b.disabled = this.busy.has('pair')
      sh.append(b)
    }
    const parts: HTMLElement[] = [sh]
    if (this.fresh) { const n = el('p', 'rr-toast', this.fresh.text); n.setAttribute('role', 'status'); parts.push(n) }
    if (st.kind === 'down' || st.kind === 'refused') parts.push(el('p', 'rr-note', 'Nenhum alcança o tether enquanto o servidor estiver fora.'))
    const rows = m.rows.map(r => this.deviceRow(r))
    if (rows.length === 0) rows.push(el('p', 'rr-note', st.kind === 'on' ? 'Nenhum aparelho ainda. Use "+ Adicionar aparelho".' : 'Nenhum aparelho pareado.'))
    this.list.replaceChildren(...rows)
    parts.push(this.list)
    this.devices.replaceChildren(...parts)
  }

  private deviceRow(r: DeviceRow): HTMLElement {
    const row = el('div', `rr-device${r.live ? ' live' : ''}${this.fresh?.ids.includes(r.id) ? ' fresh' : ''}`)
    row.setAttribute('role', 'listitem')
    row.dataset.device = r.id
    row.dataset.state = r.live ? 'ok' : r.state === 'pending' ? 'warn' : 'off'
    const h = el('div', 'rr-device-h')
    const main = el('div', 'rr-device-m')
    const name = el('b', 'rr-device-n', r.name)
    name.title = r.nameTip
    const line = el('span', 'rr-device-l', deviceLine(r))
    line.title = `${r.liveText} · ${r.lastText} · ${r.pairedText}`
    main.append(name, line)
    const open = this.openMore.has(r.id)
    const more = iconButton('device-more', 'dots-three', `Mais sobre ${r.name}: o que ele pode, encerrar, desconectar`, `device:${r.id}:more`)
    more.setAttribute('aria-expanded', String(open))
    h.append(glyph('device-mobile', r.live ? 'Conectado agora' : 'Pareado'), main, more)
    row.append(h)
    if (open) {
      const box = el('div', 'rr-device-more')
      const ways = this.freeBlock(r)
      if (ways) box.append(ways)
      const scopes = this.scopesBlock(r)
      if (scopes) box.append(scopes)
      const acts = el('div', 'rr-acts')
      const busy = this.busy.has(r.id)
      if (r.can.end) { const b = button('end', 'Encerrar sessão', `${r.name} cai agora e pode voltar sozinho`, 'sec', `device:${r.id}:end`); b.disabled = busy; acts.append(b) }
      if (r.can.revoke) { const b = button('revoke', 'Desconectar…', `${r.name} perde o acesso; para voltar, adicione de novo`, 'danger', `device:${r.id}:revoke`); b.disabled = busy; acts.append(b) }
      box.append(acts)
      row.append(box)
    }
    return row
  }

  private waysOf(device: string): ReturnType<typeof waysSection> {
    const s = this.host.status()
    const d = s?.devices.find(x => x.id === device)
    return d && waysSection(d, s?.code, this.host.now())
  }

  /** "Como libera a edição": one switch per way, why a way on does not serve yet, and what it all means for this device. */
  private freeBlock(r: DeviceRow): HTMLElement | undefined {
    const s = this.waysOf(r.id)
    if (!s) return undefined
    const box = el('div', 'rr-free')
    box.setAttribute('role', 'group')
    const title = el('h4', 'rr-free-t', 'Como libera a edição')
    title.id = `rr-free-${r.id}`
    box.setAttribute('aria-labelledby', title.id)
    box.append(title)
    for (const l of s.lines) {
      const sw = el('button', 'rr-sw')
      sw.type = 'button'
      sw.setAttribute('role', 'switch')
      sw.setAttribute('aria-checked', String(l.on))
      sw.dataset.rr = 'way'
      sw.dataset.way = l.way
      sw.dataset.key = `device:${r.id}:way:${l.way}`
      sw.disabled = this.busy.has(`ways:${r.id}`)
      sw.append(el('span', 'rr-sw-track'), el('span', 'rr-sw-t', l.words))
      box.append(sw)
      if (l.hint) {
        const hint = el('span', 'rr-sw-hint', l.hint)
        hint.id = `rr-free-${r.id}-${l.way}-why`
        sw.setAttribute('aria-describedby', hint.id)
        box.append(hint)
      }
    }
    const means = el('p', s.standing === 'locked' ? 'rr-warn' : 'rr-note', s.text)
    means.dataset.role = 'standing'
    box.append(means)
    const err = this.wayErrors.get(r.id)
    if (err) { const e = el('p', 'rr-err', err); e.setAttribute('role', 'alert'); box.append(e) }
    return box
  }

  /** One switch of "Como libera a edição": asked first when the device loses the writing, or its lock. */
  private flipWay(device: string, way: Way): void {
    const s = this.host.status()
    const d = s?.devices.find(x => x.id === device)
    if (!d || !s?.code || this.busy.has(`ways:${device}`)) return
    const next = waysAfterFlip(d, way, s.code.state)
    const go = (): void => { void this.setWays(device, next.ways) }
    if (next.ask) this.openAsk({ act: 'own', words: next.ask, go, opener: `device:${device}:way:${way}` })
    else go()
  }

  private async setWays(device: string, ways: readonly Way[]): Promise<void> {
    const key = `ways:${device}`
    this.wayErrors.delete(device)
    this.busy.add(key)
    this.paint()
    try { await this.host.request('device.ways', { device, ways }) } catch (e) { this.wayErrors.set(device, errText(e)) } finally {
      this.busy.delete(key)
      await this.host.refresh().catch(() => undefined)
      this.paint()
    }
  }

  /** "O que ele pode fazer": a closed section with one switch per scope; nothing when the daemon did not say them. */
  private scopesBlock(r: DeviceRow): HTMLElement | undefined {
    const s = scopeSection(r)
    if (!s) return undefined
    const open = this.openScopes.has(r.id)
    const bodyId = `rr-can-${r.id}`
    const box = el('div', 'rr-can')
    box.dataset.can = r.id
    const tg = el('button', 'rg-tg rr-can-tg')
    tg.type = 'button'
    tg.dataset.rr = 'scopes-toggle'
    tg.dataset.key = `device:${r.id}:scopes`
    tg.setAttribute('aria-expanded', String(open))
    tg.setAttribute('aria-controls', bodyId)
    tg.append(glyph(open ? 'caret-down' : 'caret-right'), el('span', 'rr-can-t', 'O que ele pode fazer'), el('span', 'rr-can-sum', canWords(r) ?? s.summary))
    box.append(tg)
    const body = el('div', 'rr-can-body')
    body.id = bodyId
    body.hidden = !open
    if (open) {
      const busy = this.busy.has(`scopes:${r.id}`)
      body.setAttribute('aria-busy', String(busy))
      const ul = el('ul', 'rr-can-list')
      for (const l of s.lines) {
        const li = el('li', 'rr-can-i')
        const sw = el('button', 'rr-sw')
        sw.type = 'button'
        sw.setAttribute('role', 'switch')
        sw.setAttribute('aria-checked', String(l.on))
        sw.setAttribute('aria-label', l.words)
        sw.dataset.rr = 'scope'
        sw.dataset.scope = l.id
        sw.dataset.key = `device:${r.id}:scope:${l.id}`
        sw.disabled = l.disabled
        sw.append(el('span', 'rr-sw-track'), el('span', 'rr-sw-t', l.words))
        if (l.hint) {
          const hint = el('span', 'rr-sw-hint', l.hint)
          hint.id = `rr-can-${r.id}-${l.id.replace(/[^\w-]/g, '-')}-why`
          sw.setAttribute('aria-describedby', hint.id)
          li.append(sw, hint)
        } else li.append(sw)
        ul.append(li)
      }
      body.append(ul)
      const err = this.scopeErrors.get(r.id)
      if (err) { const e = el('p', 'rr-err', err); e.setAttribute('role', 'alert'); body.append(e) }
    }
    box.append(body)
    return box
  }

  /** Flips one switch: the list goes to the daemon, the row follows the answer; a refusal leaves the switch where it was. */
  private async flipScope(device: string, scope: string): Promise<void> {
    const key = `scopes:${device}`
    const row = this.model?.rows.find(r => r.id === device)
    if (!row || this.busy.has(key)) return
    const scopes = scopesAfterFlip(row, scope)
    if (!scopes) return
    this.scopeErrors.delete(device)
    this.busy.add(key)
    this.paint()
    try { await this.host.request('device.scopes', { device, scopes }) } catch (e) { this.scopeErrors.set(device, errText(e)) } finally {
      this.busy.delete(key)
      await this.host.refresh().catch(() => undefined)
      this.paint()
    }
  }

  /**
   * "Avançado": the server and its state, the code to check this tether, "Trocar servidor…"; off or without the server, only
   * the change to the Keep's relay. Closed by default.
   */
  private paintAdv(st: ScreenState, m: DevicesModel): void {
    const offer = this.keepOffered(st)
    if ((st.kind !== 'on' && !offer) || this.editing || this.keepOpen) { this.adv.hidden = true; this.adv.replaceChildren(); return }
    this.adv.hidden = false
    const wasOpen = this.adv.querySelector('details')?.open === true
    const d = el('details', 'rr-adv-d')
    d.open = wasOpen
    d.append(el('summary', '', st.kind !== 'on' ? 'Avançado' : st.keep ? `Avançado: ${KEEP_NAME}` : `Avançado: servidor ${st.server ?? ''}`.trim()))
    if (st.kind !== 'on') {
      const acts = el('div', 'rr-acts')
      acts.append(this.keepOpenButton('adv'))
      d.append(acts)
      this.adv.replaceChildren(d)
      return
    }
    const kv = (k: string, v: string, role?: string): HTMLElement => {
      const row = el('div', 'rr-kv')
      const val = el('span', 'rr-kv-v', v)
      if (role) val.dataset.role = role
      row.append(el('span', '', k), val)
      return row
    }
    d.append(kv('Servidor', `${st.server ?? '?'} · conectado`))
    if (m.fingerprint) {
      const fp = kv('Código de conferência', m.fingerprint, 'fingerprint')
      fp.title = 'O celular mostra o mesmo código ao chegar: é assim que ele sabe que chegou a este tether'
      d.append(fp)
    }
    if (!st.keep) d.append(el('p', 'rr-note', 'O servidor é seu: a confiança fica com quem o hospeda.'))
    const acts = el('div', 'rr-acts')
    acts.append(button('server-edit', 'Trocar servidor…', 'Escolhe outro servidor'))
    if (offer) acts.append(this.keepOpenButton('adv'))
    d.append(acts)
    this.adv.replaceChildren(d)
  }

  // ---------------------------------------------------------------- the dialog

  private openAsk(a: Ask): void {
    this.asking = a
    this.signature = ''
    this.paint()
    this.dialog.querySelector<HTMLElement>('[data-rr="ask-cancel"]')?.focus()
  }

  private closeAsk(): void {
    const a = this.asking
    this.asking = undefined
    this.signature = ''
    this.paint()
    if (a?.opener) this.element.querySelector<HTMLElement>(`[data-key="${a.opener}"]`)?.focus({ preventScroll: true })
  }

  private paintDialog(): void {
    const a = this.asking
    this.main.inert = a !== undefined
    this.sheet.inert = a !== undefined
    this.code.sheet.inert = a !== undefined
    const sig = a ? JSON.stringify(a) : ''
    if (sig === this.dialogSig) return
    this.dialogSig = sig
    if (!a) { this.dialog.hidden = true; this.dialog.replaceChildren(); return }
    const c = a.act === 'own' ? a.words : askOf(a.act, a.name)
    this.dialog.hidden = false
    const box = el('div', 'rr-dialog-box')
    box.setAttribute('role', 'alertdialog')
    box.setAttribute('aria-modal', 'true')
    box.id = 'rr-ask'
    const t = el('h4', '', c.title)
    t.id = 'rr-ask-t'
    const p = el('p', '', c.text)
    p.id = 'rr-ask-p'
    box.setAttribute('aria-labelledby', t.id)
    box.setAttribute('aria-describedby', p.id)
    const btns = el('div', 'rr-acts end')
    btns.append(button('ask-cancel', 'Cancelar', 'Nada muda'), button('ask-go', c.go, c.text, 'danger'))
    box.append(t, p, btns)
    this.dialog.replaceChildren(box)
  }

  private askGo(): void {
    const a = this.asking
    if (!a) return
    this.asking = undefined
    this.signature = ''
    switch (a.act) {
      case 'own': a.go(); this.paint(); this.element.querySelector<HTMLElement>(`[data-key="${a.opener}"]`)?.focus({ preventScroll: true }); return
      case 'off': void this.act('off', () => this.host.request('remote.off')); return
      case 'revoke': if (a.device) { this.openMore.delete(a.device); void this.act(a.device, () => this.host.request('device.revoke', { device: a.device })) } return
      case 'end': if (a.device) void this.act(a.device, () => this.host.request('session.end', { device: a.device })); return
      case 'server': this.signature = ''; void (a.keep ? this.keepGo(true) : this.serverGo(true)); return
    }
  }

  // ---------------------------------------------------------------- the sheet: adding a device

  private async beginPair(): Promise<void> {
    this.headError = ''
    this.busy.add('pair')
    this.paint()
    try {
      const v = await this.host.request<PairViewInput>('pair.begin')
      this.pairing = { view: v, busy: false, before: new Set((this.host.status()?.devices ?? []).map(d => d.id)) }
      this.startClock()
      this.schedulePoll()
    } catch (e) {
      this.headError = errText(e)
    } finally {
      this.busy.delete('pair')
      this.paint()
      this.paintSheet()
    }
    this.sheet.querySelector<HTMLElement>('[data-rr="pair-cancel"]')?.focus({ preventScroll: true })
  }

  private startClock(): void {
    clearInterval(this.clock)
    this.clock = setInterval(() => this.paintSheet(), 1000)
  }

  private schedulePoll(): void {
    clearTimeout(this.poll)
    const p = this.pairing
    if (!p || p.view.state === 'done' || p.view.state === 'burned') return
    this.poll = setTimeout(() => { void this.pollOnce() }, this.host.pairTickMs)
  }

  private async pollOnce(): Promise<void> {
    const p = this.pairing
    if (!p) return
    try {
      const v = await this.host.request<PairViewInput>('pair.state', { pairId: p.view.pairId })
      if (this.pairing !== p) return
      this.adopt(v)
    } catch (e) {
      if (this.pairing !== p) return
      // The portal forgot the ticket (it restarted, or another pairing replaced this one): the sheet says so and stops.
      p.view = { ...p.view, state: 'burned', burnReason: 'gone' }
      p.error = errText(e)
    }
    if (this.pairing === p) this.paintSheet()
    this.schedulePoll()
  }

  /** A new view of the ticket from the portal; the code and the QR are kept (only `pair.begin` gives them). */
  private adopt(v: PairViewInput): void {
    const p = this.pairing!
    const prev = p.view
    p.view = { ...v, ...(prev.code ? { code: prev.code } : {}), ...(prev.qr ? { qr: prev.qr } : {}), ...(prev.fingerprint ? { fingerprint: prev.fingerprint } : {}) }
    if (v.state === 'waiting-sas' && p.sasSince === undefined) p.sasSince = this.host.now()
    if (v.state === 'done' || v.state === 'burned') clearTimeout(this.poll)
    if (v.state === 'done') void this.arrived(p, v.device?.declaredName)
  }

  /** Paired: the sheet closes by itself, and the list shows the new device highlighted with a toast for a while. */
  private async arrived(p: Pairing, name: string | undefined): Promise<void> {
    await this.host.refresh().catch(() => undefined)
    if (this.pairing !== p) return
    const ids = (this.host.status()?.devices ?? []).filter(d => d.state !== 'revoked' && !p.before.has(d.id)).map(d => d.id)
    this.fresh = { ids, text: `✓ ${name || 'Aparelho'} adicionado.` }
    clearTimeout(this.freshTimer)
    this.freshTimer = setTimeout(() => { this.fresh = undefined; this.paint() }, 10_000)
    this.closePair(false)
    const first = ids[0]
    ;(first ? this.list.querySelector<HTMLElement>(`[data-key="device:${first}:more"]`) : null)?.focus({ preventScroll: true })
  }

  private async sendSas(): Promise<void> {
    const p = this.pairing
    const input = this.sasInput
    if (!p || !input || p.busy) return
    const { digits, complete } = sasDigits(input.value)
    if (!complete) { p.error = 'Digite os 6 números que o celular mostra.'; this.paintSheet(true); input.focus(); return }
    p.busy = true
    p.error = undefined
    this.paintSheet(true)
    try {
      const before = p.view.triesLeft
      const v = await this.host.request<PairViewInput>('pair.sas', { pairId: p.view.pairId, digits })
      if (this.pairing !== p) return
      this.adopt(v)
      if (v.state === 'waiting-sas' && (v.triesLeft ?? 0) < (before ?? 3)) {
        p.error = 'Esses não são os números do celular.'
        if (this.sasInput) this.sasInput.value = ''
      }
    } catch (e) {
      p.error = errText(e)
    } finally {
      p.busy = false
    }
    if (this.pairing !== p) return
    this.paintSheet(true)
    this.schedulePoll()
    if (p.view.state === 'waiting-sas') this.sasInput?.focus({ preventScroll: true })
    else this.sheet.querySelector<HTMLElement>('[data-rr="pair-cancel"], [data-rr="pair-close"]')?.focus({ preventScroll: true })
  }

  private async cancelPair(): Promise<void> {
    const p = this.pairing
    if (!p) return
    p.busy = true
    this.paintSheet(true)
    try { await this.host.request<PairViewInput>('pair.cancel', { pairId: p.view.pairId }) } catch { /* the ticket is gone: closing is all that is left */ }
    p.busy = false
    this.closePair(true)
  }

  private closePair(refocus: boolean): void {
    this.pairing = undefined
    clearInterval(this.clock)
    clearTimeout(this.poll)
    this.clock = undefined
    this.sasInput = undefined
    this.qrText = undefined
    this.paintSheet(true)
    this.signature = ''
    this.paint()
    if (refocus) this.devices.querySelector<HTMLElement>('[data-rr="pair"]')?.focus({ preventScroll: true })
  }

  /** The sheet from the ticket. Only the clock's text changes each second; the field is the same element while confirming. */
  private paintSheet(force = false): void {
    const p = this.pairing
    this.main.hidden = p !== undefined || this.code.open
    if (!p) { this.sheet.hidden = true; this.sheet.replaceChildren(); this.sheetSig = ''; return }
    const s = pairScreen(p.view, this.host.now(), p.sasSince)
    if (s.phase === 'done' || s.phase === 'over') clearInterval(this.clock)
    const sig = JSON.stringify([s.phase, s.code, s.deviceName, s.triesText, s.outcome, p.error, p.busy, s.canType, p.view.qr, p.copied, this.host.webUrl()])
    if (!force && sig === this.sheetSig) { this.tickClock(s); return }
    this.sheetSig = sig
    this.sheet.hidden = false
    this.sheet.dataset.phase = s.phase
    const typed = this.sasInput?.value ?? ''
    const hd = el('div', 'rr-sheet-hd')
    const title = s.phase === 'code' ? 'Adicionar aparelho' : s.phase === 'arriving' ? 'Um aparelho está chegando…' : s.phase === 'confirm' ? 'Aparelho chegou' : s.title
    hd.append(glyph('device-mobile'), el('h4', 'rr-sheet-t', title))
    if (s.clockText) { const c = el('span', 'rr-clock', s.clock); c.title = s.clockText; c.setAttribute('aria-label', s.clockText); c.dataset.role = 'clock'; hd.append(c) }
    const x = s.canCancel ? iconButton('pair-cancel', 'x', 'Cancelar: o código deixa de valer') : iconButton('pair-close', 'x', 'Fechar')
    x.disabled = p.busy
    hd.append(x)
    const parts: HTMLElement[] = [hd]
    if (s.phase === 'code' || s.phase === 'arriving') parts.push(this.waysBlock(p, s))
    if (s.phase === 'confirm') parts.push(this.confirmBlock(s, typed))
    if (s.outcome) { const o = el('p', `rr-outcome ${s.outcomeIntent ?? ''}`, s.outcome); o.setAttribute('role', 'status'); parts.push(o) }
    if (p.error && s.phase !== 'confirm') { const e = el('p', 'rr-err', p.error); e.setAttribute('role', 'alert'); parts.push(e) }
    if (s.phase === 'over') {
      const acts = el('div', 'rr-acts')
      acts.append(button('pair-again', 'Gerar outro código', 'Começa de novo, com um código novo'), button('pair-close', 'Fechar', 'Volta para a lista'))
      parts.push(acts)
    }
    const hadFocus = this.sasInput !== undefined && document.activeElement === this.sasInput
    const focusKey = document.activeElement instanceof HTMLElement && this.sheet.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
    this.sheet.replaceChildren(...parts)
    if (hadFocus) this.sasInput?.focus({ preventScroll: true })
    else if (focusKey) this.sheet.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true })
  }

  private tickClock(s: PairScreen): void {
    const c = this.sheet.querySelector<HTMLElement>('[data-role="clock"]')
    if (c && s.clock && c.textContent !== s.clock) { c.textContent = s.clock; c.title = s.clockText ?? ''; c.setAttribute('aria-label', s.clockText ?? '') }
  }

  /** The four ways, the same weight each: the camera (QR), the browser, the link, the code. Copy shows on hover or focus. */
  private waysBlock(p: Pairing, s: PairScreen): HTMLElement {
    const w = pairWays(p.view, this.host.webUrl())
    this.qrText = w.link ? w.qrText : undefined
    const box = el('div', 'rr-ways')
    box.append(el('p', 'rr-note', 'Use um destes jeitos. Vale por 2 min, uma vez só.'))
    const way = (id: string, iconName: string, name: string, value: HTMLElement): HTMLElement => {
      const row = el('div', 'rr-way')
      row.dataset.way = id
      row.append(glyph(iconName), el('span', 'rr-way-n', name), value)
      return row
    }
    const val = (): HTMLElement => el('div', 'rr-way-v')
    const none = (): HTMLElement => { const v = val(); v.append(el('span', 'rr-way-none', 'precisa da página do celular')); return v }
    // 1. the camera
    if (w.link) {
      const v = val()
      v.append(this.qrSvg(w.link), el('span', 'rr-way-none', 'Abra o app Câmera do celular e aponte aqui'))
      box.append(way('qr', 'qr-code', 'Câmera do celular', v))
    } else box.append(way('qr', 'qr-code', 'Câmera do celular', none()))
    // 2. the browser of this machine
    if (w.link) {
      const v = val()
      v.append(button('pair-open', 'Abrir ↗', 'Abre a página de adicionar aparelho no navegador deste computador'))
      box.append(way('open', 'globe-simple', 'Abrir no navegador', v))
    } else box.append(way('open', 'globe-simple', 'Abrir no navegador', none()))
    // 3. the link
    if (w.link) {
      const v = val()
      const t = el('span', 'rr-way-tr', w.link)
      t.title = w.link
      t.dataset.role = 'link'
      v.append(t, iconButton('copy-link', 'copy', 'Copiar link'))
      box.append(way('link', 'link', 'Link', v))
    } else box.append(way('link', 'link', 'Link', none()))
    // 4. the code
    const v = val()
    const code = el('span', 'rr-way-code', w.codeText)
    code.dataset.role = 'code'
    code.setAttribute('aria-label', `Código: ${w.code.split('').join(' ')}`)
    v.append(code, iconButton('copy-code', 'copy', 'Copiar código'))
    box.append(way('code', 'list-numbers', 'Código', v))
    if (w.noLink) box.append(el('p', 'rr-note', w.noLink))
    const st = el('div', 'rr-ways-st')
    const wait = el('span', '', p.copied ?? (s.phase === 'arriving' ? 'O aparelho chegou e está provando quem é…' : 'Esperando o aparelho…'))
    wait.setAttribute('role', 'status')
    st.append(wait, el('span', '', 'Não envie a ninguém.'))
    box.append(st)
    return box
  }

  private qrSvg(text: string): SVGSVGElement {
    const m = encodeQr(text, { level: 'M' })
    const side = m.size + 8
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', `0 0 ${side} ${side}`)
    svg.setAttribute('class', 'rr-qr')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'QR para adicionar: aponte a câmera do celular')
    svg.setAttribute('shape-rendering', 'crispEdges')
    const title = document.createElementNS(ns, 'title')
    title.textContent = 'QR para adicionar: aponte a câmera do celular'
    const bg = document.createElementNS(ns, 'rect')
    bg.setAttribute('width', String(side))
    bg.setAttribute('height', String(side))
    bg.setAttribute('class', 'rr-qr-bg')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', qrPath(m))
    path.setAttribute('class', 'rr-qr-fg')
    svg.append(title, bg, path)
    svg.dataset.version = String(m.version)
    return svg
  }

  /** Quadro 2b: the device arrived. The steps, who it says it is, what it may do, and the field for its six digits. */
  private confirmBlock(s: PairScreen, typed: string): HTMLElement {
    const p = this.pairing!
    const box = el('div', 'rr-confirm')
    const ol = el('ol', 'rr-steps')
    for (const t of ARRIVED_STEPS) ol.append(el('li', '', t))
    box.append(ol)
    const who = el('p', 'rr-who')
    who.append(el('span', '', 'Aparelho que se declara '), el('b', 'rr-who-n', `«${s.deviceName ?? ''}»`))
    who.title = 'O nome vem do próprio aparelho: não prova quem ele é. A prova são os números.'
    box.append(who)
    const can = el('div', 'rr-scopes')
    can.append(el('p', 'rr-note', 'Ele poderá:'))
    const ul = el('ul', 'rr-uses')
    for (const w of s.scopes ?? scopeWords(PAIR_SCOPES)) ul.append(el('li', '', w))
    can.append(ul)
    box.append(can)
    const label = el('label', 'rr-sas')
    label.append(el('span', '', 'Os 6 números que aparecem no celular'))
    const input = el('input', 'rr-sas-in')
    input.type = 'text'
    input.inputMode = 'numeric'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.maxLength = 7
    input.placeholder = '000000'
    input.setAttribute('aria-describedby', 'rr-sas-warn')
    input.dataset.field = 'sas'
    input.value = typed
    input.disabled = !s.canType || p.busy
    if (p.error) input.setAttribute('aria-invalid', 'true')
    label.append(input)
    box.append(label)
    this.sasInput = input
    const warn = el('p', 'rr-warn', s.warning ?? SAS_WARNING)
    warn.id = 'rr-sas-warn'
    box.append(warn)
    if (s.triesText) box.append(el('p', 'rr-tries', s.triesText))
    if (p.error) { const e = el('p', 'rr-err', p.error); e.setAttribute('role', 'alert'); box.append(e) }
    const acts = el('div', 'rr-acts')
    const go = button('sas-go', 'Confirmar números', 'Envia os números digitados; errados, o tether recusa', 'pri')
    go.disabled = !s.canType || p.busy || !sasDigits(typed).complete
    acts.append(go)
    box.append(acts)
    if (!s.canType) box.append(el('p', 'rr-err', 'O tempo para digitar acabou: gere outro código.'))
    return box
  }

  private copy(what: 'link' | 'code'): void {
    const p = this.pairing
    if (!p) return
    const w = pairWays(p.view, this.host.webUrl())
    const text = what === 'link' ? w.link : w.code
    if (!text) return
    this.host.copy(text)
    p.copied = what === 'link' ? 'Link copiado.' : 'Código copiado.'
    this.paintSheet(true)
  }

  // ---------------------------------------------------------------- acts

  private async act(key: string, run: () => Promise<unknown>): Promise<void> {
    this.busy.add(key)
    this.headError = ''
    this.paint()
    try { await run() } catch (e) { this.headError = errText(e) } finally {
      this.busy.delete(key)
      await this.host.refresh().catch(() => undefined)
      this.paint()
    }
  }

  private onClick(ev: MouseEvent): void {
    const b = ev.target instanceof Element ? ev.target.closest<HTMLButtonElement>('button[data-rr]') : null
    if (!b || b.disabled || !this.element.contains(b)) return
    const id = b.dataset.rr!
    if (this.code.click(id)) return
    const device = b.closest<HTMLElement>('.rr-device')?.dataset.device
    const row = device ? this.model?.rows.find(r => r.id === device) : undefined
    switch (id) {
      case 'pair': case 'pair-again': this.pairing = undefined; void this.beginPair(); return
      case 'pair-cancel': void this.cancelPair(); return
      case 'pair-close': this.closePair(true); return
      case 'pair-open': { const l = this.pairing ? pairWays(this.pairing.view, this.host.webUrl()).link : undefined; if (l) this.host.openExternal(l); return }
      case 'copy-link': this.copy('link'); return
      case 'copy-code': this.copy('code'); return
      case 'web-open': { const url = this.host.webUrl(); if (url) this.host.openExternal(url); return }
      case 'web-copy': this.copyWeb(); return
      case 'sas-go': void this.sendSas(); return
      case 'device-more': if (device) { if (!this.openMore.delete(device)) this.openMore.add(device); this.paint() } return
      case 'scopes-toggle': if (device) { if (!this.openScopes.delete(device)) this.openScopes.add(device); this.paint() } return
      case 'scope': if (device && b.dataset.scope) void this.flipScope(device, b.dataset.scope); return
      case 'way': if (device && (b.dataset.way === 'lock' || b.dataset.way === 'code')) this.flipWay(device, b.dataset.way); return
      case 'on-again': case 'retry': void this.onAgain(); return
      case 'keep-open': this.openKeep(); return
      case 'restart-daemon': this.host.runCommand('daemon.restart'); return
      case 'keep-cancel': this.keepOpen = false; this.keepError = ''; this.paint(); return
      case 'keep-go': void this.keepGo(false); return
      case 'server-edit': this.editing = true; this.keepOpen = false; this.keepError = ''; this.draft = undefined; this.serverError = ''; this.paint(); this.serverUrlIn.focus({ preventScroll: true }); return
      case 'server-cancel': this.editing = false; this.draft = undefined; this.serverError = ''; this.paint(); return
      case 'server-go': void this.serverGo(false); return
      case 'off': this.openAsk({ act: 'off', opener: 'off' }); return
      case 'revoke': case 'end': if (device) this.openAsk({ act: id, device, ...(row ? { name: row.name } : {}), opener: `device:${device}:${id}` }); return
      case 'ask-cancel': this.closeAsk(); return
      case 'ask-go': this.askGo(); return
    }
  }

  private onInput(ev: Event): void {
    if (this.code.input(ev)) return
    if (ev.target === this.serverUrlIn || ev.target === this.serverWebIn) {
      this.draft = { relayUrl: this.serverUrlIn.value, webUrl: this.serverWebIn.value }
      this.serverError = ''
      this.paintServer(this.state ?? screenState(this.host.status()))
      return
    }
    if (ev.target !== this.sasInput || !this.sasInput) return
    const { digits, complete } = sasDigits(this.sasInput.value)
    if (this.sasInput.value !== digits) this.sasInput.value = digits
    const go = this.sheet.querySelector<HTMLButtonElement>('[data-rr="sas-go"]')
    if (go) go.disabled = !complete || this.pairing?.busy === true
  }

  private onKey(ev: KeyboardEvent): void {
    if (!this.asking && this.code.key(ev)) return
    if (ev.key === 'Enter' && ev.target === this.sasInput) { ev.preventDefault(); void this.sendSas(); return }
    if (ev.key === 'Enter' && (ev.target === this.serverUrlIn || ev.target === this.serverWebIn)) { ev.preventDefault(); void this.serverGo(false); return }
    if (ev.key === 'Escape' && this.asking) { ev.preventDefault(); ev.stopPropagation(); this.closeAsk() }
  }

  /** What the E2E reads: the state, the buttons, the list, the Keep's relay, the server form, the dialog and the sheet. */
  snapshot(): {
    kind: string; head: string; text: string; acts: string[]; count: string; paints: number
    server: { open: boolean; url: string; web: string; text: string; acts: string[] }
    keep?: { text: string; acts: string[] }
    adv?: string
    dialog?: { title: string; text: string }
    code?: ReturnType<CodeView['snapshot']>
    toast?: string
    rows: { id: string; text: string; state?: string; fresh: boolean; acts: string[] }[]
    pair?: { phase: string; title: string; code: string; clock: string; qr: boolean; qrText?: string; link?: string; ways: string[]; text: string; typing: boolean }
  } {
    const on = (root: Element): string[] => [...root.querySelectorAll<HTMLButtonElement>('button[data-rr]')].filter(b => !b.disabled).map(b => b.dataset.rr!)
    const sheetOn = !this.sheet.hidden
    const dlg = this.dialog.hidden ? undefined : this.dialog.querySelector('.rr-dialog-box')
    const toast = this.devices.querySelector('.rr-toast')?.textContent
    return {
      kind: this.state?.kind ?? 'unknown',
      head: this.head.querySelector('[data-role="state"]')?.textContent ?? '',
      text: this.head.querySelector('[data-role="state-text"]')?.textContent ?? '',
      acts: on(this.head),
      count: this.devices.hidden ? '' : this.devices.querySelector('[data-role="count"]')?.textContent ?? '',
      paints: this.paints,
      server: { open: !this.server.hidden, url: this.serverUrlIn.value, web: this.serverWebIn.value, text: this.server.hidden ? '' : this.serverDyn.textContent ?? '', acts: this.server.hidden ? [] : on(this.serverDyn) },
      ...(this.keep.hidden ? {} : { keep: { text: this.keep.textContent ?? '', acts: on(this.keep) } }),
      ...(this.adv.hidden ? {} : { adv: this.adv.textContent ?? '' }),
      ...(dlg ? { dialog: { title: dlg.querySelector('h4')?.textContent ?? '', text: dlg.querySelector('p')?.textContent ?? '' } } : {}),
      ...(this.code.snapshot() ? { code: this.code.snapshot() } : {}),
      ...(toast ? { toast } : {}),
      rows: [...this.list.querySelectorAll<HTMLElement>('.rr-device')].map(r => ({
        id: r.dataset.device ?? '', text: r.querySelector('.rr-device-h')?.textContent ?? '', ...(r.dataset.state ? { state: r.dataset.state } : {}),
        fresh: r.classList.contains('fresh'), acts: on(r),
      })),
      ...(sheetOn ? {
        pair: {
          phase: this.sheet.dataset.phase ?? '', title: this.sheet.querySelector('.rr-sheet-t')?.textContent ?? '',
          code: (this.sheet.querySelector('[data-role="code"]')?.textContent ?? '').replace(/\D/g, ''), clock: this.sheet.querySelector('[data-role="clock"]')?.textContent ?? '',
          qr: this.sheet.querySelector('svg.rr-qr') !== null, ...(this.qrText ? { qrText: this.qrText } : {}),
          ...(this.sheet.querySelector('[data-role="link"]') ? { link: this.sheet.querySelector('[data-role="link"]')!.textContent ?? '' } : {}),
          ways: [...this.sheet.querySelectorAll<HTMLElement>('.rr-way')].map(w => w.dataset.way ?? ''),
          text: this.sheet.textContent ?? '', typing: this.sasInput !== undefined && !this.sasInput.disabled,
        },
      } : {}),
    }
  }
}
