// What a terminal's tab shows and does (PaneType.tab of the terminal): a slot read into a view. Pure (no DOM, unit-tested);
// the core draws it (pane-tab.ts) and adds what it knows of any pane: the attention, the quick view's eye, the letter.
import { hueOf } from './agent-hue.ts'
import { folderNameOf } from '../shared/agent-info.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { letterOf } from './agent-identity-rules.ts'
import { engineOf } from './agent-ui.ts'
import type { IconName } from './icons.ts'
import { hintParam } from './loading.ts'
import type { PaneTabFacts, PaneTabMark, PaneTabPane, PaneTabSpec, PaneTabView } from './pane-tab-rules.ts'
import type { PauseTabMark } from './pause-rules.ts'
import { rondaMarkTooltip } from './ronda-rules.ts'
import { effectiveStatus, panelTooltip } from './slot-text.ts'
import { SUSPENDED_TIP } from './suspend.ts'
import type { SlotTabWork } from './tab-work.ts'

/** What the app knows of a terminal's pane, besides what its layout keeps. */
export interface SlotTabState {
  slot: SlotState | undefined
  /** The daemon answered and its slot list is loaded: from then on, a slot that is not there is unknown. */
  daemonReady: boolean
  /** The slot does not exist here yet and why (waiting-pane.ts `waitingTip`). */
  waiting?: string | undefined
  /** The pane was hibernated on purpose. */
  asleep: boolean
  /** The app stopped the idle agent to save resources; it resumes when used. */
  suspended: boolean
  /** The person marked the pane "Não suspender". */
  noSuspend: boolean
  /** The tetherd's pause holds this agent (pause-rules.ts pauseTabMark). */
  pause?: PauseTabMark | undefined
  /** The commands its agent left in the background (tab-work.ts). */
  work?: SlotTabWork | undefined
}

const iconOf = (kind: string): IconName => engineOf(kind).icon as IconName

/** The ronda's tooltip on the tab, where a click does not turn it off (the status bar's chip does). */
const rondaTip = rondaMarkTooltip

/** The view of a terminal's tab. The title is the pane's. */
export function slotTabView(pane: PaneTabPane, { slot: s, daemonReady, waiting, asleep, suspended, noSuspend, pause, work }: SlotTabState, now?: number): PaneTabView {
  if (!s && !daemonReady) {
    // Before the daemon answers: what the layout remembers of the pane, and a "starting" dot.
    const hint = hintParam(pane.params)
    return {
      icon: hint ? iconOf(hint.kind) : 'question',
      tooltip: `${pane.title ?? pane.id}\nConectando ao serviço…`,
      status: { kind: 'starting' },
      marks: hint?.unsafe ? [{ kind: 'unsafe' }] : [],
    }
  }
  if (!s && waiting !== undefined) {
    const hint = hintParam(pane.params)
    return { icon: hint ? iconOf(hint.kind) : 'question', tooltip: `${pane.title ?? pane.id}\n${waiting}`, status: { kind: 'unconfirmed', tip: waiting } }
  }
  if (!s) return { icon: 'question', tooltip: `Slot ${pane.id} (desconhecido)`, status: { kind: 'error' } }
  const status = effectiveStatus(s)
  const marks: PaneTabMark[] = []
  if (pause) marks.push({ kind: 'pause', state: pause.state, tip: pause.tip })
  if (s.unsafe) marks.push({ kind: 'unsafe' })
  if (s.ronda) marks.push({ kind: 'ronda', tip: rondaTip(s.ronda, now) })
  if (noSuspend && s.kind !== 'shell') marks.push({ kind: 'no-suspend' }) // a shell is never suspended
  if (s.afar) marks.push({ kind: 'afar', afar: s.afar })
  if (work?.mark) marks.push(work.mark)
  return {
    icon: iconOf(s.kind),
    tooltip: [panelTooltip(s), ...(work?.lines ?? [])].join('\n'),
    // A hibernated pane: a closed eye instead of the "ended" dot. A suspended one: a small leaf (it still counts as working).
    status: status === 'exited' && asleep ? { kind: 'asleep', tip: 'Guia hibernada' }
      : status === 'exited' && suspended ? { kind: 'suspended', tip: SUSPENDED_TIP }
      : { kind: status },
    marks,
  }
}

/** The agent's letter, for a tab without the person's emblem: a known slot, or what the layout remembers before the daemon answers. */
export function slotTabLetter(pane: PaneTabPane, slot: SlotState | undefined, daemonReady: boolean): PaneTabFacts['letter'] {
  if (!slot && (daemonReady || !hintParam(pane.params))) return undefined
  return { letter: letterOf(pane.title ?? pane.id), hue: hueOf(pane.id) }
}

export interface TerminalTabHost {
  stateOf(id: string): SlotTabState
  /** The pointer or the keyboard came to the tab, or left it. */
  look?(id: string, on: boolean): void
  /** The ×: it may ask, and stop the process. */
  close(id: string): void
  /** An empty name removes the custom one (the session's title shows again). */
  rename(id: string, name: string): void
}

/** The terminal's tab. */
export function terminalTab(host: TerminalTabHost): PaneTabSpec {
  return {
    describe: pane => slotTabView(pane, host.stateOf(pane.id)),
    look: (id, on) => host.look?.(id, on),
    close: { label: 'Fechar painel', run: id => host.close(id) },
    rename: {
      // The custom name is what is edited: empty while the tab shows the session's title or the folder.
      begin: id => {
        const s = host.stateOf(id).slot
        return s && {
          value: s.name ?? '', placeholder: s.title ?? folderNameOf(s.cwd),
          hint: 'Enter salva, Esc cancela; vazio volta ao título da sessão', aria: 'Nome do painel',
        }
      },
      commit: (id, value) => host.rename(id, value),
    },
  }
}
