// The Claude Code conductor (tether for agents, contract 5.3): only what is the engine's. `type`, `keys` and `read` are absent and
// fall to the terminal conductor. Every byte goes through `ctx.write` / `ctx.keys` (the gate); the bytes and waits are the sonda's
// of 21/11 (Claude Code 2.1.330) and 05/12 (2.1.337): one line goes through `submitLine` (the box cleared, a bracketed paste, the
// echo awaited, Enter, the box checked); several lines = a bracketed paste, 400 ms, `\r` (the model receives `<pasted_content>`); `esc` once interrupts and fires no `Stop`; on a permission card the digit acts
// with no Enter (`1` once, `2` always, `4` or `esc` denies); a new folder opens the trust dialog whose default is "No, exit":
// down, 400 ms, enter. What no probe proved is marked `proven: false`.
import { baseAgentOf } from '../../src/agents/registry.ts'
import { slotAnswerPath } from '../../src/core/paths.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { ConductError, type AskedAnswer, type Conductor, type ConductorContext, type ConductorTarget, type Detected, type LastAnswer, type Proven } from '../for-agents/conductor-api.ts'
import { askedOf, askedPlanOf, mayStillCome, replyToAsk } from './asked.ts'
import { claudeControls, currentModel } from './controls.ts'
import { changesOption, isPlan, isSwitchModel, planSaid, saidOf } from './said.ts'
import { displayWidth, echoGap, hasAll, panelOf, readClaudeText, sameLine, shapeOf, TRUST_DIALOG, TRUST_YES_SELECTED, type ParsedOption, type Seen } from './screen.ts'

export const CLAUDE_CONDUCTOR_ID = 'claude'

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const PASTE_ENTER_DELAY_MS = 400
const TRUST_GAP_MS = 400
const BOOT_MAX_MS = 90_000
const BOOT_POLL_MS = 300
const INTERRUPT_POLL_MS = 250
const INTERRUPT_MAX_MS = 4000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const asConduct = (e: unknown): e is ConductError => e instanceof ConductError

async function seeScreen(ctx: ConductorContext): Promise<Seen> {
  return readClaudeText(await ctx.screen())
}

const hasCard = (s: Seen): s is Extract<Seen, { card: unknown }> => s.kind === 'permission' || s.kind === 'question' || s.kind === 'dialog'

/** A card on the screen takes digits and Esc as answers: text typed then would pick an option, so nothing is typed. */
function refuseOverCard(s: Seen, what: string): void {
  if (hasCard(s)) throw new ConductError('busy', `há um pedido na tela desta guia (${s.card.title || s.kind}): responda com \`answer\` antes de ${what}`)
}

/**
 * What `send` does with a text: one line is submitted by `submitLine`; several lines are a bracketed paste, 400 ms, Enter.
 * The escape characters of the text never reach the terminal.
 */
export function sendPlan(text: string): { line: string } | { chunks: { data: string; waitMs?: number }[] } {
  const clean = text.replace(/\x1b/g, '').replace(/\r\n?/g, '\n').replace(/\n$/, '')
  if (clean.trim() === '') throw new ConductError('bad-request', 'send: texto vazio')
  const lines = clean.split('\n')
  if (lines.length === 1) return { line: clean }
  return { chunks: [{ data: `${PASTE_START}${lines.join('\r')}${PASTE_END}` }, { data: '\r', waitMs: PASTE_ENTER_DELAY_MS }] }
}

// ---- one line into the box (sonda of 05/12, Claude Code 2.1.337, 18 of 18) ------------------------------------------------
// Claude Code takes any single read of 64 bytes or more as a paste, and a CR inside a paste becomes a newline; under load the
// line and a CR written later still arrive in one read. So the line goes as a bracketed paste, the CR only once the box shows
// the line, and the result is read back from the box. Ctrl+E Ctrl+U deletes one screen row of the box (nothing on an empty
// box); Ctrl+C and Esc are never used (exit, rewind, interrupt).

const CLEAR_ROW = '\x05\x15'

/** Why a line was not submitted. */
export type UnsentReason =
  /** The screen showed no prompt box to type into (or it vanished mid-way). */
  | 'unreadable'
  /** The box did not empty within its bound of clear presses. */
  | 'not-cleared'
  /** The box never showed the line after the paste. */
  | 'not-echoed'
  /** Every Enter became a newline in the box, through every redo. */
  | 'newline'
  /** The box kept the line through every Enter. */
  | 'not-taken'

