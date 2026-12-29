// The core's one way for an agent to tell the person something or ask her (`person notify`, `person ask`): the open items
// live here, in memory, and go to her app as `ask:items` on every change; the app draws them as the corner card
// (app/renderer/ask-card.ts) and answers with `ask:answer`. Nothing blocks the agent: both verbs return the item's id at
// once, and what became of it comes back later through the delivery, as a `notice` in the agent's own channel. A question
// never expires and can always be declined, or answered with the person's own text (`replied`: nothing granted, the text goes
// to the agent); a notice without buttons reports nothing; a notice with buttons reports the
// button, `expired` or `dismissed`. The notice's clock is the card's (it runs only while the card is in view), so the
// daemon keeps no timer. Bounded: at most ASK_MAX_OPEN items per agent, dropped when its slot is forgotten.
import type { DisposableStore, IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import {
  ASK_ANSWER_REQUEST, ASK_ITEMS_EVENT, ASK_REPLY_MAX, outcomeOf,
  type AskAction, type AskAdvanced, type AskAnswer, type AskField, type AskItemsEvent, type AskOption, type AskOutcomeKind, type AskWireItem,
} from '../../app/shared/ask-rules.ts'
import { DoorError } from './door/port.ts'
import type { DeliveryMessage, DeliveryReceipt, DoorEvents, DoorRequests, VerbCaller, VerbContribution, VerbResult } from './door/types.ts'

/** The owner the core's verbs, requests and events go under. */
export const ASK_OWNER = 'core'

/** Open items per agent (questions and notices together), as WebAskUser allows. */
export const ASK_MAX_OPEN = 3

/** How long `dispose` waits for the `dismissed` deliveries before it lets the daemon go on closing. */
export const ASK_DISPOSE_WAIT_MS = 2000

const SYSTEM_FROM = { name: 'tether', id: 'tether', role: 'system' } as const

/** The one-line summary of the extension in the door's instructions (kept inside the client's cut). */
export const ASK_SUMMARY = 'Tell the person something with `person_notify` or ask her with `person_ask`; both return at once, the outcome comes as a notice.'

export const ASK_INSTRUCTIONS = [
  'To tell the person something, call `person_notify`; to ask her, call `person_ask`. Both return an `id` at once and never wait:',
  'she answers when she can, in a card in the corner of her screen, and the outcome reaches you later as a notice in this channel',
  'naming that id. A question never expires and she may always decline it or reply in her own words (neither yes nor no). A notice without actions reports nothing back; with',
  `actions it reports the action clicked, \`expired\` or \`dismissed\`. At most ${ASK_MAX_OPEN} of your items may be open at a time.`,
].join(' ')

/** What a question is, for the in-process `ask` (the computer's): the item without its id and kind. */
export type AskQuestion = Pick<AskWireItem, 'title' | 'body' | 'options' | 'defaultOption' | 'actions' | 'advanced'>

/** The parts of the door the queue uses (the host gives them under {@link ASK_OWNER}). */
export interface AskQueueDeps {
  verbs: { register(verb: VerbContribution): IDisposable; instructions(text: string, summary?: string): IDisposable }
  delivery: { deliver(slotId: string, msg: DeliveryMessage): Promise<DeliveryReceipt>; enable(): IDisposable }
  events: DoorEvents
  requests: Pick<DoorRequests, 'handle'>
  log: (msg: string) => void
}

interface Open {
  item: AskWireItem
  /** In-process: the waiting promise gets the outcome and nothing is delivered. */
  settle?: (answer: AskAnswer) => void
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const bad = (message: string): never => { throw new DoorError('bad-request', message) }

function text(v: unknown, what: string, max: number, required = false): string | undefined {
  if (v === undefined || v === null || v === '') return required ? bad(`${what} is required`) : undefined
  if (typeof v !== 'string') return bad(`${what} must be a string`)
  const t = v.trim()
  if (!t) return required ? bad(`${what} is required`) : undefined
  return t.length > max ? t.slice(0, max) : t
}

function ids<T extends { id: string }>(list: T[], what: string): T[] {
  const seen = new Set<string>()
  for (const x of list) { if (seen.has(x.id)) bad(`${what} ids must be unique (${x.id})`); seen.add(x.id) }
  return list
}

function optionsOf(v: unknown, what: string): AskOption[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) return bad(`${what} must be a list`)
  if (v.length > 12) bad(`${what}: at most 12`)
  return ids(v.map((o, i) => {
    if (!isObj(o)) return bad(`${what}[${i}] must be {id, label}`)
    return { id: text(o.id, `${what}[${i}].id`, 64, true)!, label: text(o.label, `${what}[${i}].label`, 120, true)! }
  }), what)
}

function actionsOf(v: unknown): AskAction[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) return bad('actions must be a list')
  if (v.length > 4) bad('actions: at most 4')
  return ids(v.map((a, i) => {
    if (!isObj(a)) return bad(`actions[${i}] must be {id, label}`)
    const act: AskAction = { id: text(a.id, `actions[${i}].id`, 64, true)!, label: text(a.label, `actions[${i}].label`, 60, true)! }
    if (a.primary === true) act.primary = true
    const hint = text(a.hint, `actions[${i}].hint`, 200)
    if (hint) act.hint = hint
    return act
  }), 'actions')
}

