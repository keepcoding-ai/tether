// How a tab leaves its place when the PERSON closes or moves it: the core's own paths (main.ts closePanel, closeGuide,
// runMove, the drawer moves, and a tab dragged to another frame in desk.ts) hand the work to PaneLeave (pane-leave.ts), so
// nothing typed in the tab goes away without a question. What saves by itself is saved first; what can be carried is
// carried (capture, then restore in the new instance); what would be lost is asked about.
//
// The owner path (an extension acting for an agent, door/host.ts) stays as it is: it refuses with `unsaved` through
// `settleForOwner` (pane-work.ts), which reads the same declaration.
//
// Pure: the window, dockview, the daemon and the dialogs come in through `GuideExitsHost`, so the unit tests run this code
// with the real Desk over a made-up dock. Only types are imported from the DOM side.
import type { AddPanelOptions, IDockviewPanel, SerializedDockview } from 'dockview-core'
import { choiceToRemember, rememberedClose, type DialogAnswer, type DialogSpec } from '../shared/dialog.ts'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import type { Desk } from './desk.ts'
import { deskContent, type DeskLayout, type DrawerLayout } from './layout.ts'
import type { MoveOp } from './move-rules.ts'
import { PaneLeave, type CloseHook, type LeaveNotice, type LeaveQuestion, type LeaveResult, type MoveUnit } from './pane-leave.ts'
import { holdsWork, type PaneWorkDeclaration } from './pane-work.ts'
import { WAITING_CLOSE } from './waiting-pane.ts'

/** The choice of the question about a loss that goes ahead (situations.ts `leaveSituation`). */
export const LEAVE_CHOICE = 'leave'
/** The choice of the same question that saves first, offered only when everything listed can be saved. */
export const SAVE_CHOICE = 'save'
/** The choice of a notice that tries to put a draft (or a tab) back again (situations.ts `leaveNoticeSituation`). */
export const RETRY_CHOICE = 'retry'

export interface GuideExitsHost {
  /** The open pane, wherever it lives. */
  find(id: string): IDockviewPanel | undefined
  /** The pane's live content (the object its type created): another object means another instance. */
  content(id: string): object | undefined
  /** Its type's `work`. */
  work(id: string): PaneWorkDeclaration | undefined
  /** More than one open pane has this id (a layout of before). */
  repeated?(id: string): boolean
  /** The pane whose pad holds this one. */
  ownerOf(id: string): string | undefined
  slot(id: string): SlotState | undefined
  /** Reads now what closing the pane leaves to reopen (and the desk it left); the function registers it, once it closed. */
  closing(id: string): () => void
  /** Removes the pane from wherever it lives. */
  remove(panel: IDockviewPanel): void
  /** The person's own close mark (closedByPerson): set before the daemon may take the pane, taken away when it stays. */
  mark(id: string, closing: boolean): void
  closeSituation(slot: SlotState): DialogSpec
  /** The question before closing a pane whose slot waits on this machine (waiting-pane.ts); undefined: it does not wait. */
  waitingSituation?(id: string): DialogSpec | undefined
  leaveSituation(question: LeaveQuestion): DialogSpec
  noticeSituation(notice: LeaveNotice): DialogSpec
  /** The answer remembered for a situation. */
  confirmation(situation: string): string | undefined
  rememberConfirmation(situation: string, choice: string): void
  ask(spec: DialogSpec): Promise<DialogAnswer>
  /** An `error` reply resolves, it does not throw. */
  request(body: { t: 'stop' | 'forget'; slotId: string }): Promise<Reply>
  /** The place a move scope names: a desk, the drawer or a pad. */
  scopeDesk(scope: string): Desk | undefined
  /** The options to build the pane again elsewhere. */
  paneOptions(panel: IDockviewPanel): AddPanelOptions
  /** What follows a place's refusal (self-pad-rules.ts `SELF_PAD_NEXT.gesture`). */
  refusedNext?: string
  /** Calls `fn` after `ms`; the function cancels it. */
  timer?(ms: number, fn: () => void): () => void
}