export type SubmitResult = { submitted: true } | { submitted: false; reason: UnsentReason; dirty: boolean }

/** An act that submits a line: `unsent` says why it did not (`dirty`: the box was left with text in it). */
export type Submitted = Proven<void> & { unsent?: { reason: UnsentReason; dirty: boolean } }

export interface SubmitTiming {
  pollMs: number
  /** How long the box has to show up, and the pasted line to show in it. */
  echoMs: number
  /** How long the box has to let the line go after an Enter, before the next Enter. */
  enterMs: number
  /** How long one clear press has to change the box. */
  clearStepMs: number
  enters: number
  /** Redos from the paste after an Enter became a newline. */
  redos: number
  sleep: (ms: number) => Promise<void>
}

export const SUBMIT_TIMING: SubmitTiming = { pollMs: 50, echoMs: 3000, enterMs: 1000, clearStepMs: 500, enters: 3, redos: 2, sleep }

interface Look { seen: Seen; width: number; rows: readonly string[]; cols: number; ghosts: number }

async function look(ctx: ConductorContext): Promise<Look> {
  const s = await ctx.screen()
  const rows = s.rowText ?? s.screen
  const ghost = s.rowText ? s.rowGhost : s.ghost
  return { seen: readClaudeText(s), width: Math.max(10, s.cols - 4), rows, cols: s.cols, ghosts: ghost ? ghost.filter((g) => g === true).length : 0 }
}

/** Polls the screen until `done` holds or `ms` pass; the last look either way. */
async function until(ctx: ConductorContext, t: SubmitTiming, ms: number, done: (l: Look) => boolean): Promise<{ ok: boolean; last: Look }> {
  const end = Date.now() + ms
  let last = await look(ctx)
  while (!done(last)) {
    if (Date.now() >= end) return { ok: false, last }
    await t.sleep(t.pollMs)
    last = await look(ctx)
  }
  return { ok: true, last }
}

/** The screen rows a text takes in the box: what bounds the clear presses (each deletes one row). */
function rowsOf(text: string, width: number): number {
  return text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(displayWidth(l) / width)), 0)
}

/** Empties the box, one row per press, at most 2 × rows + 1 presses. False when it did not empty (or there is no box). */
async function clearBox(ctx: ConductorContext, t: SubmitTiming, first: Look): Promise<boolean> {
  let box = first.seen.boxText
  if (box === undefined) return false
  if (box === '') return true
  const max = 2 * (rowsOf(box, first.width) + (first.seen.boxCut ?? 0)) + 1
  for (let i = 0; i < max; i++) {
    await ctx.write([{ data: CLEAR_ROW }])
    const before = box
    const r = await until(ctx, t, t.clearStepMs, (l) => l.seen.boxText !== before)
    box = r.last.seen.boxText
    if (box === '') return true
    if (box === undefined) return false
  }
  return false
}

/** A panel with no options took the keyboard: the box is gone, or under it in the middle of a turn. */
const hasPanel = (l: Look): boolean => l.seen.boxText === undefined && panelOf(l.rows) !== undefined
const hasBoxOrCard = (l: Look): boolean => l.seen.boxText !== undefined || 'card' in l.seen

/**
 * Submits one line of the tether's own text into Claude's prompt box: clears the box, pastes the line, waits for the box to
 * show it, presses Enter and checks the box let it go (up to `enters` Enters); an Enter that became a newline clears the box
 * and redoes from the paste (up to `redos` times). `submitted` only when the box was seen to let the line go, or gave way to what
 * the command opened (a question, a panel).
 */
