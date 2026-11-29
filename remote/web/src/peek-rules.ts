// Peeking at a terminal from afar (RR6), the pure rules of the web's screen: who may peek and type (the device's scopes),
// which pane offers its terminal, the scale that fits the PTY's real size into the place it is drawn in (the device never
// resizes the machine's terminal), the pinch's zoom, when the device acknowledges what it DREW (fio-spec 19 V2), the queue of
// numbered keys (one message on its way at a time, its number kept across a resend, V8), the cut of a paste into messages of
// at most PEEK_INPUT_MAX_BYTES, the keys of the phone's strip, and the person's sentence for every close and refusal (never
// the code). No DOM, no session: peek.ts holds the flow, peek-view.ts draws.
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import { LAST_ANSWER_MAX_CHARS, PEEK_ACK_AFTER_MS, PEEK_ACK_EVERY_BYTES, PEEK_INPUT_MAX_BYTES, PEEK_SEQ_MAX } from '../../../src/remote/peek.ts'
import { RES_STATUS } from '../../../src/remote/index.ts'

// ---------------------------------------------------------------- who may peek and type

/** Seeing a terminal (`peek:terminal:read`) and typing in it (`peek:terminal:write`, under the elevation window). */
/** `browser`: the photo of a browser tab (RR6, fio-spec 21; the scope `peek:browser`). */
export interface PeekCaps { read: boolean; write: boolean; browser: boolean }
export const NO_PEEK: PeekCaps = { read: false, write: false, browser: false }

/** A device without a presence credential peeks at nothing (E-8: the portal refuses every `peek:*` line to it). */
export function peekCapsOf(scopes: readonly unknown[], credential: boolean): PeekCaps {
  if (!credential) return NO_PEEK
  const read = scopes.includes('peek:terminal:read')
  return { read, write: read && scopes.includes('peek:terminal:write'), browser: scopes.includes('peek:browser') }
}

/** A pane of the tree as the entry needs it. */
export interface PeekPaneFacts { type: string; asleep: boolean; exited: boolean }

/** A slot's pane (an agent's or a shell's) with a process in it offers its terminal; a sleeping, ended or other pane does not. */
export const offersTerminal = (p: PeekPaneFacts, caps: PeekCaps): boolean => caps.read && p.type === 'terminal' && !p.asleep && !p.exited

/**
 * How keys reach the terminal: the phone (and any screen of fingers) types in a line of text with a strip of keys, since its
 * virtual keyboard does not speak well with a terminal; a screen with a physical keyboard types straight into it; the TV only
 * sees.
 */
export type InputForm = 'line' | 'direct' | 'none'
export function inputFormOf(tier: Tier, coarse: boolean): InputForm {
  if (tier === 'wide') return 'none'
  return tier === 'mobile' || coarse ? 'line' : 'direct'
}

// ---------------------------------------------------------------- the scale

export interface Size { w: number; h: number }

/** The most the terminal is drawn bigger than its own pixels: 1.5 on a phone, a tablet or a desk; 3 on the TV, read from the sofa. */
const SCALE_MAX: Readonly<Record<Tier, number>> = { mobile: 1.5, tablet: 1.5, desktop: 1.5, wide: 3 }
const SCALE_MIN = 0.1

/**
 * The scale the terminal is drawn at, its real size (the PTY's columns and rows, in this device's pixels at its font) into
 * the box it has. The phone fits the width (the lines read across; the rows scroll); the other sizes fit it whole.
 */
export function fitScale(term: Size, box: Size, tier: Tier, view: PhoneView = 'all', row = 0): number {
  if (!(term.w > 0 && term.h > 0 && box.w > 0 && box.h > 0)) return 1
  const across = box.w / term.w
  // The phone's "Ampliar": a row is never drawn lower than READ_ROW_PX (the width then scrolls); only where it is the phone.
  const s = tier === 'mobile' ? (view === 'read' && row > 0 ? Math.max(across, READ_ROW_PX / row) : across) : Math.min(across, box.h / term.h)
  return Math.min(SCALE_MAX[tier], Math.max(SCALE_MIN, s))
}