export interface GuideExits {
  readonly leave: PaneLeave
  /** The tab ×, "Fechar", closeGuide. `ask: false`: a slot's process is left running with no question (the overlay's card). */
  close(id: string, opts?: { ask?: boolean }): Promise<LeaveResult>
  /** "Mover…" (and what opens it: a tab dropped on a desk, a pad link). */
  move(op: MoveOp): Promise<LeaveResult>
  /** Any other way the person takes tabs elsewhere (the drawer, a drag between frames): `units` read again at every check. */
  carry(units: () => readonly MoveUnit[], refusal?: () => string | undefined): Promise<LeaveResult>
  /**
   * "Fechar mesa…" with "stop": of `ids`, the tabs that would lose something are closed first, after the same question as
   * the ×; their processes are left running (the desk stops them after). True: none of them is left, so the desk may go;
   * false (cancelled, not saved, failed): the desk stays.
   */
  closeDesk(ids: readonly string[]): Promise<boolean>
}

const DOCK_POSITION = { left: 'left', right: 'right', above: 'top', below: 'bottom', within: 'center' } as const

export function createGuideExits(host: GuideExitsHost): GuideExits {
  /** The process behind a slot's tab: the same question as before, after what the tab itself would lose. */
  const slotHook: CloseHook = {
    id: 'slot',
    applies: view => host.slot(view.id) !== undefined,
    run: async (view, _actor, how) => {
      const slot = host.slot(view.id)
      if (!slot) return true
      host.mark(view.id, true) // before the daemon's answer: 'forget' may take the pane before this returns
      let done = false
      try {
        const spec = host.closeSituation(slot)
        // Only an answer the dialog offers to remember is honoured ('stop' only where the person ticked it); 'forget' always asks.
        let choice = how === 'detach' ? 'detach' : rememberedClose(spec, host.confirmation(spec.situation))
        if (!choice) {
          const answer = await host.ask(spec)
          choice = answer.choice
          const remembered = choiceToRemember(spec, answer)
          if (remembered) host.rememberConfirmation(spec.situation, remembered)
        }
        if (choice === 'cancel') return false
        if (choice === 'stop') await host.request({ t: 'stop', slotId: slot.slotId })
        if (choice === 'forget') await host.request({ t: 'forget', slotId: slot.slotId })
        done = true
        return true
      } finally {
        if (!done) host.mark(view.id, false)
      }
    },
  }

  /** A pane whose slot waits here: closing it takes it from the other machine too, so it is asked however it is closed. */
  const waitingHook: CloseHook = {
    id: 'waiting',
    applies: view => host.waitingSituation?.(view.id) !== undefined,
    run: async view => {
      const spec = host.waitingSituation?.(view.id)
      return !spec || (await host.ask(spec)).choice === WAITING_CLOSE
    },
  }

  const timer = host.timer ?? ((ms: number, fn: () => void): (() => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) })

  const leave: PaneLeave = new PaneLeave({
    view: id => {
      const panel = host.find(id)
      if (!panel) return undefined
      const owner = host.ownerOf(id)
      return { id, title: panel.api.title ?? '', instance: host.content(id) ?? panel, work: host.work(id), ...(owner !== undefined ? { owner } : {}) }
    },
    isPinned: () => false,
    ...(host.repeated ? { repeated: host.repeated } : {}),
    ask: async question => {
      const { choice } = await host.ask(host.leaveSituation(question))
      return choice === LEAVE_CHOICE || (choice === SAVE_CHOICE && question.save !== undefined ? 'save' : false)
    },
    notify: notice => { tell(notice) },
    remove: view => {
      const panel = host.find(view.id)
      if (!panel) return
      host.mark(view.id, true)
      host.remove(panel)
    },
    closing: view => host.closing(view.id),
    hooks: [slotHook, waitingHook],
    timer,
  })

  /** A notice; with `retry`, trying again puts back what is still held, and tells again what still is not. */
  function tell(notice: LeaveNotice): void {
    void host.ask(host.noticeSituation(notice)).then(answer => {
      if (answer.choice !== RETRY_CHOICE) return
      for (const id of notice.ids) leave.retry(id)
      const waiting = new Set(leave.waiting().map(w => w.id))
      const still = notice.ids.filter(id => waiting.has(id))
      if (still.length > 0) tell({ ...notice, ids: still })
    }, () => {})
  }

  function close(id: string, opts: { ask?: boolean } = {}): Promise<LeaveResult> {
    return leave.close({ actor: 'person', how: opts.ask === false ? 'detach' : 'ask', panes: () => (host.find(id) ? [id] : []) })
  }

  /** What `op` takes and where; `within`: dockview moves the pane inside its own frame, the same instance, nothing to lose. */
  function plan(op: MoveOp): { error?: string; units: MoveUnit[]; within?: () => void } {
    const fail = (error: string): { error: string; units: MoveUnit[] } => ({ error, units: [] })
    const source = host.scopeDesk(op.from)
    const target = host.scopeDesk(op.scope)
    if (!source || !target) return fail('A mesa de destino não existe mais.')
    const paneOp = op.op === 'pane-beside' || op.op === 'pane-new-frame'
    const entering = paneOp ? [op.slotId] : source.frames.get(op.frameId)?.dock.panels.map(p => p.id) ?? []
    const refused = target.refusal(entering)
    if (refused) return fail(host.refusedNext ? `${refused} ${host.refusedNext}` : refused)
    if (op.op === 'pane-beside' || op.op === 'pane-new-frame') {
      const panel = source.getPanel(op.slotId)
      const srcFrame = source.frameOf(op.slotId)
      if (!panel || !srcFrame) return fail('O painel não está mais lá.')
      if (op.op === 'pane-new-frame') {
        return { units: [paneUnit(source, op.slotId, host.paneOptions(panel), options => {
          const frame = target.frameForNew(op.direction)
          frame.dock.addPanel(options)
          target.focusFrame(frame.id)
        })] }
      }
      const frame = target.frames.get(op.frameId)
      const ref = frame?.dock.getPanel(op.reference)
      if (!frame || !ref) return fail('O quadro de destino mudou; abra o Mover… de novo.')
      if (frame === srcFrame) {
        return { units: [], within: () => { panel.api.moveTo({ group: ref.group, position: DOCK_POSITION[op.direction] }); target.focusFrame(frame.id) } }
      }
      return { units: [paneUnit(source, op.slotId, host.paneOptions(panel), options => {
        frame.dock.addPanel({ ...options, position: { referencePanel: op.reference, direction: op.direction } } as AddPanelOptions)
        target.focusFrame(frame.id)
      })] }
    }
    if (!source.frames.has(op.frameId)) return fail('O quadro não está mais lá.')
    if (op.op === 'frame-beside' && !target.frames.has(op.referenceFrame)) return fail('O quadro de destino mudou; abra o Mover… de novo.')
    return { units: [frameUnit(source, op.frameId, view => {
      const frame = op.op === 'frame-beside' ? target.addFrameBeside(op.referenceFrame, op.direction) : target.frameForNew(op.direction)
      target.loadView(frame, view)
      target.focusFrame(frame.id)
    })] }
  }

  async function move(op: MoveOp): Promise<LeaveResult> {
    const first = plan(op)
    if (first.within && first.error === undefined) {
      first.within()
      const id = op.op === 'pane-beside' ? op.slotId : ''
      return { ok: true, done: [id], kept: [], gone: [], missing: [], held: [] }
    }
    return leave.move({ actor: 'person', how: JSON.stringify(op), refusal: () => plan(op).error, units: () => plan(op).units })
  }

  function carry(units: () => readonly MoveUnit[], refusal?: () => string | undefined): Promise<LeaveResult> {
    return leave.move({ actor: 'person', how: 'carry', units, ...(refusal ? { refusal } : {}) })
  }

  async function closeDesk(ids: readonly string[]): Promise<boolean> {
    // Fixed at the start: a tab saved at the choice holds nothing after, and still closes with the desk.
    const losing = ids.filter(id => host.find(id) !== undefined && (host.waitingSituation?.(id) !== undefined || holdsWork(host.work(id), host.content(id))))
    if (losing.length === 0) return true
    const result = await leave.close({ actor: 'person', how: 'detach', panes: () => losing.filter(id => host.find(id) !== undefined) })
    return result.ok || (result.stop?.reason === 'no-pane' && result.kept.length === 0)
  }

  return { leave, close, move, carry, closeDesk }
}