export async function submitLine(ctx: ConductorContext, line: string, t: SubmitTiming = SUBMIT_TIMING): Promise<SubmitResult> {
  const unsent = (reason: UnsentReason, dirty: boolean, seen?: Seen, echoed?: Look): SubmitResult => {
    // An unreadable box says which check failed and the screen's outline (no text), so the log alone allows the diagnosis.
    let why = reason === 'unreadable' && seen?.unreadable ? `: ${seen.unreadable.code}; ${seen.unreadable.shape}` : ''
    // A paste that never showed: what the box held after it (a length, never the text), the ghost rows and the screen's outline.
    if (reason === 'not-echoed' && echoed) {
      const held = echoed.seen.boxText === undefined ? 'caixa ilegível' : `caixa com ${echoed.seen.boxText.length} caractere(s) depois da colagem`
      const gap = echoed.seen.boxText === undefined ? undefined : echoGap(echoed.seen.boxText, line, echoed.seen.boxCut)
      why = `: ${held}, esperados ${line.length}${gap ? `; ${gap}` : ''}; ${echoed.ghosts} linha(s) ghost; ${shapeOf(echoed.rows, echoed.cols)}`
    }
    ctx.log(`submit: não enviado (${reason}${why}${dirty ? ', caixa suja' : ''})${why ? ' — próximo passo: read_screen desta guia' : ''}`)
    return { submitted: false, reason, dirty }
  }
  for (let round = 0; ; round++) {
    // 1. An empty box (a card on the screen is not a box to type into).
    const start = await until(ctx, t, t.echoMs, hasBoxOrCard)
    if (start.last.seen.boxText === undefined) return unsent('unreadable', round > 0, start.last.seen)
    if (!(await clearBox(ctx, t, start.last))) {
      const again = (await look(ctx)).seen
      const now = again.boxText
      return unsent(now === undefined ? 'unreadable' : 'not-cleared', now !== '', again)
    }
    // 2-3. The line as a bracketed paste, until the box shows it (`sameLine`: a wrap the screen cannot tell from a split).
    await ctx.write([{ data: `${PASTE_START}${line}${PASTE_END}` }])
    const echo = await until(ctx, t, t.echoMs, (l) => sameLine(l.seen.boxText, line, l.seen.boxCut))
    if (!echo.ok) {
      // The paste may still be on its way (a frozen agent): clear presses queued behind it erase it whenever it lands.
      await ctx.write([{ data: CLEAR_ROW.repeat(rowsOf(line, echo.last.width) + 1) }])
      const after = await until(ctx, t, t.clearStepMs, (l) => l.seen.boxText === '')
      return unsent('not-echoed', !after.ok, echo.last.seen, echo.last)
    }
    // 4. Enter, until the box no longer holds the line; the line plus a newline means the Enter went into the paste.
    let newline = false
    for (let n = 0; n < t.enters; n++) {
      await ctx.write([{ data: '\r' }])
      const r = await until(ctx, t, t.enterMs, (l) => 'card' in l.seen || hasPanel(l) || (l.seen.boxText !== undefined && !sameLine(l.seen.boxText, line, l.seen.boxCut)))
      if (!r.ok) {
        if (r.last.seen.boxText === undefined) return unsent('unreadable', true, r.last.seen)
        continue
      }
      const box = r.last.seen.boxText
      if (box !== undefined && box.includes('\n') && box.replace(/\s/g, '').includes(line.replace(/\s/g, ''))) { newline = true; break }
      return { submitted: true }
    }
    if (!newline) return unsent('not-taken', true)
    if (round >= t.redos) return unsent('newline', !(await clearBox(ctx, t, await look(ctx))))
    ctx.log(`submit: o Enter virou quebra de linha; refazendo (${round + 1}/${t.redos})`)
  }
}

const fromSubmit = (r: SubmitResult): Submitted =>
  r.submitted ? { value: undefined, proven: true } : { value: undefined, proven: false, unsent: { reason: r.reason, dirty: r.dirty } }

type CardSeen = Extract<Seen, { card: unknown }>
const asDetected = (s: CardSeen): Detected => ({ state: s.kind, card: s.card })
const CHANGED = (): ConductError => new ConductError('changed', 'a tela mudou antes da resposta; nada foi digitado')

/** How long an arrow has to move the cursor of a list. */
const ARROW_MS = 1000
const ARROW_POLL_MS = 50

/**
 * Picks option `want` (an index) of a list that takes no digit: one arrow at a time toward it, each followed by a reading that must
 * show the same request with the cursor moved, and Enter only on a reading with the cursor on the wanted option.
 */
