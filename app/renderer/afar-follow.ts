// A screen afar follows the PC's desks while they change: what is on screen and what the PC just told, compared, and only the
// difference acted on. Comparing reads every pane (plain data, no DOM); acting touches what changed and nothing else, so a pane
// the person is in keeps its element, its scroll and what she typed. Pure: the window comes in as `FollowSurface`.
import type { AddPanelOptions } from 'dockview-core'
import type { DeskMap, DeskMapFrame } from '../../src/daemon/protocol.ts'
import { deskInfoOf, framesOf, paneOptionsOf, type AfarPanes } from './afar.ts'
import { isCommonDesk, type DeskInfo } from './desks.ts'

/** A pane as it is drawn: where, from what, and what the map says of it. */
interface DrawnPane {
  desk: string
  frame: string
  options: AddPanelOptions
  /** What it is built from: another key is another pane in the same place (a stand-in whose terminal arrived). */
  key: string
  noSuspend: boolean
}

/** The PC's desks as this screen draws them. */
export interface Drawn {
  row: readonly DeskInfo[]
  /** The frames of every desk, system desk and drawer. */
  frames: ReadonlyMap<string, readonly DeskMapFrame[]>
  panes: ReadonlyMap<string, DrawnPane>
}

export function drawnOf(map: DeskMap, types: AfarPanes): Drawn {
  const frames = new Map<string, readonly DeskMapFrame[]>()
  const panes = new Map<string, DrawnPane>()
  for (const desk of [...map.desks, ...(map.drawers ?? [{ id: 'drawer', panes: map.drawer }])]) {
    const own = framesOf(desk)
    frames.set(desk.id, own)
    const byId = new Map(desk.panes.map(p => [p.id, p]))
    for (const f of own) for (const g of f.groups) for (const id of g.panes) {
      if (panes.has(id)) continue
      const pane = byId.get(id)!
      const options = paneOptionsOf(pane, types) as AddPanelOptions
      panes.set(id, { desk: desk.id, frame: f.id, options, key: JSON.stringify([options.component, options.params]), noSuspend: pane.noSuspend === true })
    }
  }
  return { row: map.desks.filter(d => d.kind === 'queue').map(deskInfoOf), frames, panes }
}