/**
 * The phone's two ways of seeing a terminal: `read` opens with letters that can be read (a row of at least READ_ROW_PX, the
 * view anchored at the foot and the left, where the prompt is, the width moved by a finger) and `all` fits the width whole
 * (a 100-column terminal is then ~4 px a letter). One button of the head toggles them; the tablet, the desk and the TV have
 * no such choice.
 */
export type PhoneView = 'read' | 'all'
export const READ_ROW_PX = 11

/** Whether "Ampliar" and "Ver tudo" differ here: the fitted width is already legible when the terminal is narrow. */
export function viewsDiffer(term: Size, box: Size, row: number): boolean {
  return fitScale(term, box, 'mobile', 'read', row) - fitScale(term, box, 'mobile', 'all') > 0.02
}

/** The words of the toggle: it names what a press does. */
export const VIEW_TEXT = { all: 'Ver tudo', read: 'Ampliar', allTip: 'Mostrar o terminal inteiro na largura da tela', readTip: 'Ampliar as letras: arraste para os lados' } as const

/** The phone's pinch: from the fitted size (1) up to four times it. */
export const ZOOM_MAX = 4
export function pinchZoom(z0: number, d0: number, d1: number): number {
  if (!(d0 > 0 && d1 > 0)) return z0
  return Math.min(ZOOM_MAX, Math.max(1, z0 * (d1 / d0)))
}

/**
 * The scroll that keeps the point under the fingers where it is while the zoom changes from `s0` to `s1`: `at` is the point
 * in the box, `scroll` the box's scroll before.
 */
export function anchoredScroll(scroll: number, at: number, s0: number, s1: number): number {
  return Math.max(0, ((scroll + at) / s0) * s1 - at)
}

// ---------------------------------------------------------------- the acknowledgement of what was drawn

/** Two acknowledgements of one stream are at least this far apart (the portal closes a stream above 64 a second). */
export const ACK_GAP_MS = 25
/** What was drawn and not yet acknowledged goes within this (fio-spec 19 V2 says 250 ms: a margin for the timer). */
const ACK_WITHIN_MS = PEEK_ACK_AFTER_MS - 50

/**
 * The bytes a stream DREW (the terminal's write callback, never what merely arrived) and what was acknowledged. The total
 * acknowledged counts from the stream's open, modulo 2^32 (encodePeekAck): at least every PEEK_ACK_EVERY_BYTES drawn, and
 * within PEEK_ACK_AFTER_MS of drawing anything not yet acknowledged.
 */
export class AckMeter {
  drawn = 0
  acked = 0
  #lastAt = Number.NEGATIVE_INFINITY
  #firstAt: number | undefined

  draw(n: number, now: number): void {
    if (n <= 0) return
    this.drawn += n
    this.#firstAt ??= now
  }

  /** In how many ms the next acknowledgement goes (0: now), or undefined when everything drawn was acknowledged. */
  due(now: number): number | undefined {
    if (this.drawn === this.acked) return undefined
    const gap = Math.max(0, this.#lastAt + ACK_GAP_MS - now)
    if (this.drawn - this.acked >= PEEK_ACK_EVERY_BYTES) return gap
    return Math.max(gap, (this.#firstAt ?? now) + ACK_WITHIN_MS - now)
  }

  /** The acknowledgement goes now: the total it carries. */
  sent(now: number): number {
    this.acked = this.drawn
    this.#lastAt = now
    this.#firstAt = undefined
    return this.drawn >>> 0
  }
}

// ---------------------------------------------------------------- the keys

/** One message of keys: its number in the terminal session, the keys, and when the first of them was typed. */
export interface KeyBatch { seq: number; data: string; since: number }

/** A paste larger than this is refused before anything goes (the portal takes 256 KiB of keys a minute). */
export const PASTE_MAX_BYTES = 256 * 1024
/** A batch the house may not have taken goes again after a reconnection only this young; older, it is let go and said. */
export const RESEND_FRESH_MS = 10_000

const enc = new TextEncoder()
const utf8Len = (s: string): number => enc.encode(s).length

/** The text with every surrogate that has no pair written as U+FFFD (the portal refuses one: it has no UTF-8). */
export function wellFormed(s: string): string {
  let out = ''
  let from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0xd800 || c > 0xdfff) continue
    const next = s.charCodeAt(i + 1)
    if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) { i++; continue }
    out += `${s.slice(from, i)}�`
    from = i + 1
  }
  return from === 0 ? s : out + s.slice(from)
}