function fieldOf(f: unknown, i: number): AskField {
  if (!isObj(f)) return bad(`advanced.options[${i}] must be an object`)
  const id = text(f.id, `advanced.options[${i}].id`, 64, true)!
  const label = text(f.label, `advanced.options[${i}].label`, 120, true)!
  if (f.type === 'check') return { id, label, type: 'check', value: f.value === true }
  if (f.type === 'text') {
    const placeholder = text(f.placeholder, `advanced.options[${i}].placeholder`, 120)
    return { id, label, type: 'text', value: typeof f.value === 'string' ? f.value.slice(0, 2000) : '', ...(placeholder ? { placeholder } : {}) }
  }
  if (f.type === 'select') {
    const choices = optionsOf(f.choices, `advanced.options[${i}].choices`) ?? []
    if (!choices.length) bad(`advanced.options[${i}].choices must not be empty`)
    const value = typeof f.value === 'string' && choices.some((c) => c.id === f.value) ? f.value : choices[0]!.id
    return { id, label, type: 'select', choices, value }
  }
  return bad(`advanced.options[${i}].type must be select, check or text`)
}

function advancedOf(v: unknown): AskAdvanced | undefined {
  if (v === undefined) return undefined
  if (!isObj(v)) return bad('advanced must be an object')
  const out: AskAdvanced = {}
  const details = text(v.details, 'advanced.details', 8000)
  if (details) out.details = details
  if (v.options !== undefined) {
    if (!Array.isArray(v.options)) bad('advanced.options must be a list')
    const fields = ids((v.options as unknown[]).slice(0, 12).map(fieldOf), 'advanced.options')
    if (fields.length) out.options = fields
  }
  return out.details || out.options ? out : undefined
}

/** The common part of an item from a verb's args (or the in-process question). */
function partsOf(args: Record<string, unknown>): Omit<AskWireItem, 'id' | 'kind' | 'slotId'> {
  const out: Omit<AskWireItem, 'id' | 'kind' | 'slotId'> = { title: text(args.title, 'title', 200, true)! }
  const body = text(args.body, 'body', 2000)
  if (body) out.body = body
  const actions = actionsOf(args.actions)
  if (actions?.length) out.actions = actions
  const advanced = advancedOf(args.advanced)
  if (advanced) out.advanced = advanced
  return out
}

/** A notice reports back only when it has buttons: then the agent learns which, or that it expired or was closed. */
const reports = (item: AskWireItem): boolean => item.kind === 'question' || !!item.actions?.length

