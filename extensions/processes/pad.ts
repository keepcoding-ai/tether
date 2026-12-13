// The pad "Processos" on the agent-resources mold (app/renderer/resource-pad.ts): the machine's free memory on top; the header
// of the mold with the lifecycle's counts and the memory the running processes use, sort (name, memory) and filter behind its
// one icon, "Portas" a toggle of the pad's header; the processes by agent (who looks after it, else who started it); a row per
// process on the mold's management (pad-row.ts: the state's dot, the name over ports · lease · purpose, the memory, and on hover
// ⏹ Parar or ✕ Fechar, ↻ Religar, ▤ Ver saída; the rest in the "⋯"), "Limpar N" per agent and in the pad's menu, the mold's one
// confirm and its undo line; the detail inside the pad is the process' card and output (process-view.ts) with "← voltar" and Esc.
// "Portas" lists who listens where; a process' name there goes to its row.
//
// What it costs (mind: a tela leve do tether):
//   - one process event builds that process' record only, O(1), and the mold redraws its row only if it shows something new
//     and is in view; the badge, the header's numbers and "N rodando" follow from counts kept per event, never a scan;
//   - no redraw on a clock: the machine's memory every 15 s, while a pad shows, writes one line;
//   - an agent renamed redraws the rows whose chips name it (an index by slot), nothing else;
//   - hidden, a pad's mold only keeps the model.
import { identityOf, ownerMarkOf, type Identity } from '../../app/renderer/agent-identity.ts'
import { groupMoreButton } from '../../app/renderer/resource-pad-bar.ts'
import { createResourcePad, type ResourcePad, type ResourcePadTestView } from '../../app/renderer/resource-pad.ts'
import { createRowPins, type RowPins } from '../../app/renderer/resource-pad-pins.ts'
import type { ResourceRecord, RowAction as BarAction } from '../../app/renderer/resource-pad-rules.ts'
import type { ContextMenuEntry, Disposable, PadHost, PadView, TetherUi } from '../../app/renderer/ext-api.ts'
import { RETENTION_KEY, retentionDaysOf } from '../../app/shared/resource-life.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { PortRow } from '../../src/daemon/ports.ts'
import type { ProcAuthor, ProcState } from '../../src/daemon/procs.ts'
import type { ProcProblem } from '../../src/daemon/proc-problems.ts'
import { asksYou, contextLine, groupLine, isOpenProblem, problemBadge, problemCrumb, problemRequests, PROBLEM_REQUEST_KINDS } from './pad-problems.ts'
import { button, type CardParts, el } from './card-parts.ts'
import { PAD_ID, REQUEST_HOME } from './manifest.ts'
import { isRecipeId, RECIPE_ACTIONS, recipeProcOf, recipeRecord, recipeRowId, RECIPES, RECIPES_LABEL, recipesSummary, type RecipeRowState, startRecipe, START_RECIPE } from './pad-recipes.ts'
import type { ContributedProcRecipe } from '../../app/renderer/proc-recipes.ts'
import { ALL_BAR_ACTIONS, type BarId } from './pad-row-actions.ts'
import { processManage } from './pad-row.ts'
import {
  ATTENTION, ATTENTION_LABEL, groupOwner, NOBODY, NOBODY_LABEL, ownerSlot, PROC_SORTS, PROC_WORDS, procRecord, processesAdapter, type RowState, YOU, YOU_LABEL,
} from './pad-records.ts'
import { EMPTY_OPEN_TEXT, EMPTY_TEXT, endedNeeded, isLive, portRowView, procBadge, FORCE_REASON, type RowAction, systemMemoryText } from './proc-rules.ts'

const SYS_MEMORY_EVERY_MS = 15_000
/** A burst of removals (a "Liberar", an expiry) asks tetherd for the reserve's count once. */
const RESERVE_DELAY_MS = 300
const MB = 1_048_576

export type View = 'procs' | 'ports'

/** What the pads ask of the extension: the acts on a process (renderer.ts) and the detail's view. */
export interface PadActs {
  act(name: string, a: RowAction): void
  /** The row's "⋯" under its button: what did not fit in the bar, then the process' menu. */
  moreMenu(name: string, opener: HTMLElement, more: readonly BarAction[]): void
  /** The process' card and output inside `host` (the detail); `timeline`: open its timeline. */
  detail(name: string, host: HTMLElement, timeline: boolean): Disposable
}

