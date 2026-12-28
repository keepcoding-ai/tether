// What a screen away from the PC offers: the one place that says it. A command, a menu's row, a bar's button, a pad, a system
// desk and a status icon are asked by id (`offers`) by whoever draws or runs them: the command registry, the menus, the bars, the
// "+", the tabs, the strip of desks and the side rails. Everything is offered but what is listed here; on the PC, everything is.
// `x.*` lists every id that starts with `x.`; a row that stands for another action (`sameAs`) follows it.
import { isAfar } from './afar.ts'

/** What needs the PC itself: its windows, its files, its programs, tetherd and the app. */
const PC_ONLY: readonly string[] = [
  // the embedded browser and the browsers of the PC, the computer
  'browser.*', 'web-bridge.*', 'computer.*',
  // the files: the explorer, the search in them, the folders of the system, the native pickers
  'explorer.*', 'search.*', 'palette.quick-open', 'workspace.*', 'file.pick',
  'pane.open-folder', 'note.open', 'note.open-folder', 'note.reveal', 'note.save-as', 'note.preview-open-folder',
  'issues.attach', 'issues.attach-out', 'issues.attach-folder', 'issues.folder',
  'efforts.file', 'efforts.copy-path', 'efforts.attach', 'efforts.code', 'channels.compose.attach',
  // the app, its window, its extensions and what it is set up with
  'app.*', 'daemon.*', 'window.*', 'extensions.*', 'links.associate', 'sync.*', 'profiles.manage',
  'settings.*', 'keybindings.*', 'quick-actions.*', 'menu.quick-actions', 'faults.*', 'perf.*',
  // the Regency (its tree starts and reads what is on the PC) and a raw terminal
  'regency.*', 'drawer.quick-terminal',
  // the devices paired with this house, how each one unlocks and the authenticator's code: all of it is the PC's to say
  'remote.*', 'remote',
  // between an agent's conversation and its terminal: there is no terminal here (afar-face.ts)
  'for-agents.direct', 'for-agents.direct-open', 'for-agents.direct-close',
]

/**
 * Acts that change the PC's desks and have no way to it yet (afar-acts.ts has the ones that do): the line leaves this list when
 * its act is sent.
 */
const PC_ACTS: readonly string[] = [
  // a pane is born
  'pane.new', 'pane.new-tab', 'pane.new-at-frame-edge', 'pane.reopen-closed', 'pane.duplicate.*', 'pane.split-empty.*',
  'frame.new', 'frame.new-empty.*', 'desk.edge-new', 'desk.edge-new-focused', 'desk.edge-duplicate',
  'note.new', 'note.new-note', 'note.new-panel',
  // `pane.open`: something that is no pane yet opens in the quick view, not in a tab
  'pane.open', 'peek.open-here', 'peek.open-other', 'channels.open-desk', 'issues.pad-open-tab',
  // what the PC keeps of a pane in its own files, another profile for it, and every tab of a frame at once (each close is proved)
  'place.*', 'pane.no-suspend', 'pane.allow-suspend', 'pane.switch-profile', 'frame.close-tabs',
  // a desk born from afar goes to the end of the row (`desk.new`): not beside another, nor out of a drawer
  'desk.new-before', 'desk.new-empty', 'drawer.convert-to-desk',
  'for-agents.open-agent-desk', 'for-agents.give-agent-desk',
  // the owners: what `owners.*` does not say (to pause, to keep a pane, an owner everywhere at once)
  'for-agents.pause', 'for-agents.pause-all', 'for-agents.keep', 'for-agents.all-on', 'for-agents.still',
  'desk.builder', 'desk.default',
  'desk.place', 'desk.move-left', 'desk.move-right', 'desk.move-first', 'desk.move-last',
  // the pads that hold panes are places of the PC's desks
  'frame-pads.*',
]

/** Acts on issues, boards and efforts that have no line yet (src/remote/afar/items.ts): workflows, what removes, and changing who conducts. */
const ITEMS_ACTS: readonly string[] = [
  'issues.owner', 'issues.to', 'issues.own-pick',
  'issues.workflow', 'issues.wf-write', 'issues.wf-apply', 'issues.wf-apply-shared', 'issues.wf-edit', 'issues.wf-save', 'issues.wf-row-apply', 'issues.pad-wf-new', 'issues.pad-wf-duplicate', 'issues.pad-wf-remove', 'issues.pad-wf-rename',
  'issues.swf-apply', 'issues.swf-edit', 'issues.swf-new', 'issues.swf-remove', 'issues.swf-save',
  'boards.owner', 'boards.hand', 'boards.remove',
  'efforts.owner', 'efforts.label',
]

/** Matches an id against the lists; the part after `:` is the object a row is about (menu-row-ids.ts dynamicRowId). */
export function listRule(lists: readonly (readonly string[])[]): (id: string) => boolean {
  const all = lists.flat()
  const exact = new Set(all.filter(x => !x.endsWith('.*')))
  const families = all.filter(x => x.endsWith('.*')).map(x => x.slice(0, -1))
  return id => { const act = id.split(':', 1)[0]!; return exact.has(act) || families.some(f => act.startsWith(f)) }
}

const held = listRule([PC_ONLY, PC_ACTS, ITEMS_ACTS])

/** Whether a screen away from the PC offers this. */
export const offeredAfar = (id: string): boolean => !held(id)

/** Whether this screen offers this: always on the PC. */
export const offers = (id: string): boolean => !isAfar() || offeredAfar(id)

type Row = 'sep' | object

/**
 * The rows of a menu or a bar this screen offers, submenus included. What the rows that left held together goes with them: a
 * submenu with nothing in it, a heading with nothing under it, a separator with nothing on one side. The same array on the PC.
 */
export function offeredRows<E extends Row>(rows: E[], offered?: (id: string) => boolean): E[] {
  if (!offered && !isAfar()) return rows
  const keep = offered ?? offeredAfar
  const out: E[] = []
  for (const row of rows) {
    if (row === 'sep') { out.push(row); continue }
    const r = row as { id?: string; sameAs?: string; heading?: string; children?: E[] }
    if (r.heading !== undefined) { out.push(row); continue }
    if ((r.id !== undefined && !keep(r.id)) || (r.sameAs !== undefined && !keep(r.sameAs))) continue
    if (!r.children?.length) { out.push(row); continue }
    const children = offeredRows(r.children, keep)
    if (children.some(c => c !== 'sep' && !('heading' in (c as object)))) out.push(children.length === r.children.length ? row : { ...(row as object), children } as E)
  }
  const bare = (e: E | undefined): boolean => e === undefined || e === 'sep' || 'heading' in (e as object)
  const kept: E[] = []
  out.forEach((e, i) => {
    if (e === 'sep' ? kept.length === 0 || kept.at(-1) === 'sep' : 'heading' in (e as object) && bare(out[i + 1])) return
    kept.push(e)
  })
  while (kept.at(-1) === 'sep') kept.pop()
  return kept
}
