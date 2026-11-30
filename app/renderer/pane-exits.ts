// How a pane leaves its place: closing it, and "Mover…". Two functions because they share almost no deps. The window, the
// docks, the dialogs and the daemon come in as `deps`, so a unit test runs the code the app runs. Every dep reads its
// value when it is called (main.ts makes both before the desks, the drawer and the side bars exist). Nothing here runs or
// touches the DOM on import.
import type { AddPanelOptions, IDockviewPanel } from 'dockview-core'
import type { DeskInfo } from '../../src/core/desk-affinity.ts'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import { choiceToRemember, rememberedClose, type DialogAnswer, type DialogSpec } from '../shared/dialog.ts'
import type { Desk } from './desk.ts'
import { DRAWER_SCOPE, type MoveOp } from './move-rules.ts'
import type { ClosedEntry, PaneType } from './pane-registry.ts'
import { rememberedDesk } from './person-desk-rules.ts'

export interface PaneCloseDeps {
  /** The open pane, wherever it lives. */
  find(id: string): IDockviewPanel | undefined
  slot(id: string): SlotState | undefined
  /** The live type of the pane: what closing it leaves to reopen. */
  type(id: string): Pick<PaneType, 'closedEntry'> | undefined
  /** The desk the pane is in (none in the drawer or a pad). */
  deskOf(id: string): string | undefined
  /** The desks as the affinity rule sees them. */
  desks(): readonly DeskInfo[]
  /** The frames of the pad that holds the pane. */
  padDesk(id: string): Desk | undefined
  /** None while the first desk is built. */
  drawerDesk(): Desk | undefined
  removeFromDesks(panel: IDockviewPanel): void
  /** The question about closing this slot's pane (situations.ts, which pulls the icons: it comes in, not imported). */
  closeSituation(slot: SlotState): DialogSpec
  /** The answer remembered for a situation. */
  confirmation(situation: string): string | undefined
  rememberConfirmation(situation: string, choice: string): void
  ask(spec: DialogSpec): Promise<DialogAnswer>
  /** An `error` reply resolves, it does not throw. */
  request(body: { t: 'stop' | 'forget'; slotId: string }): Promise<Reply>
}

export interface PaneClose {
  closePanel(slotId: string, opts?: { ask?: boolean }): Promise<void>
  closeGuideQuiet(slotId: string, process: 'keep' | 'stop'): Promise<void>
  closeGuide(id: string): void
  closeSlotless(id: string): void
  removeAnyPanel(panel: IDockviewPanel): void
  /**
   * Panels the person closed (closePanel, closeSlotless), until the next frames check reads them: their frame becomes
   * loose with cause 'closed' (the extension closes it, with an undo); any other way a panel goes is 'lost'.
   */
  readonly closedByPerson: Set<string>
  /** The desk each closed pane left, for the way back (Ctrl+Shift+T, the bell, the sessions list). */
  readonly closedFrom: ReadonlyMap<string, string>
  /** What closing left to reopen, newest last (main.ts, "reopen the last closed pane"). */
  readonly closedPanes: Array<ClosedEntry & { paneId: string }>
}