async function pickByArrows(ctx: ConductorContext, first: CardSeen, want: number, same: (s: Seen) => s is CardSeen): Promise<void> {
  let at = first.marked!
  for (let n = 0; at !== want; n++) {
    if (n >= first.options.length * 2) throw new ConductError('failed', 'o cursor da lista não chegou à opção; nada foi escolhido')
    await ctx.keys([at < want ? 'down' : 'up'])
    const end = Date.now() + ARROW_MS
    for (;;) {
      const seen = await seeScreen(ctx)
      if (!same(seen)) throw CHANGED()
      if (seen.marked! !== at) { at = seen.marked!; break }
      if (Date.now() >= end) break
      await sleep(ARROW_POLL_MS)
    }
  }
  await ctx.keys(['enter'])
}

/** The digit an `answer` choice means on this card. */
function digitFor(seen: CardSeen, choice: string): string | 'esc' {
  const options: ParsedOption[] = seen.options
  const byNumber = (n: number): string | undefined => (options.some((o) => o.n === n) ? String(n) : undefined)
  if (/^[1-9][0-9]*$/.test(choice)) {
    const d = byNumber(Number(choice))
    if (!d) throw new ConductError('bad-request', `não há a opção ${choice} neste pedido`)
    return d
  }
  if (seen.kind === 'permission') {
    const hit = options.find((o) => o.role === choice)
    if (choice === 'no') return hit?.n !== undefined ? String(hit.n) : 'esc'
    if (!hit || hit.n === undefined) {
      const names = [...new Set([...options.map((o) => o.role).filter((r) => r !== undefined), 'no'])]
      throw new ConductError('unsupported', `este pedido não tem a opção ${choice}; aceita: ${[...names, ...options.map((o) => String(o.n))].join(', ')}`)
    }
    return String(hit.n)
  }
  if (choice === 'no' && seen.kind === 'question') return 'esc'
  throw new ConductError('bad-request', `${seen.kind === 'question' ? 'pergunta' : 'diálogo'}: responda com o número da opção`)
}

function targetAnswerFile(ctx: ConductorContext): string {
  return slotAnswerPath(ctx.home, ctx.target.paneId)
}

/**
 * The conductor of a Claude-like CLI's panes (slot kind `kind`, conductor id `kind`). The screen reader, the box's submit and the
 * trust dialog are Claude Code's (sondas above). OpenClaude (`openclaude`) reuses them as they are: a fork of the same Ink TUI,
 * with its own banner, footer and colors, and NO sonda ran on it yet; they still need calibration there.
 */
export function claudeLikeConductor(kind: string): Conductor {
  // An agent derived from this one (src/agents/derived.ts) runs the same CLI under another command: same screen, same acts.
  const serves = (k: string | undefined): boolean => k !== undefined && (k === kind || baseAgentOf(k) === kind)
  // The controls are Claude Code's own models and modes, and a screen not known here is worth showing only where the reader is
  // calibrated: a fork (OpenClaude) or another model server (claude-soul) has not proven either, so only Claude declares them.
  const { controls, showsUnknown, reply, ...base } = claudeConductorBase
  return { ...base, ...(kind === CLAUDE_CONDUCTOR_ID ? { controls, showsUnknown, reply } : {}), id: kind, match: (t: ConductorTarget) => (t.type === 'terminal' && serves(t.slot?.kind) ? 10 : undefined) }
}

