// The screens of the skeleton, one thing per screen (designed at 390 px; the wider tiers are derived in app.css).
// Each one is a function of what it shows and of the handlers it calls; nothing here talks to the wire.
import iconDown from '@phosphor-icons/core/assets/regular/caret-down.svg'
import iconPhone from '@phosphor-icons/core/assets/regular/device-mobile.svg'
import iconShare from '@phosphor-icons/core/assets/regular/export.svg'
import iconPlus from '@phosphor-icons/core/assets/regular/plus-square.svg'
import iconMore from '@phosphor-icons/core/assets/regular/dots-three.svg'
import logoH from '../../../brand/src/light/logo-h.svg'
import logoV from '../../../brand/src/light/logo-v.svg'
import { kindLabel, waitedFor, type WaitingList } from './attention.ts'
import { h, type Child } from './dom.ts'
import type { PairFailKind } from './pair.ts'
import type { PresenceFail } from './presence.ts'
import { bioWords, deviceOfPage, diagLine, readOnlyWhy, registerFailText, type BrowserSaid } from './guard-rules.ts'
import type { EntryDevice } from './entry-rules.ts'
import { homeScreenItem, keyboardInset, scrollToShow, type EntryPlan } from './entry-rules.ts'
import { copyControl, scanControl } from './qr-view.ts'
import { scanOffered } from './qr-rules.ts'
import { SIGN_OUT_TEXT } from './sign-out.ts'
import { svgNode } from './svg-lite.ts'
import { offerOf, UNLOCK_TITLE } from './unlock-rules.ts'
import { unlockParts } from './unlock-view.ts'
import type { WaysView } from '../../../src/remote/index.ts'

export type PairNotice = 'bad-code' | 'used-code' | 'unreachable' | 'not-accepted' | 'revoked' | 'pending-failed' | 'signed-out'

const PAIR_NOTICE: Record<PairNotice, { tone: 'ok' | 'warn' | 'err'; text: string }> = {
  'bad-code': { tone: 'warn', text: 'O código tem 15 dígitos. Confira e digite de novo.' },
  'used-code': { tone: 'warn', text: 'Este código já foi usado. Peça um código novo no computador.' },
  unreachable: { tone: 'warn', text: 'Não consegui chegar ao serviço de conexão. Confira a internet e tente de novo.' },
  'not-accepted': { tone: 'warn', text: 'O computador não reconheceu este código. Ele pode estar errado ou vencido, ou o computador pode estar desligado.' },
  revoked: { tone: 'err', text: 'Este aparelho foi desconectado no computador. Para usar de novo, pareie outra vez.' },
  'pending-failed': { tone: 'warn', text: 'O pareamento não se completou no computador. Peça um código novo.' },
  'signed-out': { tone: 'ok', text: 'Você saiu deste aparelho. A chave dele foi apagada daqui; para usar de novo, pareie outra vez.' },
}

const PAIR_FAIL: Record<Exclude<PairFailKind, PairNotice>, { title: string; text: string }> = {
  refused: {
    title: 'O computador recusou o pareamento',
    text: 'Os números podem ter sido digitados errado, o tempo pode ter acabado ou o pareamento foi cancelado no computador. Peça um código novo por lá.',
  },
  expired: { title: 'O tempo do pareamento acabou', text: 'Peça um código novo no computador e tente de novo.' },
  'not-confirmed': { title: 'O computador não confirmou este pareamento', text: 'Nada foi guardado neste aparelho. Peça um código novo no computador.' },
  cut: { title: 'A conexão caiu durante o pareamento', text: 'Este código não vale mais. Peça um código novo no computador.' },
}

export const isPairNotice = (k: PairFailKind): k is PairFailKind & PairNotice => k in PAIR_NOTICE

function screen(name: string, ...children: Child[]): HTMLElement {
  return h('section', { class: `screen screen--${name}`, 'data-screen': name }, ...children)
}

function head(title: string, eyebrow = 'Tether remoto'): HTMLElement {
  return h('header', { class: 'screen-head' }, h('p', { class: 'eyebrow' }, eyebrow), h('h1', {}, title))
}

function notice(tone: 'ok' | 'warn' | 'err', text: string): HTMLElement {
  return h('p', { class: `notice notice--${tone}`, role: tone === 'ok' ? 'status' : 'alert' }, text)
}

