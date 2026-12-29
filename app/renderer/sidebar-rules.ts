/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The side bars and their pads (F10), as pure rules: no DOM, unit-tested. app/renderer/sidebars.ts draws them.
//
// Vocabulary: a side bar (`SideBar`, left and right) is a strip of icons plus the area of the pad open on it; a pad
// (`Pad`, "prancheta") is what one icon opens. One pad open per side bar; the icon is a toggle.
//
// The shape is VS Code's view containers, adapted. Origin: https://github.com/microsoft/vscode, commit
// 7faf984945fefaceb533ca1d851697a2e72e4e68:
//   src/vs/workbench/common/views.ts                               ViewContainerLocation, IViewContainerDescriptor,
//                                                                  ViewContainersRegistry (register → the container's
//                                                                  DEFAULT location; deregister; get; getViewContainers)
//   src/vs/workbench/services/views/browser/viewDescriptorService.ts  the CURRENT location is a custom-location map over the
//                                                                  default (`getViewContainerLocation`: custom ?? default);
//                                                                  only non-default locations are saved
//                                                                  (`saveViewCustomizations`); "Reset Location" moves a
//                                                                  container back to its default
//   src/vs/workbench/browser/parts/paneCompositeBar.ts            the icon click: the active container's icon hides the side
//                                                                  bar (`iconClickBehavior: 'toggle'`), any other opens it
//   src/vs/workbench/browser/actions/layoutActions.ts             ToggleSidebarVisibilityAction (Ctrl+B): the side bar
//                                                                  hides and shows again with the container it had
// Adapted: two locations (left, right) instead of three; the registry takes our pad descriptor; the side bar's "hidden"
// part state and its active container are one record per side (`open`, `last`), saved in layout.json (v3) instead of the
// storage service. Left out: views inside containers, generated containers, drag and drop, badges, context keys.
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'

export type PadScope = 'global' | 'desk' | 'panel'
export type Side = 'left' | 'right'
export const SIDES: readonly Side[] = ['left', 'right']
export const otherSide = (s: Side): Side => s === 'left' ? 'right' : 'left'
export const SIDE_LABEL: Record<Side, string> = { left: 'esquerda', right: 'direita' }

/** A pad as the core knows it before (and without) its extension's activation: the manifest's `contributes.pads` entry. */
export interface PadDescriptor {
  /** Stable, lowercase, dotted ('frame-pads.desk'): names the pad in layout.json and in its toggle command. */
  id: string
  title: string
  /** Under its icon in the phone's bar (phone-pins.ts barName). */
  shortTitle?: string
  /** An icon name of app/renderer/icons.ts. */
  icon: string
  /** The side bar it lives on until the person moves it (VS Code's default ViewContainerLocation). */
  defaultSide: Side
  /**
   * 'global': one view and one state for the window; 'desk': one per desk, swapped with the desk; 'panel': one per
   * focusable panel (the pane the Foco de Mesa is on), swapped with the focus.
   */
  scope: PadScope
  /** Its state is a frames layout (frames → panes): the core prunes it and lists its panes. */
  frames?: boolean
  /** Order on its strip (lower first); ties keep the registration order. */
  order?: number
  /** The extension that declared it. */
  extension?: string
}

const PAD_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/

/** VS Code's ViewContainersRegistry, for pads: registering returns the disposable that takes the pad back. */
export class PadRegistry {
  private readonly pads: PadDescriptor[] = []
  private readonly listeners = new Set<() => void>()

  register(pad: PadDescriptor): IDisposable {
    if (!PAD_ID.test(pad.id)) throw new Error(`id de prancheta malformado: ${pad.id}`)
    if (this.pads.some(p => p.id === pad.id)) throw new Error(`prancheta registrada duas vezes: ${pad.id}`)
    this.pads.push(pad)
    this.fire()
    return toDisposable(() => { const i = this.pads.indexOf(pad); if (i !== -1) { this.pads.splice(i, 1); this.fire() } })
  }

  get(id: string): PadDescriptor | undefined { return this.pads.find(p => p.id === id) }

  /** Every pad, in registration order. */
  all(): readonly PadDescriptor[] { return this.pads }