/** The notice's body the agent reads: the id, the outcome, and what was picked. */
export function outcomeText(item: AskWireItem, answer: AskAnswer): string {
  const what = item.kind === 'question' ? 'question' : 'notice'
  if (answer.outcome === 'replied') {
    const values = answer.values ? ` She also changed the values ${JSON.stringify(answer.values)}.` : ''
    return `Your ${what} ${item.id} ("${item.title}") was replied: the person wrote to you instead of choosing. It is neither an approval nor a plain refusal, and nothing was granted.${values} Her text:\n${answer.text ?? ''}`
  }
  const parts = [`Your ${what} ${item.id} ("${item.title}") was ${answer.outcome}`]
  const picked: string[] = []
  if (answer.optionId !== undefined) picked.push(`option ${answer.optionId}`)
  if (answer.actionId !== undefined) picked.push(`action ${answer.actionId}`)
  if (picked.length) parts[0] += `: ${picked.join(', ')}`
  if (answer.values) parts.push(`values ${JSON.stringify(answer.values)}`)
  return `${parts.join('; ')}.`
}

const ITEM_PROPS = {
  title: { type: 'string', description: 'One short line: what you tell or ask.' },
  body: { type: 'string', description: 'A few lines more, shown under the title.' },
  actions: {
    type: 'array', description: 'Buttons (at most 4). `primary` marks the main one; `hint` is read in the expanded view.',
    items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, primary: { type: 'boolean' }, hint: { type: 'string' } }, required: ['id', 'label'] },
  },
  advanced: {
    type: 'object', description: 'Shown only when the person expands the card: `details` (plain text) and `options` (fields whose changed values come back with the answer).',
    properties: {
      details: { type: 'string' },
      options: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, type: { type: 'string', enum: ['select', 'check', 'text'] }, value: {}, choices: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'] } }, placeholder: { type: 'string' } }, required: ['id', 'label', 'type'] } },
    },
  },
} as const

const ID_OUTPUT = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as const

export class AskQueue {
  private readonly deps: AskQueueDeps
  /** id → open item, in arrival order. Bounded by ASK_MAX_OPEN per live slot. */
  private readonly open = new Map<string, Open>()
  private seq = 0
  private disposed = false
  private readonly stamp = Date.now().toString(36)

  constructor(deps: AskQueueDeps) {
    this.deps = deps
  }

  /** Registers the verbs, the instructions, the delivery, and the app's two requests into `own`. */
  register(own: DisposableStore): void {
    own.add(this.deps.delivery.enable())
    own.add(this.deps.verbs.instructions(ASK_INSTRUCTIONS, ASK_SUMMARY))
    own.add(this.deps.verbs.register(this.notifyVerb()))
    own.add(this.deps.verbs.register(this.askVerb()))
    own.add(this.deps.requests.handle(ASK_ITEMS_EVENT, () => this.snapshot()))
    own.add(this.deps.requests.handle(ASK_ANSWER_REQUEST, (args, ctx) => {
      // From afar the person answers what an agent told or asked her, never what the tether itself asks for one (`atPc`: it grants).
      const remote = ctx.client === 'remote'
      if (ctx.client !== 'app' && !remote) throw new DoorError('door-denied', 'só o app responde a um aviso ou pergunta')
      if (remote && isObj(args) && this.open.get(args.id as string)?.item.atPc) throw new DoorError('door-denied', 'esta pergunta só se responde no computador')
      this.answer(args)
      return {}
    }))
  }

  /** The open items, as `ask:items` carries them. */
  snapshot(): AskItemsEvent {
    return { items: [...this.open.values()].map((o) => o.item) }
  }

  /** In-process (the computer): asks and resolves with the outcome; nothing is delivered to the agent's channel. */
  ask(slotId: string, question: AskQuestion): Promise<AskAnswer> {
    return new Promise((resolve, reject) => {
      try {
        const item: AskWireItem = { ...this.questionOf(slotId, { ...question }), atPc: true }
        this.add({ item, settle: resolve })
      } catch (e) { reject(e as Error) }
    })
  }