function button(label: string, onClick: () => void, kind: 'primary' | 'quiet' = 'primary'): HTMLButtonElement {
  const b = h('button', { type: 'button', class: `btn btn--${kind}` }, label)
  b.addEventListener('click', onClick)
  return b
}

// ---- the entry: what a device with no pairing sees (entry-rules.ts picks the version; the drawing is in app.css, ".entry") ----

/** The brand's own drawing (brand/src), cropped to its shapes; app.css gives the neutral of each scheme to the dark strokes. */
function brand(o: { lockup: 'h' | 'v' }): HTMLElement {
  const svg = svgNode(o.lockup === 'v' ? logoV : logoH)
  svg.setAttribute('viewBox', o.lockup === 'v' ? '8 14 84 68' : '3 6 95 14')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', 'Tether')
  const el = h('div', { class: `entry-brand entry-brand--${o.lockup}` })
  el.append(svg)
  return el
}

function icon(text: string): SVGSVGElement {
  const svg = svgNode(text)
  svg.setAttribute('class', 'entry-ic')
  svg.setAttribute('aria-hidden', 'true')
  return svg
}

/** A control of another screen, drawn as the thing to look for there. */
const key = (...children: Child[]): HTMLElement => h('span', { class: 'entry-key' }, ...children)

/** The same, for a round button that is only its icon. */
function roundKey(text: string): HTMLElement {
  const el = key(icon(text))
  el.classList.add('entry-key--round')
  return el
}

/** The item of the phone's share sheet, in the phone's language (said in that language too, by who reads the page aloud). */
function homeScreenKey(language: string): HTMLElement {
  const item = homeScreenItem(language)
  const el = key(icon(iconPlus), item.text)
  el.lang = item.lang
  return el
}

const steps = (...items: Child[][]): HTMLElement => h('ol', { class: 'entry-steps' }, ...items.map((i) => h('li', {}, h('div', {}, ...i))))

const card = (title: string | undefined, ...children: Child[]): HTMLElement =>
  h('section', { class: 'entry-card' }, title !== undefined && h('h2', {}, title), ...children)

/** The two clicks on the computer, with the names its buttons have there (extensions/remote/renderer/devices-view.ts). */
const onComputer = (): Child[][] => [
  ['No tether do computador, clique no ícone de celular ', key(icon(iconPhone)), '.'],
  ['Clique em ', key('+ Adicionar aparelho'), '.'],
]

function codeForm(o: { value?: string; quiet?: boolean; onSubmit: (code: string) => void }): HTMLFormElement {
  const input = h('input', {
    id: 'pair-code', name: 'code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', autocapitalize: 'off',
    spellcheck: 'false', enterkeyhint: 'go', maxlength: '40', placeholder: '000 000 000 000 000', 'aria-describedby': 'pair-help',
  })
  if (o.value) input.value = o.value
  const form = h('form', { class: 'stack', 'aria-label': 'Código de pareamento' },
    h('label', { for: 'pair-code', class: 'field-label' }, 'Código de 15 dígitos'),
    input,
    h('button', { type: 'submit', class: `btn btn--${o.quiet ? 'quiet' : 'primary'}` }, 'Continuar'),
  )
  form.addEventListener('submit', (ev) => { ev.preventDefault(); o.onSubmit(input.value) })
  keepOverKeyboard(input, form)
  return form
}

/** While the field has the focus, the keyboard's height becomes room under the page and the form, button included, scrolls above it. */
function keepOverKeyboard(input: HTMLInputElement, form: HTMLElement): void {
  const vv = window.visualViewport
  if (!vv) return
  const page = document.documentElement
  const fit = (): void => {
    if (!form.isConnected) { stop(); return }
    const inset = keyboardInset(window.innerHeight, vv.height)
    page.style.setProperty('--entry-kb', `${inset}px`)
    if (inset === 0) return
    const r = form.getBoundingClientRect()
    const by = scrollToShow(r, { top: vv.offsetTop, height: vv.height })
    if (by > 0) window.scrollBy(0, by)
  }
  const stop = (): void => { vv.removeEventListener('resize', fit); page.style.removeProperty('--entry-kb') }
  input.addEventListener('focus', () => { vv.addEventListener('resize', fit); fit() })
  // The tap on the button takes the focus off the field: the room stays until that tap is done.
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) stop() }, 300))
}

