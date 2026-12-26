// `agents command`: a command of the agent's CLI (/compact, /clear...) on a pane. On a pane of the caller's, the command runs at
// once through the conductor. On the caller's OWN pane ("de si") it cannot: the agent is in the middle of a turn when it calls
// and a command typed then would hit its own turn. It is deferred to the end of that turn, and until the person is free
// there too (`{ deferred: true }`); the pending ones show in `list`. A command is always typed raw (decision F1).
import { toDisposable, type IDisposable } from '../../../../app/shared/vscode-lifecycle.ts'
import type { VerbCaller, VerbResult } from '../../../../src/daemon/ext-api.ts'
import type { ScreenRead } from '../../../../src/daemon/protocol.ts'
import type { DeliveryAbout, DeliveryClaim } from '../../../../src/daemon/door/types.ts'
import { CLAUDE_CONDUCTOR_ID } from '../../../conductor-claude/conductor.ts'
import { readClaudeText, shapeOf } from '../../../conductor-claude/screen.ts'
import type { Proven } from '../../conductor-api.ts'
import { createScreenReaders, historyString, screenString } from '../../screen/index.ts'
import { conductorFor } from './common.ts'
import { aboutPane } from '../about.ts'
import { buildContext, type ContextDeps } from '../context.ts'
import { SYSTEM_FROM } from '../notices.ts'
import { ownerIsThere } from '../owner.ts'
import { ReturnWatch, realClock, returnBody, trimToEcho, type ReturnClock, type ReturnResult } from './command-return.ts'
import { awakeTarget, ok, commanded, optString, outside, ownPaneOf, refuse, refuseWhileOpening, touch, wantString, GUIA_PROP, targetOf, type VerbDef, type VerbDeps } from './common.ts'

const GIVE_UP_MS = 5 * 60_000
const POLL_MS = 500

interface Waiting {
  owner: string
  name: string
  args: string | undefined
  since: number
  ret: boolean
  /** What held it at the last look, in words (said to the owner if it is given up). */
  heldBy?: string
  /** The draft hold was already written to the log (once per hold, not once per poll). */
  draftLogged?: boolean
  /** The reason last written to the log (once per reason, not once per poll); undefined when it ran or none was written. */
  holdLogged?: string
}

/** A raw read as text, through a throwaway terminal (the incremental reader of the context ignores `since`). */
async function renderRaw(raw: ScreenRead): Promise<string> {
  const readers = createScreenReaders({ joinWrapped: false })
  try {
    const t = await readers.read('return', async () => raw)
    return [historyString(t), screenString(t)].filter((s) => s !== '').join('\n')
  } finally { readers.dispose() }
}

/** Types the command through the conductor for `owner`, once: the tether is the hand and does not judge what the command does. */
export async function runCommand(deps: VerbDeps, owner: string, paneId: string, name: string, args: string | undefined): Promise<Proven<void>> {
  const target = targetOf(deps, paneId)
  const c = conductorFor(target, 'command')
  return c.command!(buildContext(deps as ContextDeps, owner, target), name, args)
}

/** The subagents hold, in words that say who the tether thinks runs, where it read that and when it was seen. */
function backgroundHold(paneId: string, agents: { id: string; seenAt: string }[] | undefined): string {
  if (!agents?.length) return 'subagentes em background'
  return `subagentes em background: ${agents.map((a) => `${a.id}, pelo marcador slots/${paneId}.bg.${a.id} do hook SubagentStart, visto ${a.seenAt}`).join('; ')}`
}

/** The command goes to a Claude pane: only there is the box read, and its text judged, before typing. */
function isClaudePane(paneId: string, deps: VerbDeps): boolean {
  try { return conductorFor(targetOf(deps, paneId), 'command').id === CLAUDE_CONDUCTOR_ID } catch { return false }
}