  onDidChange(listener: () => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  private fire(): void { for (const l of this.listeners) l() }
}

// ---------- the state of the two side bars (layout.json v3 `sidebars`) ----------

export interface SideBarState {
  /** The pad shown now; absent = the side bar is closed. */
  open?: string
  /** The pad the side bar shows again when it is reopened without naming one (Ctrl+B). */
  last?: string
  /**
   * The pad area's width in CSS px (the strip not included), kept while closed: the width of a sticky pad that has none of
   * its own yet (`SideBarsLayout.widths`), and the last one a sticky pad on this side was given.
   */
  width: number
  /** The float pad shown over this side now. Never saved: a float closes when the focus leaves it. */
  float?: string
}

/**
 * How a pad opens. 'sticky' (the default): it takes a column of the workbench and pushes the desks, one per side.
 * 'float': drawn over everything on its side, the sticky included, one per side at the same time as the sticky; it closes
 * when the focus leaves it (a pointer down outside it, Esc).
 */
export type PadMode = 'sticky' | 'float'

export interface SideBarsLayout {
  left: SideBarState
  right: SideBarState
  /** Pad → side, only for pads moved away from their default side ("Restaurar posição padrão" drops the entry). */
  placement: Record<string, Side>
  /**
   * The saved state of each global pad (what its view serialized), keyed by pad id; per-desk pads keep theirs in the desk.
   * A per-panel pad's state is here too, keyed `<pad id>@<panel id>` (see `panelPadKey`).
   */
  pads: Record<string, unknown>
  /**
   * A small record per frames pad note (`<pad id>@<owner>`, or the pad id for a global pad), written while its owner lives:
   * the owner's label and desk and when its content last changed (app/renderer/panel-frames.ts PanelFrameMeta). Absent = none.
   */
  meta?: Record<string, unknown>
  /**
   * Setting `ui.padsFollowFocus` only: the owners a scoped pad is open for, as `<pad id>@<panel id>` / `<pad id>@<desk id>`
   * (see `padOwnerKey`). A scoped pad open on a side shows only for an owner listed here. Absent = none.
   */
  following?: string[]
  /** Pad → mode, only for pads that float (sticky is the factory default and is not stored). Absent = none. */
  modes?: Record<string, 'float'>
  /** Pad → its own width in CSS px, in any mode, kept while closed and restored when it opens again. Absent = none. */
  widths?: Record<string, number>
  /** Side → the pad ids in the order the person dragged the strip into. Pads not listed come after, in default order. Absent = default. */
  order?: Partial<Record<Side, string[]>>
}

export const DEFAULT_SIDEBAR_WIDTH = 380
export const MIN_SIDEBAR_WIDTH = 200
export const MAX_SIDEBAR_WIDTH = 2400
/** The room the desks keep when a side bar is dragged wide. */
export const MIN_DOCK_WIDTH = 320

export function emptySideBars(): SideBarsLayout {
  return { left: { width: DEFAULT_SIDEBAR_WIDTH }, right: { width: DEFAULT_SIDEBAR_WIDTH }, placement: {}, pads: {} }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isSide = (x: unknown): x is Side => x === 'left' || x === 'right'

function readSide(raw: unknown): SideBarState {
  const r = isObject(raw) ? raw : {}
  const width = typeof r.width === 'number' && Number.isFinite(r.width) ? clampWidth(r.width) : DEFAULT_SIDEBAR_WIDTH
  return { ...(typeof r.open === 'string' && r.open ? { open: r.open } : {}), ...(typeof r.last === 'string' && r.last ? { last: r.last } : {}), width }
}

/**
 * The side bars of a file, read tolerantly: anything missing or malformed takes its default. Ids of pads nobody declares
 * now (an extension turned off) are kept as they are: the pad comes back where it was when the extension is on again.
 */
export function readSideBars(raw: unknown): SideBarsLayout {
  if (!isObject(raw)) return emptySideBars()
  const placement: Record<string, Side> = {}
  if (isObject(raw.placement)) for (const [id, side] of Object.entries(raw.placement)) if (isSide(side)) placement[id] = side
  const meta = isObject(raw.meta) && Object.keys(raw.meta).length ? { meta: { ...raw.meta } } : {}
  const keys = Array.isArray(raw.following) ? [...new Set(raw.following.filter((k): k is string => typeof k === 'string' && k.includes('@')))] : []
  const following = keys.length ? { following: keys } : {}
  const modeMap: Record<string, 'float'> = {}
  if (isObject(raw.modes)) for (const [id, m] of Object.entries(raw.modes)) if (m === 'float') modeMap[id] = 'float'
  const widthMap: Record<string, number> = {}
  if (isObject(raw.widths)) for (const [id, w] of Object.entries(raw.widths)) if (typeof w === 'number' && Number.isFinite(w)) widthMap[id] = clampWidth(w)
  const modes = Object.keys(modeMap).length ? { modes: modeMap } : {}
  const widths = Object.keys(widthMap).length ? { widths: widthMap } : {}
  const orderMap: Partial<Record<Side, string[]>> = {}
  if (isObject(raw.order)) for (const s of SIDES) {
    const ids = raw.order[s]
    if (Array.isArray(ids)) { const list = [...new Set(ids.filter((i): i is string => typeof i === 'string' && !!i))]; if (list.length) orderMap[s] = list }
  }
  const order = Object.keys(orderMap).length ? { order: orderMap } : {}
  return { left: readSide(raw.left), right: readSide(raw.right), placement, pads: isObject(raw.pads) ? { ...raw.pads } : {}, ...meta, ...following, ...modes, ...widths, ...order }
}

/** A width the side bar can take on its own; the window's room is applied on screen (`fitWidth`). */
export function clampWidth(w: number): number {
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, w)))
}

