// What is open now, for who closes and moves panes (pane-leave.ts): the live instance behind an id and what it would lose,
// whether a pane is pinned, and which panes close together. Pure: the window comes in as `deps`.
//
// It only reads. Nothing is built, mounted, activated or changed, and every answer is read again on every call. All it
// keeps are the identities, in WeakMaps keyed by the object they stand for, so they hold nothing that went away.
//
// No error of a content, of a type or of a title is reported: its text could quote what was typed.
import type { PaneType } from './pane-registry.ts'
import type { PaneTabPane } from './pane-tab-rules.ts'
import { pendingOf, readPending, sumWork, UNKNOWN_LABEL, workOf, type PaneWork, type PaneWorkDeclaration, type PendingItem, type WorkPart } from './pane-work.ts'
import type { LeaveView } from './pane-leave.ts'
import type { PeekView } from './peek.ts'

/** A pane in a layout (a dockview panel has the same fields). */
export interface LivePanel {
  readonly id: string
  readonly title?: string | undefined
  readonly params?: Record<string, unknown> | undefined
}

/** What a type says of its panes here. */
export type ViewType = Pick<PaneType, 'work' | 'tab'>

/** Whose pad: a pane's or a desk's. */
export type PadOwner = { readonly panelId: string } | { readonly deskId: string }

/**
 * Each one reads its value when it is called. Those that take a panel answer for that very one, never for its id: two
 * panels in different places may have the same id (a layout of before).
 */
export interface PaneViewsDeps<P extends LivePanel> {
  /** The open panel with this id, wherever it lives; of two with the same id, the one a close or a move would take. */
  panel(id: string): P | undefined
  /** Every open panel, also those with a repeated id. */
  panels(): readonly P[]
  /** What the panel's type created (`PaneShell.content`); undefined when the panel has no shell. */
  content(panel: P): object | undefined
  /** The type whose component the panel names, and no other in its place: a stand-in could answer "nothing to lose". */
  type(panel: P): ViewType | undefined
  /** What the panel's tab shows as its title. */
  title(panel: P): string | undefined
  /** The pane whose pad has this panel in its frames; undefined elsewhere, also in a desk's or the global pad. */
  owner(panel: P): string | undefined
  /** The panel is in the one place where its tab is meant to stay. */
  atHome(panel: P): boolean
  /** The type with this id, of something that is only in the card. */
  typeById(typeId: string): ViewType | undefined
  /** What the peek card shows (`PeekCard.views`). */
  cardViews(): readonly PeekView[]
  /** The ids of the panels in the owner's pads that are already mounted; never mounts one. */
  padPanes(owner: PadOwner): readonly string[]
}

export interface PaneViews {
  /**
   * What is open under `id`: a tab or, when there is none, what the card alone shows (a copy or a screen). With
   * `cardKey(id)`, only what the card shows, also while a tab has the same id. A lent tab is the tab.
   */
  view(id: string): LeaveView | undefined
  /**
   * The tab `view(id)` answers for says it is fixed, and is at home. A type that fails to say so does not pin its pane.
   * "Não suspender" pins nothing.
   */
  isPinned(id: string): boolean
  /** Which of `ids` more than one panel has: an id alone cannot tell them apart. */
  repeated(ids: readonly string[]): readonly string[]
  /**
   * Only for closing (`CloseRequest.panes`): `ids`, each followed by the panes of its pads (and the panes of theirs), then
   * those of the pads of `desks`, each once. A pad kept only in the layout file has no pane here, and is not mounted. The
   * panes of an owner that is already gone are still here: closing it may take it before them. Moving an owner leaves its
   * pad where it is, so a move never uses this: `MoveUnit.ids` has the owner alone.
   *
   * It throws when a pane of a pad has an id that another panel has too: the id would find the other one, which the close
   * would ask about and take, while the owner's removal took this one unasked. `PaneLeave` refuses the whole request then.
   */
  closingWith(ids: readonly string[], desks?: readonly string[]): readonly string[]
}