/** The text in the pane's box now ('' = empty); undefined when it cannot be read (the conductor then judges by itself). */
async function boxTextOf(deps: VerbDeps, owner: string, paneId: string, why?: { note?: string }): Promise<string | undefined> {
  try {
    const target = targetOf(deps, paneId)
    const t = await buildContext(deps as ContextDeps, owner, target).screen()
    const text = readClaudeText(t).boxText
    // What a log line may say about the draft (never its text): its length, the ghost cells flagged on the screen, the outline.
    const rows = t.rowText ?? t.screen
    const ghost = t.rowText ? t.rowGhost : t.ghost
    if (why && text) why.note = `rascunho de ${text.length} caractere(s) na caixa; ${ghost?.filter((g) => g).length ?? 0} linha(s) ghost; ${shapeOf(rows.map((l) => l.replace(/\s+$/, '')), t.cols)}`
    return text
  } catch { return undefined }
}

/**
 * What a command's result leaves behind on the pane: an `unsent` one marks the box dirty (when it says text was left) and
 * answers the sentence for the owner; a proven one on a Claude pane leaves the box clean. Undefined: it ran.
 */
const UNSENT_TEXT: Readonly<Record<string, string>> = {
  unreadable: 'a caixa de texto da guia não está legível na tela (guia pequena demais, ou outra coisa cobre a caixa); nada foi digitado. Aumente a guia e tente de novo',
  'not-cleared': 'a caixa da guia tem texto que o tether não conseguiu apagar; o comando não foi digitado. Veja a guia (read_screen) e limpe a caixa',
  'not-echoed': 'a caixa da guia não mostrou o comando depois de colado; ele não foi enviado. Veja a guia (read_screen) e tente de novo',
  newline: 'o Enter virou quebra de linha na caixa; o comando não foi enviado. Veja a guia (read_screen) e tente de novo',
  'not-taken': 'a guia não aceitou o Enter; o comando ficou na caixa sem ser enviado. Veja a guia (read_screen)',
}

function settle(deps: VerbDeps, paneId: string, name: string, r: Proven<void> | undefined, claude: boolean): string | undefined {
  if (r?.unsent) {
    if (r.unsent.dirty) deps.api.delivery.markDirty(paneId)
    const why = UNSENT_TEXT[r.unsent.reason]
    return `comando /${name} não rodou: ${r.unsent.reason}${why ? ` (${why})` : ''}`
  }
  if (claude && r?.proven) deps.api.delivery.markDirty(paneId, false)
  return undefined
}

/**
 * The commands waiting for the end of a turn, by pane. No timer while nothing waits; while something does, one poll of the
 * waiting panes every POLL_MS (the person's quiet time has no event to wait for), and a command is dropped after GIVE_UP_MS.
 */
export class PendingCommands {
  private readonly byPane = new Map<string, Waiting[]>()
  /**
   * The pane -> the reservation of its window (DoorDelivery.claim), taken by the first command that waits there and released
   * when its list empties: no delivery and no ronda starts a turn between the end of the pane's turn and the command.
   */
  private readonly claims = new Map<string, DeliveryClaim>()
  private timer: ReturnType<typeof setInterval> | undefined
  private deps: VerbDeps | undefined
  private running = false
  /** The return watches alive: they run outside the flush loop and end with the extension. */
  private readonly watches = new Set<ReturnWatch>()
  private readonly clock: ReturnClock

  constructor(clock: ReturnClock = realClock) { this.clock = clock }

  bind(deps: VerbDeps): void { this.deps = deps }

  count(paneId: string): number { return this.byPane.get(paneId)?.length ?? 0 }

  /** A command of this name waits on the pane (for example a `compact` not yet typed: `pendingCompact` of `agents context`). */
  has(paneId: string, name: string): boolean { return this.byPane.get(paneId)?.some((w) => w.name === name) ?? false }

  /** What waits on the pane and what held it at the last look (for `list`). */
  held(paneId: string): { name: string; since: string; heldBy?: string }[] {
    return (this.byPane.get(paneId) ?? []).map((w) => ({ name: w.name, since: new Date(w.since).toISOString(), ...(w.heldBy ? { heldBy: w.heldBy } : {}) }))
  }

