// The real Regency pane (extensions/regency/renderer/pane.ts) on the stand-in page (channel-dom.ts), with the real channel's
// view in its centre, over a house whose acts wait until the test answers them.
import type { PaneWork } from '../../../app/renderer/pane-work.ts'
import { regencyModelOf, stateCounts, type DecisionInput, type RegencyInput } from '../../../extensions/regency/model.ts'
import { systemModelOf, type InUseRefusal, type SystemAgentInput, type SystemProcInput } from '../../../extensions/regency/system-rules.ts'
import { FakeElement, loadChannelViews, loadView, page } from './channel-dom.ts'
import { settle } from './effort-dom.ts'

export type Commit = (name: string) => boolean | Promise<boolean>

export interface Regency extends Required<Pick<PaneWork, 'pending' | 'capture' | 'restore' | 'leaving'>> {
  readonly element: FakeElement
  readonly state: Record<string, unknown> & { channelId?: string; collapsed: readonly string[] }
  init(p: { api: { id: string; updateParameters(p: Record<string, unknown>): void }; params?: unknown }): void
  paint(): void
  select(id: string | undefined): void
  setView(view: 'desk' | 'agent'): void
  setFilter(filter: string): void
  setQuery(query: string): void
  openSystemColumn(section?: string): void
  closeSystem(): void
  startRename(key: string, commit: Commit, what: 'desk' | 'pane'): boolean
  dispose(): void
}

interface RegencyModule { RegencyPane: new (host: unknown) => Regency }

/** An act the house has not answered. */
export interface Asked { name: string; args: unknown[]; resolve(v?: unknown): void; reject(e: Error): void }

interface Views { mountEmbed(place: FakeElement, id: string, opts: object): unknown }

let mod: RegencyModule
let createChannelViews: (host: unknown) => unknown

export async function loadRegency(): Promise<void> {
  mod = await loadView<RegencyModule>('extensions/regency/renderer/pane.ts')
  ;({ createChannelViews } = await loadChannelViews())
}

const channelOf = (id: string): RegencyInput['channels'][number] =>
  ({ id, name: id, title: id, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: '' }) as unknown as RegencyInput['channels'][number]

export const REFUSED: InUseRefusal = {
  sentence: 'Em uso.', lines: ['ana usa'],
  exits: [{ id: 'wait', label: 'Esperar', hint: 'x', waitMs: 10 }, { id: 'force', label: 'Forçar', hint: 'x', needsReason: true }, { id: 'cancel', label: 'Cancelar', hint: 'x' }],
}