export function createPaneClose(deps: PaneCloseDeps): PaneClose {
  const closedByPerson = new Set<string>()
  const closedFrom = new Map<string, string>()
  const closedPanes: Array<ClosedEntry & { paneId: string }> = []

  /**
   * Closing a panel puts the situation to the user (app/renderer/situations.ts) unless an answer was
   * remembered for it. `ask: false` is for the overlay's own "Fechar painel" card, whose consequence is
   * already written on it: nothing is running, so the panel just goes (the slot stays in "Slots fechados").
   */
  async function closePanel(slotId: string, opts: { ask?: boolean } = {}): Promise<void> {
    const panel = deps.find(slotId)
    if (!panel) return
    const slot = deps.slot(slotId)
    rememberClosed(slotId)
    if (!slot) { closedByPerson.add(slotId); removeAnyPanel(panel); return }
    closedByPerson.add(slotId) // before the daemon's answer: 'forget' may take the panel before settleClose returns
    if (!await settleClose(slot, opts)) { closedByPerson.delete(slotId); return }
    const still = deps.find(slotId) // `forget` makes the daemon say `removed`, which may already have taken the panel
    if (still) removeAnyPanel(still)
  }

  /**
   * Closes a pane for an extension that already asked the person: no dialog. The process is left running (`keep`) or stopped
   * first (`stop`); a pane with no slot just goes. Remembered for "reabrir o último painel fechado", like any close.
   */
  async function closeGuideQuiet(slotId: string, process: 'keep' | 'stop'): Promise<void> {
    const panel = deps.find(slotId)
    if (!panel) return
    rememberClosed(slotId)
    closedByPerson.add(slotId)
    if (deps.slot(slotId) && process === 'stop') await deps.request({ t: 'stop', slotId })
    const still = deps.find(slotId)
    if (still) removeAnyPanel(still)
  }

  /**
   * The close dialog's answer for a slot (or the remembered one), carried out on the daemon: 'stop' stops it, 'forget'
   * forgets it, 'detach' leaves it running. False when the person cancelled.
   */
  async function settleClose(slot: SlotState, opts: { ask?: boolean } = {}): Promise<boolean> {
    const { slotId } = slot
    const spec = deps.closeSituation(slot)
    // Only an answer the dialog offers to remember is honoured ('stop' only where the person ticked it); 'forget' always asks.
    let choice: string | undefined = opts.ask === false ? 'detach' : rememberedClose(spec, deps.confirmation(spec.situation))
    if (!choice) {
      const answer = await deps.ask(spec)
      choice = answer.choice
      const remembered = choiceToRemember(spec, answer)
      if (remembered) deps.rememberConfirmation(spec.situation, remembered)
    }
    if (choice === 'cancel') return false
    if (choice === 'stop') await deps.request({ t: 'stop', slotId })
    if (choice === 'forget') await deps.request({ t: 'forget', slotId })
    return true
  }

  /** "Fechar guia": the pane closes the way its tab's × closes it (a slot's pane asks what to do with the process). */
  function closeGuide(id: string): void {
    if (deps.slot(id)) void closePanel(id)
    else closeSlotless(id)
  }

  /** Closes a pane with no slot behind it (a note, a preview, a screen): remembered for "reabrir", then removed. */
  function closeSlotless(id: string): void {
    const panel = deps.find(id)
    rememberClosed(id)
    if (panel) { closedByPerson.add(id); removeAnyPanel(panel) }
  }

  function rememberClosed(id: string): void {
    const from = rememberedDesk(deps.deskOf(id), deps.desks())
    if (from) { closedFrom.delete(id); closedFrom.set(id, from); if (closedFrom.size > 200) closedFrom.delete(closedFrom.keys().next().value!) }
    const entry = deps.type(id)?.closedEntry?.(id)
    if (!entry) return
    const i = closedPanes.findIndex(c => c.key === entry.key)
    if (i !== -1) closedPanes.splice(i, 1)
    closedPanes.push({ ...entry, paneId: id })
    if (closedPanes.length > 50) closedPanes.shift()
  }

  function removeAnyPanel(panel: IDockviewPanel): void {
    const pad = deps.padDesk(panel.id)
    if (pad) pad.removePanel(panel)
    else if (deps.drawerDesk()?.getPanel(panel.id)) deps.drawerDesk()!.removePanel(panel)
    else deps.removeFromDesks(panel)
  }

  return { closePanel, closeGuideQuiet, closeGuide, closeSlotless, removeAnyPanel, closedByPerson, closedFrom, closedPanes }
}

export interface PaneMoveDeps {
  /** Every open pane, wherever it lives. */
  panels(): IDockviewPanel[]
  find(id: string): IDockviewPanel | undefined
  /** The options to build the pane again elsewhere. */
  paneOptions(panel: IDockviewPanel): AddPanelOptions
  /** The place a pane is in: a desk, the drawer or a pad. */
  scopeOf(id: string): string | undefined
  scopeDesk(scope: string): Desk | undefined
  /** The pad a scope names, built if it never showed. */
  scopePad(scope: string): { readonly padId: string } | undefined
  activeDesk(): Desk
  activeDeskId(): string
  drawerOpen(): boolean
  /** Closes the drawer; the keyboard goes to `returnTo`. */
  closeDrawerTo(returnTo: string): void
  /** Opens the pad on its side bar, without the keyboard. */
  openPad(padId: string): void
  focusPane(id: string): void
  refreshSessions(): void
  renderStrip(): void
  scheduleSave(): void
  /** The notice that a move failed (situations.ts, as `closeSituation`). */
  failedSituation(message: string): DialogSpec
  ask(spec: DialogSpec): Promise<DialogAnswer>
}

export interface PaneMover {
  runMove(op: MoveOp, slotId: string): Promise<boolean>
}

const DOCK_POSITION = { left: 'left', right: 'right', above: 'top', below: 'bottom', within: 'center' } as const