/** The head of `s` with at most `max` bytes of UTF-8, cut between characters (never inside a pair), and the rest. */
export function cutUtf8(s: string, max: number = PEEK_INPUT_MAX_BYTES): [string, string] {
  let bytes = 0
  let i = 0
  while (i < s.length) {
    const c = s.charCodeAt(i)
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < s.length
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : pair ? 4 : 3
    if (bytes + n > max) break
    bytes += n
    i += pair ? 2 : 1
  }
  return [s.slice(0, i), s.slice(i)]
}

/** A paste cut into the messages it goes in, in order, each of at most `max` bytes of UTF-8. */
export function pasteSlices(s: string, max: number = PEEK_INPUT_MAX_BYTES): string[] {
  const out: string[] = []
  let rest = wellFormed(s)
  while (rest !== '') {
    const [head, tail] = cutUtf8(rest, max)
    if (head === '') break
    out.push(head)
    rest = tail
  }
  return out
}

/**
 * The keys of one terminal session, numbered from 1 (fio-spec 19 V8). One message is on its way at a time and keeps its
 * number until the house answers it: a resend (after a cut, a refused presence, `slow-down`) is the SAME message. What is typed
 * meanwhile gathers and goes in the next one (the screen joins its keys, V11).
 */
export class KeyQueue {
  /** The last number the house said it took. */
  accepted: number
  #flight: KeyBatch | undefined
  #pending = ''
  #pendingBytes = 0
  #since: number | undefined

  constructor(accepted = 0) { this.accepted = accepted }