interface Mine { live: boolean; mb: number; needed: boolean; slots: string[]; owner: string }

const authorSlots = (p: ProcState): string[] => {
  const out = new Set<string>()
  const add = (by: ProcAuthor | undefined): void => { if (by?.slotId) out.add(by.slotId) }
  add(p.startedBy); add(p.stoppedBy); add(p.card.registeredBy)
  for (const u of p.uses ?? []) add(u.by)
  return [...out]
}

/** The pads' shared state: the records, the counts kept per event, the ports and the machine's memory. */
export class ProcessPads {
  readonly ui: TetherUi
  readonly parts: CardParts
  private readonly acts: PadActs
  private readonly views = new Set<Pad>()
  private readonly rows = new Map<string, RowState>()
  private readonly records = new Map<string, ResourceRecord>()
  private readonly mine = new Map<string, Mine>()
  /** Processes whose row names a slot (a chip): an agent renamed redraws these only. */
  private readonly bySlot = new Map<string, Set<string>>()
  private readonly slotNames = new Map<string, string | undefined>()
  /** The pane behind an owner key, to name its group and go to it. */
  private readonly ownerSlots = new Map<string, string>()
  private live = 0
  private memMB = 0
  /** Per owner (a group): its running processes and their memory, kept per event (the group's summary and bar). */
  private readonly ownerLive = new Map<string, number>()
  private readonly ownerMB = new Map<string, number>()
  /** Per group: how many ended (closed) processes it holds, for its "N encerrados ›" link. */
  private readonly ownerEnded = new Map<string, number>()
  /** The problems tetherd found, by the process that carries each (src/daemon/proc-problems.ts), and the person's pick. */
  private problems: readonly ProcProblem[] = []
  private readonly problemOn = new Map<string, ProcProblem>()
  private asking = 0
  private requestsSig = ''
  private requests: ReturnType<typeof problemRequests> = []
  readonly picked = new Map<string, string>()
  private attention = 0
  private reserved = 0
  private reserveTimer: ReturnType<typeof setTimeout> | undefined
  private retention: number
  private memClock: ReturnType<typeof setInterval> | undefined
  sysMem: { freeMB: number; totalMB: number } | undefined
  ports: PortRow[] | undefined
  portsError: string | undefined
  private portsVersion = 0
  readonly adapter: ReturnType<typeof processesAdapter>
  /** The detail's timeline opens with it once (the "⋯"'s "Histórico"). */
  timelineNext = false
  private readonly onTouch: (name: string) => void
  /** The "Receitas" rows: the contributed recipes by row id, their records, and the person's act on each. */
  private readonly recipes = new Map<string, { c: ContributedProcRecipe; rec: ResourceRecord }>()
  private readonly recipeRows = new Map<string, RecipeRowState>()
  /** The tether's home, asked of the daemon half once (a recipe's `${home}`). */
  private home: Promise<string> | undefined

  constructor(ui: TetherUi, parts: CardParts, acts: PadActs, onTouch: (name: string) => void) {
    this.ui = ui
    this.parts = parts
    this.acts = acts
    this.onTouch = onTouch
    this.retention = retentionDaysOf(ui.settings.get<number>(RETENTION_KEY))
    const ok = <T>(r: { t: string; message?: string }, v: T): T => { if (r.t === 'error') throw new Error(r.message ?? 'erro'); return v }
    this.adapter = processesAdapter({
      // Every reading of tetherd's counts keeps the reserve's (the mold reads them after Esvaziar, Restaurar and Liberar,
      // which no process event follows): the counts pushed on the next event never bring an old Lixeira back.
      resources: async () => {
        const r = await ui.procs.resources()
        const c = ok(r, r.t === 'ok' && r.resources ? r.resources : { active: 0, closed: 0, reserved: 0 })
        this.reserved = c.reserved
        return c
      },
      reserved: async () => { const r = await ui.procs.reserved(); return ok(r, r.t === 'ok' ? r.procs ?? [] : []) },
      restore: async name => (await ui.procs.restore(name)).t === 'ok',
      empty: async names => { const r = await ui.procs.empty(names); return ok(r, r.t === 'ok' ? r.names ?? [] : []) },
      forget: async name => (await ui.procs.forget(name)).t === 'ok',
      // The pad's close asked first when another agent uses it: going ahead is the person's decision, as the dialog's "Parar agora".
      stop: async name => {
        const r = await ui.procs.stop(name, {})
        return (r.t === 'error' && r.code === 'proc-in-use' ? await ui.procs.stop(name, { force: FORCE_REASON }) : r).t === 'ok'
      },
      start: async name => (await ui.procs.start(name)).t === 'ok',
      get: name => ui.procs.get(name),
    }, () => this.memMB * MB)
  }