  /** The app's `ask:answer`: an id nobody keeps (late, already answered, another window) is dropped. */
  answer(args: unknown): void {
    if (!isObj(args) || typeof args.id !== 'string' || typeof args.outcome !== 'string') bad('ask:answer: { id, outcome, optionId?, actionId?, values?, text? }')
    const a = args as Record<string, unknown>
    const entry = this.open.get(a.id as string)
    if (!entry) return
    const values = isObj(a.values) ? Object.fromEntries(Object.entries(a.values).filter(([, v]) => typeof v === 'string' || typeof v === 'boolean')) as Record<string, string | boolean> : undefined
    const answer = outcomeOf(entry.item, a.outcome as AskOutcomeKind, {
      ...(typeof a.actionId === 'string' ? { actionId: a.actionId } : {}),
      ...(typeof a.optionId === 'string' ? { optionId: a.optionId } : {}),
      ...(values ? { values } : {}),
      ...(typeof a.text === 'string' ? { text: a.text } : {}),
    })
    if (!answer && a.outcome === 'replied' && entry.item.kind === 'question') bad(`ask:answer: replied needs a text of 1 to ${ASK_REPLY_MAX} characters`)
    if (!answer) bad(`ask:answer: ${a.outcome as string} does not fit ${entry.item.id}`)
    this.close(entry, answer!)
  }

  /** The slot went away: its items go, silently (nobody is left to tell). */
  forgotten(slotId: string): void {
    let changed = false
    for (const [id, o] of this.open) if (o.item.slotId === slotId) { this.open.delete(id); changed = true }
    if (changed) this.emit()
  }

