// Hands one recorded fault to an agent, on the person's explicit request. Nothing is typed by this module: it goes by the
// agent door's delivery. An agent whose CLI takes channel messages gets it from inside (a new pane: once it is up); any
// other one only through the delivery's terminal path, which exists for a pane held by an agent. With no such path the
// request fails and nothing is queued.
import { faultReport, reportDigest } from '../../app/shared/fault-report.ts'
import type { FaultHandResult, FaultSeen, FaultTarget } from '../../app/shared/fault-hand.ts'
import type { Fault, FaultLine } from '../core/faults.ts'
import type { DeliveryMessage, DoorDelivery, DoorSlots } from './door/types.ts'
import type { SlotState } from './protocol.ts'

/** How long a pane resumed for this waits for its agent to open the channel. */
export const RESUME_CHANNEL_MS = 30_000

/** A report still queued after this long is dropped: it is never read long after the person's act. */
export const REPORT_TTL_MS = 10 * 60_000

export interface FaultHandDeps {
  /** The registry's lines of one signature, oldest first. */
  faultLines(sig: string): Promise<FaultLine[]>
  slots: Pick<DoorSlots, 'get' | 'awake' | 'create'>
  delivery: Pick<DoorDelivery, 'deliver' | 'cancel' | 'routeOf'>
  /** The CLI of this agent kind starts a turn from a channel message. */
  takesChannel(kind: string): boolean
  /** Resolves once the slot's channel is open, or after `ms`. */
  channelOpen(slotId: string, ms: number): Promise<void>
  /** The id of the desk a pane may be born in; throws saying why it may not. */
  desk(ref: string): string
}

const NO_PATH = 'O tether não consegue entregar a este agente: o programa dele não recebe mensagens por dentro. Nada foi enviado.'

const fail = (message: string, slotId?: string): FaultHandResult => ({ ok: false, message, ...(slotId ? { slotId } : {}) })

const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

function targetOf(raw: unknown): FaultTarget | undefined {
  const t = raw as { slotId?: unknown; new?: { kind?: unknown; cwd?: unknown; desk?: unknown; profileId?: unknown } } | null | undefined
  if (isText(t?.slotId)) return { slotId: t.slotId }
  const n = t?.new
  if (!n || !isText(n.kind) || !isText(n.cwd) || !isText(n.desk)) return undefined
  return { new: { kind: n.kind, cwd: n.cwd, desk: n.desk, ...(isText(n.profileId) ? { profileId: n.profileId } : {}) } }
}

const CHANGED = 'O texto que você viu não está mais no registro. Nada foi enviado. A lista foi atualizada: confira o texto e mande de novo.'

/** The numbers go into the text: only a count and dates pass. */
function seenOf(raw: unknown): FaultSeen | undefined {
  const s = raw as Partial<FaultSeen> | null | undefined
  const isDate = (v: unknown): v is string => isText(v) && Number.isFinite(Date.parse(v))
  if (!s || !isText(s.digest) || !Number.isSafeInteger(s.count) || s.count! < 1 || !isDate(s.first) || !isDate(s.last)) return undefined
  return { digest: s.digest, count: s.count!, first: s.first, last: s.last }
}

/** The stored occurrence whose report is the one seen, newest first; a repeating error writes many, with varying text. */
async function shownFault(lines: readonly FaultLine[], { digest, count, first, last }: FaultSeen): Promise<Fault | undefined> {
  const tried = new Set<string>()
  for (let i = lines.length - 1; i >= 0; i--) {
    const { sig, kind, source, message, stack } = lines[i]!
    const key = JSON.stringify([source, message, stack])
    if (tried.has(key)) continue
    tried.add(key)
    const fault: Fault = { sig, kind, source, message, stack, count, first, last }
    if (await reportDigest(fault) === digest) return fault
  }
  return undefined
}

const expiry = (): string => new Date(Date.now() + REPORT_TTL_MS).toISOString()

