// The panes `agents open` is bringing up: from the launch until the engine's conductor sees the prompt (`boot`, ../opening.ts).
// While a pane is here its delivery is claimed, so nothing of the tether's is typed or sent into it: a first-open dialog shows no
// turn and no card to the door, and a message typed there would be lost and its Enter taken as the dialog's answer. What waits in
// the queue (the brief first) goes by itself when the claim ends with the prompt. The commander's keys are not a delivery: they
// pass (verbs/conducted.ts).
//
// The one that opened the pane is told, in the way of the notices (notices.ts): once per screen, that the opening stands on a
// question of the agent; and that the brief was not delivered, when the pane ended first. The tether answers no question it does
// not know: it says how to answer it.
//
// One wait per pane that is opening, ended with the prompt, the pane or the extension; the panes already open cost nothing.
import { slotTitle } from '../../../app/shared/agent-info.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DeliveryMessage } from '../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import type { Conductor, ConductorTarget } from '../conductor-api.ts'
import type { OpeningClock } from '../opening.ts'
import type { OwnerId } from '../rules.ts'
import { aboutPane } from './about.ts'
import { buildContext } from './context.ts'
import { clipLines, firstLine, SYSTEM_FROM } from './notices.ts'
import { ownerIsThere } from './owner.ts'
import type { VerbDeps } from './verbs/common.ts'

/** What the opener reads when the opening stands on a question of the agent. */
export function standingBody(paneId: string, desk: string, rows: readonly string[], brief: boolean): string {
  return [
    firstLine('parou numa pergunta ao abrir', paneId, desk),
    clipLines(rows.filter((r) => /[\p{L}\p{N}]/u.test(r)).join('\n')),
    `${brief ? 'A tarefa está guardada e vai sozinha' : 'O que você enviar a ela espera e vai sozinho'} quando a pergunta for respondida e o agente ficar pronto. O tether não responde por você.`,
    `Ver a tela: agents_read_screen (no terminal: agents read-screen ${paneId})`,
    `Responder com teclas: agents_keys (no terminal: agents keys ${paneId} down enter)`,
  ].join('\n')
}

/** What the opener reads when the pane ended with the brief still waiting. */
export function undeliveredBody(paneId: string, desk: string, name: string): string {
  return `${firstLine('tarefa não entregue', paneId, desk)}\nA guia ${name} terminou antes de o agente ficar pronto, e a tarefa que você passou ao abrir não chegou a ele. Para tentar de novo, abra outra guia com a tarefa.`
}

export interface OpeningPane { owner: OwnerId; slot: SlotState; target: ConductorTarget; conductor: Conductor; deskId: string }

/** The opening under way, for who opened the pane: `brief` names the delivery that waits for the prompt. */
export interface Opening { brief(deliveryId: string): void }

export class Openings {
  private readonly panes = new Set<string>()
  private readonly clock: OpeningClock | undefined
  private disposed = false

  constructor(clock?: OpeningClock) { this.clock = clock }

  /** The pane is opening: its prompt was not seen yet. */
  has(paneId: string): boolean { return this.panes.has(paneId) }

  /** Claims the pane's delivery and waits for its prompt in the background. */
  start(deps: VerbDeps, pane: OpeningPane): Opening {
    const { owner, slot, target, conductor } = pane
    const paneId = slot.slotId
    const { delivery, desks } = deps.api
    const log = (m: string): void => deps.api.log(m)
    const desk = (): string => desks.deskOf(paneId)?.name ?? desks.map()?.desks.find((d) => d.id === pane.deskId)?.name ?? 'sem mesa'
    const claim = delivery.claim(paneId, 'abertura da guia: o prompt do agente ainda não apareceu')
    let brief: string | undefined
    let over = false
    let ended = false
    /** Everything told, one after the other; the ids of the questions that still wait for a way into the opener. */
    let telling: Promise<void> = Promise.resolve()
    let waiting: string[] = []

    const tell = (msg: Omit<DeliveryMessage, 'about'>, question: boolean): void => {
      telling = telling.then(async () => {
        this.withdraw(deps, waiting)
        waiting = []
        if (question && over) return
        if (!ownerIsThere(deps.api, owner)) { log(`abertura de ${paneId}: quem abriu (${owner}) não está para ser avisado`); return }
        const r = await delivery.deliver(owner, { ...msg, about: deps.api.slots.get(paneId) ? aboutPane(paneId) : { kind: 'pane', id: paneId } })
        if (question && r.state === 'queued') waiting.push(r.id)
      }).catch((e: unknown) => log(`avisar ${owner} da abertura de ${paneId} falhou: ${(e as Error).message}`))
    }
    const lost = (id: string): void => {
      this.withdraw(deps, [id])
      tell({ kind: 'notice', from: SYSTEM_FROM, body: undeliveredBody(paneId, desk(), slotTitle(deps.api.slots.get(paneId) ?? slot)) }, false)
    }

    this.panes.add(paneId)
    void conductor.boot!(buildContext(deps, owner, target), {
      ...(this.clock ? { clock: this.clock } : {}),
      stopped: () => this.disposed,
      standing: (rows) => tell({ kind: 'request', from: { name: `${slot.kind} · ${slotTitle(deps.api.slots.get(paneId) ?? slot)}`, id: paneId, role: 'member' }, body: standingBody(paneId, desk(), rows, brief !== undefined) }, true),
    }).then((end) => { ended = end === 'ended' }).catch((e: unknown) => log(`boot de ${paneId} falhou: ${(e as Error).message}`)).finally(() => {
      over = true
      this.panes.delete(paneId)
      if (this.disposed) return // the claim ends with the extension
      if (ended && brief !== undefined) lost(brief)
      telling = telling.then(() => { this.withdraw(deps, waiting); waiting = [] })
      // `true`: the boot may have answered a dialog, so the pane settles before the first delivery is typed.
      claim.release(!ended)
    })
    return {
      brief: (id) => {
        if (over && !ended) return
        brief = id
        if (over) lost(id)
      },
    }
  }

  private withdraw(deps: VerbDeps, ids: readonly string[]): void {
    for (const id of ids) {
      try { deps.api.delivery.cancel(id) } catch { /* it was delivered meanwhile */ }
    }
  }

  dispose(): IDisposable { return toDisposable(() => { this.disposed = true }) }
}