/** The ways to pair, in the order of the plan. */
function entryWays(plan: EntryPlan, language: string, form: (quiet?: boolean) => HTMLFormElement, onQr?: (fragment: string) => void): HTMLElement[] {
  const help = (...c: Child[]): HTMLElement => h('p', { class: 'fine', id: 'pair-help' }, ...c)
  if (plan.path === 'code') {
    return [card(plan.compact ? undefined : 'Parear este aparelho',
      steps(...onComputer(), [onQr && scanOffered(plan) ? 'Leia o QR aqui, ou digite o código que aparecer.' : 'Digite aqui o código que aparecer.']),
      onQr && scanOffered(plan) && scanControl(onQr),
      form(onQr !== undefined && scanOffered(plan)),
      help('O código vale por 2 minutos. ', plan.camera
        ? 'Se preferir, aponte a câmera do celular para o QR.'
        : onQr ? 'A câmera do sistema abriria o navegador, não este app: leia o QR pelo botão acima.' : 'Aqui no app, use sempre o código: o QR abre o navegador.'),
    )]
  }
  if (plan.path === 'install') {
    return [
      card('Primeiro, ponha o Tether na tela de início',
        steps(
          ['Toque em Compartilhar ', key(icon(iconShare)), '.', h('span', { class: 'entry-sub' }, 'Se não aparecer, toque antes em ', key(icon(iconMore)), '.')],
          ['Escolha ', homeScreenKey(language), '.', h('span', { class: 'entry-sub' }, 'Se não aparecer, toque antes em ', roundKey(iconDown), '.')],
          ['Abra o Tether pelo ícone novo e pareie por lá, com o código.'],
        ),
        h('p', { class: 'fine' }, 'Se você parear aqui no navegador, o app pode pedir de novo.')),
      card('Ou pareie aqui mesmo',
        help('No tether do computador, clique no ícone de celular ', key(icon(iconPhone)), ' e em ', key('+ Adicionar aparelho'), '. Aponte a câmera para o QR ou digite o código.'),
        form(true)),
    ]
  }
  const desk = plan.device === 'desktop'
  return [
    card(desk ? 'Parear o celular' : 'Parear com a câmera',
      steps(...onComputer(), [desk ? 'Aponte a câmera do celular para o QR.' : 'Aponte a câmera deste aparelho para o QR.'])),
    card(desk ? 'Ou use neste navegador' : 'Ou digite o código',
      help(desk ? 'Digite o código que aparece junto do QR. Ele vale por 2 minutos.' : 'Ele aparece junto do QR e vale por 2 minutos.'),
      form()),
  ]
}

export function pairScreen(o: { plan: EntryPlan; language: string; notice?: PairNotice; value?: string; onSubmit: (code: string) => void; onQr?: (fragment: string) => void }): HTMLElement {
  const n = o.notice ? PAIR_NOTICE[o.notice] : undefined
  const ways = entryWays(o.plan, o.language, (quiet) => codeForm({ onSubmit: o.onSubmit, ...(o.value ? { value: o.value } : {}), ...(quiet ? { quiet } : {}) }), o.onQr)
  const el = screen('pair',
    h('header', { class: 'entry-hero' },
      brand({ lockup: o.plan.compact ? 'h' : 'v' }),
      h('h1', {}, o.plan.compact ? 'Parear este aparelho' : 'As conversas com os seus agentes, de qualquer lugar.')),
    h('div', { class: 'entry-ways' }, n && notice(n.tone, n.text), ...ways),
  )
  el.classList.add('entry', o.plan.compact ? 'entry--step' : 'entry--home')
  el.dataset.path = o.plan.path
  return el
}

/** One step of the pairing after the code: the brand small, one title, one thing to do. */
function entryStep(name: string, title: string, ...children: Child[]): HTMLElement {
  const el = screen(name, brand({ lockup: 'h' }), h('div', { class: 'entry-focus' }, h('h1', {}, title), ...children))
  el.classList.add('entry', 'entry--step', 'entry--focus')
  return el
}