/** Below this workbench width (px) the open pad is a drawer over the desks, not a column that takes their room. */
export const NARROW_BELOW = 1100

/** Whether a workbench `width` px wide is narrow: the pads overlay the desks instead of pushing them. */
export function isNarrowWorkbench(width: number): boolean { return width > 0 && width < NARROW_BELOW }

/**
 * Narrow workbench: one drawer at a time. Keeps `keep`'s side open and closes the other (the same object when the other
 * is already closed, so `apply` sees no change). `keep` is the side just opened, or the most recent one.
 */
export function keepOneOpen(layout: SideBarsLayout, keep: Side): SideBarsLayout {
  const other: Side = keep === 'left' ? 'right' : 'left'
  if (!layout[other].open) return layout
  const { open: _closed, ...rest } = layout[other]
  return { ...layout, [other]: rest }
}

/** The width shown in a workbench `room` px wide, leaving the desks MIN_DOCK_WIDTH and the other side what it takes. */
export function fitWidth(width: number, room: number, other = 0): number {
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(clampWidth(width), room - MIN_DOCK_WIDTH - other))
}

/** Where a pad is now: its custom side, else its default (VS Code's getViewContainerLocation). */
export function sideOf(layout: Pick<SideBarsLayout, 'placement'>, pad: PadDescriptor): Side {
  return layout.placement[pad.id] ?? pad.defaultSide
}

/** The pads of one side, in strip order. */
export function padsOn(pads: readonly PadDescriptor[], layout: Pick<SideBarsLayout, 'placement'> & Pick<Partial<SideBarsLayout>, 'order'>, side: Side): PadDescriptor[] {
  const saved = new Map((layout.order?.[side] ?? []).map((id, i) => [id, i]))
  // Listed pads first, by the saved list; the others after, in the default order (pad.order, then registration).
  return pads.map((p, i) => ({ p, i })).filter(x => sideOf(layout, x.p) === side)
    .sort((a, b) => (saved.get(a.p.id) ?? Infinity) - (saved.get(b.p.id) ?? Infinity) || (a.p.order ?? 0) - (b.p.order ?? 0) || a.i - b.i).map(x => x.p)
}

/** The strip of `side` with `padId` moved to `index` (its position among the strip's pads once it is taken out), saved as the side's order. */
export function reorderPad(layout: SideBarsLayout, pads: readonly PadDescriptor[], side: Side, padId: string, index: number): SideBarsLayout {
  const ids = padsOn(pads, layout, side).map(p => p.id)
  const from = ids.indexOf(padId)
  if (from < 0) return layout
  ids.splice(from, 1)
  ids.splice(Math.max(0, Math.min(ids.length, index)), 0, padId)
  if (padsOn(pads, layout, side).every((p, i) => p.id === ids[i])) return layout
  return { ...layout, order: { ...layout.order, [side]: ids } }
}