  get flight(): KeyBatch | undefined { return this.#flight }
  /** Keys typed and not yet in a message. */
  get pending(): string { return this.#pending }
  get idle(): boolean { return this.#flight === undefined && this.#pending === '' }

  /** Keys typed. False: the paste is too big and nothing of it is kept. */
  type(data: string, now: number): boolean {
    const d = wellFormed(data)
    if (d === '') return true
    const n = utf8Len(d)
    if (this.#pendingBytes + n > PASTE_MAX_BYTES) return false
    this.#pending += d
    this.#pendingBytes += n
    this.#since ??= now
    return true
  }

  /** The next message to send, or undefined while one is on its way or nothing waits. */
  take(): KeyBatch | undefined {
    if (this.#flight || this.#pending === '') return undefined
    const [head, rest] = cutUtf8(this.#pending)
    if (head === '') return undefined
    const seq = this.accepted >= PEEK_SEQ_MAX ? PEEK_SEQ_MAX : this.accepted + 1
    this.#flight = { seq, data: head, since: this.#since ?? 0 }
    this.#pending = rest
    this.#pendingBytes = utf8Len(rest)
    if (rest === '') this.#since = undefined
    return this.#flight
  }

  /** The house took `seq`. */
  ok(seq: number): void {
    if (this.#flight && seq >= this.#flight.seq) this.#flight = undefined
    if (seq > this.accepted) this.accepted = seq
  }

  /**
   * The house says the last number it took (a reopened terminal session's `seq`, or `out-of-order`'s `expect` minus one). The
   * message on its way was taken when its number is within it; else it goes again with the next number, but only while it is
   * young: older, it and what gathered after it are let go (`dropped`, with when the first of them was typed, to say so).
   */
  rebase(accepted: number, now: number): { do: 'none' } | { do: 'resend' } | { do: 'dropped'; since: number } {
    if (this.#flight && accepted >= this.#flight.seq) this.#flight = undefined
    this.accepted = accepted
    if (!this.#flight) return { do: 'none' }
    const since = this.#flight.since
    if (now - since > RESEND_FRESH_MS) {
      this.clear()
      return { do: 'dropped', since }
    }
    this.#flight = { ...this.#flight, seq: accepted + 1 }
    return { do: 'resend' }
  }

  /** Everything not yet taken by the house is let go (typing stopped, the biometrics was refused). */
  clear(): void {
    this.#flight = undefined
    this.#pending = ''
    this.#pendingBytes = 0
    this.#since = undefined
  }

  /** What gathered and was not sent is let go; the message on its way finishes. */
  dropPending(): void {
    this.#pending = ''
    this.#pendingBytes = 0
    this.#since = undefined
  }
}

/** Between two messages of keys at least this (the portal takes 600 a minute; the screen joins the keys of 100 ms). */
export const KEY_GAP_MS = 110
/** `slow-down` on the keys: the same message goes again after this, and twice as long each time up to SLOW_MAX_MS. */
export const SLOW_MS = 1_000
export const SLOW_MAX_MS = 8_000

// ---------------------------------------------------------------- the strip of keys (the phone)

export type StripKey = 'esc' | 'tab' | 'ctrl-c' | 'left' | 'up' | 'down' | 'right' | 'enter'
export const STRIP: readonly { key: StripKey; label: string; name: string }[] = [
  { key: 'esc', label: 'Esc', name: 'Esc' },
  { key: 'tab', label: 'Tab', name: 'Tab' },
  { key: 'ctrl-c', label: 'Ctrl+C', name: 'Ctrl+C (interromper)' },
  { key: 'left', label: '←', name: 'Seta para a esquerda' },
  { key: 'up', label: '↑', name: 'Seta para cima' },
  { key: 'down', label: '↓', name: 'Seta para baixo' },
  { key: 'right', label: '→', name: 'Seta para a direita' },
  { key: 'enter', label: 'Enter', name: 'Enter' },
]

/** The bytes a key is to the terminal; the arrows follow its cursor mode (an application asks for `ESC O`, a shell `ESC [`). */
export function keyBytes(key: StripKey, appCursor: boolean): string {
  const arrow = (c: string): string => `\x1b${appCursor ? 'O' : '['}${c}`
  switch (key) {
    case 'esc': return '\x1b'
    case 'tab': return '\t'
    case 'ctrl-c': return '\x03'
    case 'up': return arrow('A')
    case 'down': return arrow('B')
    case 'right': return arrow('C')
    case 'left': return arrow('D')
    case 'enter': return '\r'
  }
}

/**
 * What xterm may hand to the PTY while typing straight into a scaled screen: its mouse reports (X10 `CSI M`+3, SGR 1006
 * and SGR-pixels 1016 `CSI < b;x;y M/m`, URXVT 1015 `CSI b;x;y M`) and focus reports (1004 `CSI I`/`CSI O`) are dropped,
 * because their coordinates are measured on a scaled screen and a click meant to look would click a TUI. Everything else
 * passes untouched. A bracketed paste is kept whole (what was pasted is the person's text, escapes and all). `SS3 O`
 * (F1-F4) and Alt+O/Alt+I (`ESC O`, `ESC I`) have no `[` and never match; only the odd `Alt+[` then `I`/`O` in one chunk would.
 */
const TERMINAL_REPORTS = /\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[\d+;\d+;\d+M|\x1b\[M[\s\S]{3}|\x1b\[[IO]/g
export function withoutTerminalReports(data: string): string {
  return data.replace(TERMINAL_REPORTS, m => (m.startsWith('\x1b[200~') ? m : ''))
}

/** A line typed on the phone, as the terminal takes it: its text, then Enter. */
export const lineBytes = (text: string): string => `${text}\r`

/**
 * The phone's "Senha" switch (a `sudo`/`ssh` prompt does not echo, but the line would show it and the keyboard learn it):
 * on, the field is a password field (no echo, anonymous keyboard); one send brings it back to text. The bytes sent are
 * the same either way (`lineBytes`).
 */
export const secretLineType = (secret: boolean): 'text' | 'password' => (secret ? 'password' : 'text')

/** What the switch is after the person touches it. */
export const toggleSecretLine = (secret: boolean): boolean => !secret

/** Whether the field must be emptied when the switch changes: leaving password mode (other than by a send) would show the secret in clear. */
export const clearsOnSecretOff = (before: boolean, after: boolean): boolean => before && !after

/** What the switch is after a send: a line that went ends the secret; a line the run refused keeps it, for another try. */
export const secretAfterSend = (secret: boolean, sent: boolean): boolean => (sent ? false : secret)

/** What one chunk of keys typed straight in does while "Senha" holds them (`SecretKeys.feed`). */
export interface SecretFeed {
  /** Still holding; the Enter came (`send` is the whole secret and its Enter, for one request); or dropped (Esc, Ctrl+C). */
  end: 'holding' | 'enter' | 'dropped'
  send?: string
  /** The keys after the end, typed as usual. */
  rest: string
}

/**
 * "Senha" typing straight into the terminal (a physical keyboard): the keys stay on the device until Enter and then go in
 * ONE request, so whoever sees the relay or the network sees neither the count of keys nor the gaps between them (the
 * classic keystroke-timing attack, Song/Wagner/Tian 2001). The secret lives only in this private field: never in the DOM,
 * a log, storage or an attribute. Backspace drops the last character; Esc drops it all; Ctrl+C drops it all and goes on
 * to the terminal (the program's own way out). Arrows and other escapes are not part of a secret and are ignored; a
 * bracketed paste adds its text (without line breaks); other control keys are ignored.
 */
export class SecretKeys {
  #held = ''

  feed(data: string): SecretFeed {
    let i = 0
    while (i < data.length) {
      const c = data[i]!
      if (c === '\r') return { end: 'enter', send: `${this.#held}\r`, rest: data.slice(i + 1) }
      if (c === '\x03') return { end: 'dropped', rest: data.slice(i) }
      if (c === '\x7f' || c === '\b') { this.#held = Array.from(this.#held).slice(0, -1).join(''); i++; continue }
      if (c === '\x1b') {
        if (data.startsWith('\x1b[200~', i)) {
          const close = data.indexOf('\x1b[201~', i + 6)
          const stop = close < 0 ? data.length : close
          this.#held += data.slice(i + 6, stop).replace(/[\r\n]/g, '')
          i = close < 0 ? data.length : close + 6
          continue
        }
        const n = data[i + 1]
        if (n === undefined) return { end: 'dropped', rest: '' }
        if (n === '[') {
          let j = i + 2
          while (j < data.length && !(data.charCodeAt(j) >= 0x40 && data.charCodeAt(j) <= 0x7e)) j++
          i = j + 1
        } else if (n === 'O') i += 3
        else i += 1 + (data.codePointAt(i + 1)! > 0xffff ? 2 : 1)
        continue
      }
      const cp = data.codePointAt(i)!
      const w = cp > 0xffff ? 2 : 1
      if (cp >= 0x20) this.#held += data.slice(i, i + w)
      i += w
    }
    return { end: 'holding', rest: '' }
  }

  /** Forget the secret (sent, dropped, or the typing ended). */
  clear(): void { this.#held = '' }
}

/**
 * Keys typed straight into the terminal, through "Senha" when it is on: off, they go as they come; on, they are held and
 * the Enter sends the secret and its Enter in one `type`. A send ends "Senha" (as the line's does); a refused one keeps it
 * and the secret, for another Enter, and drops what came after. Esc or Ctrl+C end it with nothing sent. Returns the switch.
 */
export function typeStraightIn(keys: string, secret: boolean, held: SecretKeys, type: (bytes: string) => boolean): boolean {
  if (!secret) { if (keys) type(keys); return false }
  const f = held.feed(keys)
  if (f.end === 'holding') return true
  if (f.end === 'enter') {
    const sent = type(f.send!)
    if (!sent) return secretAfterSend(true, false)
    held.clear()
  } else held.clear()
  return typeStraightIn(f.rest, false, held, type)
}

/**
 * The last line of the screen reads as a password prompt: it ends in `:` (and maybe spaces) after a word such as
 * password, passphrase, senha, PIN or `[sudo]`, in any case. Only a hint (the "Senha" button stands out); the person decides.
 */
const SECRET_PROMPT = /(?:\b(?:password|passphrase|senha|pin)\b|\[sudo\]).*:\s*$/iu
export const looksLikeSecretPrompt = (line: string): boolean => SECRET_PROMPT.test(line)

// ---------------------------------------------------------------- the person's words

export const PEEK_TEXT = {
  secret: 'Senha',
  secretTip: 'Digitar uma senha: o texto não aparece e o teclado não a aprende. Vale para um envio.',
  secretDirectTip: 'Digitar uma senha: as teclas ficam neste aparelho e vão juntas no Enter. Esc desiste.',
  /** While "Senha" holds the keys typed straight in: no length, no dot per character. */
  secretHolding: 'Digitando a senha… Enter envia, Esc desiste.',
  back: 'Voltar',
  type: 'Digitar',
  typeTip: 'Digitar nesta guia de longe: pede a biometria deste aparelho',
  asking: 'Confirme com a biometria deste aparelho…',
  typing: 'Você está digitando de longe nesta guia',
  stop: 'Parar de digitar',
  again: 'Espiar de novo',
  opening: 'Abrindo o terminal…',
  waiting: 'A conexão caiu. O terminal volta quando a máquina responder.',
  line: 'Digite aqui',
  send: 'Enviar',
  readOnly: 'Só ver: daqui não se digita.',
  /** The record of a process (fio-spec 20). */
  procOpening: 'Abrindo o registro…',
  procGone: 'Este processo não existe mais na máquina.',
  procTitle: 'Registro',
  tooBig: 'O texto colado passa de 256 KiB: nada foi enviado.',
  keys: 'Teclas',
} as const

/** What the person reads when the house closed the peek, and whether "Espiar de novo" makes sense then. */
export function closedWords(why: string): { text: string; again: boolean } {
  switch (why) {
    case 'locked': return { text: 'O aparelho trancou. Destranque para espiar de novo.', again: false }
    case 'scope': return { text: 'Este aparelho não tem mais permissão para espiar terminais.', again: false }
    case 'ended': return { text: 'O processo desta guia terminou.', again: false }
    case 'stalled': return { text: 'A tela deixou de acompanhar o terminal (conexão lenta) e o espiar fechou.', again: true }
    case 'replaced': return { text: 'Este terminal foi aberto em outra janela.', again: true }
    case 'gone': return { text: 'O tether na máquina deixou de responder por esta guia.', again: true }
    case 'protocol': return { text: 'A conexão com o terminal se desfez.', again: true }
    default: return { text: 'O espiar fechou.', again: true }
  }
}

const errorOf = (body: Record<string, unknown>): string | undefined => (typeof body.error === 'string' && /^[a-z][a-z-]{0,31}$/.test(body.error) ? body.error : undefined)

/** Why an open was refused, in the person's words, and whether trying again makes sense. `locked`: the session asks for presence. */
export function openRefusal(r: { status: number; body: Record<string, unknown> }, source: 'term' | 'proc' = 'term'): { code: string; text: string; again: boolean } {
  const base = terminalRefusal(r)
  if (source !== 'proc') return base
  // The record of a process (fio-spec 20): the same refusals, in its words.
  if (r.status === RES_STATUS.notFound) return { ...base, text: PEEK_TEXT.procGone }
  if (r.status === RES_STATUS.noScope) return { ...base, text: 'Este aparelho não tem permissão para espiar.' }
  if (r.status === RES_STATUS.limit && base.code === 'too-many') return { ...base, text: 'Já há coisas demais sendo espiadas de longe agora (duas por aparelho). Feche uma e tente de novo.' }
  if (r.status === RES_STATUS.failed && base.code === 'refused') return { ...base, text: 'A máquina não abriu este registro.' }
  return base
}

function terminalRefusal(r: { status: number; body: Record<string, unknown> }): { code: string; text: string; again: boolean } {
  const code = errorOf(r.body)
  switch (r.status) {
    case RES_STATUS.locked: return { code: 'locked', text: closedWords('locked').text, again: false }
    case RES_STATUS.noScope: return { code: 'no-scope', text: 'Este aparelho não tem permissão para espiar terminais.', again: false }
    case RES_STATUS.notFound: return { code: code ?? 'unknown-slot', text: 'Esta guia não existe mais na máquina.', again: false }
    case RES_STATUS.limit:
      return code === 'too-many'
        ? { code, text: 'Já há terminais demais sendo espiados de longe agora (dois por aparelho). Feche um e tente de novo.', again: true }
        : { code: code ?? 'slow-down', text: 'Pedidos demais em seguida. Espere um pouco e tente de novo.', again: true }
    case RES_STATUS.failed:
      if (code === 'not-running') return { code, text: 'Nada está rodando nesta guia agora.', again: false }
      if (code === 'timeout') return { code, text: 'A máquina não respondeu a tempo.', again: true }
      return { code: code ?? 'refused', text: 'A máquina não abriu este terminal.', again: true }
    case RES_STATUS.badRequest: return { code: code ?? 'bad-request', text: 'A máquina não entendeu o pedido.', again: false }
    default: return { code: code ?? 'refused', text: 'A máquina não abriu este terminal.', again: true }
  }
}

// ---------------------------------------------------------------- an agent's last answer (RR6 6.4, fio-spec 20)

/** What "Última resposta" shows: the text (plain: drawn with `textContent`, never as markup), or a sentence. */
export type AnswerView =
  | { kind: 'text'; text: string; notes: string[]; at?: string }
  | { kind: 'none'; text: string }
  | { kind: 'error'; text: string }

export const ANSWER_TEXT = {
  title: 'Última resposta',
  loading: 'Buscando a resposta…',
  none: 'Este agente ainda não respondeu.',
  stale: 'Esta resposta é de antes de você interromper o agente.',
  cut: '…cortado: a resposta inteira está na máquina.',
  close: 'Fechar',
  failed: 'Não consegui ler a resposta agora. Tente de novo em instantes.',
} as const

/** The reading's outcome (manage.ts `read`) as the person sees it. Every sentence is ours; the text is the house's, clipped again here. */
export function answerView(r: { ok: true; body: Record<string, unknown> } | { ok: false; code: string }): AnswerView {
  if (!r.ok) {
    switch (r.code) {
      case 'locked': return { kind: 'error', text: closedWords('locked').text }
      case 'no-scope': return { kind: 'error', text: 'Este aparelho não tem permissão para espiar.' }
      default: return { kind: 'error', text: ANSWER_TEXT.failed }
    }
  }
  const b = r.body
  if (b.none === true || typeof b.text !== 'string' || b.text.trim() === '') return { kind: 'none', text: ANSWER_TEXT.none }
  const text = b.text.length > LAST_ANSWER_MAX_CHARS ? b.text.slice(0, LAST_ANSWER_MAX_CHARS) : b.text
  const notes: string[] = []
  if (b.stale === true) notes.push(ANSWER_TEXT.stale)
  if (b.cut === true || text.length < b.text.length) notes.push(ANSWER_TEXT.cut)
  return { kind: 'text', text, notes, ...(typeof b.at === 'string' ? { at: b.at } : {}) }
}

const two = (n: number): string => String(n).padStart(2, '0')
/** "14:32:05", on this device's clock. */
export const clockSecondsOf = (ms: number): string => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}` }

/** The keys of a batch the house may not have taken were let go (fio-spec 19 V8): said with when they were typed. */
export const droppedWords = (since: number): string => `O que você digitou depois de ${clockSecondsOf(since)} pode não ter chegado.`
