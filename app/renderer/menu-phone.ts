// A menu below 700 px (narrow.ts): the same rows the one menu base draws (main.ts showContextMenu), shown in the drawer of the
// phone (phone-drawer.ts) instead of at the pointer. The base keeps the rows, what they run and the marks; this gives it the
// place, the title, the submenus as a second view, and the order a thumb needs: what is dangerous last, apart.
//
// A menu opened from inside an open drawer (a pad, the desks) goes over what is there, and each submenu over its menu: "‹ Voltar"
// goes one step back each time, and picking a row comes back to what was under the menu.
import { submenuKey, type SubmenuController } from './menu-submenus.ts'
import { phoneDrawer } from './phone-drawer.ts'

/** The window is narrow: what floats opens in the drawer. (narrow.ts isNarrow, without loading the narrow window's own bars.) */
export const onPhone = (): boolean => document.body.classList.contains('nw')

export interface PhoneMenuOptions {
  /** The button that opened it; without one, what is at (x, y) says where it came from. */
  opener: HTMLElement | undefined
  x: number
  y: number
  /** The menu's stable name: the drawer's key is `menu:<surface>`. */
  surface: string | undefined
  /** The drawer took the menu off the screen: the base closes it. */
  gone(): void
}

export interface PhoneMenu {
  /** After each time the base draws the rows. */
  dress(): void
  show(): void
  /** The base closed the menu. */
  close(): void
  readonly submenus: SubmenuController
}

const ROW = 'li[role^=menuitem]'
const listRows = (list: HTMLElement): HTMLElement[] => [...list.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches(ROW) && !c.hidden)

/** Leaves a picture of `element` where it is, for the drawer's way down: the element itself is free to go. */
export function leaveDrawn(element: HTMLElement): void {
  if (element.parentElement) element.replaceWith(element.cloneNode(true))
}

/** Goes back in the drawer until `off` says our view left it (what was opened over it leaves first). */
export function backUntil(off: () => boolean): void {
  for (let n = 0; n < 9 && !off() && phoneDrawer.key !== undefined; n++) phoneDrawer.back()
}

/** The class of the empty box under a menu's rows, for who dresses the menu to fill (select-button.ts: the filter's field). */
const FOOT = 'phone-menu-foot'

/** The menu's place in the drawer; undefined when the window is not narrow (the base places it at the pointer). */
export function phoneMenu(menu: HTMLElement, o: PhoneMenuOptions): PhoneMenu | undefined {
  if (!onPhone()) return undefined
  const from = o.opener?.isConnected ? o.opener : document.elementFromPoint(o.x, o.y) ?? undefined
  const title = menuTitle(o.opener, from)
  const key = `menu:${o.surface ?? 'list'}`
  /** It came from what the drawer already shows: it goes over that, and that is what stays when it leaves. */
  const over = phoneDrawer.key !== undefined && !!from?.closest('#phone-drawer')
  interface Sub { li: HTMLElement; ul: HTMLElement }
  /** The submenus open, each over the one before. */
  let subs: Sub[] = []
  /** The menu is closed, for the base. */
  let done = false
  /** The menu's view left the drawer. */
  let off = false

  const finish = (): void => {
    done = true
    leaveDrawn(menu)
  }
  const left = (): void => {
    off = true
    if (done) return
    finish()
    o.gone()
  }

  const subLeft = (mine: Sub): void => {
    subs = subs.filter(s => s !== mine)
    // The whole drawer goes down: what is in front stays drawn until it is gone.
    if (done || phoneDrawer.key === undefined) return
    mine.ul.hidden = true
    mine.li.append(mine.ul)
    mine.li.setAttribute('aria-expanded', 'false')
  }

  const openSub = (li: HTMLElement): void => {
    const ul = li.querySelector<HTMLElement>(':scope > ul.submenu')
    if (!ul || done) return
    // The rows keep the menu's looks, which hang from its id.
    const box = document.createElement('div')
    box.id = menu.id
    box.className = menu.className
    box.append(ul)
    ul.hidden = false
    const mine: Sub = { li, ul }
    subs.push(mine)
    phoneDrawer.push({ title: ul.getAttribute('aria-label') ?? '', body: box, onClose: () => { subLeft(mine) } })
    li.setAttribute('aria-expanded', 'true')
    listRows(ul)[0]?.focus({ preventScroll: true })
  }

  const back = (): void => {
    const li = subs.at(-1)?.li
    phoneDrawer.back()
    if (!done) li?.focus({ preventScroll: true })
  }

  const submenus: SubmenuController = {
    closeAll: () => { for (let n = subs.length; n > 0 && !done; n--) back() },
    open: openSub,
    handleClick(ev) {
      const li = (ev.target as Element).closest<HTMLElement>(ROW)
      if (!li?.classList.contains('sub')) return false
      openSub(li)
      return true
    },
    handleKey(ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return false
      // The drawer may have taken the Esc already (it goes one view back).
      if (ev.key === 'Escape' && ev.defaultPrevented) return true
      const sub = subs.at(-1)
      const list = sub?.ul ?? menu
      const rows = listRows(list)
      const active = document.activeElement
      const i = rows.findIndex(r => r.contains(active))
      const li = rows[i]
      const go = (to: HTMLElement | undefined): void => { ev.preventDefault(); to?.focus(); to?.scrollIntoView({ block: 'nearest' }) }
      switch (submenuKey(ev.key, { inSub: sub !== undefined, onSubRow: li?.classList.contains('sub') === true })) {
        case 'next': go(rows[(i + 1) % rows.length]); return true
        case 'prev': go(rows[(i - 1 + rows.length) % rows.length]); return true
        case 'first': go(rows[0]); return true
        case 'last': go(rows.at(-1)); return true
        case 'open': ev.preventDefault(); if (li?.getAttribute('aria-disabled') !== 'true') openSub(li!); return true
        case 'up': ev.preventDefault(); ev.stopPropagation(); back(); return true
        case 'swallow': return true
        case 'pass':
          // The base only knows the rows of its own list.
          if (!sub || !li || (ev.key !== 'Enter' && ev.key !== ' ')) return false
          ev.preventDefault()
          li.click()
          return true
      }
    },
  }

  return {
    submenus,
    dress() {
      menu.classList.add('phone-menu')
      // The select's list reads it: this menu has its own place (select-button.ts).
      menu.dataset.form = 'sheet'
      // The strip repeats rows of the list, as small icons to fix and drag: the list is enough here.
      const strip = menu.querySelector(':scope > .ctx-strip')
      if (strip) { strip.nextElementSibling?.remove(); strip.remove() }
      for (const list of [menu, ...menu.querySelectorAll<HTMLElement>('ul.submenu')]) dangerLast(list)
    },
    show() {
      const foot = document.createElement('div')
      foot.className = FOOT
      const view = { title, body: menu, foot, onClose: left }
      if (over) phoneDrawer.push(view)
      else phoneDrawer.open(key, view)
    },
    close() {
      if (done) return
      finish()
      if (over) backUntil(() => off)
      else if (!off) phoneDrawer.close()
    },
  }
}