  add(paneId: string, owner: string, name: string, args: string | undefined, ret = false): void {
    const list = this.byPane.get(paneId) ?? []
    // The same request again is the same wait: keep the one in the queue and renew its clock.
    const same = list.find((w) => w.owner === owner && w.name === name && w.args === args && w.ret === ret)
    if (same) { same.since = this.clock.now(); return }
    list.push({ owner, name, args, since: this.clock.now(), ret })
    this.byPane.set(paneId, list)
    if (!this.claims.has(paneId) && this.deps) this.claims.set(paneId, this.deps.api.delivery.claim(paneId, `comando /${name} na fila`))
    this.timer ??= setInterval(() => { void this.flush() }, POLL_MS)
    this.timer.unref?.()
  }

  /**
   * Tries each waiting pane: a command goes when the turn is over, the gate lets the owner write and the delivery leaves the
   * box alone (no notice queued, being typed or settling, no unsent text of the tether's in it): two typists never share a box.
   */
  async flush(): Promise<void> {
    const deps = this.deps
    if (!deps || this.running) return
    this.running = true
    try {
      for (const [paneId, list] of [...this.byPane]) {
        const slot = deps.api.slots.get(paneId)
        const next = list[0]
        if (!next) { this.byPane.delete(paneId); this.release(paneId, false); continue }
        if (!slot || this.clock.now() - next.since > GIVE_UP_MS) {
          list.shift()
          deps.api.log(`comando ${next.name} de ${paneId} descartado`)
          if (!slot || list.length === 0) this.release(paneId, false)
          // The owner is always told, with or without `return`: a command never goes away in silence.
          const why = !slot ? 'a guia sumiu' : next.heldBy
          await this.deliver(deps, next.owner, slot ? aboutPane(paneId) : { kind: 'pane', id: paneId }, `comando /${next.name}: não rodou; a guia não ficou livre em 5 min${why ? ` (${why})` : ''}`)
          continue
        }
        // A command of oneself may go while only background subagents keep the turn busy: the main turn is over.
        const delegating = slot.turn === 'busy' && slot.delegating === true
        const busy = slot.turn === 'busy' && !(delegating && next.owner === paneId)
        // On a Claude pane the tether's own leftover in the box does not hold (the conductor clears it); a draft of the person does.
        const claude = isClaudePane(paneId, deps)
        next.heldBy = busy ? (delegating ? backgroundHold(paneId, slot.backgroundAgents) : 'turno busy')
          : deps.openings?.has(paneId) ? 'o prompt do agente ainda não apareceu'
          : deps.gate.check(paneId, next.owner) !== undefined ? 'pessoa na guia'
            : !deps.api.delivery.quiet(paneId, claude ? { ignoreDirty: true } : undefined) ? 'avisos do tether na caixa' : undefined
        const draft: { note?: string } = {}
        if (next.heldBy === undefined && claude && !deps.api.delivery.boxDirty(paneId) && (await boxTextOf(deps, next.owner, paneId, draft))) {
          next.heldBy = 'rascunho na caixa'
          if (!next.draftLogged) { next.draftLogged = true; deps.api.log(`comando ${next.name} de ${paneId} retido: ${draft.note ?? 'rascunho na caixa'} — próximo passo: read_screen ${paneId}`) }
        } else if (next.heldBy !== 'rascunho na caixa') next.draftLogged = false
        if (next.heldBy !== undefined) {
          // Any engine: the log says why a command waits, once per reason (the 'rascunho' line above already says it for a Claude box).
          if (next.heldBy !== 'rascunho na caixa' && next.holdLogged !== next.heldBy) { next.holdLogged = next.heldBy; deps.api.log(`comando ${next.name} de ${paneId} retido: ${next.heldBy} — próximo passo: read_screen ${paneId}`) }
          continue
        }
        if (next.holdLogged !== undefined) deps.api.log(`comando ${next.name} de ${paneId} liberado: vai ser digitado`)
        list.shift()
        if (next.ret) await this.fireWithReturn(deps, paneId, next, claude)
        else {
          try {
            const r = await runCommand(deps, next.owner, paneId, next.name, next.args)
            touch(deps, paneId, next.owner, 'command')
            const notRun = settle(deps, paneId, next.name, r, claude)
            if (notRun) await this.deliver(deps, next.owner, aboutPane(paneId), notRun)
          } catch (e) { deps.api.log(`comando ${next.name} de ${paneId} falhou: ${(e as Error).message}`) }
        }
        // The command was typed (or failed): the pane settles before a delivery or the ronda may start a turn there.
        if (list.length === 0) this.release(paneId, true)
      }
      for (const [paneId, list] of [...this.byPane]) if (list.length === 0) { this.byPane.delete(paneId); this.release(paneId, false) }
    } finally {
      this.running = false
      if (this.byPane.size === 0 && this.timer) { clearInterval(this.timer); this.timer = undefined }
    }
  }