  register(): IDisposable[] {
    this.reload()
    this.applyRecipes()
    return [
      this.ui.procs.onDidChangeRecipes(() => this.applyRecipes()),
      this.ui.pads.register({ id: PAD_ID, create: host => new Pad(host, this) }),
      this.ui.procs.onDidChange(e => { if (e.problems) this.applyProblems(); else if (e.names) this.apply(e.names); else this.reload() }),
      this.ui.agents.onDidChange(pane => this.agentChanged(pane.slotId)),
      this.ui.settings.onChange(RETENTION_KEY, v => { this.retention = retentionDaysOf(v) }),
      { dispose: () => { clearTimeout(this.reserveTimer); if (this.memClock) clearInterval(this.memClock) } },
    ]
  }

  // ---- the model ----

  rowOf(name: string): RowState {
    let r = this.rows.get(name)
    if (!r) this.rows.set(name, r = {})
    return r
  }
  row(name: string): RowState | undefined { return this.rows.get(name) }
  /** The person's own state of a row changed (an act in flight, a refusal, the confirmation): its row and card follow. */
  touch(name: string): void {
    this.apply([name])
    this.onTouch(name)
  }

  retentionDays(): number { return this.retention }
  agentName(slotId: string): string | undefined { return this.ui.agents.get(slotId)?.name }

  // ---- the problems ----

  /** The open or recently resolved problem a process carries. */
  problemOf(name: string): ProcProblem | undefined { return this.problemOn.get(name) }
  /** The badge of an open problem on its row ('porta'), '' for none. */
  problemBadgeOf(name: string): string { const p = this.problemOn.get(name); return p && isOpenProblem(p) ? problemBadge(p) : '' }
  requestsNow(): ReturnType<typeof problemRequests> { return this.requests }
  problemById(id: string): ProcProblem | undefined { return this.problems.find(p => p.id === id) }

  /** tetherd's problems changed: the rows that carry one (before or now) are redrawn, the strip and the badge follow. */
  private applyProblems(): void {
    this.problems = this.ui.procs.problems()
    const touched = new Set(this.problemOn.keys())
    this.problemOn.clear()
    for (const p of this.problems) {
      const name = p.procs[0]
      if (!name) continue
      const cur = this.problemOn.get(name)
      if (!cur || (isOpenProblem(p) && !isOpenProblem(cur))) this.problemOn.set(name, p)
      touched.add(name)
    }
    const asking = this.problems.filter(asksYou).length
    const changedBadge = asking !== this.asking
    this.asking = asking
    this.apply([...touched])
    for (const n of touched) this.onTouch(n)
    this.requests = problemRequests(this.problems, n => this.records.get(n)?.owner ?? NOBODY)
    const sig = this.requests.map(r => `${r.id}\u0000${r.title}\u0000${r.owner}`).join('\u0001')
    if (sig !== this.requestsSig) { this.requestsSig = sig; for (const v of this.views) v.mold.setRequests(this.requests) }
    if (changedBadge) this.ui.pads.setBadge(PAD_ID, procBadge(this.attention + this.asking, this.live))
  }

  /** The person answers a problem from its detail: Aplicar (the picked option) or Adiar 1 h. */
  async answer(id: string, act: { option?: string; snooze?: boolean }): Promise<string | undefined> {
    const r = await this.ui.procs.answerProblem(id, act)
    return r.t === 'error' ? r.message : undefined
  }

  groupSummary(owner: string): string {
    if (owner === RECIPES) return recipesSummary(this.recipes.size)
    return groupLine(this.ownerLive.get(owner) ?? 0, this.ownerMB.get(owner) ?? 0, this.groupShare(owner))
  }
  /** How many processes of a group ended (are closed). */
  groupEnded(owner: string): number { return this.ownerEnded.get(owner) ?? 0 }
  /** A group's share of the memory the running processes use (its bar), 0..1. */
  groupShare(owner: string): number { return this.memMB > 0 ? Math.min(1, (this.ownerMB.get(owner) ?? 0) / this.memMB) : 0 }