/** Where a dragged icon lands: how many of the other icons' midpoints (screen y, in strip order) are above the pointer. */
export function dropIndex(otherMidpoints: readonly number[], y: number): number {
  let n = 0
  for (const m of otherMidpoints) if (m < y) n++
  return n
}

/** Drops a side's saved order ("Restaurar ordem padrão"). */
export function resetOrder(layout: SideBarsLayout, side: Side): SideBarsLayout {
  if (!layout.order?.[side]) return layout
  const { [side]: _gone, ...rest } = layout.order
  const { order: _o, ...others } = layout
  return Object.keys(rest).length ? { ...others, order: rest } : others
}

/** A pad's mode: 'float' when stored so, else the factory default 'sticky'. */
export function padMode(layout: Pick<SideBarsLayout, 'modes'>, padId: string): PadMode {
  return layout.modes?.[padId] === 'float' ? 'float' : 'sticky'
}

/** The sticky pad shown on a side: its `open` id when that pad is declared, lives on this side and is sticky; else none (closed). */
export function openPadOn(pads: readonly PadDescriptor[], layout: SideBarsLayout, side: Side): PadDescriptor | undefined {
  const id = layout[side].open
  const pad = id ? pads.find(p => p.id === id) : undefined
  return pad && sideOf(layout, pad) === side && padMode(layout, pad.id) === 'sticky' ? pad : undefined
}

/** The float pad shown over a side: its `float` id when that pad is declared, lives on this side and floats; else none. */
export function floatPadOn(pads: readonly PadDescriptor[], layout: SideBarsLayout, side: Side): PadDescriptor | undefined {
  const id = layout[side].float
  const pad = id ? pads.find(p => p.id === id) : undefined
  return pad && sideOf(layout, pad) === side && padMode(layout, pad.id) === 'float' ? pad : undefined
}

/** The width a pad opens at: its own, else its side's (the width every pad of a side shared before pads had their own). */
export function padWidth(layout: SideBarsLayout, padId: string, side: Side): number {
  return layout.widths?.[padId] ?? layout[side].width
}

/** Gives a pad its own width; a sticky pad's is also its side's, the width a sticky pad with none of its own opens at. */
export function setPadWidth(layout: SideBarsLayout, side: Side, padId: string, width: number): SideBarsLayout {
  const w = clampWidth(width)
  const next = { ...layout, widths: { ...layout.widths, [padId]: w } }
  return padMode(layout, padId) === 'sticky' ? withSide(next, side, { ...next[side], width: w }) : next
}

/** Closes a side's float (the same object when none is open there). */
export function closeFloat(layout: SideBarsLayout, side: Side): SideBarsLayout {
  return layout[side].float === undefined ? layout : withSide(layout, side, withoutFloat(layout[side]))
}

/**
 * Sets how a pad opens. Only 'float' is stored (sticky is the default). A pad open in its old mode stays open in the new
 * one: a sticky turned float leaves the column and floats over the side (in place of the side's float); a float turned
 * sticky takes the column (and the side's float closes, as opening a sticky does).
 */
export function setPadMode(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string, mode: PadMode): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad || padMode(layout, padId) === mode) return layout
  const side = sideOf(layout, pad)
  const modes = { ...layout.modes }
  if (mode === 'float') modes[padId] = 'float'
  else delete modes[padId]
  const { modes: _m, ...rest } = layout
  let next: SideBarsLayout = Object.keys(modes).length ? { ...rest, modes } : rest
  let s = next[side]
  const wasOpen = s.open === padId || s.float === padId
  if (s.open === padId) s = closed(s)
  if (s.float === padId) s = withoutFloat(s)
  if (mode === 'float' && s.last === padId) { const { last: _l, ...r } = s; s = r }
  if (wasOpen) s = mode === 'float' ? { ...s, float: padId } : opened(s, padId)
  next = withSide(next, side, s)
  return next
}

function withSide(layout: SideBarsLayout, side: Side, state: SideBarState): SideBarsLayout {
  return { ...layout, [side]: state }
}

