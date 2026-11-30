// What the Workbench asks of where it runs. The views below are DOM over this host and nothing else: the app's `TetherUi` is
// wrapped once, in renderer.ts.
import type { PaneWork } from '../../../app/renderer/pane-work.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { EffortsClient } from './client.ts'
import type { AgentFacts } from './workbench-rules.ts'

export interface AgentRef { id: string; name: string }
export interface DeskRef { id: string; name: string }

/** The way a click asked to open an effort (the later marks give the gestures their meaning). */
export interface OpenHow { alt: boolean; ctrl: boolean; space?: boolean; /** The card or row clicked: the quick view docks on it. */ over?: HTMLElement }

/** A channel's view mounted in the effort pane (the part of `EmbeddedChannel` the pane uses). */
export interface MountedChannel {
  members(): readonly { id: string; name: string; hue: number; role: 'dono' | ''; tone: 'on' | 'wait' | 'off' }[]
  onDidChangeMembers(listener: () => void): IDisposable
  /** What this very view would lose: the pane adds it to its own. */
  readonly work: PaneWork
  dispose(): void
}

/** What the effort's pane asks of where it runs (the Workbench's host, plus the channel beside the document). */
export interface EffortHost extends Pick<WorkbenchHost, 'client' | 'agents' | 'agentState' | 'desks' | 'onDidChangeWorld'> {
  /** Mounts the channel's view; undefined while channels is off. */
  mountChannel(host: HTMLElement, channelId: string, opts: { membersHost: HTMLElement }): MountedChannel | undefined
  /**
   * Opens a file of this machine in a tab of the tether (as Ctrl+P does). Absent: the pane asks the system's program.
   * The app's host is `ui.openers.open(path, {})`.
   */
  openFile?(path: string): void | Promise<void>
  /** A terminal of the tether in a folder; the words of a refusal, or undefined when it opened. */
  openTerminal?(cwd: string): Promise<string | undefined>
  /** Puts a text on the clipboard. */
  copy?(text: string): void
  /** Opens an http(s) address in the system's browser. */
  openExternal?(url: string): void
  /** The folder picker; null when cancelled. */
  pickFolder?(): Promise<string | null>
  /** A passing notice of the tether (ui.toast.show). */
  toast?(text: string, ms?: number): void
  /** Makes an ordinary desk with this name at the end of the row, without switching to it; returns its id. Absent: the pane does not offer "Nova mesa". */
  createDesk?(name: string): string
}

export interface WorkbenchHost {
  client: EffortsClient
  /** The live agents of the tether (the owners one may give an effort to). */
  agents(): readonly AgentRef[]
  /** The name to show for an agent by its id: its current name, else the last seen, else the code (ui.agents.nameOf). */
  nameOf?(slotId: string): string
  /** The owner's tab: alive or not, and whether it is working now; undefined when the tether has no such agent. */
  agentState(slotId: string): AgentFacts | undefined
  /** The queue desks, in order. */
  desks(): readonly DeskRef[]
  /** The desk the person is on. */
  currentDesk(): string
  /** An agent, a tab or a desk changed (what the cards say of the owner and the desk). */
  onDidChangeWorld(listener: () => void): IDisposable
  /** The entry point of "open this effort" (the card's and the row's click). */
  openEffort(id: string, how?: OpenHow): void
}