  ownerLabel(owner: string): string {
    if (owner === ATTENTION) return ATTENTION_LABEL
    if (owner === YOU) return YOU_LABEL
    if (owner === NOBODY) return NOBODY_LABEL
    if (owner === RECIPES) return RECIPES_LABEL
    const slot = this.ownerSlots.get(owner)
    return slot && this.ui.agents.get(slot) ? this.ui.agents.nameOf(slot) : owner
  }
  /** The identity of a group's agent (its engine and emblem or letter) while its pane is in the tether; the other groups have none. */
  ownerIdentity(owner: string): Identity | undefined {
    const slot = this.ownerSlots.get(owner)
    const pane = slot ? this.ui.agents.get(slot) : undefined
    return slot && pane ? identityOf({ kind: pane.kind, name: pane.name, seed: slot, emblem: this.ui.panes.personEmblem(slot) }) : undefined
  }
  ownerPane(owner: string): string | undefined {
    const slot = this.ownerSlots.get(owner)
    return slot && this.ui.agents.get(slot) ? slot : undefined
  }

  allRecords(): ResourceRecord[] { return [...this.records.values()] }
  /** What the icon's badge counts: the requests (open problems asking her, ended processes someone needed), never a plain end. */
  attentionCount(): number { return this.attention + this.asking }
  isEmpty(): boolean { return this.records.size === 0 }

  /** The whole board again (the first load, a new connection to tetherd). */
  private reload(): void {
    const seen = new Set<string>()
    const list = this.ui.procs.list()
    for (const p of list) seen.add(p.name)
    const gone = [...this.records.keys()].filter(n => !seen.has(n))
    this.apply(list.map(p => p.name).concat(gone))
    this.applyProblems()
    this.askReserved()
  }

  /** These processes changed or went: their records, the counts, and each pad's mold. */
  private apply(names: readonly string[]): void {
    const now = Date.now()
    const before = { live: this.live, attention: this.attention, memMB: this.memMB, total: this.records.size }
    let removed = false
    const owners = new Set<string>()
    const groups = new Set<string>()
    for (const name of names) {
      const p = this.ui.procs.get(name)
      this.forgetMine(name, groups)
      if (!p) {
        if (this.records.delete(name)) { removed = true; for (const v of this.views) v.mold.remove(name) }
        this.rows.delete(name)
        continue
      }
      const m: Mine = { live: isLive(p), mb: isLive(p) ? p.memoryMB ?? 0 : 0, needed: endedNeeded(p), slots: authorSlots(p), owner: groupOwner(p) }
      this.mine.set(name, m)
      this.ownerCount(m, 1, groups)
      if (m.live) this.live++
      if (m.needed) this.attention++
      this.memMB += m.mb
      for (const s of m.slots) {
        let set = this.bySlot.get(s)
        if (!set) { this.bySlot.set(s, set = new Set()); this.slotNames.set(s, this.agentName(s)) }
        set.add(name)
      }
      const r = procRecord(p, this.rows.get(name), s => this.agentName(s), now, this.problemBadgeOf(name))
      const slot = ownerSlot(p)
      if (slot && this.ownerSlots.get(r.owner) !== slot) { this.ownerSlots.set(r.owner, slot); owners.add(r.owner) }
      this.records.set(name, r)
      for (const v of this.views) v.mold.upsert(r)
    }
    for (const o of owners) for (const v of this.views) v.mold.relabel(o)
    for (const g of groups) for (const v of this.views) v.mold.refreshGroup(g)
    if (before.attention !== this.attention || before.live !== this.live) this.ui.pads.setBadge(PAD_ID, procBadge(this.attention + this.asking, this.live))
    if (before.live !== this.live || before.memMB !== this.memMB || before.total !== this.records.size) this.pushCounts()
    for (const v of this.views) v.drawEmpty()
    if (removed) this.askReserved()
  }

  /** A process' share in its owner's numbers, added (1) or taken (-1); the groups whose numbers moved are collected. */
  private ownerCount(m: Mine, sign: 1 | -1, groups: Set<string>): void {
    if (!m.live) {
      this.ownerEnded.set(m.owner, (this.ownerEnded.get(m.owner) ?? 0) + sign)
      groups.add(m.owner)
      return
    }
    this.ownerLive.set(m.owner, (this.ownerLive.get(m.owner) ?? 0) + sign)
    this.ownerMB.set(m.owner, (this.ownerMB.get(m.owner) ?? 0) + sign * m.mb)
    groups.add(m.owner)
  }