export function createPaneMover(deps: PaneMoveDeps): PaneMover {
  /**
   * Runs a move. A pane is removed and re-added (its terminal detaches and attaches again: same slot, process, PID
   * and scrollback; the daemon is never asked to do anything), or moved by dockview inside its own frame; a frame is
   * taken (its dockview JSON) and loaded elsewhere. Any failure puts things back where they were; whatever happens,
   * every pane that was open is still open afterwards (a lost one is re-added to where it came from). The result is
   * saved as a person's change.
   */
  async function runMove(op: MoveOp, slotId: string): Promise<boolean> {
    const before = deps.panels().map(p => ({ id: p.id, options: deps.paneOptions(p), scope: deps.scopeOf(p.id) }))
    let error: string | undefined
    try { applyMove(op) } catch (err) { error = err instanceof Error ? err.message : String(err) }
    for (const p of before) {
      if (deps.find(p.id)) continue
      console.error(`mover: o painel ${p.id} sumiu; reaberto onde estava`)
      try { (deps.scopeDesk(p.scope ?? '') ?? deps.activeDesk()).addPanel(p.options) } catch (err) { console.error(`mover: não foi possível reabrir ${p.id}`, err) }
      error ??= 'Um painel não chegou ao destino.'
    }
    deps.refreshSessions()
    deps.renderStrip()
    deps.scheduleSave()
    if (error) {
      await deps.ask(deps.failedSituation(error))
      return false
    }
    // Out of the drawer onto the desk behind it: the drawer closes and the moved pane gets the keyboard.
    if (op.from === DRAWER_SCOPE && op.scope === deps.activeDeskId() && deps.drawerOpen()) {
      deps.closeDrawerTo(slotId)
      return true
    }
    // Into a pad: it opens on its side bar, so the pane is seen where it went.
    const pad = deps.scopePad(op.scope)
    if (pad && !deps.drawerOpen()) deps.openPad(pad.padId)
    const visible = op.scope === (deps.drawerOpen() ? DRAWER_SCOPE : deps.activeDeskId()) || (!!pad && !deps.drawerOpen())
    if (visible && op.op.startsWith('pane')) { deps.find(slotId)?.api.setActive(); deps.focusPane(slotId) }
    return true
  }

  /** One move (throws, having put things back, when it cannot be done). */
  function applyMove(op: MoveOp): void {
    const source = deps.scopeDesk(op.from)
    const target = deps.scopeDesk(op.scope)
    if (!source || !target) throw new Error('A mesa de destino não existe mais.')
    if (op.op === 'pane-beside' || op.op === 'pane-new-frame') {
      const panel = source.getPanel(op.slotId)
      const srcFrame = source.frameOf(op.slotId)
      if (!panel || !srcFrame) throw new Error('O painel não está mais lá.')
      if (op.op === 'pane-beside') {
        const frame = target.frames.get(op.frameId)
        const ref = frame?.dock.getPanel(op.reference)
        if (!frame || !ref) throw new Error('O quadro de destino mudou; abra o Mover… de novo.')
        if (frame === srcFrame) {
          // Same frame: dockview moves the pane itself (nothing is re-created).
          panel.api.moveTo({ group: ref.group, position: DOCK_POSITION[op.direction] })
        } else {
          const direction = op.direction
          movePaneOut(source, srcFrame, panel, options => { frame.dock.addPanel(Object.assign({}, options, { position: { referencePanel: op.reference, direction } }) as AddPanelOptions) })
        }
        target.focusFrame(frame.id)
      } else {
        movePaneOut(source, srcFrame, panel, options => {
          const frame = target.frameForNew(op.direction)
          frame.dock.addPanel(options)
          target.focusFrame(frame.id)
        })
      }
      return
    }
    if (!source.frames.has(op.frameId)) throw new Error('O quadro não está mais lá.')
    if (op.op === 'frame-beside' && !target.frames.has(op.referenceFrame)) throw new Error('O quadro de destino mudou; abra o Mover… de novo.')
    const view = source.takeFrame(op.frameId)!
    try {
      const frame = op.op === 'frame-beside' ? target.addFrameBeside(op.referenceFrame, op.direction) : target.frameForNew(op.direction)
      target.loadView(frame, view)
      target.focusFrame(frame.id)
    } catch (err) {
      console.error(`mover quadro ${op.frameId}: falhou, voltando ao lugar de origem`, err)
      // The emptied frame is still there (it goes in a microtask): the frame comes back into it, else at the edge.
      const back = source.frames.get(op.frameId)
      if (back && back.dock.panels.length === 0) source.loadView(back, view)
      else source.putFrame(view)
      throw err
    }
  }

  /** Removes a pane and runs `add` elsewhere; if that throws, the pane goes back to its group (or its frame, or its desk). */
  function movePaneOut(source: Desk, srcFrame: NonNullable<ReturnType<Desk['frameOf']>>, panel: IDockviewPanel, add: (options: AddPanelOptions) => void): void {
    const options = deps.paneOptions(panel)
    const groupId = panel.group.id
    source.removePanel(panel)
    try { add(options) } catch (err) {
      console.error(`mover painel ${panel.id}: falhou, voltando ao lugar de origem`, err)
      const group = srcFrame.dock.groups.find(g => g.id === groupId)
      if (group) srcFrame.dock.addPanel(Object.assign({}, options, { position: { referenceGroup: group } }) as AddPanelOptions)
      else if (source.frames.has(srcFrame.id)) srcFrame.dock.addPanel(options)
      else source.addPanel(options)
      throw err
    }
  }

  return { runMove }
}