/** What to do for the screen to show `now`. */
export interface FollowPlan {
  was: Drawn
  now: Drawn
  /** The row of desks changed (a desk born, gone, renamed, recoloured, moved, asleep, awake). */
  row: boolean
  /** The panes that leave where they are: closed, gone to another desk or frame, or drawn another way. */
  out: readonly string[]
  /** The panes that are built: born, or back from `out`. */
  built: readonly string[]
  /** The desks whose frames, groups or tabs are arranged again. */
  desks: readonly string[]
  titles: readonly string[]
  noSuspend: readonly string[]
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** undefined: nothing changed. */
export function followPlan(was: Drawn, now: Drawn): FollowPlan | undefined {
  const out: string[] = [], built: string[] = [], titles: string[] = [], noSuspend: string[] = []
  const desks = new Set<string>()
  for (const [id, a] of was.panes) {
    const b = now.panes.get(id)
    if (!b || b.desk !== a.desk || b.frame !== a.frame || b.key !== a.key) { out.push(id); if (b) { built.push(id); desks.add(b.desk) } }
    else if (b.options.title !== a.options.title) titles.push(id)
    if (b && b.noSuspend !== a.noSuspend) noSuspend.push(id)
  }
  for (const [id, b] of now.panes) {
    if (was.panes.has(id)) continue
    built.push(id)
    if (b.noSuspend) noSuspend.push(id)
  }
  for (const [id, frames] of now.frames) if (!same(was.frames.get(id) ?? [], frames)) desks.add(id)
  const row = !same(was.row, now.row)
  return row || out.length + desks.size + titles.length + noSuspend.length > 0 ? { was, now, row, out, built, desks: [...desks], titles, noSuspend } : undefined
}

/** The window, as following the PC's desks changes it. */
export interface FollowSurface {
  /** The desk in front, and the pane in front of it. */
  front(): { desk: string; pane?: string }
  goTo(desk: string): void
  /** Every group of a desk as it is now, before anything leaves it: which pane is in front of each. */
  remember(desk: string): void
  /** Takes a pane off the screen; `back`: it is built again elsewhere, with what the person typed in it. */
  take(pane: string, back: boolean): void
  /** The row of desks is this one: the desks that are new are mounted empty, the ones that left are taken out. */
  setRow(row: readonly DeskInfo[]): void
  /** The desk has these frames, groups and tabs: what is already in place is not touched. */
  arrange(desk: string, frames: readonly DeskMapFrame[], optionsOf: (pane: string) => AddPanelOptions): void
  setTitle(pane: string, title: string): void
  setNoSuspend(pane: string, on: boolean): void
  tell(text: string): void
}

/** The desk to land on when `id` left the row: the closest to where it was, the next one first. Never a sleeping one while there is another, nor an agent's. */
export function nearestDesk(was: readonly DeskInfo[], now: readonly DeskInfo[], id: string): string | undefined {
  const open = now.filter(d => isCommonDesk(d) && d.id !== id)
  const awake = open.filter(d => !d.asleep)
  const pool = new Set((awake.length > 0 ? awake : open).map(d => d.id))
  const at = was.findIndex(d => d.id === id)
  for (let step = 1; at >= 0 && step < was.length; step++) {
    for (const d of [was[at + step], was[at - step]]) if (d && pool.has(d.id)) return d.id
  }
  return [...pool][0]
}

const nameOf = (row: readonly DeskInfo[], id: string): string | undefined => row.find(d => d.id === id)?.name

export function applyFollow(plan: FollowPlan, screen: FollowSurface): void {
  const { was, now } = plan
  const front = screen.front()
  const before = was.row.find(d => d.id === front.desk)
  const after = now.row.find(d => d.id === front.desk)
  const left = before !== undefined && (!after || (after.asleep === true && before.asleep !== true))
  const land = left ? nearestDesk(was.row, now.row, front.desk) : undefined
  for (const id of plan.desks) if (was.frames.has(id)) screen.remember(id)
  // The desks that are new have to be there to be landed on; the ones that left go with nothing in them.
  if (land !== undefined && was.row.some(d => d.id === land)) screen.goTo(land)
  for (const id of plan.out) screen.take(id, now.panes.has(id))
  if (plan.row) screen.setRow(now.row)
  if (land !== undefined && !was.row.some(d => d.id === land)) screen.goTo(land)
  const optionsOf = (id: string): AddPanelOptions => now.panes.get(id)!.options
  for (const id of plan.desks) screen.arrange(id, now.frames.get(id)!, optionsOf)
  for (const id of plan.titles) screen.setTitle(id, now.panes.get(id)!.options.title ?? id)
  for (const id of plan.noSuspend) screen.setNoSuspend(id, now.panes.get(id)!.noSuspend)

  if (left) { screen.tell(after ? `A mesa "${before.name}" foi hibernada no computador.` : `A mesa "${before.name}" foi fechada no computador.`); return }
  const pane = front.pane !== undefined ? was.panes.get(front.pane) : undefined
  if (!pane) return
  const there = now.panes.get(front.pane!)
  const title = pane.options.title ?? front.pane
  if (!there) screen.tell(`A guia "${title}" foi fechada no computador.`)
  else if (there.desk !== pane.desk) { const to = nameOf(now.row, there.desk); screen.tell(to !== undefined ? `A guia "${title}" foi para a mesa "${to}".` : `A guia "${title}" foi para outro lugar no computador.`) }
}

/** Of `live`, the ones that may stay where they are for the order to become `target`'s: the longest run already in order. The others move. */
export function staying(live: readonly string[], target: readonly string[]): Set<string> {
  const at = new Map(target.map((id, i) => [id, i]))
  const ids = live.filter(id => at.has(id))
  const best: { size: number; from: number }[] = []
  let end = -1
  ids.forEach((id, i) => {
    let mine = { size: 1, from: -1 }
    for (let j = 0; j < i; j++) if (at.get(ids[j]!)! < at.get(id)! && best[j]!.size >= mine.size) mine = { size: best[j]!.size + 1, from: j }
    best.push(mine)
    if (end < 0 || mine.size > best[end]!.size) end = i
  })
  const out = new Set<string>()
  for (let i = end; i >= 0; i = best[i]!.from) out.add(ids[i]!)
  return out
}

/** The pane that takes the front when `front` left a group that was `before` and holds `now`: the next one, else the previous. */
export function nearestPane(before: readonly string[], front: string, now: readonly string[]): string | undefined {
  if (now.includes(front)) return front
  const at = before.indexOf(front)
  return before.slice(at + 1).find(id => now.includes(id)) ?? before.slice(0, Math.max(at, 0)).reverse().find(id => now.includes(id)) ?? now[0]
}

/**
 * The shares of a split after it changed: what stayed keeps its size against the others that stayed, what is new takes an equal
 * part. `before`: the sizes of the ones that were there.
 */
export function keptShares(now: readonly string[], before: ReadonlyMap<string, number>): number[] {
  const total = now.reduce((a, id) => a + (before.get(id) ?? 0), 0)
  const fresh = now.filter(id => !before.has(id)).length
  const room = 1 - fresh / now.length
  return now.map(id => (before.has(id) && total > 0 ? (before.get(id)! / total) * room : 1 / now.length))
}