export function pairWaitScreen(o: { sas?: string; canCopy?: boolean }): HTMLElement {
  if (o.sas === undefined) {
    return entryStep('pair-wait', 'Parear este aparelho', h('p', { class: 'status', role: 'status' }, h('span', { class: 'dot dot--wait', 'aria-hidden': 'true' }), 'Falando com o computador…'))
  }
  const half = (digits: string): HTMLElement => h('span', { class: 'sas-half' }, ...digits.split('').map((d) => h('span', { class: 'sas-digit' }, d)))
  return entryStep('sas', 'Digite no computador',
    h('p', { class: 'lead' }, 'Na tela do tether, digite estes seis números:'),
    h('p', { class: 'sas', role: 'img', 'aria-label': o.sas.split('').join(' ') }, half(o.sas.slice(0, 3)), half(o.sas.slice(3))),
    o.canCopy && copyControl(o.sas),
    h('p', { class: 'status', role: 'status' }, h('span', { class: 'dot dot--wait', 'aria-hidden': 'true' }), 'Esperando o computador confirmar…'),
    h('p', { class: 'fine' }, 'Digite você mesmo, só no seu computador. Se alguém pedir estes números, não passe.'),
  )
}

export function pairFailedScreen(kind: Exclude<PairFailKind, PairNotice>, onAgain: () => void): HTMLElement {
  const f = PAIR_FAIL[kind]
  return entryStep('pair-failed', f.title, h('p', { class: 'lead' }, f.text), button('Digitar outro código', onAgain))
}

/** A pairing asked for on a device that has its house: it must leave that one first. */
export function hasHouseScreen(o: { houseName: string; onLeave: () => void; onStay: () => void }): HTMLElement {
  return screen('has-house', head(HAS_HOUSE_TITLE), h('p', { class: 'lead', role: 'alert' }, hasHouseText(o.houseName)),
    button('Continuar nela', o.onStay), button(SIGN_OUT_TEXT.action, o.onLeave, 'quiet'))
}
export const HAS_HOUSE_TITLE = 'Este aparelho já tem uma casa'
export const hasHouseText = (house: string): string => `Este aparelho já está ligado a ${house || 'outra máquina'}. Saia dela antes.`

export function connectingScreen(title = 'Esperam você'): HTMLElement {
  return screen('connecting', head(title), h('p', { class: 'status', role: 'status' }, 'Conectando ao seu tether…'))
}

/** "Sair deste aparelho", asked from the app's own screen (main.ts): what it does, and the two ways on. */
export function leaveScreen(o: { houseName: string; onLeave: () => void; onStay: () => void }): HTMLElement {
  return screen('leave', head(SIGN_OUT_TEXT.action), h('p', { class: 'lead' }, SIGN_OUT_TEXT.lead(o.houseName)),
    button(SIGN_OUT_TEXT.confirm, o.onLeave), button(SIGN_OUT_TEXT.cancel, o.onStay, 'quiet'))
}

/** The relay refused or the link fell: the device cannot tell why (spec 5.3), so it says it without certainty. */
export function offlineScreen(o: { retryInS: number | undefined; onRetry: () => void }): HTMLElement {
  return screen('offline',
    head('Seu tether está offline'),
    h('p', { class: 'lead' }, 'Não consegui falar com a máquina. Ela pode estar desligada, dormindo ou sem rede.'),
    h('p', { class: 'status' }, h('span', { class: 'dot dot--warn', 'aria-hidden': 'true' }), h('span', { class: 'status-text' }, retryText(o.retryInS))),
    button('Tentar agora', o.onRetry),
  )
}

/** Hard error (spec 4.2 rule 3): the house did not prove its key. No "pair again" here; only a later retry. */
export function hardScreen(o: { retryInS: number | undefined; onRetry: () => void }): HTMLElement {
  return screen('hard',
    head('A máquina não provou quem é'),
    h('p', { class: 'lead' }, 'A resposta não veio da máquina que este aparelho conhece. Pode ser um problema de rede, ou alguém tentando se passar por ela. Nada deste aparelho foi revelado.'),
    h('p', { class: 'status' }, h('span', { class: 'dot dot--err', 'aria-hidden': 'true' }), h('span', { class: 'status-text' }, retryText(o.retryInS))),
    button('Tentar agora', o.onRetry),
  )
}

export function idleScreen(onConnect: () => void): HTMLElement {
  return screen('idle', head('A sessão fechou por falta de uso'), h('p', { class: 'lead' }, 'Para ver quem espera você, conecte de novo.'), button('Conectar', onConnect))
}