/**
 * One pane taken out of `source` and built again by `put`. Back where it was: into its group, else its frame, else the
 * desk (the frame emptied by the removal goes only in a microtask, so it is usually still there).
 */
export function paneUnit(source: Desk, id: string, options: AddPanelOptions, put: (options: AddPanelOptions) => void): MoveUnit {
  let home: { frameId: string; groupId: string } | undefined
  return {
    ids: [id],
    remove: () => {
      const panel = source.getPanel(id)
      const frame = source.frameOf(id)
      if (!panel || !frame) throw new Error('pane exits: the pane is gone')
      home = { frameId: frame.id, groupId: panel.group.id }
      source.removePanel(panel)
    },
    add: () => { put(options) },
    back: missing => {
      if (!missing.includes(id)) return
      const frame = home ? source.frames.get(home.frameId) : undefined
      const group = frame?.dock.groups.find(g => g.id === home?.groupId)
      if (frame && group) frame.dock.addPanel({ ...options, position: { referenceGroup: group } } as AddPanelOptions)
      else if (frame) frame.dock.addPanel(options)
      else source.addPanel(options)
    },
  }
}

/**
 * What closing a desk takes to its neighbour: every frame of `source` that has panes, each a frame at `target`'s edge (the
 * split layouts travel along). Read again at every check, so a pane that came in meanwhile goes too.
 */