/** A sticky pad opens: it is the side's `open` and `last`, and the side's float closes. */
function opened(state: SideBarState, id: string): SideBarState { return { ...withoutFloat(state), open: id, last: id } }
function withoutFloat(state: SideBarState): SideBarState { const { float: _f, ...rest } = state; return rest }
function floated(state: SideBarState, id: string): SideBarState { return { ...state, float: id } }
function closed(state: SideBarState): SideBarState { const { open: _open, ...rest } = state; return rest }

/** The icon click (VS Code's 'toggle' behaviour): the open pad closes its side bar; any other pad opens there, in its place. */
export function togglePad(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad) return layout
  const side = sideOf(layout, pad)
  if (padMode(layout, padId) === 'float') return floatPadOn(pads, layout, side)?.id === padId ? closeFloat(layout, side) : withSide(layout, side, floated(layout[side], padId))
  return openPadOn(pads, layout, side)?.id === padId ? withSide(layout, side, closed(layout[side])) : withSide(layout, side, opened(layout[side], padId))
}

/** Opens a pad (a no-op when it is already the one shown). */
export function openPad(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad) return layout
  const side = sideOf(layout, pad)
  if (padMode(layout, padId) === 'float') return floatPadOn(pads, layout, side)?.id === padId ? layout : withSide(layout, side, floated(layout[side], padId))
  return openPadOn(pads, layout, side)?.id === padId ? layout : withSide(layout, side, opened(layout[side], padId))
}

/**
 * What Ctrl+B reopens on a side: the sticky pads of its strip (a side whose pads all float has none, and Ctrl+B toggles
 * its float instead: the last one shown is not kept, so the first float on the strip).
 */
function stickyPadsOn(pads: readonly PadDescriptor[], layout: SideBarsLayout, side: Side): PadDescriptor[] {
  return padsOn(pads, layout, side).filter(p => padMode(layout, p.id) === 'sticky')
}

/** Ctrl+B on a side whose pads all float: closes its float, or opens the first float pad of its strip. */
function toggleFloatSide(layout: SideBarsLayout, pads: readonly PadDescriptor[], side: Side): SideBarsLayout {
  if (floatPadOn(pads, layout, side)) return closeFloat(layout, side)
  const first = padsOn(pads, layout, side)[0]
  return first ? withSide(layout, side, floated(layout[side], first.id)) : layout
}

/**
 * Ctrl+B / Ctrl+Alt+B: an open side bar closes (it remembers its pad); a closed one opens with the pad it had last, or
 * the first pad on its strip. A side with no pads stays as it is.
 */
export function toggleSideBar(layout: SideBarsLayout, pads: readonly PadDescriptor[], side: Side): SideBarsLayout {
  if (openPadOn(pads, layout, side)) return withSide(layout, side, closed(layout[side]))
  const here = stickyPadsOn(pads, layout, side)
  if (!here.length) return toggleFloatSide(layout, pads, side)
  const target = here.find(p => p.id === layout[side].last) ?? here[0]
  return target ? withSide(layout, side, opened(layout[side], target.id)) : layout
}

/**
 * Moves a pad to a side bar (the other one by default). It leaves its old side (closed there if it was the one shown,
 * and no longer its `last`), and opens on the new side, as VS Code shows a container where it was moved. Moving it to its
 * default side drops the custom placement (only non-default placements are kept, as VS Code saves them).
 */
export function movePad(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string, to?: Side): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad) return layout
  const from = sideOf(layout, pad)
  const target = to ?? otherSide(from)
  if (target === from) return layout
  const placement = { ...layout.placement }
  if (target === pad.defaultSide) delete placement[pad.id]
  else placement[pad.id] = target
  let old = layout[from]
  if (old.open === padId) old = closed(old)
  if (old.float === padId) old = withoutFloat(old)
  if (old.last === padId) { const { last: _last, ...rest } = old; old = rest }
  const arrived = padMode(layout, padId) === 'float' ? floated(layout[target], padId) : opened(layout[target], padId)
  return { ...layout, placement, [from]: old, [target]: arrived }
}

