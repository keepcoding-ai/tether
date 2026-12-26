// The polite pause on the agent door (tetherd). Two jobs, no state of its own beyond a bounded dedupe set:
//
// - The notice: the core asks `notice { slotId, batchId }` once per live entry it creates, after pause.json and the slot's
//   request file are on disk. The text and the deadline come from those files, never from the call (any pipe client can send
//   an ext-request), and an entry is noticed once. It goes inside only (typing into an agent would wake it out of turn) and is
//   dropped at the entry's deadline. It is the one delivery that passes the pause's hold on the slot (`pausePass`, honored
//   for this extension only). A receipt that says `inside` folds a `delivered` line into the report file.
// - The verbs `pause ack|done|more`: the agent's answers as MCP tools (a being answers for a pane it reaches, signed with its name). Each appends the same line the CLI (`tether pause`)
//   appends to the caller's own report file, so the file stays the one source the core folds; the reply is the model's fold
//   of that file plus the new line. The CLI exit is left out: `tether pause` is the core's own command there.
import { dirname } from 'node:path'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { pausePath, slotPauseReportPath, slotPauseRequestPath } from '../../src/core/paths.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { DeliveryReceipt, VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/door/types.ts'
import {
  applyReportLine, clockOf, isLive, MORE_MAX_MS, PAUSE_NOTICE_REQUEST, parsePauseFile,
  type PauseBatch, type PauseEntry, type PauseReportLine,
} from '../../src/daemon/pause.ts'

export { manifest } from './manifest.ts'

export const PAUSE_NS = 'pause'

/** The one-line summary of the extension in the door's instructions (kept inside the client's cut). */
export const SUMMARY = 'A gentle pause notice from the tether: answer with `pause_ack`, `pause_done` and `pause_more`; read the verbs\' descriptions.'

export const INSTRUCTIONS = [
  'Uma pausa gentil chega como aviso do tether (`kind="notice"`, `role="system"`) com o prazo no texto.',
  'Responda com estas ferramentas: `pause_ack` ao ler (o que está fazendo e onde vai parar), `pause_done` ao parar (a nota de retomada: onde parou e o próximo passo) e `pause_more` uma vez só, se o prazo não der (minutos, até 10, e o motivo).',
  'A pausa não é ordem de abandonar o trabalho: é um pedido de parar num ponto seguro dentro do prazo. No fim do prazo, quem não parou é interrompido.',
].join('\n')

type Kind = 'ack' | 'done' | 'more'

const PANE = { type: 'string', description: 'Only for one that lives outside the tether: the id of the pane whose part is answered.' }

const fail = (text: string): VerbResult => ({ text, isError: true })