/** The house of a test: what the Regency reads, and what it asked. */
export class House {
  asked: Asked[] = []
  /** What was said of a rename that was refused. */
  refusedNames: string[] = []
  /** Every parameter the pane kept, and how many times it asked to save. */
  params: Array<Record<string, unknown>> = []
  saves = 0
  channels = ['c_1', 'c_2', 'c_3']
  channelsOn = true
  loadingChannels = false
  /** undefined: the efforts are off, or have not answered. */
  decisions: DecisionInput[] | undefined = [this.decision('d1'), this.decision('d2', { options: ['sim', 'não'], rev: 3 })]
  review = true
  desks = [{ id: 'm1', name: 'Obra' }, { id: 'm2', name: 'Horta' }]
  procs: SystemProcInput[] = [{ name: 'servidor-nomeado', status: 'running', card: { cwd: 'C:\\pasta' }, pid: 1, envNames: ['CHAVE'] }]
  agents: SystemAgentInput[] = [
    { id: 'a1', name: 'ana', kind: 'claude', alive: true },
    { id: 'a2', name: 'bia', kind: 'claude', alive: true, ronda: { intervalMs: 600_000, nextAt: '2030-01-01T00:00:00.000Z', criterion: 'até o fim' } },
  ]
  private readonly views = createChannelViews({
    request: (name: string, args: { channel: string }) => {
      if (name === 'members') return Promise.resolve({ channel: channelOf(args.channel), members: [{ id: 'a1', name: 'ana', muted: false, since: '', by: 'user', alive: true, path: 'inside' }], removed: [] })
      if (name === 'history') return Promise.resolve({ channel: channelOf(args.channel), more: false, last: 0, lines: [], polls: [] })
      return this.ask(name, args)
    },
    onEvent: () => ({ dispose() {} }),
    marks: { of: () => ({ unread: 0, toMe: 0, seen: 0 }), asksOf: () => [], owedOf: () => [], viewed() {}, attended() {}, paneChanged() {}, onDidChange: () => ({ dispose() {} }) },
    channels: () => this.channels.map(channelOf),
    agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => ({ dispose() {} }), moderatorName: () => undefined,
    files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) },
    keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
  }) as Views

  decision(id: string, over: Partial<DecisionInput> = {}): DecisionInput {
    return { effortId: 'e_1', id, question: `Pergunta ${id}`, askedByName: 'ana', askedAt: `2026-01-01T00:00:0${id.slice(1)}.000Z`, rev: 0, ...over }
  }

  ask<T>(name: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => { this.asked.push({ name, args, resolve: v => { resolve(v as T) }, reject }) })
  }

  /** The last act asked, with this name. */
  last(name: string): Asked {
    const a = this.asked.findLast(x => x.name === name)
    if (!a) throw new Error(`nothing asked: ${name}`)
    return a
  }

  private input(q: { collapsed: readonly string[]; filter: RegencyInput['filter']; query: string; effortFolds?: readonly string[] }): RegencyInput {
    const decisions = this.decisions
    return {
      desks: { desks: this.desks.map(d => ({ ...d, color: 'blue', kind: 'queue', asleep: false, panes: [{ id: `${d.id}-p`, type: 'note', icon: 'note', title: `Guia de ${d.name}` }] })) },
      owners: { desk: {}, pane: {} }, channels: this.channels.map(channelOf), channelMarks: {}, agents: [], since: {},
      collapsed: [...q.collapsed], filter: q.filter, query: q.query,
      ...(decisions ? {
        efforts: {
          efforts: [{ id: 'e_1', title: 'Obra', status: this.review ? 'review' : 'doing', owner: 'a1', ownerName: 'ana', openDecisions: decisions.length, updated: '2026-01-01T00:00:00.000Z' }],
          decisions, todayStart: 0, folds: [...q.effortFolds ?? []],
        },
      } : {}),
    } as RegencyInput
  }

  private readonly system = {
    model: () => systemModelOf({
      now: Date.parse('2026-01-01T00:00:00.000Z'), procs: this.procs, agents: this.agents, folders: [],
      profiles: [{ id: 'p', name: 'perfil', agent: 'claude', env: { CHAVE: 'valor-da-variavel' } }],
    }),
    procsActive: () => true, identity: () => undefined, seen() {}, tick() {},
    proc: (act: string, name: string, opts?: object) => this.ask('proc', act, name, opts),
    peekLog: () => ({ refusal: 'Sem registro.' }),
    setRonda: (id: string, change: object) => this.ask('setRonda', id, change),
    offRonda: (id: string, force: boolean) => this.ask('offRonda', id, force),
    menu: (_x: number, _y: number, entries: unknown) => { this.menu = entries as House['menu'] },
    logOnDesk: () => this.ask('logOnDesk'),
  }
  /** The last menu opened. */
  menu: Array<{ label: string; run(): void }> = []

  private readonly host = {
    system: this.system,
    view: (q: Parameters<House['input']>[0]) => { const input = this.input(q); return { model: regencyModelOf(input), counts: stateCounts(input) } },
    quicked: () => undefined, loading: () => this.loadingChannels, identity: () => undefined, lines: () => undefined, immersionKey: () => '',
    channel: (id: string) => (this.channels.includes(id) ? channelOf(id) : undefined),
    openChannels: () => this.channels.map(channelOf),
    star: (id: string, on: boolean) => this.ask<void>('star', id, on),
    mount: (place: FakeElement, id: string, opts: object) => (this.channelsOn ? this.views.mountEmbed(place, id, opts) : undefined),
    pickChannel: () => this.ask<string | undefined>('pickChannel'),
    renameRefused: (what: string) => { this.refusedNames.push(what) },
    saved: () => { this.saves++ }, visible: () => true, gone() {},
    efforts: {
      open() {}, channelOf: () => ({ is: 'off' }), clickFailed() {}, peek() {}, create() {},
      answer: (...args: unknown[]) => this.ask<boolean>('answer', ...args),
      accept: (...args: unknown[]) => this.ask<boolean>('accept', ...args),
    },
  }

  private readonly alive = new Set<Regency>()

  /** A pane, painted once unless `painted` says otherwise (as when the Regency is not the visible desk). */
  async open(params: object = { channelId: 'c_1' }, painted = true): Promise<Regency> {
    const pane = new mod.RegencyPane(this.host)
    this.alive.add(pane)
    page.body.append(pane.element)
    pane.init({ api: { id: 'regency:main', updateParameters: p => { this.params.push(p) } }, params })
    if (painted) pane.paint()
    await settle()
    return pane
  }

  gone(pane: Regency): void {
    this.alive.delete(pane)
    pane.dispose()
    pane.element.remove()
  }

  end(): void { for (const p of [...this.alive]) this.gone(p) }
}

export { FakeElement, page, settle }