const CARD_KEY = '~card:'

/**
 * The name, in a request, of a copy or a screen of the card, for closing it: never taken for a tab with the same id that
 * was open already or opens meanwhile. A screen that becomes a tab keeps its plain id, under which the tab is found next.
 */
export function cardKey(id: string): string { return CARD_KEY + id }

const UNTITLED = 'Guia sem título'

const PAD_ID_REPEATED = 'pane views: a pad pane has a repeated id'

/** Which of `ids` more than one of `panels` has. */
function repeatedOf(panels: readonly LivePanel[], ids: readonly string[]): string[] {
  const times = new Map<string, number>()
  for (const { id } of panels) times.set(id, (times.get(id) ?? 0) + 1)
  return [...new Set(ids)].filter(id => (times.get(id) ?? 0) > 1)
}

export function createPaneViews<P extends LivePanel>(deps: PaneViewsDeps<P>): PaneViews {
  /** The instance of each tab, by its content. */
  const works = new WeakMap<object, PaneWork>()
  /** The instance of each panel that has no content to stand for it. */
  const bare = new WeakMap<P, object>()

  /** The parts of what a tab would lose that are in the card: its live copies. */
  function copiesOf(id: string): WorkPart[] {
    let views: readonly PeekView[]
    try { views = deps.cardViews() } catch { return [copyPart('', { pending: () => 'unknown' })] }
    return views.flatMap(v => {
      if (v.kind !== 'copy' || v.owner !== id) return []
      const declared = workDeclared(() => deps.typeById(v.typeId))
      const work = workOf(declared, v.content)
      if (!work && readPending(declared, v.content) !== 'unknown') return [] // nothing to lose
      return [copyPart(v.id, work)]
    })
  }

  /**
   * Whoever holds the instance does not hold the panel. It is made here, out of `tabView`: the functions made in one call
   * share everything that any of them uses, and so they would hold the panel that `tabView`'s own use.
   */
  function instanceOf(id: string, content: object, ref: WeakRef<P>): PaneWork {
    return tabWork(content, () => workDeclared(() => { const p = ref.deref(); return p && deps.type(p) }), () => copiesOf(id))
  }

  function tabView(panel: P): LeaveView {
    const { id } = panel
    const owner = deps.owner(panel)
    const common = { id, title: titleOf(() => deps.title(panel)), ...(owner !== undefined ? { owner } : {}) }
    const content = deps.content(panel)
    if (!isObject(content)) return { ...common, instance: kept(bare, panel, () => ({})), work: undefined }
    const instance = kept(works, content, () => instanceOf(id, content, new WeakRef(panel)))
    // With a copy in the sum it is the instance that answers, whatever the tab's type declares.
    const work = copiesOf(id).length > 0 ? 'content' : workDeclared(() => deps.type(panel))
    return { ...common, instance, work }
  }

  function cardView(id: string, key: string): LeaveView | undefined {
    const found = deps.cardViews().find(v => v.kind !== 'loan' && v.id === id)
    return found && { id: key, title: titleOf(() => found.title), instance: found.content, work: workDeclared(() => deps.typeById(found.typeId)) }
  }

  return {
    view: id => {
      if (id.startsWith(CARD_KEY)) return cardView(id.slice(CARD_KEY.length), id)
      const panel = deps.panel(id)
      return panel ? tabView(panel) : cardView(id, id)
    },
    isPinned: id => {
      const panel = deps.panel(id)
      return panel !== undefined && saysFixed(() => deps.type(panel), panel) && deps.atHome(panel)
    },
    repeated: ids => repeatedOf(deps.panels(), ids),
    closingWith: (ids, desks = []) => {
      const out = new Set<string>()
      const inPads: string[] = []
      const add = (id: string): void => {
        if (out.has(id)) return // also ends a cycle of owners
        out.add(id)
        for (const inner of deps.padPanes({ panelId: id })) { inPads.push(inner); add(inner) }
      }
      for (const id of ids) add(id)
      for (const deskId of desks) for (const id of deps.padPanes({ deskId })) { inPads.push(id); add(id) }
      if (inPads.length > 0 && repeatedOf(deps.panels(), inPads).length > 0) throw new Error(PAD_ID_REPEATED)
      return [...out]
    },
  }
}

