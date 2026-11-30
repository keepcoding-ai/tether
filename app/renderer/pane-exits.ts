// How a pane leaves its place: closing it. The window, the docks, the dialogs and the daemon come in as `deps`, so a unit
// test runs the code the app runs. Every dep reads its value when it is called (main.ts makes this before the desks, the
// drawer and the side bars exist). Nothing here runs or touches the DOM on import.
import type { IDockviewPanel } from 'dockview-core'
import type { DeskInfo } from '../../src/core/desk-affinity.ts'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import { choiceToRemember, rememberedClose, type DialogAnswer, type DialogSpec } from '../shared/dialog.ts'
import type { Desk } from './desk.ts'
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