  /** Reads the mark, types the command and starts the watch that hands the screen back to the owner. */
  private async fireWithReturn(deps: VerbDeps, paneId: string, next: Waiting, claude: boolean): Promise<void> {
    const label = `/${next.name}`
    const mark = deps.api.slots.readScreen(paneId).end
    const typedAt = this.clock.now()
    try {
      const r = await runCommand(deps, next.owner, paneId, next.name, next.args)
      touch(deps, paneId, next.owner, 'command')
      const notRun = settle(deps, paneId, next.name, r, claude)
      if (notRun) { await this.deliver(deps, next.owner, aboutPane(paneId), notRun); return }
    } catch (e) {
      deps.api.log(`comando ${next.name} de ${paneId} falhou: ${(e as Error).message}`)
      await this.deliver(deps, next.owner, aboutPane(paneId), `comando ${label} falhou: ${(e as Error).message}`)
      return
    }
    const target = (): ReturnType<typeof targetOf> => targetOf(deps, paneId)
    const ctx = (): ReturnType<typeof buildContext> => buildContext(deps as ContextDeps, next.owner, target())
    const watch = new ReturnWatch({
      // The protocol marks only a busy pane (`turn: 'busy'`); an idle pane has no `turn`. Only a missing slot is undefined.
      turn: () => { const s = deps.api.slots.get(paneId); return s === undefined ? undefined : (s.turn ?? 'idle') },
      idleSince: () => deps.api.slots.get(paneId)?.idleSince,
      paintedAt: () => deps.api.slots.paintedAt(paneId),
      userTypedAt: () => deps.api.slots.userTypedAt(paneId),
      detect: () => conductorFor(target(), 'detect').detect!(ctx()),
      readSince: async (m) => { const raw = deps.api.slots.readScreen(paneId, { since: m }); return { text: trimToEcho(await renderRaw(raw), next.name), reset: raw.reset } },
      readAll: async () => trimToEcho(await renderRaw(deps.api.slots.readScreen(paneId)), next.name),
    }, { typedAt, mark, self: paneId === next.owner }, this.clock)
    this.watches.add(watch)
    void watch.run().then(async (result: ReturnResult | undefined) => {
      this.watches.delete(watch)
      if (!result) return
      if (result.outcome === 'gone') deps.api.log(`retorno de ${next.name} em ${paneId}: a guia sumiu, nada a entregar`)
      const body = returnBody(label, result)
      if (body !== undefined) await this.deliver(deps, next.owner, aboutPane(paneId), body)
    }).catch((e: unknown) => { this.watches.delete(watch); deps.api.log(`retorno de ${next.name} em ${paneId} falhou: ${(e as Error).message}`) })
  }

  /** Ends the pane's reservation, if it has one: `typed` makes the pane settle first. */
  private release(paneId: string, typed: boolean): void {
    const claim = this.claims.get(paneId)
    if (!claim) return
    this.claims.delete(paneId)
    claim.release(typed)
  }