const messageOf = (fault: Fault): DeliveryMessage => ({ kind: 'message', from: { name: 'pessoa', id: 'user', role: 'user' }, body: faultReport(fault), about: { kind: 'fault', id: fault.sig } })

export function createFaultHand(deps: FaultHandDeps): (args: unknown) => Promise<FaultHandResult> {
  const { slots, delivery } = deps
  const isUp = (s: SlotState): boolean => s.status === 'running' || s.status === 'starting'

  async function toOpen(fault: Fault, slotId: string): Promise<FaultHandResult> {
    const before = slots.get(slotId)
    if (!before) return fail('A guia escolhida não existe mais. Nada foi enviado.')
    if (before.kind === 'shell') return fail('A guia escolhida é um terminal, não um agente. Nada foi enviado.')
    const resumed = !isUp(before)
    if (resumed) await slots.awake(slotId, 'entrega de uma falha')
    const channel = deps.takesChannel(before.kind)
    if (resumed && channel && delivery.routeOf(slotId) === 'wait') await deps.channelOpen(slotId, RESUME_CHANNEL_MS)
    const state = slots.get(slotId)
    if (!state) return fail('A guia escolhida não existe mais. Nada foi enviado.')
    if (!isUp(state)) return fail('O agente desta guia não está rodando. Nada foi enviado.')
    const reachable = (): boolean => channel ? delivery.routeOf(slotId) !== 'wait' : !!slots.get(slotId)?.held
    if (!reachable()) return fail(channel ? 'O agente desta guia não está ouvindo agora; tente de novo em instantes. Nada foi enviado.' : NO_PATH)
    const r = await delivery.deliver(slotId, messageOf(fault), { until: expiry(), ...(channel ? {} : { paths: ['terminal'] as const }) })
    if (r.state === 'dropped') return fail('A guia escolhida não existe mais. Nada foi enviado.')
    if (r.unsent) return fail('O texto ficou na caixa do agente sem ser enviado: confira a guia antes de tentar de novo.', slotId)
    if (r.state !== 'queued') return { ok: true, slotId, state: 'sent' }
    if (reachable()) return { ok: true, slotId, state: 'queued' }
    delivery.cancel(r.id)
    return fail('O agente deixou de ouvir antes de receber. Nada foi enviado.')
  }

  async function toNew(fault: Fault, spec: Extract<FaultTarget, { new: unknown }>['new']): Promise<FaultHandResult> {
    if (!deps.takesChannel(spec.kind)) return fail('Um agente novo deste tipo não recebe mensagens por dentro: escolha outro. Nada foi aberto nem enviado.')
    const slot = await slots.create({ kind: spec.kind, cwd: spec.cwd, desk: deps.desk(spec.desk), ...(spec.profileId ? { profileId: spec.profileId } : {}) })
    if (slot.status === 'error' || slot.status === 'exited') return fail(`O agente novo não abriu${slot.error ? `: ${slot.error}` : ''}. Nada foi enviado.`, slot.slotId)
    const r = await delivery.deliver(slot.slotId, messageOf(fault), { paths: ['inside'], until: expiry() })
    if (r.state === 'dropped') return fail('O agente novo foi fechado antes de receber. Nada foi enviado.')
    return { ok: true, slotId: slot.slotId, state: r.state === 'queued' ? 'queued' : 'sent' }
  }

  return async args => {
    const { sig, target: raw, seen: rawSeen } = (args ?? {}) as { sig?: unknown; target?: unknown; seen?: unknown }
    const target = targetOf(raw)
    const seen = seenOf(rawSeen)
    if (!isText(sig) || !target || !seen) return fail('Pedido de entrega inválido. Nada foi enviado.')
    try {
      const lines = await deps.faultLines(sig)
      if (!lines.length) return fail('Esta falha não está mais no registro. Nada foi enviado.')
      const fault = await shownFault(lines, seen)
      if (!fault) return fail(CHANGED)
      return 'slotId' in target ? await toOpen(fault, target.slotId) : await toNew(fault, target.new)
    } catch (e) {
      return fail(`Não foi possível entregar: ${(e as Error).message}`)
    }
  }
}