  private forgetMine(name: string, groups: Set<string>): void {
    const m = this.mine.get(name)
    if (!m) return
    this.mine.delete(name)
    this.ownerCount(m, -1, groups)
    if (m.live) this.live--
    if (m.needed) this.attention--
    this.memMB -= m.mb
    for (const s of m.slots) this.bySlot.get(s)?.delete(name)
  }

  private agentChanged(slotId: string): void {
    const name = this.agentName(slotId)
    if (!this.bySlot.has(slotId) || this.slotNames.get(slotId) === name) return
    this.slotNames.set(slotId, name)
    this.apply([...this.bySlot.get(slotId)!])
    for (const [owner, slot] of this.ownerSlots) if (slot === slotId) for (const v of this.views) v.mold.relabel(owner)
  }

  /** The header's numbers, from the counts kept per event (the reserve's from tetherd's last answer). */
  private pushCounts(): void {
    const c = { active: this.live, closed: this.records.size - this.live, reserved: this.reserved, ...(this.memMB > 0 ? { bytes: this.memMB * MB } : {}) }
    for (const v of this.views) { v.mold.setCounts(c); v.syncContext() }
  }
  liveCount(): number { return this.live }
  liveMB(): number { return this.memMB }

  private askReserved(): void {
    if (this.reserveTimer !== undefined) return
    this.reserveTimer = setTimeout(() => {
      this.reserveTimer = undefined
      void this.adapter.counts().then(() => { this.pushCounts() }, () => {})
    }, RESERVE_DELAY_MS)
  }

  // ---- the recipes ("Receitas") ----

  recipeRecords(): ResourceRecord[] { return [...this.recipes.values()].map(x => x.rec) }

  /** The contributed recipes changed (an extension on or off): their rows follow; nothing starts. */
  private applyRecipes(): void {
    const now = new Map(this.ui.procs.recipes().map(c => [recipeRowId(c), c]))
    for (const id of [...this.recipes.keys()]) {
      if (now.has(id)) continue
      this.recipes.delete(id)
      this.recipeRows.delete(id)
      for (const v of this.views) v.mold.remove(id)
    }
    for (const [id, c] of now) this.recipeChanged(id, c)
    for (const v of this.views) v.mold.refreshGroup(RECIPES)
  }

  private recipeChanged(id: string, c = this.recipes.get(id)?.c): void {
    if (!c) return
    const rec = recipeRecord(c, this.recipeRows.get(id))
    this.recipes.set(id, { c, rec })
    for (const v of this.views) v.mold.upsert(rec)
  }

  private homeOf(): Promise<string> {
    const asked = this.home ??= this.ui.daemon.request<string>(REQUEST_HOME).then(h => {
      if (typeof h !== 'string' || !h) throw new Error('resposta vazia')
      return h
    })
    asked.catch(() => { if (this.home === asked) this.home = undefined })
    return asked
  }

  /** "Ligar": the process is created and started now, with the recipe's lease; a refusal stays on the row until the next try. */
  async startRecipe(id: string): Promise<void> {
    const c = this.recipes.get(id)?.c
    if (!c || this.recipeRows.get(id)?.busy) return
    this.recipeRows.set(id, { busy: true })
    this.recipeChanged(id)
    const r = await startRecipe(c, {
      home: () => this.homeOf(),
      ports: async () => { const p = await this.ui.procs.ports(); return p.t === 'error' ? { error: p.message ?? 'Não deu para ler as portas.' } : { rows: p.ports ?? [] } },
      create: async (name, recipe, lease) => { const p = await this.ui.procs.create(name, recipe, { lease }); return p.t === 'error' ? { error: p.message ?? 'O tether recusou.' } : {} },
    })
    if (!this.recipes.has(id)) return
    this.recipeRows.set(id, r.ok ? {} : { error: r.error })
    this.recipeChanged(id)
    if (r.ok) for (const v of this.views) v.mold.reveal(recipeProcOf(id))
  }

  // ---- the views ----

  add(p: Pad): void { this.views.add(p); p.mold.setRecords([...this.allRecords(), ...this.recipeRecords()]); this.pushCounts(); if (this.requests.length) p.mold.setRequests(this.requests) }
  remove(p: Pad): void { this.views.delete(p); this.syncClocks() }