/** Another window of this browser holds the session with the house (one session per device, see house-lock.ts). */
export function elsewhereScreen(onUseHere: () => void): HTMLElement {
  return screen('elsewhere',
    head('O Tether está aberto em outra janela'),
    h('p', { class: 'lead' }, 'Este aparelho conversa com a máquina por uma janela de cada vez. Se você fechar a outra, esta assume sozinha.'),
    button('Usar aqui', onUseHere),
  )
}

export function unsupportedScreen(): HTMLElement {
  return screen('unsupported',
    head('Este navegador não serve'),
    h('p', { class: 'lead' }, 'Ele não tem a criptografia ou o armazenamento de que o tether precisa para guardar a chave deste aparelho com segurança.'),
  )
}

export function retryText(s: number | undefined): string {
  return s === undefined || s <= 0 ? 'Tentando agora…' : `Tento de novo em ${s} s.`
}

// ---- presence: the offer to protect this device, its state, and the unlock -------------------------------------

/** Where this device stands on presence. `offer` lives only while the pairing session still accepts the registration. */
export type Guard =
  | { s: 'offer'; fail?: PresenceFail; said?: BrowserSaid }
  | { s: 'registering' }
  | { s: 'protected' }
  | { s: 'read-only'; fail?: PresenceFail; said?: BrowserSaid }

/** The session asked for presence before it lets the list through (status "trancado"). */
export interface Lock { busy?: 'lock' | 'code'; fail?: PresenceFail }

/** One line under the house's name: writes after a proof, or read only. */
function guardState(g: Guard): HTMLElement {
  const on = g.s === 'protected'
  return h('p', { class: 'guard-state', 'data-guard': on ? 'protected' : 'read-only' },
    h('span', { class: `dot ${on ? 'dot--ok' : 'dot--warn'}`, 'aria-hidden': 'true' }),
    h('span', {}, on ? 'Protegido: escreve depois de liberar a edição' : 'Só leitura: este aparelho só vê, não escreve'))
}

/** The discreet line with what the browser said, for the photo that diagnoses: nothing secret in it. */
const saidLine = (s: BrowserSaid | undefined): HTMLElement | undefined => {
  const t = diagLine(s)
  return t ? h('p', { class: 'fine guard-said', 'data-guard-said': '' }, t) : undefined
}

function guardPanel(g: Guard, onProtect: () => void, onSkip?: () => void, coded = false, device: EntryDevice = deviceOfPage()): HTMLElement | undefined {
  if (g.s !== 'offer' && g.s !== 'registering') {
    if (g.s !== 'read-only') return undefined
    // A device that only reads is never mute: why, and what to do.
    return h('section', { class: 'panel', 'data-panel': 'read-only' },
      notice('warn', g.fail && g.fail !== 'too-late' ? registerFailText(g.fail, device) : readOnlyWhy(device)),
      g.fail === 'too-late' ? h('p', { class: 'fine' }, readOnlyWhy(device)) : undefined,
      saidLine(g.said))
  }
  const busy = g.s === 'registering'
  const words = bioWords(device)
  const b = button(busy ? 'Esperando o aparelho…' : g.s === 'offer' && g.fail ? 'Tente de novo' : words.protect, onProtect)
  b.id = 'guard-protect'
  if (busy) { b.disabled = true; b.setAttribute('aria-busy', 'true') }
  const skip = !busy && onSkip ? button('Agora não', onSkip, 'quiet') : undefined
  if (skip) skip.id = 'guard-skip'
  return h('section', { class: 'panel', 'data-panel': 'guard', 'aria-labelledby': 'guard-title' },
    h('h2', { id: 'guard-title', class: 'panel-title' }, coded ? 'Quer liberar também com PIN, digital ou rosto?' : 'Proteger com PIN, digital ou rosto'),
    h('p', { class: 'lead' }, coded ? 'O código do autenticador já libera a edição aqui. Este é outro jeito, que só dá para registrar agora, logo depois de parear.' : 'Sem isso, este aparelho só vê: não fala, não responde e não aprova nada em seu nome.'),
    g.s === 'offer' && g.fail && notice('warn', registerFailText(g.fail, device)),
    b,
    skip,
    h('p', { class: 'fine' }, `Basta confirmar ${words.with}. Isso fica neste aparelho; a máquina recebe só a prova de que foi você.`),
    g.s === 'offer' && g.fail ? saidLine(g.said) : undefined,
  )
}