export function deskUnits(source: Desk, target: Desk): MoveUnit[] {
  return source.frameIds
    .filter(id => (source.frames.get(id)?.dock.panels.length ?? 0) > 0)
    .map(id => frameUnit(source, id, view => { target.putFrame(view) }))
}

/** A whole frame of `source` (its split and its panes), loaded elsewhere by `place`. Back: into the emptied frame, else at the edge. */
export function frameUnit(source: Desk, frameId: string, place: (view: SerializedDockview) => void): MoveUnit {
  const ids = source.frames.get(frameId)?.dock.panels.map(p => p.id) ?? []
  let view: SerializedDockview | undefined
  return {
    ids,
    remove: () => {
      view = source.takeFrame(frameId)
      if (!view) throw new Error('pane exits: the frame is gone')
    },
    add: () => { place(view!) },
    back: missing => {
      if (!view) return
      const all = Object.keys(view.panels)
      if (all.every(id => missing.includes(id))) {
        const back = source.frames.get(frameId)
        if (back && back.dock.panels.length === 0) source.loadView(back, view)
        else source.putFrame(view)
        return
      }
      for (const id of missing) {
        const p = view.panels[id]
        if (!p) continue
        source.addPanel({ id, component: p.contentComponent ?? 'terminal', ...(p.tabComponent ? { tabComponent: p.tabComponent } : {}), ...(p.title ? { title: p.title } : {}), ...(p.params ? { params: p.params } : {}) } as AddPanelOptions)
      }
    },
  }
}

/**
 * Everything `source` holds as one desk (the frames' grid with its sizes, every frame's split and tabs, the boards' state),
 * loaded by `place` as the very same arrangement: how the drawer becomes a desk. Every pane is taken out first, so each
 * terminal detaches before its new view attaches; the slots are never touched. Back: when nothing arrived, `source` loads
 * what it held again; otherwise each missing pane goes back into `source` as a tab.
 */
export function wholeDeskUnit(source: Desk, place: (content: DrawerLayout) => void): MoveUnit {
  const ids = source.panels.map(p => p.id)
  let held: DeskLayout | undefined
  return {
    ids,
    remove: () => {
      held = source.toJSON()
      for (const frameId of source.frameIds) source.takeFrame(frameId)
    },
    add: () => { place(deskContent(held!)) },
    back: missing => {
      if (!held) return
      if (ids.every(id => missing.includes(id))) { source.fromJSON(held); return }
      for (const id of missing) {
        const p = Object.values(held.frames.views).map(v => v.panels[id]).find(x => x !== undefined)
        if (!p) continue
        source.addPanel({ id, component: p.contentComponent ?? 'terminal', ...(p.tabComponent ? { tabComponent: p.tabComponent } : {}), ...(p.title ? { title: p.title } : {}), ...(p.params ? { params: p.params } : {}) } as AddPanelOptions)
      }
    },
  }
}