  /** The machine's memory, only while a pad shows. */
  syncClocks(): void {
    const shown = [...this.views].some(v => v.visible)
    if (shown && !this.memClock) { void this.loadSysMem(); this.memClock = setInterval(() => { void this.loadSysMem() }, SYS_MEMORY_EVERY_MS) }
    if (!shown && this.memClock) { clearInterval(this.memClock); this.memClock = undefined }
  }
  private async loadSysMem(): Promise<void> {
    const r = await this.ui.procs.memory()
    if (r.t === 'ok' && r.memory) { this.sysMem = r.memory; for (const v of this.views) v.drawSysMem() }
  }
  async loadPorts(): Promise<void> {
    const r = await this.ui.procs.ports()
    if (r.t === 'error') { this.portsError = r.message; this.ports = undefined } else { this.portsError = undefined; this.ports = r.ports ?? [] }
    this.portsVersion++
    for (const v of this.views) v.drawPorts(this.portsVersion)
  }
  portsAt(): number { return this.portsVersion }

  act(name: string, a: RowAction): void { this.acts.act(name, a) }
  moreMenu(name: string, opener: HTMLElement, more: readonly BarAction[]): void { this.acts.moreMenu(name, opener, more) }
  detail(name: string, host: HTMLElement, timeline: boolean): Disposable { return this.acts.detail(name, host, timeline) }

  /** The pad on screen (the E2E's view). */
  shown(): Pad | undefined { return [...this.views].find(v => v.element.isConnected) ?? [...this.views][0] }
  /** Every group open in every pad (the E2E's gesture, as a click on each header). */
  expandAll(owner?: string): void {
    const owners = owner ? [owner] : [...new Set(this.allRecords().map(r => r.owner))]
    for (const v of this.views) for (const o of owners) v.mold.expand(o)
  }
}

/** A closed process' own action in Fechados: its card and output (the mold's ↺ starts it again, its ✕ sends it to the reserve). */
const CLOSED_ACTIONS = [{ id: 'output', label: 'Saída' }] as const

export class Pad implements PadView {
  readonly element = el('div', 'pr-pad')
  visible = false
  view: View
  readonly mold: ResourcePad
  /** The person's pins on the row bar (the quick-actions setting). */
  private readonly rowPins: RowPins
  private readonly host: PadHost
  private readonly pads: ProcessPads
  private readonly info = el('div', 'pr-info')
  private readonly sys = el('span', 'pr-sysmem')
  private readonly portsView = el('div', 'pr-ports-view')
  private readonly portsBody = el('div', 'pr-ports-body')
  private portsScroll = 0
  private portsDrawn = -1
  private detailName: string | undefined