const claudeConductorBase: Omit<Conductor, 'id' | 'match'> = {
  showsUnknown: true,
  capabilities: [
    { id: 'send', label: 'Enviar texto digitado' },
    { id: 'interrupt', label: 'Interromper' },
    { id: 'answer', label: 'Responder permissão' },
    { id: 'command', label: 'Comandos de barra' },
  ],
  watch: true,

  /** `--model` is proven; the effort flag exists in the CLI (`--effort <level>`) but no probe ran it. */
  launchArgs(req): Proven<string[]> {
    const args: string[] = []
    if (req.model) args.push('--model', req.model)
    if (req.effort) args.push('--effort', req.effort)
    return { value: args, proven: req.effort === undefined }
  },

  /**
   * The trust dialog of a folder Claude has not met: only when every fragment is on the screen, the cursor taken to "Yes" and
   * Enter pressed once, there; then it waits for the prompt. The channels dialog is the core's (`channelConfirm`). Ends with the prompt, the slot's end, or after BOOT_MAX_MS.
   */
  async boot(ctx: ConductorContext): Promise<void> {
    const deadline = Date.now() + BOOT_MAX_MS
    let answered = false
    while (Date.now() < deadline) {
      const slot: SlotState | undefined = ctx.slot()
      if (!slot || slot.status === 'exited' || slot.status === 'error') return
      const read = await ctx.screen()
      const screen = read.screen
      if (!answered && hasAll(screen, TRUST_DIALOG)) {
        // Enter only with the cursor seen on "Yes, I trust"; otherwise one `down` and a new look. A blind down+enter answers
        // "No, exit" (and Claude quits) when another key moved the cursor in between.
        const onYes = screen.some((row) => TRUST_YES_SELECTED.test(row))
        try {
          await ctx.keys([onYes ? 'enter' : 'down'])
          if (onYes) {
            answered = true
            ctx.log('boot: diálogo de confiança respondido')
          } else {
            await sleep(TRUST_GAP_MS)
            continue
          }
        } catch (e) {
          // The pane is not in the owner's desk yet (the app adds it a moment after `open`): try again.
          if (!(asConduct(e) && e.code === 'not-commanded')) throw e
        }
      } else {
        const seen = readClaudeText(read)
        if (seen.kind === 'idle' || seen.kind === 'busy') return
      }
      await sleep(BOOT_POLL_MS)
    }
    ctx.log('boot: o prompt não apareceu a tempo')
  },

  async send(ctx: ConductorContext, text: string): Promise<Submitted> {
    const plan = sendPlan(text)
    refuseOverCard(await seeScreen(ctx), 'enviar texto')
    if ('line' in plan) return fromSubmit(await submitLine(ctx, plan.line))
    await ctx.write(plan.chunks)
    return { value: undefined, proven: true }
  },

  /** `esc` once, then reread the screen: stopped when the turn is no longer running. */
  async interrupt(ctx: ConductorContext): Promise<Proven<{ stopped: boolean }>> {
    await ctx.keys(['esc'])
    const end = Date.now() + INTERRUPT_MAX_MS
    while (Date.now() < end) {
      await sleep(INTERRUPT_POLL_MS)
      const seen = await seeScreen(ctx)
      if (seen.kind === 'interrupted' || seen.kind === 'idle') return { value: { stopped: true }, proven: true }
    }
    return { value: { stopped: false }, proven: true }
  },

  async answer(ctx: ConductorContext, choice: string, still?: (seen: Detected) => boolean): Promise<Proven<void>> {
    const seen = await seeScreen(ctx)
    if (!hasCard(seen)) throw new ConductError('no-request', 'não há pedido na tela desta guia')
    if (still && !still(asDetected(seen))) throw CHANGED()
    if (seen.card.view) throw new ConductError('unsupported', `este pedido não tem opções para escolher (${seen.card.title}); responda com teclas no terminal`)
    if (seen.marked !== undefined) {
      const want = /^[1-9][0-9]*$/.test(choice) ? Number(choice) - 1 : -1
      if (!seen.options[want]) throw new ConductError('bad-request', `não há a opção ${choice} neste pedido`)
      const shown = JSON.stringify(seen.card)
      await pickByArrows(ctx, seen, want, (s): s is CardSeen => hasCard(s) && s.marked !== undefined && JSON.stringify(s.card) === shown)
      return { value: undefined, proven: true }
    }
    const what = digitFor(seen, choice)
    if (what === 'esc') await ctx.keys(['esc'])
    else await ctx.write([{ data: what }])
    return { value: undefined, proven: seen.kind !== 'question' || what !== 'esc' }
  },

  /** Model, effort, mode and fast (controls.ts): `/model` and `/effort` through `command`, the mode by shift+tab. */
  controls: claudeControls({
    command: (ctx, name, args) => claudeConductorBase.command!(ctx, name, args),
    refuseOverCard: async (ctx, what) => { refuseOverCard(await seeScreen(ctx), what) },
  }),

  /**
   * `/name args`, submitted as a line (`submitLine`): `proven` only when the box was seen to let it go, else `unsent` says why.
   * The tether only types it: what the command does is the agent's to check.
   */
  async command(ctx: ConductorContext, name: string, args?: string): Promise<Submitted> {
    if (!/^[A-Za-z][\w:.-]*$/.test(name)) throw new ConductError('bad-request', `comando inválido: ${JSON.stringify(name)}`)
    if (args !== undefined && /[\r\n\x1b]/.test(args)) throw new ConductError('bad-request', 'os argumentos do comando têm de caber numa linha')
    const seen = await seeScreen(ctx)
    refuseOverCard(seen, `rodar /${name}`)
    const line = `/${name}${args ? ` ${args}` : ''}`
    return fromSubmit(await submitLine(ctx, line))
  },

  /** The answers of the chat to AskUserQuestion, or its request for changes to a plan, handed to the hook that waits (asked.ts): nothing is typed. */
  async reply(ctx: ConductorContext, askId: string, answers: readonly AskedAnswer[]): Promise<Proven<void>> {
    const seen = await seeScreen(ctx)
    await replyToAsk(ctx, hasCard(seen) ? asDetected(seen) : undefined, askId, answers)
    return { value: undefined, proven: true }
  },

  async detect(ctx: ConductorContext): Promise<Detected> {
    const seen = await seeScreen(ctx)
    const asked = await askedOf(ctx, hasCard(seen) ? asDetected(seen) : undefined)
    const plan = await askedPlanOf(ctx, hasCard(seen) ? asDetected(seen) : undefined)
    const pending = mayStillCome(ctx, hasCard(seen) ? asDetected(seen) : undefined, asked !== undefined || plan !== undefined)
    if (hasCard(seen)) {
      const changes = plan && changesOption(seen.card)
      const ask = asked ?? (plan && changes ? { id: plan.id, questions: [], changes } : undefined)
      const said = isPlan(seen.card) ? planSaid(seen.card, plan?.plan) : isSwitchModel(seen.card) ? saidOf(seen.card, await currentModel(ctx)) : undefined
      return { state: seen.kind, card: said || ask || pending ? { ...seen.card, ...(said ? { said } : {}), ...(ask ? { ask } : {}), ...(pending ? { pending: true as const } : {}) } : seen.card }
    }
    // An interrupted agent is stopped: for the owner that is idle.
    if (seen.kind === 'interrupted') return { state: 'idle' }
    if (seen.kind === 'unknown') return { state: 'unknown', ...(seen.region ? { region: seen.region } : {}) }
    return { state: seen.kind }
  },

  /** The answer the `Stop` hook wrote (K2): the file of the pane, replaced each turn; `at` is the hook's `ts`. */
  async lastAnswer(ctx: ConductorContext): Promise<Proven<LastAnswer> | undefined> {
    const raw = await ctx.io.tryReadText(targetAnswerFile(ctx))
    if (!raw) return undefined
    let file: { ts?: unknown; text?: unknown; from?: unknown; sessionId?: unknown }
    try { file = JSON.parse(raw) as typeof file } catch { return undefined }
    if (typeof file.text !== 'string' || file.text.trim() === '') return undefined
    const t = typeof file.ts === 'number' ? file.ts : typeof file.ts === 'string' ? Date.parse(file.ts) : Number.NaN
    if (Number.isNaN(t)) return undefined
    return {
      value: {
        text: file.text,
        at: new Date(t).toISOString(),
        source: typeof file.from === 'string' ? file.from : 'claude-stop',
        ...(typeof file.sessionId === 'string' ? { turn: file.sessionId } : {}),
      },
      proven: true,
    }
  },
}

export const claudeConductor: Conductor = claudeLikeConductor(CLAUDE_CONDUCTOR_ID)

/** OpenClaude's panes, with Claude Code's screen reading and TUI calibration (unproven there, see claudeLikeConductor). */
export const OPENCLAUDE_CONDUCTOR_ID = 'openclaude'
export const openclaudeConductor: Conductor = claudeLikeConductor(OPENCLAUDE_CONDUCTOR_ID)

/** The panes of the retired claude-soul extension: Claude Code itself, opened by the hands with a Soul agent. */
export const CLAUDE_SOUL_CONDUCTOR_ID = 'claude-soul'
export const claudeSoulConductor: Conductor = claudeLikeConductor(CLAUDE_SOUL_CONDUCTOR_ID)