export function activate(api: TetherDaemon): IDisposable[] {
  const out: IDisposable[] = []
  // Notices delivered or in flight, keyed by batch, slot and the entry's birth: one per entry. Only the current batch's keys
  // are kept, so the set never outgrows one batch.
  let noticedBatch: string | undefined
  const noticed = new Set<string>()
  // Queued notices waiting for their receipt: id -> the report line's target. Bounded by the live entries (each item
  // settles as inside or dropped by its deadline).
  const waiting = new Map<string, { slotId: string; batchId: string }>()

  const readBatch = async (): Promise<PauseBatch | undefined> => {
    const text = await api.io.tryReadText(pausePath(api.home)).catch(() => undefined)
    const batch = text === undefined ? undefined : parsePauseFile(text)
    return batch && batch.state !== 'closed' ? batch : undefined
  }

  /** The entry as the core will see it once it folds the report file (the same idempotent replay it does). */
  const foldedEntry = async (batch: PauseBatch, entry: PauseEntry): Promise<PauseEntry> => {
    const text = await api.io.tryReadText(slotPauseReportPath(api.home, entry.slotId)).catch(() => undefined)
    let e = entry
    for (const raw of (text ?? '').split('\n')) if (raw.trim()) e = applyReportLine(e, raw, batch.id)
    return e
  }

  const appendLine = async (slotId: string, line: PauseReportLine): Promise<void> => {
    const file = slotPauseReportPath(api.home, slotId)
    await api.io.mkdirp(dirname(file))
    await api.io.appendText(file, JSON.stringify(line) + '\n')
  }

  const markDelivered = (slotId: string, batchId: string): void => {
    appendLine(slotId, { ts: new Date().toISOString(), batchId, kind: 'delivered' })
      .catch((e: Error) => api.log(`não anotei a entrega do aviso de pausa a ${slotId}: ${e.message}`))
  }

  out.push(api.delivery.enable())
  out.push(api.delivery.onDidDeliver((r: DeliveryReceipt) => {
    const w = waiting.get(r.id)
    if (!w) return
    waiting.delete(r.id)
    if (r.state === 'inside') markDelivered(w.slotId, w.batchId)
  }))

  out.push(api.requests.handle<{ slotId?: unknown; batchId?: unknown }>(PAUSE_NOTICE_REQUEST, async (args) => {
    const slotId = typeof args?.slotId === 'string' ? args.slotId : undefined
    const batchId = typeof args?.batchId === 'string' ? args.batchId : undefined
    if (!slotId || !batchId) return { state: 'refused', reason: 'bad-args' }
    const batch = await readBatch()
    const entry = batch?.id === batchId ? batch.entries.find((e) => e.slotId === slotId) : undefined
    if (!batch || !entry || entry.state !== 'listening' || entry.deadlineAt === undefined) return { state: 'refused', reason: 'no-live-entry' }
    if (Date.parse(entry.deadlineAt) <= Date.now()) return { state: 'refused', reason: 'past-deadline' }
    const key = `${batchId} ${slotId} ${entry.history[0]?.at ?? entry.since}`
    if (noticedBatch !== batchId) { noticedBatch = batchId; noticed.clear() }
    if (noticed.has(key)) return { state: 'refused', reason: 'already-noticed' }
    const request = await api.io.tryReadText(slotPauseRequestPath(api.home, slotId)).catch(() => undefined)
    let body: string | undefined
    try {
      const r = JSON.parse(request ?? '') as { batchId?: unknown; text?: unknown }
      if (r.batchId === batchId && typeof r.text === 'string' && r.text.trim()) body = r.text
    } catch { /* no usable request file */ }
    if (!body) return { state: 'refused', reason: 'no-request-file' }
    noticed.add(key)
    const receipt = await api.delivery.deliver(slotId, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body, about: { kind: 'pause', id: batchId } }, { paths: ['inside'], until: entry.deadlineAt, pausePass: true })
    if (receipt.state === 'inside') markDelivered(slotId, batchId)
    else if (receipt.state === 'queued') waiting.set(receipt.id, { slotId, batchId })
    return { state: receipt.state }
  }))

  /**
   * Whose part the call answers: a pane, its own; a being, the one of the pane it names, which it has to reach. One it does not
   * reach and one that does not exist answer alike, before anything is said of the pause.
   */
  const paneOf = (caller: VerbCaller, pane: unknown): string | VerbResult => {
    if (!caller.being) return pane === undefined || pane === caller.slotId ? caller.slotId : fail('Uma guia responde só pela própria parte na pausa: tire pane e repita. Nada foi anotado.')
    if (typeof pane !== 'string' || pane === '') return fail('Diga de qual guia é a resposta (pane, o id dela). Nada foi anotado.')
    return api.reach?.sees(caller.being.id, { kind: 'pane', id: pane }) === true ? pane : fail(`Nenhuma guia tem o id ${JSON.stringify(pane)}: nada foi anotado.`)
  }

  /** The entry of the pane, folded, or the error that answers the call. */
  const entryOf = async (slotId: string, own: boolean): Promise<{ batch: PauseBatch; entry: PauseEntry } | VerbResult> => {
    const batch = await readBatch()
    if (!batch) return fail('Não há pausa em andamento: nada foi anotado.')
    const entry = batch.entries.find((e) => e.slotId === slotId)
    if (!entry) return fail(own ? 'Você não está nesta pausa: nada foi anotado.' : 'Essa guia não está nesta pausa: nada foi anotado.')
    return { batch, entry: await foldedEntry(batch, entry) }
  }

  const answer = async (kind: Kind, caller: VerbCaller, args: Record<string, unknown>, said: string, minutes?: number): Promise<VerbResult> => {
    const slotId = paneOf(caller, args.pane)
    if (typeof slotId !== 'string') return slotId
    // What a being writes in the part of a pane says who wrote it: the note is read by the person and by the pane.
    const text = caller.being ? `${caller.being.name}: ${said}` : said
    const found = await entryOf(slotId, !caller.being)
    if (!('batch' in found)) return found
    const { batch, entry } = found
    const open = isLive(entry) || (kind === 'done' && entry.state === 'stopped-silent')
    if (!open) return fail(`Sua parte nesta pausa já terminou (${entry.state}): nada foi anotado.`)
    if (kind === 'more' && entry.more) {
      return { text: `A extensão de prazo já foi usada (${entry.more.minutes} min): o prazo segue até ${clockOf(entry.deadlineAt ?? new Date().toISOString())}. Pare num ponto seguro e mande pause_done.`, data: { granted: 0, deadlineAt: entry.deadlineAt } }
    }
    const line: PauseReportLine = { ts: new Date().toISOString(), batchId: batch.id, kind, text, ...(kind === 'more' ? { minutes } : {}) }
    const next = applyReportLine(entry, line, batch.id)
    if (next === entry) {
      // ack only: the agent already said what it is doing; the line would change nothing.
      return { text: 'Já estava anotado o que você está fazendo. Ao parar, mande pause_done com a nota de retomada.', data: { state: entry.state } }
    }
    await appendLine(slotId, line)
    switch (kind) {
      case 'ack':
        return { text: `Anotado: você está preparando a parada. O prazo vai até ${next.deadlineAt ? clockOf(next.deadlineAt) : 'o fim combinado'}; ao parar, mande pause_done.`, data: { state: next.state, deadlineAt: next.deadlineAt } }
      case 'done':
        return { text: 'Anotado: parada registrada com a sua nota. Encerre o turno; a pessoa retoma você com esta nota.', data: { state: next.state } }
      case 'more': {
        const granted = next.more?.minutes ?? 0
        return { text: `Anotado: mais ${granted} ${granted === 1 ? 'minuto concedido' : 'minutos concedidos'}; o prazo agora vai até ${clockOf(next.deadlineAt!)}. Essa extensão vale uma vez só.`, data: { granted, deadlineAt: next.deadlineAt } }
      }
    }
  }

  const textArg = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

  const verbs: VerbContribution[] = [
    {
      ns: PAUSE_NS, name: 'ack', exits: ['mcp'], beings: true, houseEffect: 'The person sees the pane as preparing to stop.', houseTargets: ['pane'],
      description: 'Answer a polite pause request of the tether as soon as you read it: say what you are doing and where you will stop. Acts only on your own entry; one that lives outside the tether says in "pane" whose part it answers.',
      help: 'responde ao pedido de pausa: o que está fazendo e onde vai parar',
      input: { type: 'object', properties: { text: { type: 'string', description: 'What you are doing and where you will stop.' }, pane: PANE }, required: ['text'], additionalProperties: false },
      run: (caller, args) => {
        const text = textArg(args.text)
        return text ? answer('ack', caller, args, text) : fail('Diga o que está fazendo e onde vai parar (text).')
      },
    },
    {
      ns: PAUSE_NS, name: 'done', exits: ['mcp'], beings: true, houseEffect: 'The pane counts as stopped, and the person resumes it with the note.', houseTargets: ['pane'],
      description: 'Tell the tether you stopped for the polite pause, with the resume note (where you stopped and the next step); then end your turn. Acts only on your own entry; one that lives outside the tether says in "pane" whose part it answers.',
      help: 'avisa que parou, com a nota de retomada',
      input: { type: 'object', properties: { text: { type: 'string', description: 'The resume note: where you stopped and the next step.' }, pane: PANE }, required: ['text'], additionalProperties: false },
      run: (caller, args) => {
        const text = textArg(args.text)
        return text ? answer('done', caller, args, text) : fail('Escreva a nota de retomada: onde parou e o próximo passo (text).')
      },
    },
    {
      ns: PAUSE_NS, name: 'more', exits: ['mcp'], beings: true, houseEffect: 'The pause waits longer for the pane, once.', houseTargets: ['pane'],
      description: `Ask once for more time to reach a safe stop in a polite pause: minutes (at most ${MORE_MAX_MS / 60_000}) and the reason. Acts only on your own entry; one that lives outside the tether says in "pane" whose part it answers.`,
      help: 'pede mais tempo uma vez: minutos (até 10) e o motivo',
      input: {
        type: 'object',
        properties: {
          // No `maximum`: an ask above the cap is granted the cap (src/daemon/pause.ts applyMore), not refused.
          minutes: { type: 'number', exclusiveMinimum: 0, description: `Minutes asked for (at most ${MORE_MAX_MS / 60_000}; more is cut to that).` },
          text: { type: 'string', description: 'Why the deadline is not enough.' },
          pane: PANE,
        },
        required: ['minutes', 'text'],
        additionalProperties: false,
      },
      run: (caller, args) => {
        const m = args.minutes
        if (typeof m !== 'number' || !Number.isFinite(m) || m <= 0) return fail('minutes deve ser um número positivo de minutos (até 10).')
        const text = textArg(args.text)
        return text ? answer('more', caller, args, text, m) : fail('Diga o motivo de precisar de mais tempo (text).')
      },
    },
  ]
  for (const v of verbs) out.push(api.verbs.register(v))
  out.push(api.verbs.instructions(INSTRUCTIONS, SUMMARY))
  return out
}