  constructor(host: PadHost, pads: ProcessPads) {
    this.host = host
    this.pads = pads
    const state = (host.state && typeof host.state === 'object' ? host.state : {}) as { view?: unknown; sort?: unknown }
    this.view = state.view === 'ports' ? 'ports' : 'procs'
    this.element.dataset.pad = PAD_ID
    this.sys.dataset.role = 'sysmem'
    this.info.append(this.sys)
    const bar = el('div', 'pr-ports-bar')
    bar.append(button('pr-btn', 'Atualizar', () => { void pads.loadPorts() }))
    this.portsView.append(bar, this.portsBody)
    this.portsView.addEventListener('scroll', () => { this.portsScroll = this.portsView.scrollTop }, { passive: true })
    this.rowPins = createRowPins('processes', 'Processos: linha', () => this.mold.restyleRows())
    this.rowPins.note([...ALL_BAR_ACTIONS, ...RECIPE_ACTIONS])
    const manage = processManage({ act: (n, id: BarId) => { pads.act(n, id) }, more: (n, opener, more) => { pads.moreMenu(n, opener, more) } })
    this.mold = createResourcePad({
      adapter: pads.adapter, ownerLabel: o => pads.ownerLabel(o), ownerMark: ownerMarkOf(o => pads.ownerIdentity(o)), words: PROC_WORDS, sorts: PROC_SORTS, className: 'pr-rpad',
      // An old board's sort ('memory') is the mold's 'size'.
      initial: { ...state, sort: state.sort === 'memory' ? 'size' : state.sort },
      overscan: 6, personOwner: YOU, lastOwner: RECIPES, emptyText: EMPTY_TEXT, emptyOpenText: EMPTY_OPEN_TEXT,
      onStateChange: () => host.persist(),
      manage: {
        ...manage,
        // A recipe row ("Receitas") has one action, ▶ Ligar; every other row is a process.
        actions: r => (isRecipeId(r.id) ? RECIPE_ACTIONS : manage.actions?.(r) ?? []),
        onAction: (r, id, b) => { if (!isRecipeId(r.id)) manage.onAction?.(r, id, b); else if (id === START_RECIPE.id) void pads.startRecipe(r.id) },
        onMore: (r, opener, more) => {
          if (!isRecipeId(r.id)) { manage.onMore?.(r, opener, more); return }
          const at = opener.getBoundingClientRect()
          pads.ui.menus.context(at.left, at.bottom, [{ id: 'processes.recipe-start', icon: START_RECIPE.icon, label: START_RECIPE.tip, run: () => { void pads.startRecipe(r.id) } }], opener, { menu: 'row', label: 'Processos: linha', strip: false, preset: true })
        },
        pinned: () => this.rowPins.pinned(),
      },
      // Looking never acts: a click on a recipe row opens nothing and starts nothing (only its ▶ Ligar does).
      onActivate: r => isRecipeId(r.id),
      onMenuChange: () => host.menuChanged(),
      onGroupActivate: (owner, target) => {
        // "N encerrados ›" opens Fechados (not filtered by owner: the closed view lists every owner, newest first).
        if ((target as Element | null)?.closest?.('.pr-gend')) { this.mold.openClosed(); return true }
        // The group's "⋯": the mold's "Fechar tudo" of this agent.
        const more = (target as Element | null)?.closest?.<HTMLElement>('.pr-gmore')
        if (more) {
          const at = more.getBoundingClientRect()
          pads.ui.menus.context(at.left, at.bottom, this.mold.groupMenuEntries(owner), more, { menu: 'group', label: 'Processos: grupo', strip: false, preset: true })
          return true
        }
        const slot = pads.ownerPane(owner)
        if (!slot || !(target as Element | null)?.closest?.('.rpad-owner')) return false
        pads.ui.agents.focus(slot)
        return true
      },
      groupSummary: owner => pads.groupSummary(owner),
      groupExtra: {
        create: () => { const x = el('span', 'pr-gx'); const b = el('button', 'pr-gend'); b.type = 'button'; b.dataset.role = 'ended'; b.hidden = true
          const more = groupMoreButton('pr-gmore', 'Mais ações do grupo')
          x.append(b, more); return x },
        bind: (box, g) => {
          const link = box.firstElementChild as HTMLButtonElement
          const n = pads.groupEnded(g.owner)
          const text = n > 0 ? `${n} ${n === 1 ? 'encerrado' : 'encerrados'} ›` : ''
          if (link.textContent !== text) link.textContent = text
          if (link.hidden !== (n <= 0)) link.hidden = n <= 0
          const more = box.lastElementChild as HTMLElement
          if (more.hidden !== (g.owner === RECIPES)) more.hidden = g.owner === RECIPES
          const slot = pads.ownerPane(g.owner)
          const row = box.parentElement
          row?.classList.toggle('is-agent', !!slot)
          const owner = row?.querySelector<HTMLElement>('.rpad-owner')
          const title = slot ? `Ir para o painel de ${pads.ownerLabel(g.owner)}` : ''
          if (owner && owner.title !== title) owner.title = title
        },
      },
      renderDetail: (r, body) => {
        this.detailName = r.id
        const timeline = pads.timelineNext
        pads.timelineNext = false
        const d = pads.detail(r.id, body, timeline)
        return { dispose: () => { d.dispose(); if (this.detailName === r.id) this.detailName = undefined } }
      },
      // A stopped process that asks for attention, or carries an open problem, stays in its group until it is looked at or solved.
      listed: r => r.state === 'active' || !!r.keep,
      requestKinds: PROBLEM_REQUEST_KINDS,
      onRequest: ids => { const p = pads.problemById(ids[0] ?? ''); if (p?.procs[0]) this.openDetail(p.procs[0]) },
      crumbTitle: r => { const p = pads.problemOf(r.id); return p && isOpenProblem(p) ? `${r.title} · ${problemCrumb(p)}` : r.title },
      closedActions: () => CLOSED_ACTIONS,
      onClosedAction: r => { this.openDetail(r.id) },
      retentionDays: () => pads.retentionDays(),
      setCrumb: c => host.setCrumb?.(c),
      filterId: 'processes.pad-filter',
      onMode: m => { this.element.classList.toggle('is-inner', m !== 'list') },
    })
    this.element.append(this.info, this.mold.element, this.portsView)
    pads.add(this)
    this.applyView()
    this.drawSysMem()
    this.drawEmpty()
    if (this.view === 'ports') void pads.loadPorts()
  }