/** `movePad` for a pad nobody opened: only its place changes. An open one moves as it is, open. */
export function placePad(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string, to: Side): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  const moved = movePad(layout, pads, padId, to)
  if (!pad || moved === layout) return layout
  const from = sideOf(layout, pad)
  return layout[from].open === padId || layout[from].float === padId ? moved : { ...moved, [to]: layout[to] }
}

/** "Restaurar posição padrão": back to its default side (a no-op when it is there). */
export function restorePad(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  return pad ? movePad(layout, pads, padId, pad.defaultSide) : layout
}

/** A pad lives away from its default side. */
export function isMoved(layout: Pick<SideBarsLayout, 'placement'>, pad: PadDescriptor): boolean {
  return sideOf(layout, pad) !== pad.defaultSide
}

export function setWidth(layout: SideBarsLayout, side: Side, width: number): SideBarsLayout {
  return withSide(layout, side, { ...layout[side], width: clampWidth(width) })
}

/** The command id of a pad's own toggle (VS Code registers an "open" command per container, `openCommandActionDescriptor`). */
export function padToggleCommand(padId: string): string {
  return `pad.toggle.${padId}`
}

/** Where a per-panel pad's state lives in `SideBarsLayout.pads`: `<pad id>@<panel id>`. */
export function panelPadKey(padId: string, panelId: string): string {
  return `${padId}@${panelId}`
}

/** The inverse of `panelPadKey` for one pad: the panel ids whose state is saved for it. */
export function panelIdsOfPad(pads: Record<string, unknown>, padId: string): string[] {
  const prefix = `${padId}@`
  return Object.keys(pads).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length))
}

// ---------- pads that follow their owner (setting `ui.padsFollowFocus`) ----------
//
// Off (the default), a side bar's open pad stays open whatever the focus: a scoped pad just swaps its view with the
// panel or the desk. On, a 'panel' or 'desk' pad is open only for the owners it was opened on (`following`): moving to
// another owner hides the side bar, coming back shows it again. The side's `open` keeps naming the pad; what is shown is
// `shownPadOn`. 'global' pads behave the same either way.

/** The owners now: the active desk and the focusable panel (absent when no panel has the focus). */
export interface PadOwners { deskId: string; panelId?: string }

/** The follow key of a scoped pad for the current owner; undefined for a global pad or a panel pad with no panel. */
export function padOwnerKey(pad: PadDescriptor, owners: PadOwners): string | undefined {
  if (pad.scope === 'desk') return `${pad.id}@${owners.deskId}`
  if (pad.scope === 'panel') return owners.panelId === undefined ? undefined : `${pad.id}@${owners.panelId}`
  return undefined
}

/**
 * The pad shown on a side. Without `owners` (setting off) it is `openPadOn`; with them, a scoped open pad shows only when
 * it is open for the current owner.
 */
export function shownPadOn(pads: readonly PadDescriptor[], layout: SideBarsLayout, side: Side, owners?: PadOwners): PadDescriptor | undefined {
  const pad = openPadOn(pads, layout, side)
  if (!pad || !owners || pad.scope === 'global') return pad
  const key = padOwnerKey(pad, owners)
  return key !== undefined && (layout.following ?? []).includes(key) ? pad : undefined
}

function withFollowing(layout: SideBarsLayout, keys: string[]): SideBarsLayout {
  if (keys.length) return { ...layout, following: keys }
  const { following: _f, ...rest } = layout
  return rest
}

/** Opens `pad` on its side for the current owner. */
function openFor(layout: SideBarsLayout, pad: PadDescriptor, owners: PadOwners): SideBarsLayout {
  const side = sideOf(layout, pad)
  const next = withSide(layout, side, opened(layout[side], pad.id))
  const key = padOwnerKey(pad, owners)
  const keys = layout.following ?? []
  return key === undefined || keys.includes(key) ? next : withFollowing(next, [...keys, key])
}

/** Closes `pad` (shown on its side) for the current owner; the side closes too when no owner keeps it open. */
function closeFor(layout: SideBarsLayout, pad: PadDescriptor, owners: PadOwners): SideBarsLayout {
  const side = sideOf(layout, pad)
  const key = padOwnerKey(pad, owners)
  if (key === undefined) return withSide(layout, side, closed(layout[side]))
  const keys = (layout.following ?? []).filter(k => k !== key)
  const next = withFollowing(layout, keys)
  return keys.some(k => k.startsWith(`${pad.id}@`)) ? next : withSide(next, side, closed(next[side]))
}