/** The dangerous rows go to the end of their list, under a line; what they leave empty (a line, a heading) goes too. */
function dangerLast(list: HTMLElement): void {
  const danger = [...list.children].filter(c => c.classList.contains('danger'))
  if (danger.length === 0) return
  for (const d of danger) d.remove()
  const isSep = (e: Element | null): boolean => e?.classList.contains('sep') === true
  // From the end, so a heading sees what is really left under it.
  for (const e of [...list.children].reverse()) {
    const next = e.nextElementSibling
    const bare = next === null || isSep(next)
    if ((isSep(e) && (bare || e.previousElementSibling === null)) || (e.classList.contains('hd') && bare)) e.remove()
  }
  if (isSep(list.firstElementChild)) list.firstElementChild!.remove()
  if (list.childElementCount > 0) {
    const sep = document.createElement('li')
    sep.className = 'sep'
    sep.setAttribute('role', 'separator')
    list.append(sep)
  }
  list.append(...danger)
}

// ---------- what the menu is about ----------

/** A button that only says "there is more here": its name tells nothing about the menu. */
const GENERIC = /^(mais|menu|opções|ações|reagir)(?=\s|$)/i
/** "Mais ações de Fulano": the name is in the button. ("da nota", "do painel" say the kind, not which.) */
const ABOUT = /^(?:mais opções|mais ações|opções|ações|menu) de (.+)$/i
const THING = '.tether-tab, li[role], li[data-id], tr, [role="row"], [role="listitem"], [role="treeitem"], [role="option"], [role="article"], .ip-row, .ip-wi, .bd-card, .bd-lr'
/** Where a row writes the name of its thing: the issues, their workflows, the resources, the files, the search, the panes. */
const NAME = '.ip-rt, .ip-wt, .rpad-title, .xp-name, .sr-name, .pf-r-title'
const TITLE_MAX = 80

const clip = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t
}
const nameOf = (e: HTMLElement): string => clip(e.dataset.label || e.getAttribute('aria-label') || e.title || e.textContent || '')

/** The name a row gives its thing; '' when it gives none (its text as a whole is never taken for a name). */
function thingName(row: HTMLElement): string {
  // The boards write the number and the title in one piece (boards/renderer/card.ts titleButton).
  const said = row.dataset.name
    ?? (row.matches('.tether-tab') ? row.querySelector('.text') : row.querySelector(NAME) ?? row.querySelector('.bd-no')?.parentElement)?.textContent
  return clip(said || row.getAttribute('aria-label') || '')
}

/** The name of what holds it: a view of the drawer (a pad), the quick view, or the tab in front of the board. */
function holderName(from: Element): string {
  const said = from.closest('.dwr-view')?.querySelector('.dwr-head h2')
    ?? from.closest('.pad')?.querySelector('.pad-title')
    ?? from.closest('.peek-card')?.querySelector('.peek-title')
    ?? from.closest('.dv-groupview')?.querySelector('.dv-active-tab .tether-tab .text')
  return clip(said?.textContent ?? '')
}

/**
 * The title: the thing the menu came from (its row, its pane). A button with a name of its own (a select, "Momento") is
 * already what the menu is about; a "⋯" is not.
 */
function menuTitle(opener: HTMLElement | undefined, from: Element | undefined): string {
  const row = opener?.matches(THING) ? thingName(opener) : ''
  if (row) return row
  const own = opener?.matches('button, [role="button"]') ? nameOf(opener) : ''
  const about = ABOUT.exec(own)?.[1]
  if (about) return about
  if (own && !GENERIC.test(own)) return own
  const link = opener ? undefined : from?.closest<HTMLElement>('a')
  if (link) return clip(link.textContent ?? '') || 'Link'
  const thing = from?.closest<HTMLElement>(THING)
  const named = thing ? thingName(thing) : ''
  if (named) return named
  // A row with no name: the button says what it can.
  if (thing && own) return own
  const button = opener ? undefined : from?.closest<HTMLElement>('button, [role="button"]')
  const pressed = button ? nameOf(button) : ''
  if (pressed && !GENERIC.test(pressed)) return pressed
  return (from ? holderName(from) : '') || pressed || own || 'Opções'
}