  /** The detail of a process (its card and output inside the pad), from the list. */
  openDetail(name: string, timeline = false): void {
    if (this.view !== 'procs') this.setView('procs')
    this.pads.timelineNext = timeline
    this.mold.openDetail(name)
    this.pads.timelineNext = false
  }
  detailOf(): string | undefined { return this.detailName }

  /** The header's context: how many are running ("3 rodando"), nothing at zero. */
  syncContext(): void {
    this.host.setContext(contextLine(this.pads.liveCount(), this.pads.liveMB()))
  }

  /** The header's context set by hand (the E2E of the header's room). */
  setContextText(text: string | undefined): void { this.host.setContext(text) }

  drawSysMem(): void {
    const m = this.pads.sysMem
    const text = m ? systemMemoryText(m) : ''
    if (this.sys.textContent !== text) this.sys.textContent = text
    if (m) this.sys.dataset.freeMb = String(m.freeMB)
  }

  drawEmpty(): void {
    this.element.classList.toggle('is-empty', this.pads.isEmpty())
  }

  menu(): ContextMenuEntry[] {
    const ports = this.view === 'ports'
    return [{
      id: 'processes.ports', icon: 'plugs-connected', label: 'Portas', tip: ports ? 'Voltar aos processos' : 'Ver quem ouve em cada porta', pin: 'primary', checked: ports,
      run: () => this.setView(ports ? 'procs' : 'ports'),
    }, ...(ports ? [] : this.mold.menuEntries())]
  }

  setView(v: View): void {
    if (this.view === v) return
    this.view = v
    this.applyView()
    this.host.persist()
    this.host.menuChanged()
    if (v === 'ports') void this.pads.loadPorts()
  }

  private applyView(): void {
    const ports = this.view === 'ports'
    this.element.dataset.view = this.view
    this.mold.setVisible(this.visible && !ports)
    // Hidden, a scroller forgets where it was: the position goes back from what it last said.
    if (ports) this.portsView.scrollTop = this.portsScroll
  }

  /** From the ports view to a process' row. */
  reveal(name: string): void {
    this.setView('procs')
    this.mold.reveal(name)
  }

  drawPorts(version: number): void {
    if (version === this.portsDrawn) return
    this.portsDrawn = version
    const body = this.portsBody
    const { ports, portsError } = this.pads
    if (portsError) { body.replaceChildren(el('div', 'pr-err', portsError)); return }
    if (!ports) { body.replaceChildren(el('p', 'pr-empty', 'Lendo as portas…')); return }
    if (!ports.length) { body.replaceChildren(el('p', 'pr-empty', 'Nenhuma porta ouvindo nem declarada.')); return }
    const table = el('div', 'pr-ports')
    for (const row of ports.map(portRowView)) {
      const line = el('div', 'pr-port-row')
      line.dataset.port = String(row.port)
      line.dataset.listening = String(row.listening)
      const port = el('span', 'pr-port-num', String(row.port))
      const who = row.proc ? button('pr-chip link', row.who, () => this.reveal(row.proc!)) : el('span', row.listening ? 'pr-who' : 'pr-who free', row.who)
      who.dataset.role = 'who'
      line.append(port, who)
      if (row.declared) line.append(el('span', 'pr-declared', row.declared))
      table.append(line)
    }
    body.replaceChildren(table)
  }

  serialize(): unknown { return { ...this.mold.serialize(), view: this.view } }
  focus(): void { if (this.view === 'ports') this.portsView.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }); else this.mold.focus() }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.mold.setVisible(visible && this.view === 'procs')
    if (visible && this.view === 'ports') this.portsView.scrollTop = this.portsScroll
    this.pads.syncClocks()
  }

  testView(reset: boolean): ResourcePadTestView { return this.mold.testView(reset) }

  dispose(): void {
    this.rowPins.dispose()
    this.mold.dispose()
    this.pads.remove(this)
  }
}