  /** The daemon closes: every open question goes back as `dismissed` (best effort, waiting a little for the deliveries). */
  async dispose(): Promise<void> {
    if (this.disposed) return
    const pending: Promise<unknown>[] = []
    for (const o of [...this.open.values()]) {
      this.open.delete(o.item.id)
      if (o.item.kind !== 'question') continue
      const answer: AskAnswer = { id: o.item.id, outcome: 'dismissed' }
      if (o.settle) o.settle(answer)
      else pending.push(this.report(o.item, answer))
    }
    this.disposed = true
    if (!pending.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.allSettled(pending), new Promise<void>((r) => { timer = setTimeout(r, ASK_DISPOSE_WAIT_MS) })])
    clearTimeout(timer)
  }

  // ---- inside --------------------------------------------------------------------------------

  private nextId(): string {
    return `ask-${this.stamp}-${++this.seq}`
  }

  private questionOf(slotId: string, args: Record<string, unknown>): AskWireItem {
    const item: AskWireItem = { id: this.nextId(), kind: 'question', slotId, ...partsOf(args) }
    const options = optionsOf(args.options, 'options')
    if (options?.length) item.options = options
    if (!item.options && !item.actions) bad('a question needs options or actions to answer with')
    if (typeof args.defaultOption === 'string' && item.options?.some((o) => o.id === args.defaultOption)) item.defaultOption = args.defaultOption
    return item
  }

  private noticeOf(slotId: string, args: Record<string, unknown>): AskWireItem {
    const item: AskWireItem = { id: this.nextId(), kind: 'notice', slotId, ...partsOf(args) }
    if (args.persistent === true) item.ttlMs = null
    else if (args.ttlMs !== undefined) {
      if (typeof args.ttlMs !== 'number' || !Number.isFinite(args.ttlMs) || args.ttlMs < 1000 || args.ttlMs > 3_600_000) bad('ttlMs must be a number of milliseconds between 1000 and 3600000')
      item.ttlMs = Math.round(args.ttlMs as number)
    }
    return item
  }

  private add(entry: Open): void {
    if (this.disposed) throw new DoorError('bad-request', 'the tether is closing')
    const slotId = entry.item.slotId
    let count = 0
    for (const o of this.open.values()) if (o.item.slotId === slotId) count++
    if (count >= ASK_MAX_OPEN) {
      throw new DoorError('bad-request', `you already have ${ASK_MAX_OPEN} open notices and questions for the person; wait until one is answered, expires or is closed`)
    }
    this.open.set(entry.item.id, entry)
    this.emit()
  }

  private close(entry: Open, answer: AskAnswer): void {
    this.open.delete(entry.item.id)
    this.emit()
    if (entry.settle) { entry.settle(answer); return }
    if (reports(entry.item)) void this.report(entry.item, answer)
  }

  private report(item: AskWireItem, answer: AskAnswer): Promise<unknown> {
    const msg: DeliveryMessage = { kind: 'notice', from: { ...SYSTEM_FROM }, body: outcomeText(item, answer), about: { kind: 'ask', id: item.id } }
    return this.deps.delivery.deliver(item.slotId, msg).catch((e: unknown) => {
      this.deps.log(`ask: não entreguei o desfecho de ${item.id} a ${item.slotId}: ${(e as Error).message}`)
    })
  }

  private emit(): void {
    this.deps.events.emit(ASK_ITEMS_EVENT, this.snapshot(), { to: 'person' })
  }

  private run(make: (slotId: string, args: Record<string, unknown>) => AskWireItem) {
    return (caller: VerbCaller, args: Record<string, unknown>): VerbResult => {
      try {
        const item = make(caller.slotId, args)
        this.add({ item })
        return { text: `id ${item.id}`, data: { id: item.id } }
      } catch (e) {
        if (e instanceof DoorError) return { text: e.message, isError: true }
        throw e
      }
    }
  }

  private notifyVerb(): VerbContribution {
    return {
      ns: 'person', name: 'notify', beings: true,
      description: 'Shows the person a notice in the corner of her screen and returns its id at once. It passes on its own (8 s, `ttlMs`, or never with `persistent`). Without actions nothing comes back; with actions, the action clicked, `expired` or `dismissed` reaches you later as a notice naming the id.',
      help: 'mostra um aviso à pessoa (some sozinho; com ações, o desfecho volta como aviso)',
      input: {
        type: 'object',
        properties: {
          ...ITEM_PROPS,
          ttlMs: { type: 'number', description: 'How long it stays in view, in ms (default 8000; 1000 to 3600000). Its time runs only while the card is in view.' },
          persistent: { type: 'boolean', description: 'Never expires: it stays until the person closes it or clicks an action.' },
        },
        required: ['title'],
      },
      outputSchema: ID_OUTPUT,
      positional: ['title'],
      exits: ['mcp', 'cli'],
      run: this.run((slotId, args) => this.noticeOf(slotId, args)),
    }
  }

  private askVerb(): VerbContribution {
    return {
      ns: 'person', name: 'ask', beings: true,
      description: 'Asks the person a question and returns its id at once, without waiting. She answers by picking an option or an action, declines, or writes to you instead; the outcome (answered with optionId/actionId and the changed advanced values, declined, replied with her text, which grants nothing, or dismissed) reaches you later as a notice naming the id. Never expires. Give `options` or `actions`.',
      help: 'faz uma pergunta à pessoa (não espera; a resposta volta como aviso)',
      input: {
        type: 'object',
        properties: {
          ...ITEM_PROPS,
          options: { type: 'array', description: 'Choices (radios; with no actions, a click on one is the answer). At most 12.', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'] } },
          defaultOption: { type: 'string', description: 'The option chosen at first.' },
        },
        required: ['title'],
      },
      outputSchema: ID_OUTPUT,
      positional: ['title'],
      exits: ['mcp', 'cli'],
      run: this.run((slotId, args) => this.questionOf(slotId, args)),
    }
  }
}