/** The unlock of a locked session: only the ways that serve now (unlock-view.ts). */
function lockPanel(l: Lock, ways: WaysView | undefined, on: { lock(): void; code(code: string): void; again(): void }, device: EntryDevice = deviceOfPage()): HTMLElement {
  const offer = ways && offerOf(ways)
  return h('section', { class: 'panel', 'data-panel': 'lock', 'aria-labelledby': 'lock-title' },
    h('h2', { id: 'lock-title', class: 'panel-title' }, UNLOCK_TITLE),
    offer && !offer.none && h('p', { class: 'lead' }, 'Este aparelho está trancado. Confirme que é você para ver a casa e escrever.'),
    ...unlockParts({ offer, ...(l.fail ? { fail: l.fail } : {}), ...(l.busy ? { busy: l.busy } : {}), device, now: Date.now(), onLock: on.lock, onCode: on.code, onAgain: on.again }),
  )
}

export function listScreen(o: {
  list: WaitingList; nowMs: number; houseName: string; notice?: string; problem?: string
  guard: Guard; lock?: Lock; onProtect: () => void
  /** The ways of this device as the PC said them last; the unlock offers only these. */
  ways?: WaysView
  onUnlock: (code?: string) => void
  /** The ways are read again. */
  onWays: () => void
  /** "Agora não" on the offer to protect: the device stays reading only and goes on to the Regency. */
  onSkip?: () => void
  /** "Sair deste aparelho" (sign-out.ts): also here, so a device that cannot unlock can still leave. */
  onSignOut?: () => void
  /** Only this device: its protection and its unlock, never who waits (the page that only pairs). */
  deviceOnly?: boolean
}): HTMLElement {
  const where = o.deviceOnly ? (o.houseName ? `Pareado com ${o.houseName}` : 'Pareado') : o.houseName ? `Conectado a ${o.houseName}` : 'Conectado'
  const items = o.list.items.map((w) =>
    h('li', { class: 'waiting-item', 'data-id': w.id, 'data-since': String(w.sinceMs) },
      h('span', { class: 'wi-name' }, w.name),
      h('span', { class: 'wi-meta' }, h('span', { class: 'wi-kind' }, kindLabel(w.kind)), h('span', { class: 'wi-sep', 'aria-hidden': 'true' }, '·'), h('span', { class: 'wi-since' }, waitedFor(w.sinceMs, o.nowMs))),
    ))
  const body: Child = o.lock
    ? lockPanel(o.lock, o.ways, { lock: () => o.onUnlock(), code: o.onUnlock, again: o.onWays })
    : o.problem
    ? notice('warn', o.problem)
    : o.deviceOnly
    ? undefined
    : items.length === 0
      ? h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, 'Ninguém espera você agora.'), h('p', { class: 'fine' }, 'Quando um agente pedir a sua atenção, ele aparece aqui.'))
      : h('ul', { class: 'waiting', 'aria-live': 'polite' }, ...items)
  const coded = o.ways?.code.state === 'ready'
  // Locked, the panel says what this device can do now; "só leitura" beside it would say another thing.
  const guard = o.lock && o.guard.s === 'read-only' ? undefined : o.guard
  const offer = guard && guardPanel(guard, o.onProtect, o.onSkip, coded)
  return screen('list',
    h('header', { class: 'screen-head list-head' },
      h('h1', {}, o.deviceOnly ? 'Este aparelho' : 'Esperam você'),
      h('p', { class: 'meta' }, h('span', { class: 'dot dot--ok', 'aria-hidden': 'true' }), h('span', { class: 'meta-text' }, where)),
      guard && guard.s !== 'offer' && guard.s !== 'registering' && guardState(guard),
    ),
    o.notice && notice('ok', o.notice),
    ...(coded && o.lock ? [body, offer] : [offer, body]),
    !o.deviceOnly && o.list.more > 0 && h('p', { class: 'fine more' }, `e mais ${o.list.more} esperando`),
    // The offer ended without a registration: the panel above says why, and this is the way on.
    o.deviceOnly && o.guard.s === 'read-only' && o.onSkip && button('Continuar', o.onSkip),
    o.onSignOut && button(SIGN_OUT_TEXT.action, o.onSignOut, 'quiet'),
  )
}