/** `togglePad` with the setting on: the icon opens or closes the pad for the current owner only. */
export function togglePadFollowing(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string, owners: PadOwners): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad) return layout
  // A float follows no owner: it closes as soon as the focus leaves it.
  if (padMode(layout, padId) === 'float') return togglePad(layout, pads, padId)
  return shownPadOn(pads, layout, sideOf(layout, pad), owners)?.id === padId ? closeFor(layout, pad, owners) : openFor(layout, pad, owners)
}

/** `openPad` with the setting on (a no-op when the pad is already shown for the current owner). */
export function openPadFollowing(layout: SideBarsLayout, pads: readonly PadDescriptor[], padId: string, owners: PadOwners): SideBarsLayout {
  const pad = pads.find(p => p.id === padId)
  if (!pad) return layout
  if (padMode(layout, padId) === 'float') return openPad(layout, pads, padId)
  return shownPadOn(pads, layout, sideOf(layout, pad), owners)?.id === padId ? layout : openFor(layout, pad, owners)
}

/** `toggleSideBar` with the setting on: closes or reopens the side bar for the current owner. */
export function toggleSideBarFollowing(layout: SideBarsLayout, pads: readonly PadDescriptor[], side: Side, owners: PadOwners): SideBarsLayout {
  const shown = shownPadOn(pads, layout, side, owners)
  if (shown) return closeFor(layout, shown, owners)
  const here = stickyPadsOn(pads, layout, side)
  if (!here.length) return toggleFloatSide(layout, pads, side)
  const target = here.find(p => p.id === layout[side].last) ?? here[0]
  return target ? openFor(layout, target, owners) : layout
}

// ---------- a desk's own arrangement ("Arranjo próprio nesta mesa") ----------
//
// The arrangement is how the side bars look: per side the open pad, the one Ctrl+B reopens and the width; each pad's side,
// mode and width. By default every desk shows the general arrangement and what the person changes there changes the
// general one. A desk switched to its own copies the general one at that moment and from then on keeps its own: changes on
// it touch neither the general nor the other desks; switching it off drops the copy and the desk follows the general again.
// The strip order and the pads' content stay of the window (`order`, `pads`, `meta`, `following`).
//
// The live layout always holds the arrangement of the desk shown (`shown`); the record of that desk (the general one, or its
// own) is behind it until `settleArrangements` writes it back. Saved: the general one as layout.json's `sidebars`, a desk's
// own in its desk entry (DeskLayout.padArrangement).

/** What a desk may keep of its own: the side bars' look, without the float shown now (it never outlives the focus). */
export interface PadArrangement {
  left: SideBarState
  right: SideBarState
  placement: Record<string, Side>
  modes?: Record<string, 'float'>
  widths?: Record<string, number>
}

/** The general arrangement and the desks that keep their own (desk id → its arrangement). */
export interface DeskArrangements {
  general: PadArrangement
  own: Readonly<Record<string, PadArrangement>>
}

/** The arrangement a layout shows. */
export function arrangementOf(layout: SideBarsLayout): PadArrangement {
  const side = (s: Side): SideBarState => withoutFloat(layout[s])
  return { left: side('left'), right: side('right'), placement: layout.placement, ...(layout.modes ? { modes: layout.modes } : {}), ...(layout.widths ? { widths: layout.widths } : {}) }
}

/** `layout` showing `a`; the window's parts (order, pads, meta, following) stay. */
export function withArrangement(layout: SideBarsLayout, a: PadArrangement): SideBarsLayout {
  const { modes: _m, widths: _w, ...rest } = layout
  return { ...rest, left: a.left, right: a.right, placement: a.placement, ...(a.modes ? { modes: a.modes } : {}), ...(a.widths ? { widths: a.widths } : {}) }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!isObject(a) || !isObject(b)) return false
  const ka = Object.keys(a).filter(k => a[k] !== undefined)
  const kb = Object.keys(b).filter(k => b[k] !== undefined)
  return ka.length === kb.length && ka.every(k => sameValue(a[k], b[k]))
}

