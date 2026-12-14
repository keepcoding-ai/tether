// `TetherUi.kit`: the pieces of the app's own interface, for an extension from outside, which cannot import them. They are the very
// functions the app and its extensions use, never copies; only the bar is tied to who asks for it (its surface and its "⋮").
import { createActionBar } from './action-bar.ts'
import type { ContextMenuEntry, ContextMenuSurface, TetherUi } from './ext-api.ts'
import { icon, setIcon, type IconName } from './icons.ts'
import { withExtRowIds } from './menu-row-ids.ts'
import { sumWork, type PaneWork, type WorkPart } from './pane-work.ts'
import { createSelect, type SelectButton, type SelectInit } from './select-button.ts'
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'

/** An action bar of an extension: its rows, and the name of the menu they are. */
export interface KitBarOptions {
  /**
   * The bar's name inside the extension ('card', 'task'), lowercase: what the person pins, hides or moves there is kept under it, so it
   * is never renamed once released. Bars that show the same actions (one per card) share it.
   */
  menu: string
  /** The plain Portuguese name the quick-actions screen lists the bar by. Default: the extension's name and "menu". */
  menuLabel?: string
  /** aria-label of the toolbar ("Ações da tarefa"). */
  label: string
  /** Title and aria-label of the "⋮". Default: "Mais ações". */
  moreLabel?: string
  /**
   * The whole menu of the "⋮" as rows, each with its `id`; the bar shows as buttons the ones with a `pin`, until the person chooses
   * hers. Read again on every refresh().
   */
  entries(): ContextMenuEntry[]
  /** The bar of a pane: `() => ui.panes.tabMenuEntries(paneId)`, so the "⋮" has the tab menu's rows too. Absent in a pad. */
  tabRows?(): readonly ContextMenuEntry[]
}

export interface KitBar {
  readonly element: HTMLElement
  /** Reads the rows and draws the bar again, now. */
  refresh(): void
  /** The rows changed: draws again now when the bar is in view, else when it is next seen. */
  changed(): void
  dispose(): void
}

/**
 * The pieces of the tether's own interface, the same its extensions use: a pad, a pane, a bar or a menu made with them looks and
 * behaves as the app's. Their classes are the app's and work anywhere in the window; an extension's style.css may use the app's
 * colours and spacing (`var(--bg)`, `var(--fg)`, `var(--fg-dim)`, `var(--accent)`, `var(--border)`, `var(--gap)`, `var(--ui)`...).
 */
export interface UiKit {
  /** A new <svg> of an icon of the app: 1em square, in the colour of the text around it. An unknown name draws a question mark. */
  icon(name: IconName, className?: string): SVGSVGElement
  /** Puts the icon in the place of what `host` holds; the same name twice touches nothing. */
  setIcon(host: HTMLElement, name: IconName): void
  /**
   * A bar of actions with the "⋮" that opens all of them, which the person customizes as any other of the app. Put `element` in the
   * page, call `changed()` when the rows change and `dispose()` when the bar goes.
   */
  actionBar(options: KitBarOptions): KitBar
  /** The app's select, the one to use in the place of <select>. Put `element` in the page. */
  select(init: SelectInit): SelectButton
  /**
   * For a pane whose type declares `work: 'content'`, so closing or moving it never loses what was typed: its content answers as a
   * `PaneWork`, and one made of several parts (two forms, a list of drafts) answers with the sum of theirs.
   */
  sumWork(parts: () => readonly WorkPart[]): PaneWork
  /** What `activate` returns, or a view keeps, made of a function that undoes something; it runs once. */
  disposable(undo: () => void): IDisposable
}

/** The kit of extension `ext`. `context` is its own `menus.context`; `own` keeps what has to go when the extension goes. */
export function createKit(ext: { id: string; name: string }, context: TetherUi['menus']['context'], own: <T extends IDisposable>(d: T) => T): UiKit {
  return {
    icon,
    setIcon,
    actionBar: o => {
      if (typeof o.menu !== 'string' || o.menu === '') throw new Error(`kit.actionBar de ${ext.id}: falta o nome da barra (menu)`)
      const menu: ContextMenuSurface = { menu: o.menu, label: o.menuLabel ?? `${ext.name}: menu`, strip: false, preset: true }
      // A row gets here the id its menu gives it, so a pin made in the "⋮" finds its row in the bar.
      const entries = (): ContextMenuEntry[] => withExtRowIds(o.entries(), ext.id) as ContextMenuEntry[]
      return own(createActionBar({
        entries, ...(o.tabRows ? { tabRows: () => o.tabRows!() } : {}),
        label: o.label, moreLabel: o.moreLabel ?? 'Mais ações', surface: { id: `ext:${ext.id}:${menu.menu}`, label: menu.label! },
        openMenu: (x, y, opener, rows) => context(x, y, rows ?? entries(), opener, menu),
      }))
    },
    select: createSelect,
    sumWork,
    disposable: toDisposable,
  }
}