  /** A system message that opens a turn in the owner (the way the pause notice goes); nothing for an owner that is away. */
  private async deliver(deps: VerbDeps, owner: string, about: DeliveryAbout, body: string): Promise<void> {
    if (!ownerIsThere(deps.api, owner)) return
    try { await deps.api.delivery.deliver(owner, { kind: 'notice', from: SYSTEM_FROM, body, about }) } catch (e) { deps.api.log(`retorno a ${owner} falhou: ${(e as Error).message}`) }
  }

  dispose(): IDisposable {
    return toDisposable(() => {
      if (this.timer) clearInterval(this.timer)
      this.timer = undefined
      this.byPane.clear()
      for (const paneId of [...this.claims.keys()]) this.release(paneId, false)
      for (const w of [...this.watches]) w.dispose()
      this.watches.clear()
    })
  }
}

export const commandVerb: VerbDef = {
  name: 'command',
  needsProof: true,
  description: "Run a command of the agent's CLI (for example `compact`, `clear`) on one of your panes. Without `guia`, or with your own pane, it needs your own pane to be given to you (\"de si\") and runs when your current turn ends and the person is not typing: it answers `deferred` now. Refuses with `busy` when the engine cannot take it mid-turn.",
  help: 'Roda um comando do CLI do agente (/compact, /clear) numa guia.',
  input: { type: 'object', properties: { guia: { ...GUIA_PROP, description: 'Absent: your own pane.' }, name: { type: 'string', description: "The command without the slash: 'compact', 'clear'." }, args: { type: 'string' }, return: { type: 'boolean', description: 'Default true: the command waits for the pane to be free, and when it stops the screen it left comes back to you as a notice. Pass false only to explicitly discard the result.' } }, required: ['name'] },
  positional: ['guia', 'name'],
  async run(deps, caller, args) {
    const name = wantString(args, 'name').replace(/^\//, '')
    const extra = optString(args, 'args')
    const wantsReturn = args.return !== false
    const guia = optString(args, 'guia') ?? ownPaneOf(caller)
    return issueCommand(deps, caller, commanded(deps, caller, guia, 'command'), name, extra, wantsReturn)
  },
}

/**
 * Issues a command on a pane already resolved by `commanded` (the shared body of `agents command` and `agents compact`): on the
 * caller's own pane it is deferred to the end of its turn; on a pane it commands it is queued (with `return`) or typed at once.
 */
export async function issueCommand(deps: VerbDeps, caller: VerbCaller, resolved: ReturnType<typeof commanded>, name: string, extra: string | undefined, wantsReturn: boolean): Promise<VerbResult> {
  const { paneId, eff, target } = resolved
  conductorFor(target, 'command', caller)
  if (paneId === caller.slotId) {
    if (eff.via !== 'self') refuse('not-commanded', 'a sua própria guia não foi dada a você ("de si")')
    deps.pending.add(paneId, caller.slotId, name, extra, wantsReturn)
    touch(deps, paneId, caller.slotId, 'command')
    if (wantsReturn) return ok(`Comando ${name} adiado para o fim do seu turno; o resultado volta como aviso.`, { deferred: true, return: true })
    return ok(`Comando ${name} adiado para o fim do seu turno.`, { deferred: true })
  }
  await awakeTarget(deps, paneId, 'command')
  if (wantsReturn) {
    // The queue's one timer serves every pane: it is never armed inside a being's scope.
    outside(deps, () => deps.pending.add(paneId, caller.slotId, name, extra, true))
    return ok(`Comando ${name} na fila da guia; vai quando o turno dela acabar e a pessoa estiver quieta, e o resultado volta como aviso.`, { deferred: true, return: true })
  }
  refuseWhileOpening(deps, paneId)
  const r = await runCommand(deps, caller.slotId, paneId, name, extra)
  touch(deps, paneId, caller.slotId, 'command')
  const notRun = settle(deps, paneId, name, r, isClaudePane(paneId, deps))
  if (notRun) return ok(`${notRun[0]!.toUpperCase()}${notRun.slice(1)}.`, { sent: false, unsent: r.unsent!.reason })
  return ok(`Comando ${name} enviado.`, { sent: true })
}