/** Two arrangements show the same (an absent map and an empty one are the same). */
export function sameArrangement(a: PadArrangement, b: PadArrangement): boolean {
  const norm = (x: PadArrangement) => ({ left: x.left, right: x.right, placement: x.placement, modes: x.modes ?? {}, widths: x.widths ?? {} })
  return sameValue(norm(a), norm(b))
}

/** An arrangement as a file keeps it, read tolerantly; undefined when it is not one. */
export function readArrangement(raw: unknown): PadArrangement | undefined {
  return isObject(raw) ? arrangementOf(readSideBars(raw)) : undefined
}

/**
 * The records as of now: the live layout's arrangement written back to the record of the desk shown. With no desk shown (none
 * yet, or the one shown is gone) the layout belongs to nobody and the records stay.
 */
export function settleArrangements(arr: DeskArrangements, layout: SideBarsLayout, shown: string | undefined): DeskArrangements {
  if (shown === undefined) return arr
  if (arr.own[shown]) return { ...arr, own: { ...arr.own, [shown]: arrangementOf(layout) } }
  return { ...arr, general: arrangementOf(layout) }
}

/** Whether `desk` keeps its own arrangement. */
export function hasOwnArrangement(arr: DeskArrangements, desk: string | undefined): boolean {
  return desk !== undefined && !!arr.own[desk]
}

/**
 * Another desk comes to the screen: the arrangement of the one leaving is kept, the one of `to` (its own, else the
 * general) is shown. The same layout object when nothing of the look changes, so nothing is drawn again.
 */
export function showDeskArrangement(arr: DeskArrangements, layout: SideBarsLayout, from: string | undefined, to: string): { arr: DeskArrangements; layout: SideBarsLayout } {
  const settled = settleArrangements(arr, layout, from)
  const next = settled.own[to] ?? settled.general
  return { arr: settled, layout: sameArrangement(arrangementOf(layout), next) ? layout : withArrangement(layout, next) }
}

/**
 * The switch "Arranjo próprio nesta mesa" on `desk` (the desk shown). On: the desk copies what it shows now (the general
 * one) and keeps it apart. Off: its own is dropped and it shows the general one again.
 */
export function setOwnArrangement(arr: DeskArrangements, layout: SideBarsLayout, desk: string, on: boolean): { arr: DeskArrangements; layout: SideBarsLayout } {
  if (on === hasOwnArrangement(arr, desk)) return { arr, layout }
  const settled = settleArrangements(arr, layout, desk)
  if (on) return { arr: { ...settled, own: { ...settled.own, [desk]: arrangementOf(layout) } }, layout }
  const { [desk]: _dropped, ...own } = settled.own
  return { arr: { ...settled, own }, layout: sameArrangement(arrangementOf(layout), settled.general) ? layout : withArrangement(layout, settled.general) }
}

/** The general side bars to save (layout.json `sidebars`): the live layout with the general arrangement. */
export function generalSideBars(arr: DeskArrangements, layout: SideBarsLayout, shown: string | undefined): SideBarsLayout {
  return withArrangement(layout, settleArrangements(arr, layout, shown).general)
}

/**
 * The records and the live layout from a file: its `sidebars` is the general arrangement, each desk's own comes from its
 * entry; the desk shown first (`shown`) shows its own when it has one.
 */
export function loadArrangements(sidebars: SideBarsLayout, own: Readonly<Record<string, PadArrangement>>, shown: string | undefined): { arr: DeskArrangements; layout: SideBarsLayout } {
  const arr: DeskArrangements = { general: arrangementOf(sidebars), own: { ...own } }
  const mine = shown !== undefined ? own[shown] : undefined
  return { arr, layout: mine ? withArrangement(sidebars, mine) : sidebars }
}

/** The records without the desks that are gone (call after settling: the desk shown may be among them). */
export function keepDeskArrangements(arr: DeskArrangements, alive: ReadonlySet<string>): DeskArrangements {
  const ids = Object.keys(arr.own)
  if (ids.every(id => alive.has(id))) return arr
  return { ...arr, own: Object.fromEntries(Object.entries(arr.own).filter(([id]) => alive.has(id))) }
}