/**
 * A tab's instance as `PaneLeave` sees it: its content's own work, plus its copies'. It is one object for as long as the
 * content is, whatever the card shows meanwhile, and a copy changes neither the ids of the content's items nor its draft.
 *
 * The content's part is not in the sum: there, its 'unknown' would be one more item, and an unknown content that can be
 * captured would no longer have its draft carried. While it is 'unknown', so is everything.
 *
 * The optional members are there only while the content or a copy has them: their absence says something too.
 */
function tabWork(content: object, declared: () => PaneWorkDeclaration | undefined, copies: () => WorkPart[]): PaneWork {
  const own = (): PaneWork | undefined => workOf(declared(), content)
  const inCard = sumWork(copies)
  /** What has no draft to carry: all that the content and its copies do alike. */
  const all = sumWork(() => {
    const work = own()
    return [...(work ? [{ key: 'tab', work }] : []), ...copies()]
  })
  const some = (member: 'settle' | 'leaving'): boolean => [own(), ...copies().map(c => c.work)].some(w => typeof w?.[member] === 'function')
  return {
    pending: () => {
      const mine = readPending(declared(), content)
      if (mine === 'unknown') return mine
      const theirs = pendingOf(inCard)
      return theirs === 'unknown' ? theirs : [...mine, ...theirs]
    },
    get settle() { return some('settle') ? all.settle : undefined },
    get leaving() { return some('leaving') ? all.leaving : undefined },
    get capture() {
      const work = own()
      return typeof work?.capture === 'function' ? () => work.capture!() : undefined
    },
    get restore() {
      const work = own()
      return typeof work?.restore === 'function' ? (draft: unknown) => work.restore!(draft) : undefined
    },
  }
}

/** A copy's part in its tab's sum: its draft never goes with the tab, so it has neither `capture` nor `restore`. */
function copyPart(id: string, work: PaneWork | undefined): WorkPart {
  return {
    key: `${CARD_KEY}${id}`,
    work: {
      pending: () => {
        const pending = pendingOf(work)
        const items: readonly PendingItem[] = pending === 'unknown' ? [{ id: 'unknown', label: UNKNOWN_LABEL, movable: false }] : pending
        return items.map(i => ({ ...i, label: `${i.label} (na visualização rápida)`, movable: false }))
      },
      get settle() { return typeof work?.settle === 'function' ? () => work.settle!() : undefined },
      get leaving() { return typeof work?.leaving === 'function' ? () => work.leaving!() : undefined },
    },
  }
}

// ---------- an extension's answers ----------

function workDeclared(type: () => ViewType | undefined): PaneWorkDeclaration | undefined {
  try { return type()?.work } catch { return undefined }
}

function saysFixed(type: () => ViewType | undefined, { id, title, params }: LivePanel): boolean {
  const pane: PaneTabPane = { id, title, params: { ...params } }
  try { return !!type()?.tab?.describe?.(pane).fixed } catch { return false }
}

function titleOf(read: () => unknown): string {
  try {
    const title = read()
    if (typeof title === 'string' && title.trim() !== '') return title.trim()
  } catch { /* the generic one */ }
  return UNTITLED
}

function isObject(value: unknown): value is object { return typeof value === 'object' && value !== null }

function kept<K extends object, V>(map: WeakMap<K, V>, key: K, make: () => V): V {
  let value = map.get(key)
  if (value === undefined) { value = make(); map.set(key, value) }
  return value
}
