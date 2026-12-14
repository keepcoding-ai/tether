// Installing, updating and taking out an extension from outside, as Electron main (app/main/extension-install.ts) and the
// "Extensões" screen tell each other. The window names a folder and gets a card of the copy main made of it; confirming sends
// back the card's token, good for one use, never a path. Pure.
import type { ExtensionManifest, Host } from '../../extensions/types.ts'
import type { ManifestProblem } from './ext-manifest.ts'

/** What the person is asked to confirm: read from the copy, not from the folder she picked. The texts are the author's, as written. */
export interface ExtensionCard {
  id: string
  displayName: string
  version: string
  /** The folder it was copied from. */
  source: string
  hosts: readonly Host[]
  adds: { commands: number; keys: number; pads: number; panes: number }
  access: readonly string[]
  /** The build installed now, when this one takes its place. */
  from?: { version: string; hosts: readonly Host[]; /** Absent: its manifest cannot be read. */ access?: readonly string[] }
}

export type InspectResult =
  | { kind: 'card'; token: string; card: ExtensionCard }
  /** It cannot be installed: everything that is wrong. */
  | { kind: 'problems'; source: string; name?: string; problems: readonly ManifestProblem[] }
  /** What is installed already is this. */
  | { kind: 'same'; source: string; name: string; version: string }
  /** The folder it came from is not there any more: another has to be picked. */
  | { kind: 'gone'; source: string }
  | { kind: 'error'; message: string }

/** `note`: it was done, and something about it is for the person to know. */
export type InstallOutcome = { ok: true; note?: string } | { ok: false; message: string }

/** One installed extension as the registry on disk has it now; `run` compares it with what this app started with. */
export interface OutsideView {
  id: string
  displayName: string
  version: string
  description?: string
  hosts: readonly Host[]
  requires?: readonly string[]
  source: string
  /** The version "Voltar à versão anterior" goes back to. */
  previous?: string
  /** `same`: the build this app started with. `changed`: another one, for the next start. `new`: the app started without it. */
  run: 'same' | 'changed' | 'new'
}

export interface OutsideList {
  installed: readonly OutsideView[]
  /** Taken out, with what stays of them in the registry. */
  removed: readonly string[]
  /** The ids (or the name of the registry itself) that are on disk and cannot be used. */
  apart: readonly string[]
}

export const NOTHING_OUTSIDE: OutsideList = { installed: [], removed: [], apart: [] }

/** What the window asks of main. Nothing else in the tether installs, updates or takes out. */
export interface ExtensionInstallApi {
  list(): Promise<OutsideList>
  /** Copies a folder and reads the copy. `id`: an update of that extension, from where it came when no folder is given. */
  inspect(ask: { folder?: string; id?: string }): Promise<InspectResult>
  confirm(token: string): Promise<InstallOutcome>
  cancel(token: string): Promise<void>
  revert(id: string): Promise<InstallOutcome>
  remove(id: string): Promise<InstallOutcome>
}

export function cardOf(m: ExtensionManifest, source: string, from?: ExtensionCard['from']): ExtensionCard {
  const c = m.contributes
  const count = (list: readonly unknown[] | undefined): number => list?.length ?? 0
  return {
    id: m.id, displayName: m.displayName, version: m.version, source, hosts: [...m.hosts], access: [...(m.access ?? [])],
    adds: { commands: count(c?.commands), keys: count(c?.keybindings), pads: count(c?.pads), panes: count(c?.paneTypes) },
    ...(from ? { from } : {}),
  }
}

/** An author's text as one line of at most `max` letters: no line break, no control or invisible mark (one can reverse the text around it). */
export function plainText(text: string, max: number): string {
  const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const letters = [...line]
  return letters.length <= max ? line : `${letters.slice(0, max - 1).join('')}…`
}
