// The Hands conductor (tether for agents, contract 5.3): only what is the engine's; `type`, `keys` and `read` are absent and fall
// to the terminal conductor. Every byte goes through `ctx.write` / `ctx.keys` (the gate). The Hands is the Soul's client with
// another name: same composer keys (a line = text, 130 ms, `\r`; several lines = a bracketed paste then `\r`; `esc` interrupts)
// and the same permission card, whose digit acts with no Enter. What differs is in screen.ts. Nothing here was run against a real
// Hands: every act is `proven: false` until a capture proves it.
// The last answer is not read: the Hands' sessions live on the server (src/agents/hands.ts), there is no local session file.
import type { SlotState } from '../../src/daemon/protocol.ts'
import { ConductError, type Conductor, type ConductorContext, type ConductorTarget, type Detected, type Proven } from '../for-agents/conductor-api.ts'
import { readHandsScreen, type CardSeen, type ParsedOption, type Seen } from './screen.ts'

export const HANDS_CONDUCTOR_ID = 'hands'

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const CTRL_U = '\x15'
const ENTER_DELAY_MS = 130
const BOOT_MAX_MS = 90_000
const BOOT_POLL_MS = 300
const INTERRUPT_POLL_MS = 250
const INTERRUPT_MAX_MS = 6000
/** "Yes, and don’t ask again for: …" and "Yes, allow all edits … during this session": what `answer always` means on a card. */
const ALWAYS_LABEL = /^Yes, (?:and don.t ask again|allow all\b|allow reading)/i

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const asConduct = (e: unknown): e is ConductError => e instanceof ConductError

async function seeScreen(ctx: ConductorContext): Promise<Seen> {
  return readHandsScreen((await ctx.screen()).screen)
}

const hasCard = (s: Seen): s is CardSeen => s.kind === 'permission' || s.kind === 'question'

/** A card or a dialog on the screen takes digits as answers: nothing is typed over it. */
function refuseOverCard(s: Seen, what: string): void {
  if (s.kind === 'permission' || s.kind === 'question' || s.kind === 'dialog') {
    throw new ConductError('busy', `há um pedido na tela desta guia (${s.card.title || s.kind}): responda com \`answer\` antes de ${what}`)
  }
}

/** The text of one line, or the lines as a bracketed paste; the escape characters of the text never reach the terminal. */
export function sendChunks(text: string): { data: string; waitMs?: number }[] {
  const clean = text.replace(/\x1b/g, '').replace(/\r\n?/g, '\n').replace(/\n$/, '')
  if (clean.trim() === '') throw new ConductError('bad-request', 'send: texto vazio')
  const lines = clean.split('\n')
  if (lines.length === 1) return [{ data: clean }, { data: '\r', waitMs: ENTER_DELAY_MS }]
  return [{ data: `${PASTE_START}${lines.join('\r')}${PASTE_END}` }, { data: '\r', waitMs: ENTER_DELAY_MS }]
}

/** The digit an `answer` choice means on this card: the No is found by its label (it is `2.` or `3.`), never by its place. */
export function digitFor(seen: CardSeen, choice: string): string {
  const options: ParsedOption[] = seen.options
  if (/^[1-9][0-9]*$/.test(choice)) {
    if (!options.some((o) => o.n === Number(choice))) throw new ConductError('bad-request', `não há a opção ${choice} neste pedido`)
    return choice
  }
  if (seen.kind === 'permission') {
    const hit = choice === 'always' ? options.find((o) => o.role === 'yes' && ALWAYS_LABEL.test(o.label)) : options.find((o) => o.role === choice)
    if (!hit || hit.n === undefined) {
      if (choice === 'always') throw new ConductError('unsupported', 'este pedido não oferece "sempre permitir"')
      const names = options.map((o) => o.role).filter((r) => r !== undefined)
      throw new ConductError('bad-request', `este pedido não tem a opção ${choice}; aceita: ${[...names, ...options.map((o) => String(o.n))].join(', ')}`)
    }
    return String(hit.n)
  }
  throw new ConductError('bad-request', 'pergunta: responda com o número da opção')
}

