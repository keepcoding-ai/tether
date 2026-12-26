// Installing, updating and taking out an extension from outside, as Electron main (app/main/extension-install.ts) and the
// "Extensões" screen tell each other. The window names a folder and gets a card of the copy main made of it; confirming sends
// back the card's token, good for one use, never a path. Turning one on, going back and taking out are asked the same way, and so is
// turning on one of the product that makes one from outside run again. Pure.
import type { ExtensionManifest, Host } from '../../extensions/types.ts'
import type { ManifestProblem } from './ext-manifest.ts'
import type { ProductExtensions } from './ext-product.ts'
import { turnedOnWith, wokenWith, type ExtensionChoices, type ExtensionContext, type ExtensionNode } from './ext-state.ts'

/** One that confirming turns on besides the one of the card. `off`: who had turned it off, the person or the tether, for a fault. */
export interface AlsoOn { id: string; displayName: string; off?: 'person' | 'fault' }

/** One from outside that is switched on already, stopped for what it lacks, and runs again when that is turned on. */
export type Woken = Pick<AlsoOn, 'id' | 'displayName'>

/** What is on and off as settings.json has it now, over a catalog. */
export interface CatalogChoices extends ExtensionContext {
  catalog: readonly (ExtensionNode & { displayName: string })[]
  choices: ExtensionChoices
  product: ProductExtensions
  /** The tether turned these off, for a fault. */
  faults: readonly string[]
}

/** What turning `id` on would turn on besides it. */
export function alsoOnOf(id: string, { catalog, choices, product, faults, ...ctx }: CatalogChoices): AlsoOn[] {
  return turnedOnWith(catalog, choices, product, id, ctx).map(({ id: x, refused }): AlsoOn => ({
    id: x, displayName: catalog.find(m => m.id === x)!.displayName, ...(refused ? { off: faults.includes(x) ? 'fault' : 'person' } : {}),
  }))
}

/** What turning `id` on makes run again, of the product or not. */
export function wokenOf(id: string, { catalog, choices, product, ...ctx }: CatalogChoices): Woken[] {
  return wokenWith(catalog, choices, product, id, ctx).map(x => ({ id: x, displayName: catalog.find(m => m.id === x)!.displayName }))
}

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
  /** What confirming turns on besides it; absent: nothing. */
  alsoOn?: readonly AlsoOn[]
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

/** What she is asked besides a card, and what main says it would do. */
export type Question =
  /** `outside`: whether it is from outside itself; `alsoOn`: what it turns on besides it; `wakes`: the ones from outside that run again with it. */
  | { act: 'turn-on'; outside: boolean; alsoOn: readonly AlsoOn[]; wakes: readonly Woken[] }
  /** `turnsOn`: a fault has it off, and it goes on with the other build. */
  | { act: 'revert'; version: string; turnsOn: boolean }
  | { act: 'remove' }

/** The question may be shown, and its token answers it once; or why not. */
export type QuestionResult = { ok: true; token: string; question: Question } | { ok: false; message: string }

/** One installed extension as the registry on disk has it now; `run` compares it with what this app started with. */
export interface OutsideView {
  id: string
  displayName: string
  version: string
  description?: string
  hosts: readonly Host[]
  requires?: readonly string[]
  source: string
  /** Its folder may be somewhere besides this computer (app/main/kept-folder.ts); absent: as far as the disk tells, it is not. */
  mayBeElsewhere?: true
  /** Its folder is gone from this computer: the folder of the installed copy. Absent for a linked one, which has no copy. */
  onlyCopy?: string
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

/** One extension from outside that the person has on another machine, by the list that came from there: said, never checked. */
export interface ElsewhereItem {
  id: string
  name: string
  /** One, or more when her machines differ; none: that list does not say it. */
  versions: string[]
  on: 'on' | 'off' | 'some'
}

/** What the lists of her other machines say (extensions/sync/outside-list.ts). It is only shown: nothing is done with it. */
export interface Elsewhere {
  /** False: what she creates does not travel, so nothing is known of the other machines. */
  known: boolean
  /** How many of them have any. */
  machines: number
  items: readonly ElsewhereItem[]
}

export const NOWHERE_ELSE: Elsewhere = { known: false, machines: 0, items: [] }
/** The request of the extension `sync` that answers it. */
export const ELSEWHERE_REQUEST = 'outside'

/**
 * What the window asks of main. Nothing else in the tether installs, updates, turns on, goes back or takes out. A card or a question
 * is opened first, one at a time: from there to its answer no agent acts on this machine.
 */
export interface ExtensionInstallApi {
  list(): Promise<OutsideList>
  /** Copies a folder and reads the copy. `id`: an update of that extension, from where it came when no folder is given. */
  inspect(ask: { folder?: string; id?: string }): Promise<InspectResult>
  /** Before a question is shown. One of the product is asked about only to be turned on. */
  ask(ask: { act: Question['act']; id: string }): Promise<QuestionResult>
  /** Her yes to the card or the question of a token: what that one said is done. */
  confirm(token: string): Promise<InstallOutcome>
  /** Drops the card or the question of a token. */
  cancel(token: string): Promise<void>
}

export function cardOf(m: ExtensionManifest, source: string, from?: ExtensionCard['from'], alsoOn: readonly AlsoOn[] = []): ExtensionCard {
  const c = m.contributes
  const count = (list: readonly unknown[] | undefined): number => list?.length ?? 0
  return {
    id: m.id, displayName: m.displayName, version: m.version, source, hosts: [...m.hosts], access: [...(m.access ?? [])],
    adds: { commands: count(c?.commands), keys: count(c?.keybindings), pads: count(c?.pads), panes: count(c?.paneTypes) },
    ...(alsoOn.length ? { alsoOn } : {}), ...(from ? { from } : {}),
  }
}

/** How many letters of an author's text are shown, wherever it is. */
export const NAME_MAX = 60
export const VERSION_MAX = 30
export const TEXT_MAX = 200
export const PATH_MAX = 400
/** Of why something went wrong. */
export const REASON_MAX = 1_000

/** What breaks a line, what is invisible, and the letters drawn as a blank: the Hangul fillers and the empty braille cell. */
const BLANKS = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]+/gu
/** Marks and ignorable characters (a variation selector) show only on a letter before them: kept after one, nothing at the start. */
const BASELESS = /^[\s\p{M}\p{Default_Ignorable_Code_Point}]+/u

/** An author's text as one line of at most `max` letters: no line break, no control or invisible mark (one can reverse the text around it). */
export function plainText(text: string, max: number): string {
  const line = text.replace(BLANKS, ' ').replace(BASELESS, '').trim()
  const letters = [...line]
  return letters.length <= max ? line : `${letters.slice(0, max - 1).join('')}…`
}

/** The name of an extension as it is shown; one with nothing to see in it is its id. */
export const plainName = (displayName: string, id: string): string => plainText(displayName, NAME_MAX) || plainText(id, NAME_MAX)