export const handsConductor: Conductor = {
  id: HANDS_CONDUCTOR_ID,
  match: (t: ConductorTarget) => (t.type === 'terminal' && t.slot?.kind === 'hands' ? 10 : undefined),
  capabilities: [
    { id: 'send', label: 'Enviar texto digitado' },
    { id: 'interrupt', label: 'Interromper' },
    { id: 'answer', label: 'Responder permissão' },
    { id: 'command', label: 'Comandos de barra' },
  ],
  watch: true,

  launchArgs(req): Proven<string[]> {
    const args: string[] = []
    if (req.model) args.push('--model', req.model)
    if (req.effort) args.push('--effort', req.effort)
    return { value: args, proven: false }
  },

  /**
   * Waits for the composer. The host choice is the person's, always. The bypass warning is accepted only on a guia the person
   * launched with permissions released (`slot.unsafe`): Down then Enter (the refusal is the first row, so a miss lands on a
   * refusal, never on an acceptance by accident). Ends with the composer, the slot's end, or after BOOT_MAX_MS.
   */
  async boot(ctx: ConductorContext): Promise<void> {
    const deadline = Date.now() + BOOT_MAX_MS
    let accepted = false
    while (Date.now() < deadline) {
      const slot: SlotState | undefined = ctx.slot()
      if (!slot || slot.status === 'exited' || slot.status === 'error') return
      const seen = await seeScreen(ctx)
      if (seen.kind === 'dialog') {
        if (seen.dialog === 'host') { ctx.log('boot: a escolha do host fica para a pessoa'); return }
        if (!slot.unsafe) { ctx.log('boot: o aviso de bypass numa guia que não é liberada; fica para a pessoa'); return }
        if (!accepted) {
          try {
            await ctx.keys(['down', 'enter'], { gapMs: 150 })
            accepted = true
            ctx.log('boot: aviso de bypass aceito')
            await sleep(1000)
          } catch (e) {
            // The pane is not in the owner's desk yet (the app adds it a moment after `open`): try again.
            if (!(asConduct(e) && e.code === 'not-commanded')) throw e
          }
        }
      } else if (seen.kind === 'idle' || seen.kind === 'busy') return
      await sleep(BOOT_POLL_MS)
    }
    ctx.log('boot: o prompt não apareceu a tempo')
  },

  async send(ctx: ConductorContext, text: string): Promise<Proven<void>> {
    const chunks = sendChunks(text)
    refuseOverCard(await seeScreen(ctx), 'enviar texto')
    await ctx.write(chunks)
    return { value: undefined, proven: false }
  },

  /** `esc` once, then reread the screen: stopped when the composer is back with no turn running. */
  async interrupt(ctx: ConductorContext): Promise<Proven<{ stopped: boolean }>> {
    await ctx.keys(['esc'])
    const end = Date.now() + INTERRUPT_MAX_MS
    while (Date.now() < end) {
      await sleep(INTERRUPT_POLL_MS)
      if ((await seeScreen(ctx)).kind === 'idle') return { value: { stopped: true }, proven: false }
    }
    return { value: { stopped: false }, proven: false }
  },

  /** The digit, with no Enter. */
  async answer(ctx: ConductorContext, choice: string): Promise<Proven<void>> {
    const seen = await seeScreen(ctx)
    if (!hasCard(seen)) throw new ConductError('no-request', 'não há pedido na tela desta guia')
    await ctx.write([{ data: digitFor(seen, choice) }])
    return { value: undefined, proven: false }
  },

  /** Ctrl+U, `/name args`, Enter. */
  async command(ctx: ConductorContext, name: string, args?: string): Promise<Proven<void>> {
    if (!/^[A-Za-z][\w:.-]*$/.test(name)) throw new ConductError('bad-request', `comando inválido: ${JSON.stringify(name)}`)
    if (args !== undefined && /[\r\n\x1b]/.test(args)) throw new ConductError('bad-request', 'os argumentos do comando têm de caber numa linha')
    refuseOverCard(await seeScreen(ctx), `rodar /${name}`)
    const line = `/${name}${args ? ` ${args}` : ''}`
    await ctx.write([{ data: CTRL_U }, { data: line }, { data: '\r', waitMs: ENTER_DELAY_MS }])
    return { value: undefined, proven: false }
  },

  async detect(ctx: ConductorContext): Promise<Detected> {
    const seen = await seeScreen(ctx)
    if (seen.kind === 'permission' || seen.kind === 'question' || seen.kind === 'dialog') return { state: seen.kind, card: seen.card }
    return { state: seen.kind }
  },
}
