// The gestures of the issue's tab: answer a question, approve or return a deliverable, mark / add / edit / remove what is the person's
// own, and the acts of the issue itself (rename, owner, to, tags, close, reopen, activity). One file, plugged into the seam sections.ts
// leaves (`RowActs`): the rows are made by `fillRow`, this adds to each row only what it needs now (text links, the note beside the
// line, the open field) and answers the list's ONE listener of each kind.
//
// What it keeps, and where:
//  - the drafts live in their fields (an input or a textarea built when the person opens it) and the fields live HERE, by item, not in
//    the rows: a row redone, a folded group, another item changing or the tab hidden leave the text alone;
//  - while a field has text it counts in `hasDraft()` (the tab's `pending` asks before it closes);
//  - while a request runs the item is `busy`: its links and its field's button are disabled and a second gesture does nothing;
//  - a refusal (or no connection) is a note beside the line, with cause and next step in the words; the draft stays;
//  - a question answered by someone else while the person wrote stays where it was (`held`): the row says who answered and what, and the
//    field keeps her text with the way to answer over it, to talk, or to discard; only she takes her text away.
// Nothing here measures, nothing is on a timer, and a hidden tab only marks the rows it must redo when it shows again.
import type { PickSpec } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { stepsByQuestion } from '../hold-view.ts'
import { isTopicId, USER } from '../rules.ts'
import { channelNameFor, channelRowIds, discussIn, membersWord, otherChannels, quoteOf, type ChannelInfo, type DiscussFeed } from './channel-rules.ts'
import { DISCUSS_ROW, LINK_ROW, OTHER_ROW, TALK_TEXT } from './item-strip.ts'
import { grouped, inBlocks } from './menu-groups.ts'
import { cardView, itemFacts, type CardView } from './quote-rules.ts'
import { toldWords } from './agent-ask.ts'
import { itemName, orphanText } from './block-rules.ts'
import type { OutsideQuote } from '../../channels/renderer/embed.ts'
import type { Deliverable, IssueDocument, PauseKind, Question, Summary, Yours } from '../schema.ts'
import { askPause } from './pause-flow.ts'
import type { CloseResult, IssueRequestError, IssuesClient } from './client.ts'
import type { RowActs, SectionsPort } from './sections.ts'
import { issueTitled, USED_CLOSE, VISION_ACT } from '../words.ts'
import { derivePlan } from '../plan-walk.ts'
import { openCloseRefused, type CloseRefused, type Holding } from './close-refused.ts'
import { inUseRows } from './used-view-rules.ts'
import { everyDesk, type DeskSource } from './desk-names.ts'
import { nameOf, plural, takenOf, type EmptyView, type HeldView, type RowView } from './view-rules.ts'

/** A row of a menu, as the app's `ui.menus.context` takes it (the host passes it through). */
export type ActMenuRow = 'sep' | { id: string; icon: string; label: string; run(): void; danger?: boolean; disabled?: boolean; pin?: 'icon' | 'primary' | 'highlight'; hint?: string; /** A submenu. */ children?: readonly ActMenuEntry[]; /** A row of a live list (a channel, an agent): it takes no marks. */ dynamic?: boolean; /** The agent the row is about: the menu draws its emblem. */ agent?: string; /** The core's group the row asks for in a tab's menu (menu-groups.ts). */ group?: 'new' | 'sleep' | 'folder'; /** The core's action the row is the issue's own form of. */ sameAs?: 'pane.rename' | 'pane.move' | 'pane.close' }
/** A line of plain text naming what the rows under it are about. */
export interface ActMenuHead { heading: string }
export type ActMenuEntry = ActMenuRow | ActMenuHead

/** The requests of the person's gestures (the client's own methods). */
export type ActsClient = Pick<IssuesClient, 'resolve' | 'reopenQuestion' | 'backToPlanning' | 'answerAgain' | 'discuss' | 'approve' | 'returnDeliverable' | 'markYours' | 'addYours' | 'editYours' | 'removeYours' | 'rename' | 'setOwner' | 'setDescription' | 'setTo' | 'setTags' | 'setChannel' | 'setDesk' | 'close' | 'reopen' | 'list' | 'suspend' | 'hibernate' | 'resume'>

/** The channels, as the issue's acts use them: the directory, the creation of one and the way to take a quote to one. */
export interface ActsChannels extends DiscussFeed {
  /** The channels the app knows, open and closed. */
  list(): readonly ChannelInfo[]
  /** Creates a channel with this name: its id, or the refusal in plain words. */
  create(name: string): Promise<{ ok: true; id: string } | { refusal: string }>
}

/** The desks an issue can be taken to, as the issue's acts use them: the queue's (in the order of the app's desk bar) and the drawers. */
export type ActsDesks = DeskSource

/** What the gestures ask of the tab and of the app. */
export interface ActsHost {
  channels: ActsChannels
  desks: ActsDesks
  issue: string
  client: ActsClient
  /** The document as it is now. */
  doc(): IssueDocument | undefined
  /** Reads the document again; `doc` has it once this is through. */
  reread(): Promise<void>
  /** Holds the shown web surfaces still under a modal window, until disposed. */
  freeze(): { dispose(): void }
  /** A field went away (closed, or its item left the issue): the pane may settle the form it held while the field was open. */
  ended?(): void
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** The app's context menu at page coordinates; `item`: the menu of an item, whose pins are the signs of its row (item-strip.ts). */
  menu(x: number, y: number, rows: readonly ActMenuEntry[], opener?: HTMLElement, surface?: 'item'): void
  /** The app's list picker, which also asks for a typed text (its `create` row). */
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The agents the person can name (owner, to). */
  agents(): readonly { id: string; name: string; kind: string; /** False: it is not running. */ alive?: boolean }[]
  /** Brings an agent's tab (or its quick view) to the front. */
  showAgent?(id: string): void
  /** Places the box to write to this agent at the foot of its tab, with the card of what is cited. False: it cannot be there. */
  askAgent?(agent: { id: string; name: string }, item: string | undefined, card: CardView): boolean
  copyLink(item: string | undefined): void
  /** A passing notice (a toast). */
  say(text: string): void
  visible(): boolean
  /** The place focus goes when no row can take it. */
  focusPane(): void
  /** The line under the header about the issue's own acts; undefined takes it away. */
  headNote(text: string | undefined): void
  /** The box under the header of the texts whose item left the issue while she wrote, shared with the blocks: made on the first call. */
  boxOfGone(): HTMLElement
  /** A flag of the issue's own acts moved (running or not). */
  changed(): void
  openActivity(): void
  /**
   * Takes the quote to the issue's channel where the person is: this tab turned to the channel, or a place already in sight that shows
   * it. True when it is in a box (or the view said why not); undefined: there is no such place, and the quick view is the way.
   */
  converse?(channel: string, quote: OutsideQuote): boolean | undefined
  /** The same for a channel the issue was tied to a moment ago: where the tab will turn to it, the quote waits for the tie to be read. */
  converseSoon?(channel: string, quote: OutsideQuote): boolean | undefined
  /** The sign "Discutir esse assunto" of the item (none: of the issue), where the menu it opens hangs. */
  talkAnchor?(item: string | undefined): HTMLElement | undefined
  /** The rows an item's menu adds for its markdown block (an attachment's: what is the file's own). */
  itemRows?(id: string): ActMenuRow[]
  /** The picker of a file to attach (the menu's "Anexar um arquivo…"). */
  pickAttachment?(): void
  /** The window "Pasta da issue" (the menu's "Abrir a pasta da issue"). */
  openFolderWindow?(): void
  /** The issue's channel comes into view (the flip, when it is offered); undefined: there is no way to it now. */
  goChannel?(): (() => void) | undefined
  /** The issue's channel opens in a panel at the right of this tab, which stays in sight; undefined: this place has no way to do it (or the channel is not open). */
  besideChannel?(): (() => void) | undefined
  /** The issue's menu rows for the workflow (write, apply a shared one); absent: the tab has none. */
  workflowRows?(): ActMenuRow[]
  /** Opens the writing of the vision at one of its topics; absent: the tab has none. */
  editVision?(topic: string): void
}

/** The button that asked to discuss (where the menu of a channel hangs; absent, the sign of what is discussed) and the words, if any, that go to the conversation written and not sent. */
export interface TalkDraft { draft?: string; at?: HTMLElement }

type Kind = 'a' | 'r' | 'e' | 'n'
/** A chip is selected only while the field's text (trimmed) is its value. */
function markChips(row: HTMLElement, text: string): void {
  const t = text.trim()
  for (const c of Array.from(row.querySelectorAll('.is-chip')) as HTMLElement[]) {
    const on = (c.dataset.v ?? '').trim() === t
    c.classList.toggle('on', on)
    c.setAttribute('aria-pressed', String(on))
  }
}

interface Field {
  key: string
  kind: Kind
  id: string
  el: HTMLElement
  input: HTMLInputElement | HTMLTextAreaElement
  submit: HTMLButtonElement
  cancel: HTMLButtonElement
  /** The text the field started with (an edit): it is a draft only while it differs. */
  base: string
  /** The item's words as last seen: what the line over her text says when the item is gone. */
  words: string
  /** An answer's own parts: what the open question shows above the field (its context, its options), and "Conversar", there once it was answered by someone else. */
  above?: HTMLElement[]
  talk?: HTMLButtonElement
  /** The question was resolved with this field open (settle). */
  over?: HeldView
}
/** The newborn form: the button that names who runs the issue, and the line of what was refused. It is no field: it holds no text, so it has none to lose. */
interface Newborn { el: HTMLElement; choose: HTMLButtonElement; note?: HTMLElement }
/** The id the newborn form answers to in `busy` and `notes`; its `data-fk`. */
const BORN = '~born'
/** The nodes of a row this file owns: made once per row element, kept apart from what `fillRow` writes. */
interface Own { box?: HTMLInputElement; links: HTMLButtonElement[]; linksSig: string; note?: HTMLElement; noteText: string }

/** The most open channels a menu lists itself (the one of an issue with no channel, and "Discutir com quem?"). */
const CHANNELS_IN_MENU = 12
/** The most a menu waits for the issue counts of its channels; what did not come by then is drawn without its word. */
const COUNTS_WAIT_MS = 200

/** A submenu of the issue's menu: its rows under one line (none: nothing; one: that row in the line, a submenu of one is a detour). */
function submenu(id: string, iconName: string, label: string, children: readonly ActMenuRow[]): ActMenuRow[] {
  const rows = children.filter((r) => r !== 'sep')
  if (rows.length <= 1) return rows
  return [{ id, icon: iconName, label, children: rows as ActMenuEntry[], run: () => {} }]
}

/** The most agents "Discutir com quem?" lists itself. */
const AGENTS_IN_MENU = 12

/** The most letters of an item's words over its menu. */
const HEADING_MAX = 60

const OWN = 'own'
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, label: string): HTMLButtonElement => { const b = make('button', className, label); b.type = 'button'; return b }
const up = (e: HTMLElement, selector: string): HTMLElement | null => e.closest(selector) as HTMLElement | null
const quoted = (s: string): string => `“${s}”`
const tagged = (e: HTMLElement, own: string): HTMLElement => { e.dataset.own = own; return e }

const SUBMIT: Record<Kind, string> = { a: 'Marcar como resolvida', r: 'Devolver', e: 'Salvar', n: 'Adicionar' }
/** The button of an answer field once someone else answered. */
const OVER_SUBMIT = 'Responder assim mesmo'
const PLACEHOLDER: Record<Kind, string> = { a: 'Como ficou? Pode deixar vazio.', r: 'O que falta ou está errado?', e: 'O texto da tarefa', n: 'O que você quer lembrar?' }
const ARIA: Record<Kind, string> = { a: 'Como ficou', r: 'O que falta ou está errado', e: 'Editar a tarefa', n: 'Nova tarefa sua' }

/** The key of the field a row can hold, by the kind of its item. */
const fieldKeyOf = (v: RowView): string | undefined => (v.kind === 'question' ? `a:${v.id}` : v.kind === 'deliverable' ? `r:${v.id}` : v.kind === 'yours' ? `e:${v.id}` : undefined)

export class Acts implements RowActs {
  private readonly host: ActsHost
  private sections: SectionsPort | undefined
  private readonly fields = new Map<string, Field>()
  private readonly busy = new Set<string>()
  /** The items whose act was answered: the row may leave only later, with the event. */
  private readonly answered = new Set<string>()
  private readonly notes = new Map<string, string>()
  private readonly own = new WeakMap<HTMLElement, Own>()
  private readonly stale = new Set<string>()
  private disposed = false
  /** The newborn screen's form (set by `born`), kept so the focus stays through events and a hidden tab. */
  private newborn: Newborn | undefined
  /** The window of a closing refused by what is in use, while it is open, and what it was last given. */
  private refusedWin: CloseRefused | undefined
  private refusedFrom: readonly unknown[] = []

  constructor(host: ActsHost) { this.host = host }

  attach(sections: SectionsPort): void { this.sections = sections }

  dispose(): void {
    this.disposed = true
    this.refusedWin?.close()
    this.fields.clear()
    this.busy.clear()
    this.answered.clear()
    this.notes.clear()
    this.stale.clear()
  }

  // ---- what the pane and the list ask --------------------------------------------------------

  /** A field holds text the person wrote (an edit counts only when it differs from the text it started with). */
  hasDraft(): boolean {
    for (const f of this.fields.values()) {
      const t = f.input.value
      if (f.kind === 'e' ? t !== f.base : t.trim() !== '') return true
    }
    return false
  }

  /** A field is open, empty or not (the form of the screen stays while one is). */
  editing(): boolean { return this.fields.size > 0 }

  /** Whether an issue-level act is running (for the strip's and the ⋯ button's own look). */
  running(name: string): boolean { return this.busy.has(`i:${name}`) }

  /** A row with an open field or a note beside it stays in the page, even inside a folded group. */
  pinned(id: string): boolean { return this.notes.has(id) || this.busy.has(id) || [...this.fields.values()].some((f) => f.id === id) }

  takenByHer(id: string): boolean { return this.answered.delete(id) || this.busy.has(id) }

  held(): ReadonlyMap<string, HeldView> {
    const out = new Map<string, HeldView>()
    for (const f of this.fields.values()) if (f.over) out.set(f.id, f.over)
    return out
  }

  adding(): boolean { return this.fields.has('n:') }

  /** The `+` of the head of what is yours. */
  add(): void { this.open('n', '') }

  tail(section: string): HTMLElement | undefined { return section === 'yours' ? this.fields.get('n:')?.el : undefined }

  setVisible(visible: boolean): void {
    if (!visible) return
    const ids = [...this.stale]
    this.stale.clear()
    for (const id of ids) this.sections?.refresh(id)
  }

  /** Redoes the row's own parts (a flag moved); out of sight it only marks it. */
  private touch(id: string): void {
    if (this.disposed) return
    if (!this.host.visible()) { this.stale.add(id); return }
    this.sections?.refresh(id)
  }

  // ---- the row's own parts ---------------------------------------------------------------------

  mount(el: HTMLElement, view: RowView, strip: HTMLElement, tab: number): void {
    let own = this.own.get(el)
    if (!own) { own = { links: [], linksSig: '', noteText: '' }; this.own.set(el, own) }
    const id = view.id
    const busy = this.busy.has(id)
    const key = fieldKeyOf(view)
    const field = key ? this.fields.get(key) : undefined
    const taken = field ? this.takenText(view, field) : undefined

    if (view.kind === 'yours') {
      if (!own.box) {
        const b = document.createElement('input')
        b.type = 'checkbox'
        b.className = 'is-chk'
        b.dataset.act = 'mark'
        tagged(b, 'box')
        own.box = b
      }
      own.box.checked = view.done
      own.box.disabled = busy
      own.box.tabIndex = tab
      own.box.setAttribute('aria-label', `${view.done ? 'Desmarcar' : 'Marcar como feita'}: ${view.text}`)
      if (el.childNodes[0] !== own.box) el.insertBefore(own.box, el.childNodes[0] ?? null)
    }

    // A question's field is open: the light row's own inline lines give way to what the field shows above it.
    if (field) el.dataset.fx = 'open'
    else delete el.dataset.fx
    const want: HTMLElement[] = []
    // The text links: while a field is open they are the field's buttons instead.
    const acts = field || taken ? [] : view.kind === 'question' || view.kind === 'deliverable' ? view.acts : []
    const full = el.dataset.form !== 'light'
    const sig = acts.map((a) => `${a.id}${a.primary ? '*' : ''}`).join('|') + (busy ? '#' : '') + (full ? '+' : '')
    if (own.linksSig !== sig) {
      own.linksSig = sig
      own.links = acts.map((a) => {
        const b = button(`is-ac${a.primary ? ' pri' : ''}${a.id === 'undo' ? ' quiet' : ''}`, a.label)
        // The full form's buttons carry the glyph of what they do; the light form's are words in the line.
        if (full && a.id !== 'undo') b.insertBefore(icon(a.id === 'return' ? 'arrow-u-up-left' : a.id === 'talk' ? 'chat-circle-dots' : 'check'), b.childNodes[0] ?? null)
        b.dataset.act = a.id
        tagged(b, 'acts')
        b.disabled = busy
        return b
      })
    }
    for (const b of own.links) b.tabIndex = tab
    want.push(...own.links)

    const said = this.notes.get(id) ?? taken
    if (said) {
      if (!own.note) {
        const n = tagged(make('p', 'is-ne'), 'note')
        n.setAttribute('role', 'status')
        own.note = n
      }
      if (own.noteText !== said || own.note.childNodes.length === 0) {
        own.noteText = said
        const kids: HTMLElement[] = []
        const t = make('span', 'is-ne-t', said)
        kids.push(t)
        if (this.notes.has(id)) {
          const x = button('is-ne-x', '×')
          x.dataset.act = 'dismiss'
          x.title = 'Dispensar o aviso'
          x.setAttribute('aria-label', 'Dispensar o aviso')
          kids.push(x)
        }
        own.note.replaceChildren(...kids)
      }
      want.push(own.note)
    }
    if (field) {
      field.words = view.text
      field.input.readOnly = busy
      const over = field.over?.taken !== undefined
      this.syncSubmit(field)
      field.submit.hidden = taken !== undefined
      field.submit.textContent = over ? OVER_SUBMIT : SUBMIT[field.kind]
      field.cancel.textContent = over || taken !== undefined ? 'Descartar' : 'Cancelar'
      for (const e of field.above ?? []) e.hidden = over
      if (field.talk) field.talk.hidden = !over
      want.push(field.el)
    }

    // Place: what is wanted, in order, just before the strip; what is not, out. Only what is out of place moves.
    for (const c of [...el.childNodes] as HTMLElement[]) { const o = c.dataset?.own; if (o !== undefined && o !== 'box' && c !== strip && !want.includes(c)) c.remove() }
    let anchor: HTMLElement = strip
    for (let i = want.length - 1; i >= 0; i--) {
      const n = want[i]!
      if (n.nextSibling !== anchor) el.insertBefore(n, anchor)
      anchor = n
    }
  }

  tabStop(el: HTMLElement, tab: number): void {
    const own = this.own.get(el)
    if (!own) return
    for (const b of own.links) b.tabIndex = tab
    if (own.box) own.box.tabIndex = tab
  }

  /** The line the field of a delivery someone else decided says: who did it. The text of the field stays. */
  private takenText(view: RowView, f: Field): string | undefined {
    const doc = this.host.doc()
    if (view.kind === 'deliverable' && f.kind === 'r' && view.state !== 'delivered') {
      const d = doc?.deliverables.find((x) => x.id === view.id)
      if (this.busy.has(view.id) && d?.decidedBy === USER) return undefined
      const who = d?.decidedBy === USER ? 'Você' : d?.decidedByName || 'Alguém'
      const did = d?.state === 'approved' ? 'já aprovou esta entrega' : d?.state === 'returned' ? `já devolveu esta entrega${d.note ? `: ${quoted(d.note)}` : ''}` : 'mudou esta entrega, que não espera mais por você'
      return `${who} ${did}. O seu texto continua aqui; copie-o se quiser e descarte quando terminar.`
    }
    return undefined
  }

  // ---- the newborn screen --------------------------------------------------------------------------

  /**
   * The form of the empty screen: who runs it. One element made on the first need and kept, so the focus stays through events and a
   * hidden tab; the view only says whether it shows now.
   */
  born(view: EmptyView | undefined): HTMLElement | undefined {
    if (!view?.choose) return undefined
    let f = this.newborn
    if (!f) { f = this.buildBorn(); this.newborn = f }
    f.choose.disabled = this.busy.has(BORN)
    const said = this.notes.get(BORN)
    if (said) {
      if (!f.note) { f.note = make('p', 'is-ne'); f.note.setAttribute('role', 'status') }
      if (f.note.dataset.said !== said) {
        f.note.dataset.said = said
        const x = button('is-ne-x', '×')
        x.dataset.fa = 'dismiss'
        x.dataset.fk = BORN
        x.title = 'Dispensar o aviso'
        x.setAttribute('aria-label', 'Dispensar o aviso')
        f.note.replaceChildren(make('span', 'is-ne-t', said), x)
      }
      if (f.note.parentNode !== f.el) f.el.insertBefore(f.note, f.el.lastChild)
    } else if (f.note?.parentNode) f.note.remove()
    return f.el
  }

  private buildBorn(): Newborn {
    const el = make('div', 'is-fd is-bn')
    el.dataset.fk = BORN
    const choose = button('is-ac pri', 'Escolher quem dirige…')
    choose.dataset.fa = 'choose'
    choose.dataset.fk = BORN
    const bar = make('div', 'is-fb')
    bar.append(choose)
    el.append(bar)
    return { el, choose }
  }

  /** One request of the newborn form: its button locks while it runs and a refusal is the line beside the form. */
  private async bornRun<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.busy.has(BORN) || this.disposed) return undefined
    const p = this.run(BORN, fn)
    this.sections?.relayout()
    const r = await p
    if (!this.disposed) this.sections?.relayout()
    return r
  }

  /** Names the owner alone: the agent's notice arrives when the document says so. */
  private async chooseBorn(): Promise<void> {
    if (this.busy.has(BORN)) return
    const chosen = await this.pickAgent('owner')
    if (chosen === undefined || this.disposed) return
    const r = await this.bornRun(() => this.host.client.setOwner(this.host.issue, chosen))
    if (r !== undefined && this.host.visible()) this.host.focusPane()
  }

  // ---- fields ----------------------------------------------------------------------------------

  private build(kind: Kind, id: string, text: string): Field {
    const key = `${kind}:${id}`
    const el = tagged(make('div', 'is-fd'), 'field')
    el.dataset.fk = key
    const input = kind === 'r' ? make('textarea', 'is-in') : kind === 'a' ? make('textarea', 'is-in is-grow') : make('input', 'is-in')
    if (kind === 'r' || kind === 'a') (input as HTMLTextAreaElement).rows = kind === 'r' ? 2 : 1
    else (input as HTMLInputElement).type = 'text'
    input.placeholder = PLACEHOLDER[kind]
    input.setAttribute('aria-label', ARIA[kind])
    input.dataset.f = key
    input.value = text
    const above: HTMLElement[] = []
    if (kind === 'a') {
      const q = this.host.doc()?.questions.find((x) => x.id === id)
      // In the light form the open field carries what the question says above it, in the order of the full form's row (which has it itself; CSS hides this there).
      if (q && (q.why || q.detail || q.suggestion)) {
        const ctx = make('div', 'is-fx')
        const say = (t: string, cls: string): void => { const p = make('p', cls); p.append(this.host.linkify(t)); ctx.append(p) }
        for (const t of [q.why, q.detail]) if (t) say(t, 'is-fxp')
        if (q.suggestion) say(q.suggestion, 'is-fxp is-sg')
        above.push(ctx)
      }
      const row = make('div', 'is-ch')
      for (const o of q?.options ?? []) { const c = button('is-chip', o); c.dataset.fa = 'chip'; c.dataset.fk = key; c.dataset.v = o; row.append(c) }
      if (row.childNodes.length > 0) { above.push(row); markChips(row, text) }
    }
    const bar = make('div', 'is-fb')
    const submit = button('is-ac pri', SUBMIT[kind])
    submit.dataset.fa = 'submit'
    submit.dataset.fk = key
    const cancel = button('is-ac quiet', 'Cancelar')
    cancel.dataset.fa = 'cancel'
    cancel.dataset.fk = key
    const talk = kind === 'a' ? button('is-ac', 'Conversar') : undefined
    if (talk) { talk.dataset.fa = 'talk'; talk.dataset.fk = key; talk.title = TALK_TEXT.discuss; talk.hidden = true }
    bar.append(submit, ...(talk ? [talk] : []), cancel)
    el.append(...above, input, bar)
    const doc = this.host.doc()
    const words = (doc && itemFacts(doc, id)?.text) ?? id
    return { key, kind, id, el, input, submit, cancel, base: text, words, above, ...(talk ? { talk } : {}) }
  }

  private open(kind: Kind, id: string): void {
    const key = `${kind}:${id}`
    let f = this.fields.get(key)
    if (!f) {
      const text = kind === 'e' ? this.host.doc()?.yours.find((y) => y.id === id)?.text ?? '' : ''
      f = this.build(kind, id, text)
      this.fields.set(key, f)
      this.notes.delete(id)
      if (kind === 'n') this.sections?.relayout()
      else this.touch(id)
    }
    if (this.host.visible()) { f.input.focus(); if (kind === 'e') (f.input as HTMLInputElement).select?.() }
  }

  /** Takes the field away (and its draft), the focus first to its row so it does not fall with it. */
  private close(key: string, focus: boolean): void {
    const f = this.fields.get(key)
    if (!f) return
    if (focus && this.host.visible() && !this.sections?.focusRow(f.id)) this.host.focusPane()
    this.fields.delete(key)
    this.notes.delete(f.id)
    f.el.remove()
    if (f.kind === 'n') this.sections?.relayout()
    else { this.touch(f.id); this.sections?.relayout() }
    this.host.ended?.()
  }

  // ---- the list's listeners ----------------------------------------------------------------------

  click(e: Event): boolean {
    const target = e.target as HTMLElement
    const fa = up(target, '[data-fa]')
    if (fa) {
      const key = fa.dataset.fk ?? ''
      if (key === BORN) {
        if (fa.dataset.fa === 'choose') void this.chooseBorn()
        else if (fa.dataset.fa === 'dismiss') { this.notes.delete(BORN); this.sections?.relayout() }
        return true
      }
      const f = this.fields.get(key)
      if (!f) return true
      switch (fa.dataset.fa) {
        case 'submit': void this.submit(f); break
        case 'cancel': this.close(key, true); break
        case 'talk': void this.discuss(f.id); break
        case 'chip': f.input.value = fa.dataset.v ?? ''; this.syncChips(f); f.input.focus(); break
      }
      return true
    }
    const act = up(target, '[data-act]')
    if (!act) return false
    const id = up(act, '[data-id]')?.dataset.id
    if (!id) return false
    // A disabled control gets no click in the page; this is the same lock for a click that comes by other ways.
    if (this.busy.has(id) && act.dataset.act !== 'dismiss') { if (act.dataset.act === 'mark') e.preventDefault(); return true }
    switch (act.dataset.act) {
      case 'resolve': this.open('a', id); break
      case 'return': this.open('r', id); break
      case 'approve': void this.approve(id); break
      case 'talk': void this.talk(id); break
      case 'mark': e.preventDefault(); void this.mark(id); break
      case 'undo': void this.undo(id); break
      case 'dismiss': this.notes.delete(id); this.touch(id); this.sections?.relayout(); break
      default: return false
    }
    return true
  }

  /** The list's one `input` listener: typing in an answer's field says which chip is still the field's text, and whether there is one to send. */
  input(e: Event): void {
    const inField = up(e.target as HTMLElement, '[data-f]')
    const f = inField ? this.fields.get(inField.dataset.f ?? '') : undefined
    if (!f) return
    this.syncChips(f)
    this.syncSubmit(f)
  }

  /** To answer over somebody's answer asks for a text; every other button waits only for the request that runs. */
  private syncSubmit(f: Field): void { f.submit.disabled = this.busy.has(f.id) || (f.over?.taken !== undefined && f.input.value.trim() === '') }

  /** What the person typed in the answer field of a question, while it is open: its answer when she resolves it from somewhere else. */
  answerDraft(id: string): string | undefined { return this.fields.get(`a:${id}`)?.input.value.trim() || undefined }

  /**
   * The document changed: what each open answer field is now. The question is open (or open again): the plain field. It was resolved and
   * the field has nothing of its own to lose (empty, or the very answer the question got): the field goes away, so the row reads as
   * resolved at once. It was resolved and there is a text of hers: the question is held where it was, with the answer it has now. A field
   * she emptied to write again stays while it has the focus. Called before the list is laid out.
   */
  settle(doc: IssueDocument): void {
    this.leave(doc)
    for (const f of [...this.fields.values()]) {
      if (f.kind !== 'a') continue
      const q = doc.questions.find((x) => x.id === f.id)
      const was = f.over?.taken
      // While her own request runs nothing moves: the answer that came may be hers.
      if (this.busy.has(f.id)) { if (q?.state === 'resolved') f.over ??= {}; continue }
      const text = f.input.value.trim()
      const rewriting = was !== undefined && document.activeElement === f.input
      if (q?.state !== 'resolved' || (text === '' ? rewriting : text !== q.answer)) {
        f.over = q?.state === 'resolved' ? { taken: takenOf(q) } : undefined
        if ((was === undefined) === (f.over === undefined)) continue
        // The refusal that told of it is now what the row says; an option that had the focus gives it to the text.
        this.notes.delete(f.id)
        if (this.host.visible() && f.above?.some((e) => e.contains(document.activeElement))) f.input.focus()
        continue
      }
      if (document.activeElement === f.input && this.host.visible()) this.host.focusPane()
      this.fields.delete(f.key)
      this.notes.delete(f.id)
      f.el.remove()
    }
  }

  private syncChips(f: Field): void {
    const row = f.el.querySelector('.is-ch') as HTMLElement | null
    if (row) markChips(row, f.input.value)
  }

  /** Keys inside a field (Enter sends, Shift+Enter breaks the line, Esc cancels) and the menu key on a row. True: taken. */
  key(e: KeyboardEvent): boolean {
    const target = e.target as HTMLElement
    const inField = up(target, '[data-f]')
    if (inField) {
      if (e.isComposing) return true
      const f = this.fields.get(inField.dataset.f ?? '')
      if (!f) return true
      // Over somebody's answer only "Descartar" takes her text: there Esc takes the focus out and the text stays.
      if (e.key === 'Escape') {
        e.preventDefault()
        if (f.over?.taken === undefined) this.close(f.key, true)
        else if (!this.sections?.focusRow(f.id)) this.host.focusPane()
      }
      else if (e.key === 'Enter' && !((f.kind === 'a' || f.kind === 'r') && e.shiftKey)) { e.preventDefault(); if (!f.submit.hidden) void this.submit(f) }
      return true
    }
    const id = up(target, '[data-id]')?.dataset.id
    if (!id) return false
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      const r = target.getBoundingClientRect()
      this.itemMenu(id, { x: r.left + 16, y: r.top + r.height })
      return true
    }
    if (e.key === 'Enter' && target.dataset.id === id) {
      const q = this.host.doc()?.questions.find((x) => x.id === id)
      if (q?.state === 'open') { e.preventDefault(); this.open('a', id); return true }
    }
    return false
  }

  // ---- the item's acts -------------------------------------------------------------------------

  /** One request for one item: a second one while it runs does nothing; a refusal becomes the note beside the line. */
  private async run<T>(id: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (this.busy.has(id) || this.disposed) return undefined
    this.busy.add(id)
    this.answered.delete(id)
    this.notes.delete(id)
    this.touch(id)
    try {
      const r = await fn()
      this.answered.add(id)
      return r
    } catch (e) {
      if (!this.disposed) this.notes.set(id, this.said(e, id))
      return undefined
    } finally {
      this.busy.delete(id)
      this.touch(id)
    }
  }

  /** The refusal in words: the client's message names cause, issue and next step; a draft that stays is said too. */
  private said(e: unknown, id: string): string {
    const base = e instanceof Error ? e.message : String(e)
    const kept = [...this.fields.values()].some((f) => f.id === id && f.input.value !== '')
    return kept ? `${base} O seu texto continua aqui.` : base
  }

  /**
   * Where the keyboard goes once the item is done: the next that waits for the person, else the one before it, else a row beside it. `near`
   * is the order from before the act: by now the event may have taken the row to another group, or out. If she took the keyboard somewhere
   * else while the request ran, it stays there.
   */
  private after(id: string, near: readonly string[], waiting = true): void {
    if (this.disposed || !this.host.visible() || !this.sections?.mayFocus(id)) return
    if (!this.sections.focusNear(near, waiting)) this.host.focusPane()
  }

  /** The item stays where it is, and so does the keyboard: what was pressed was locked while the request ran, and let it fall. */
  private stay(id: string): void {
    if (this.disposed || !this.host.visible() || !this.sections?.mayFocus(id)) return
    const row = this.sections.rowEl(id)
    const box = row && this.own.get(row)?.box
    if (box) box.focus({ preventScroll: true })
    else if (row) this.sections.focusRow(id)
  }

  private near(id: string): readonly string[] { return this.sections?.neighbours(id) ?? [] }

  private async submit(f: Field): Promise<void> {
    if (this.busy.has(f.id)) return
    const { client, issue } = this.host
    const text = f.input.value.trim()
    const near = this.near(f.id)
    const stay = (msg: string): void => { this.notes.set(f.id, msg); this.touch(f.id); this.sections?.relayout(); if (this.host.visible()) f.input.focus() }
    if (f.kind === 'a') {
      const over = f.over?.taken !== undefined
      if (over && text === '') return
      // It holds a step: its row stays in "O que impede", with the way to take the answer back, and the turn is the owner's.
      const holds = stepsByQuestion(this.host.doc()?.plan ?? []).has(f.id)
      const r = await this.run(f.id, () => (over ? client.answerAgain(issue, f.id, text) : client.resolve(issue, f.id, text || undefined)))
      if (r === undefined) {
        // An event that came while it ran was left for now.
        const doc = this.disposed ? undefined : this.host.doc()
        if (doc) { this.settle(doc); this.touch(f.id); this.sections?.relayout() }
        return
      }
      this.close(f.key, false)
      if (!holds) { this.after(f.id, near); return }
      const owner = this.host.doc()?.summary.owner === USER ? '' : this.ownerWord()
      if (owner && !this.disposed) this.host.say(`O tether acorda ${owner} com a sua resposta`)
      this.stay(f.id)
    } else if (f.kind === 'r') {
      if (text === '') { stay('Escreva o que falta ou está errado: sem isso quem entregou não sabe o que refazer.'); return }
      const r = await this.run(f.id, () => client.returnDeliverable(issue, f.id, text))
      if (r === undefined) return
      this.close(f.key, false)
      this.after(f.id, near)
    } else if (f.kind === 'e') {
      if (text === '') { stay('O texto não pode ficar vazio. Para tirar a tarefa, use Remover no menu dela.'); return }
      if (text === f.base) { this.close(f.key, true); return }
      const r = await this.run(f.id, () => client.editYours(issue, f.id, text))
      if (r === undefined) return
      this.close(f.key, this.sections?.mayFocus(f.id) ?? false)
    } else {
      if (text === '') { this.close(f.key, true); return }
      const r = await this.run('', () => client.addYours(issue, text))
      if (r === undefined) { const n = this.notes.get(''); if (n) { this.notes.delete(''); stay(n) } return }
      f.input.value = ''
      if (this.host.visible() && this.sections?.mayFocus('')) f.input.focus()
    }
  }

  private async approve(id: string): Promise<void> {
    const near = this.near(id)
    const r = await this.run(id, () => this.host.client.approve(this.host.issue, [id]))
    if (r === undefined) { this.stay(id); return }
    const owner = this.ownerWord()
    if (owner && !this.disposed) this.host.say(`${owner} já sabe`)
    // While the request ran the row was kept in the page: if its event came first, it goes to the folded group only now.
    if (!this.disposed && this.host.visible()) this.sections?.relayout()
    this.after(id, near)
  }

  /** Takes back her answer to a question that still holds a step: it waits for her again, where it is. */
  private async undo(id: string): Promise<void> {
    await this.run(id, () => this.host.client.reopenQuestion(this.host.issue, id))
    this.stay(id)
  }

  private async mark(id: string): Promise<void> {
    const y = this.host.doc()?.yours.find((x) => x.id === id)
    if (!y) return
    await this.run(id, () => this.host.client.markYours(this.host.issue, id, !y.done))
    this.stay(id)
  }

  private async removeYours(id: string): Promise<void> {
    const near = this.near(id)
    const r = await this.run(id, () => this.host.client.removeYours(this.host.issue, id))
    if (r === undefined) return
    this.close(`e:${id}`, false)
    this.after(id, near, false)
  }

  /**
   * A field found no item anymore (someone took it out): it goes, and a text of hers stays in a field of its own in the box under the
   * header, with the line of what happened and "Fechar"; nothing is sent. Done before the list is laid out, while the field still has
   * the focus: the focus and the cursor go with the text.
   */
  private leave(doc: IssueDocument): void {
    const there = (kind: Kind, id: string): boolean =>
      kind === 'n' || (kind === 'a' ? doc.questions.some((q) => q.id === id) : kind === 'r' ? doc.deliverables.some((d) => d.id === id) : doc.yours.some((y) => y.id === id))
    let left = false
    for (const f of [...this.fields.values()]) {
      if (there(f.kind, f.id)) continue
      const text = f.input.value
      const typing = f.el.contains(document.activeElement)
      const caret = document.activeElement === f.input ? [f.input.selectionStart ?? text.length, f.input.selectionEnd ?? text.length] as const : [text.length, text.length] as const
      this.fields.delete(f.key)
      this.notes.delete(f.id)
      f.el.remove()
      left = true
      if (text.trim() === '' || text === f.base) continue
      const kept = this.keep(text, f.words)
      if (typing && this.host.visible()) { kept.focus(); kept.setSelectionRange(caret[0], caret[1]) }
    }
    if (left && this.fields.size === 0) this.host.ended?.()
  }

  /** Her text, in a field of its own in the box of what is gone: she can read, select and copy it; "Fechar" (the pane's) takes it away. */
  private keep(text: string, words: string): HTMLTextAreaElement {
    const el = make('div', 'is-fl')
    const note = make('div', 'is-blk-gone')
    note.setAttribute('role', 'status')
    const shut = button('is-blk-shut', 'Fechar')
    shut.dataset.files = 'orphan-close'
    const line = orphanText(itemName(words))
    note.append(make('span', 'is-blk-gone-t', line), shut)
    const input = make('textarea', 'is-in')
    input.rows = Math.min(6, Math.max(2, text.split('\n').length))
    input.value = text
    input.setAttribute('aria-label', line)
    el.append(note, input)
    this.host.boxOfGone().append(el)
    return input
  }

  /** The notes of items that are no more go away. */
  sync(doc: IssueDocument): void {
    if (this.notes.size === 0) return
    for (const id of [...this.notes.keys()]) if (id !== '' && id !== BORN && ![...doc.questions, ...doc.deliverables, ...doc.yours].some((x) => x.id === id)) this.notes.delete(id)
  }

  // ---- menus -------------------------------------------------------------------------------------

  /** The item's menu: its words on top, then its rows. */
  itemMenu(id: string, at: { x: number; y: number }): void {
    const doc = this.host.doc()
    if (!doc) return
    const text = itemFacts(doc, id)?.text
    this.host.menu(at.x, at.y, [...(text !== undefined ? [{ heading: text.length > HEADING_MAX ? `${text.slice(0, HEADING_MAX - 1)}…` : text }] : []), ...this.itemRows(id)], undefined, 'item')
  }

  /** The acts valid in the item's state now, to discuss it, its block, and its link: what its menu lists and its row's signs are pins of. */
  itemRows(id: string): ActMenuRow[] {
    const doc = this.host.doc()
    if (!doc) return []
    const rows: ActMenuRow[] = []
    const busy = this.busy.has(id)
    const q: Question | undefined = id[0] === 'q' ? doc.questions.find((x) => x.id === id) : undefined
    const d: Deliverable | undefined = id[0] === 'd' ? doc.deliverables.find((x) => x.id === id) : undefined
    const y: Yours | undefined = id[0] === 'y' ? doc.yours.find((x) => x.id === id) : undefined
    if (q?.state === 'open') rows.push({ id: 'issues.resolve', icon: 'check', label: 'Resolver', run: () => { this.open('a', id) }, disabled: busy })
    if (d?.state === 'delivered') {
      rows.push({ id: 'issues.approve', icon: 'check', label: 'Aprovar', run: () => { void this.approve(id) }, disabled: busy })
      rows.push({ id: 'issues.return', icon: 'arrow-u-up-left', label: 'Devolver…', run: () => { this.open('r', id) }, disabled: busy })
    }
    if (y) {
      rows.push({ id: 'issues.mark', icon: 'check', label: y.done ? 'Desmarcar' : 'Marcar como feita', run: () => { void this.mark(id) }, disabled: busy })
      rows.push({ id: 'issues.edit', icon: 'pencil-simple', label: 'Editar', run: () => { this.open('e', id) }, disabled: busy })
      rows.push({ id: 'issues.remove', icon: 'trash', label: 'Remover', run: () => { void this.removeYours(id) }, danger: true, disabled: busy })
    }
    if (isTopicId(id) && this.host.editVision && doc.summary.closedAt === undefined) rows.push({ id: 'issues.vision-edit', icon: 'pencil-simple', label: VISION_ACT.edit, run: () => { this.host.editVision!(id) } })
    const block = this.host.itemRows?.(id) ?? []
    return [...rows, ...(rows.length > 0 ? ['sep' as const] : []), ...this.talkRows(id), 'sep', ...block, ...(block.length > 0 ? ['sep' as const] : []),
      { id: LINK_ROW, icon: 'link-simple', label: TALK_TEXT.link, pin: 'icon', run: () => { this.host.copyLink(id) } }]
  }

  /** Every row an item's menu can have: what the pins of the items' surface are resolved against, once for the whole tab (only ids, icons and pins are read). */
  itemTemplate(): ActMenuRow[] {
    const row = (id: string, icon: string, label: string): ActMenuRow => ({ id, icon, label, run: () => {} })
    return [
      row('issues.resolve', 'check', 'Resolver'), row('issues.approve', 'check', 'Aprovar'), row('issues.return', 'arrow-u-up-left', 'Devolver…'),
      row('issues.mark', 'check', 'Marcar como feita'), row('issues.edit', 'pencil-simple', 'Editar'), row('issues.remove', 'trash', 'Remover'), row('issues.vision-edit', 'pencil-simple', VISION_ACT.edit),
      row('issues.attach-open', 'file', 'Abrir em guia'), row('issues.attach-peek', 'eye', 'Espiar'), row('issues.attach-view', 'arrows-out', 'Visualizar'), row('issues.attach-external', 'arrow-square-out', 'Abrir fora do tether'), row('issues.attach-folder', 'folder-open', 'Mostrar na pasta do sistema'), row('issues.attach-out', 'trash', 'Tirar da issue'),
      ...this.talkRows(''),
      row('issues.block-write', 'text-align-left', 'Escrever um trecho'), row('issues.block-toggle', 'text-align-left', 'Abrir o trecho'), row('issues.block-edit', 'pencil-simple', 'Editar o trecho'),
      { id: LINK_ROW, icon: 'link-simple', label: TALK_TEXT.link, pin: 'icon', run: () => {} },
    ]
  }

  // ---- to discuss --------------------------------------------------------------------------------

  /** "Discutir esse assunto" (in the issue's channel) and "Discutir com outro canal ou agente", of an item or (none given) of the issue. */
  talkRows(item?: string): ActMenuRow[] {
    const channel = this.host.doc()?.summary.channel
    const name = channel === undefined ? undefined : this.host.channels.list().find((c) => c.id === channel)?.name
    return [
      { id: DISCUSS_ROW, icon: 'chat-circle-dots', label: TALK_TEXT.discuss, hint: channel === undefined ? 'escolher o canal' : `#${name ?? channel}`, pin: 'icon', run: () => { void this.discuss(item) } },
      { id: OTHER_ROW, icon: 'users', label: TALK_TEXT.other, children: this.otherRows(item), run: () => {} },
    ]
  }

  /**
   * "Discutir com quem?": the other open channels, each with how many are in it, and the picker that searches them all; then the agents
   * running now, who runs the issue and whom it is for first. The picker's row is always there: a submenu with a single row takes no pin
   * (resolve.ts), and the caret beside the title is one.
   */
  otherRows(item?: string): ActMenuEntry[] {
    const open = otherChannels(this.host.channels.list(), this.host.doc()?.summary.channel)
    return [
      { heading: TALK_TEXT.who },
      ...(open.length === 0 ? [{ id: 'issues.discuss-none', icon: 'chats-circle', label: 'Nenhum outro canal aberto', run: () => {}, disabled: true, dynamic: true }] : []),
      ...open.slice(0, CHANNELS_IN_MENU).map((c): ActMenuRow => ({
        id: `issues.discuss-in:${c.id}`, icon: 'chats-circle', label: `#${c.name}`, ...(c.members !== undefined ? { hint: membersWord(c.members) } : {}), dynamic: true, run: () => { this.discussWith(c.id, item) },
      })),
      'sep',
      { id: 'issues.discuss-more', icon: 'magnifying-glass', label: 'Procurar um canal…', dynamic: true, run: () => { void this.pickOther(open, item) } },
      ...this.agentRows(item),
    ]
  }

  /** The agents the person can talk to now, the owner and "para" first. */
  private talkers(): { id: string; name: string; kind: string; mark?: string }[] {
    const s = this.host.doc()?.summary
    const rank = (id: string): number => (id === s?.owner ? 0 : id === s?.to ? 1 : 2)
    return this.host.agents().filter((a) => a.kind !== 'shell' && a.alive !== false).map((a) => ({ ...a, ...(rank(a.id) < 2 ? { mark: rank(a.id) === 0 ? 'dono' : 'para quem' } : {}) }))
      .sort((a, b) => rank(a.id) - rank(b.id))
  }

  private agentRows(item: string | undefined): ActMenuEntry[] {
    const agents = this.talkers()
    if (agents.length === 0) return []
    return [
      'sep',
      ...agents.slice(0, AGENTS_IN_MENU).map((a): ActMenuRow => ({
        id: `issues.discuss-agent:${a.id}`, icon: '', label: a.name, agent: a.id, ...(a.mark ? { hint: a.mark } : {}), dynamic: true, run: () => { void this.tellAgent(a, item) },
      })),
      ...(agents.length > AGENTS_IN_MENU ? [{ id: 'issues.discuss-agents', icon: 'magnifying-glass', label: 'Procurar um agente…', dynamic: true, run: () => { void this.pickTalker(item) } }] : []),
    ]
  }

  private async pickTalker(item: string | undefined): Promise<void> {
    const agents = this.talkers()
    const chosen = await this.host.pick<string>({
      title: TALK_TEXT.who, placeholder: 'Escolha um agente', emptyText: 'Nenhum agente aberto.',
      items: agents.map((a) => ({ value: a.id, label: a.name, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', ...(a.mark ? { detail: a.mark } : {}) })),
    })
    const agent = agents.find((a) => a.id === chosen)
    if (agent && !this.disposed) await this.tellAgent(agent, item)
  }

  /**
   * What the person says to one agent about the issue or the item: a box at the foot of the agent's tab (agent-ask.ts); where there
   * is none, the app's box that asks a typed text, saying to whom and about what. It goes signed by her, with the address; the agent's tab comes to the front once it went, never under what she is typing.
   */
  async tellAgent(agent: { id: string; name: string }, item: string | undefined): Promise<void> {
    const quote = this.quoted(item)
    if (!quote) return
    const card = cardView(this.host.doc()!, item)
    if (card && this.host.askAgent?.(agent, item, card)) return
    const about = quote.text.length > HEADING_MAX ? `${quote.text.slice(0, HEADING_MAX - 1)}…` : quote.text
    const text = await this.host.pick<string>({
      title: `Para ${agent.name}, citando ${quoted(about)}`, placeholder: TALK_TEXT.ask, emptyText: 'Escreva e aperte Enter.',
      items: [{ value: '', label: 'Enviar só a citação', icon: 'chat-circle-dots' }],
      create: (q) => { const t = q.trim(); return t === '' ? undefined : { value: t, label: `Enviar: ${quoted(t)}`, icon: 'chat-circle-dots' } },
    })
    if (text === undefined || this.disposed) return
    const told = await this.issueAct('discuss', () => this.host.client.discuss(this.host.issue, agent.id, item, text))
    if (!told) return
    this.host.showAgent?.(agent.id)
    this.host.say(toldWords(told))
  }

  /** The caret's menu, at its sign. */
  otherMenu(item: string | undefined, opener: HTMLElement): void {
    const r = opener.getBoundingClientRect()
    this.host.menu(r.left, r.bottom + 4, this.otherRows(item), opener)
  }

  private async pickOther(open: readonly ChannelInfo[], item: string | undefined): Promise<void> {
    const chosen = await this.host.pick<string>({
      title: TALK_TEXT.who, placeholder: 'Escolha um canal', emptyText: 'Nenhum outro canal aberto.',
      items: open.map((c) => ({ value: c.id, label: `#${c.name}`, icon: 'chats-circle', ...(c.members !== undefined ? { detail: membersWord(c.members) } : {}) })),
    })
    if (chosen !== undefined && !this.disposed) this.discussWith(chosen, item)
  }

  /** Takes the issue or the item, quoted, to another channel: its tab, else the quick view. */
  private discussWith(channel: string, item: string | undefined): void {
    const quote = this.quoted(item)
    if (quote && !discussIn(this.host.channels, channel, quote)) this.refused(channel, 'Reabra o canal ou escolha outro.')
  }

  private quoted(item: string | undefined, ask?: TalkDraft): OutsideQuote | undefined {
    const doc = this.host.doc()
    const quote = doc && quoteOf(doc, item)
    if (doc && !quote) this.host.say(`O item ${item} não está mais nesta issue; não há o que citar no canal.`)
    return quote && ask?.draft !== undefined ? { ...quote, draft: ask.draft } : quote
  }

  private refused(channel: string, next: string): void {
    const room = this.host.channels.list().find((c) => c.id === channel)
    this.host.say(`Não consegui abrir o canal ${room ? `#${room.name}` : channel}: ele pode estar fechado ou sem ninguém que ouça. ${next}`)
  }

  // ---- the issue's own acts ----------------------------------------------------------------------

  /**
   * The ⋯ menu of the header, the tab's menu and the pad's row: the same rows, in the blocks of the table (menu-groups.ts). The tab
   * adds its own: `identity` (Mover…) and `set` (the description, the flip). The core adds Emblema…, Espiar, "Ações rápidas…" and
   * the close; "Novo ›", "Dormir ›" and "Pasta e link ›" are the rows' `group`, gathered there.
   */
  issueRows(own: { identity?: readonly ActMenuRow[]; set?: readonly ActMenuRow[]; /** The menu has no tab (the pad's row, the held pane): the issue's close is then the menu's close row, so "Ações rápidas…" stands before it. */ noTab?: boolean } = {}): ActMenuRow[] {
    const doc = this.host.doc()
    const link: ActMenuRow = grouped({ id: LINK_ROW, icon: 'link-simple', label: TALK_TEXT.link, run: () => { this.host.copyLink(undefined) } })
    if (!doc) return [link]
    const closed = doc.summary.closedAt !== undefined
    const flow = this.host.workflowRows?.() ?? []
    const rows: ActMenuRow[] = [
      { id: 'issues.rename', sameAs: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run: () => { void this.rename() } },
      ...(own.identity ?? []),
      ...this.talkRows(),
      ...(closed ? [{ id: 'issues.reopen', icon: 'arrow-counter-clockwise', label: 'Reabrir a issue', hint: 'volta a andar', run: () => { void this.reopen() }, disabled: this.running('reopen') }] : []),
      { id: 'issues.tags', icon: 'tag', label: 'Etiquetas da issue…', run: () => { void this.tags() } },
      ...(own.set ?? []),
      ...submenu('issues.people', 'users', 'Pessoas', [
        { id: 'issues.owner', icon: 'user-plus', label: 'Dono…', run: () => { void this.choose('owner') } },
        { id: 'issues.to', icon: 'arrow-right', label: 'Para quem…', run: () => { void this.choose('to') } },
      ]),
      ...submenu('issues.channel', 'chats-circle', 'Canal', this.channelRows(doc.summary.channel !== undefined)),
      ...this.deskRows(doc.summary.desk),
      ...submenu('issues.workflow', 'checks', 'Workflow', flow),
      ...this.replanRows(doc.summary),
      ...(closed ? [] : [grouped<ActMenuRow>({ id: 'issues.mine', icon: 'plus', label: 'Nova tarefa minha', run: () => { this.open('n', '') } })]),
      ...(this.host.pickAttachment ? [grouped<ActMenuRow>({ id: 'issues.attach', icon: 'paperclip', label: 'Anexar um arquivo…', run: () => { this.host.pickAttachment!() } })] : []),
      ...(this.host.openFolderWindow ? [grouped<ActMenuRow>({ id: 'issues.folder', icon: 'folder-open', label: 'Abrir a pasta da issue', run: () => { this.host.openFolderWindow!() } })] : []),
      ...this.pauseRows(doc.summary),
      link,
      grouped({ id: 'issues.activity', icon: 'clock-counter-clockwise', label: 'Atividade', run: () => { this.host.openActivity() } }),
      ...(closed ? [] : [{ id: 'issues.close', icon: 'check', label: 'Fechar a issue', hint: 'encerra', ...(own.noTab ? { sameAs: 'pane.close' as const } : {}), run: () => { void this.closeIssue() }, danger: true, disabled: this.running('close') }]),
    ]
    return inBlocks(rows)
  }

  /**
   * The channel's own menu (the ▾ and the right button on the channel in the properties, or "associar ou criar canal"), at the pointer.
   * Tied: the way to the channel, then the ⋯'s rows (swap, untie). Not tied: to create one, then the open channels themselves, one
   * press away (at most CHANNELS_IN_MENU; with more, the picker that searches them all).
   */
  channelMenu(x: number, y: number): void {
    const doc = this.host.doc()
    if (!doc) return
    if (doc.summary.channel !== undefined) {
      const go = this.host.goChannel?.()
      const beside = this.host.besideChannel?.()
      this.host.menu(x, y, [
        ...(go ? [{ id: 'issues.channel-go', icon: 'arrow-square-out', label: 'Ir para o canal', hint: 'Clique', run: go }] : []),
        ...(beside ? [{ id: 'issues.channel-beside', icon: 'chats-circle', label: 'Abrir ao lado', run: beside }] : []),
        ...(go || beside ? ['sep' as const] : []),
        ...this.channelRows(true),
      ])
      return
    }
    void this.channelPicks(x, y)
  }

  /** The menu of an issue with no channel: the open channels with how many issues each has, read once as the menu opens. */
  private async channelPicks(x: number, y: number): Promise<void> {
    const shown = this.host.channels.list().filter((c) => !c.closed).slice(0, CHANNELS_IN_MENU)
    const words = await this.channelWords(shown)
    // The issue went away (or got a channel) while the counts were awaited: nothing opens, or the tied menu does.
    if (this.disposed || !this.host.doc()) return
    if (this.host.doc()!.summary.channel !== undefined) { this.channelMenu(x, y); return }
    const busy = this.running('channel')
    const open = this.host.channels.list().filter((c) => !c.closed)
    const [link, create] = this.channelRows(false)
    this.host.menu(x, y, [
      create!, ...(open.length > 0 ? ['sep' as const] : []),
      ...open.slice(0, CHANNELS_IN_MENU).map((c): ActMenuRow => {
        const hint = words.get(c.id)
        return { id: `issues.channel-tie:${c.id}`, icon: 'chats-circle', label: `#${c.name}`, ...(hint ? { hint } : {}), run: () => { void this.tieChannel(c.id) }, disabled: busy }
      }),
      ...(open.length > CHANNELS_IN_MENU ? ['sep' as const, link!] : []),
    ])
  }

  /**
   * "1 issue", "3 issues" or "sem issue" for each channel: one request per channel (`total` of a page of one), all at once, and the
   * menu waits for them no longer than COUNTS_WAIT_MS. A request that failed or came late leaves its channel out. Nothing is kept: the
   * answers are not read into the client and a late one writes into a map nobody holds.
   */
  private async channelWords(channels: readonly ChannelInfo[]): Promise<Map<string, string>> {
    const got = new Map<string, string>()
    if (channels.length === 0) return got
    const asks = channels.map(async (c) => {
      try {
        const page = await this.host.client.list({ channel: c.id, limit: 1 }, { keep: false })
        if (typeof page.total === 'number') got.set(c.id, page.total === 0 ? 'sem issue' : plural(page.total, 'issue', 'issues'))
      } catch { /* the row is drawn without its word */ }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.all(asks), new Promise<void>((done) => { timer = setTimeout(done, COUNTS_WAIT_MS) })])
    clearTimeout(timer)
    // A copy: what arrives after the wait goes to `got`, which nobody reads any more.
    return new Map(got)
  }

  /** Ties the issue to the channel; answers it once the daemon took it. */
  private async tieChannel(id: string): Promise<string | undefined> {
    const owner = this.ownerWord()
    const tied = await this.issueAct('channel', () => this.host.client.setChannel(this.host.issue, id))
    if (!tied) return undefined
    const room = this.host.channels.list().find((c) => c.id === id)
    if (owner && room && !this.disposed) this.host.say(`${owner} está em #${room.name}`)
    return id
  }

  /** The owner as the person reads it ("você" when it is her); empty when the issue has none. */
  private ownerWord(): string {
    const s = this.host.doc()?.summary
    return s?.owner ? nameOf(s.owner, s.ownerName) : ''
  }

  /** The rows about the channel: tied, to swap or untie; not tied, to tie or create one (made from the issue's title). */
  private channelRows(linked: boolean): ActMenuRow[] {
    const busy = this.running('channel')
    const by: Record<string, ActMenuRow> = {
      'issues.channel-link': { id: 'issues.channel-link', icon: 'chats-circle', label: 'Ligar a um canal…', run: () => { void this.linkChannel() }, disabled: busy },
      'issues.channel-create': { id: 'issues.channel-create', icon: 'plus', label: 'Criar canal', run: () => { void this.createChannel() }, disabled: busy },
      'issues.channel-swap': { id: 'issues.channel-swap', icon: 'arrows-left-right', label: 'Trocar de canal…', run: () => { void this.linkChannel() }, disabled: busy },
      'issues.channel-unlink': { id: 'issues.channel-unlink', icon: 'link-break', label: 'Desligar do canal', run: () => { void this.unlinkChannel() }, disabled: busy },
    }
    return channelRowIds(linked).map((id) => by[id]!)
  }

  /** "Levar para": a submenu with each desk, then the drawers (the current one says so and asks nothing), then, only while the issue is in one, "Fora de mesa". */
  private deskRows(current: string | undefined): ActMenuRow[] {
    const busy = this.running('desk')
    const kids: ActMenuEntry[] = []
    for (const d of everyDesk(this.host.desks)) {
      // The separator stands before the first drawer, and only when there are desks above it.
      if (d.drawer && kids.length > 0 && !kids.includes('sep')) kids.push('sep')
      const row = { id: `issues.desk-to-${d.id}`, icon: d.drawer ? 'lightning' : 'squares-four', label: d.drawer ? d.name : `※ ${d.name}` }
      kids.push(d.id === current
        ? { ...row, hint: 'está aqui', run: () => {}, disabled: true }
        : { ...row, run: () => { void this.moveToDesk(d.id) }, disabled: busy })
    }
    if (current !== undefined) {
      if (kids.length > 0) kids.push('sep')
      kids.push({ id: 'issues.desk-out', icon: 'sign-out', label: 'Fora de mesa', run: () => { void this.takeOutOfDesk() }, disabled: busy })
    }
    return [{ id: 'issues.desk-move', icon: 'squares-four', label: 'Levar para', children: kids, run: () => {}, disabled: kids.length === 0 }]
  }

  /** "Voltar a planejar": only of an issue that started, with no step being done (the daemon refuses it then). */
  private replanRows(s: Summary): ActMenuRow[] {
    if (!s.started || s.closedAt !== undefined || s.stage === 'planning' || s.counts.doing > 0) return []
    return [{ id: 'issues.replan', icon: 'arrow-u-up-left', label: 'Voltar a planejar', hint: 'sai do andamento, o plano fica', run: () => { void this.replan() }, disabled: this.running('replan') }]
  }

  private async replan(): Promise<void> {
    const r = await this.issueAct('replan', () => this.host.client.backToPlanning(this.host.issue))
    if (r && !this.disposed) this.host.say('A issue voltou a planejar.')
  }

  /** The rows about the pause: to suspend or hibernate (not the one it already is), and to resume only while paused. A closed issue has none. */
  private pauseRows(s: Summary): ActMenuRow[] {
    if (s.closedAt !== undefined) return []
    const busy = this.running('pause')
    const rows: ActMenuRow[] = []
    if (s.pause?.kind !== 'suspended') rows.push(grouped({ id: 'issues.suspend', icon: 'pause', label: 'Suspender…', hint: 'ela para', run: () => { void this.pause('suspended') }, disabled: busy }))
    if (s.pause?.kind !== 'hibernated') rows.push(grouped({ id: 'issues.hibernate', icon: 'moon', label: 'Hibernar…', hint: 'ela dorme', run: () => { void this.pause('hibernated') }, disabled: busy }))
    if (s.pause) rows.push(grouped({ id: 'issues.resume', icon: 'play', label: 'Retomar', run: () => { void this.resume() }, disabled: busy }))
    return rows
  }

  /** Asks why and when it may come back (both optional), then pauses. Leaving any step pauses nothing. */
  async pause(kind: PauseKind): Promise<void> {
    const doc = this.host.doc()
    if (!doc || this.disposed) return
    const asked = await askPause({
      pick: (spec) => this.host.pick(spec),
      issues: async () => (await this.host.client.list({ limit: 50 })).issues.filter((i) => i.id !== this.host.issue).map((i) => ({ id: i.id, label: issueTitled(i) })),
    }, kind, issueTitled(doc.summary))
    if (asked === undefined || this.disposed) return
    await this.issueAct('pause', () => (kind === 'suspended' ? this.host.client.suspend(this.host.issue, asked) : this.host.client.hibernate(this.host.issue, asked)))
  }

  async resume(): Promise<void> {
    const r = await this.issueAct('pause', () => this.host.client.resume(this.host.issue))
    if (r) this.host.say('Issue retomada.')
  }

  openIssueMenu(at: { x: number; y: number }): void { this.host.menu(at.x, at.y, this.issueRows()) }

  /** One request of the issue itself: the same guard and the same kind of refusal, in the header's line. */
  private async issueAct<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
    const key = `i:${name}`
    if (this.busy.has(key) || this.disposed) return undefined
    this.busy.add(key)
    this.host.headNote(undefined)
    this.host.changed()
    try {
      return await fn()
    } catch (e) {
      if (!this.disposed) this.host.headNote(e instanceof Error ? e.message : String(e))
      return undefined
    } finally {
      this.busy.delete(key)
      if (!this.disposed) this.host.changed()
    }
  }

  async rename(): Promise<void> {
    const title = this.host.doc()?.summary.title ?? ''
    const next = await this.host.pick<string>({
      title: 'Renomear a issue', placeholder: title || 'Novo título', emptyText: 'Digite o novo título.', items: [],
      create: (q) => { const t = q.trim(); return t === '' || t === title ? undefined : { value: t, label: `Renomear para ${quoted(t)}`, icon: 'pencil-simple' } },
    })
    if (next === undefined || this.disposed) return
    await this.issueAct('rename', () => this.host.client.rename(this.host.issue, next))
  }

  async choose(which: 'owner' | 'to'): Promise<void> {
    const chosen = await this.pickAgent(which)
    const current = which === 'owner' ? this.host.doc()?.summary.owner : this.host.doc()?.summary.to
    if (chosen === undefined || this.disposed || chosen === current) return
    await this.issueAct(which, () => (which === 'owner' ? this.host.client.setOwner(this.host.issue, chosen) : this.host.client.setTo(this.host.issue, chosen)))
  }

  /** The list of agents the person can name; the one picked, or undefined when she leaves it. */
  private async pickAgent(which: 'owner' | 'to'): Promise<string | undefined> {
    const s = this.host.doc()?.summary
    const current = which === 'owner' ? s?.owner : s?.to
    const agents = this.host.agents()
    const known = new Set(agents.map((a) => a.id))
    const items = [
      ...(which === 'to' ? [{ value: USER, label: 'Você', ...(current === USER ? { detail: 'atual' } : {}) }] : []),
      ...agents.map((a) => ({ value: a.id, label: a.name, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', ...(current === a.id ? { detail: 'atual' } : {}) })),
      // The agent the issue names may have no pane now: it stays in the list, so the person sees who it is.
      ...(current && current !== USER && !known.has(current) ? [{ value: current, label: nameOf(current, which === 'owner' ? s?.ownerName : s?.toName), detail: 'atual' }] : []),
    ]
    return this.host.pick<string>({
      title: which === 'owner' ? 'Dono da issue: quem dirige' : 'Para quem: quem recebe e dá o aval',
      placeholder: 'Escolha um agente', emptyText: 'Nenhum agente aberto. Abra um agente e tente de novo.', items,
    })
  }

  /** The open channels in the picker (the daemon refuses a closed one); the one the issue is in says so. The pick is tied, moving the issue. */
  async linkChannel(): Promise<string | undefined> {
    const current = this.host.doc()?.summary.channel
    const items = this.host.channels.list().filter((c) => !c.closed || c.id === current)
      .map((c) => ({ value: c.id, label: `#${c.name}`, icon: 'chats-circle', ...(c.id === current ? { detail: 'atual' } : {}) }))
    const chosen = await this.host.pick<string>({
      title: current ? 'Trocar de canal' : 'Ligar a um canal', placeholder: 'Escolha um canal',
      emptyText: 'Nenhum canal aberto. Use "Criar canal" para abrir um para esta issue.', items,
    })
    if (chosen === undefined || this.disposed || chosen === current) return undefined
    return this.tieChannel(chosen)
  }

  /** Takes the issue to the desk; the one it is already in asks nothing. */
  async moveToDesk(deskId: string): Promise<void> {
    if (deskId === this.host.doc()?.summary.desk) return
    await this.issueAct('desk', () => this.host.client.setDesk(this.host.issue, deskId))
  }

  async takeOutOfDesk(): Promise<void> {
    await this.issueAct('desk', () => this.host.client.setDesk(this.host.issue, ''))
  }

  async unlinkChannel(): Promise<void> {
    const done = await this.issueAct('channel', async () => {
      await this.host.client.setChannel(this.host.issue, '')
      return true
    })
    if (done && !this.disposed) this.host.say('Sem canal: associe ou crie quando quiser')
  }

  /** A channel named after the issue, and the issue tied to it. A refusal of the name (taken, invalid) stays in the header's line. */
  async createChannel(): Promise<string | undefined> {
    const s = this.host.doc()?.summary
    if (!s) return undefined
    const owner = this.ownerWord()
    const id = await this.issueAct('channel', async () => {
      const made = await this.host.channels.create(channelNameFor(s))
      if ('refusal' in made) throw new Error(`Não consegui criar o canal ${channelNameFor(s)}: ${made.refusal} Use "Ligar a um canal…" para escolher um que já existe.`)
      await this.host.client.setChannel(this.host.issue, made.id)
      return made.id
    })
    if (id !== undefined && owner && !this.disposed) this.host.say(`#${channelNameFor(s)} criado, com ${owner}`)
    return id
  }

  /**
   * "Discutir esse assunto" on the issue (no `item`) or on one of its items: takes it, quoted, to the issue's channel, where the person
   * is when that is possible (`converse`), else in the quick view. An issue with no channel asks first where to talk, and goes on.
   * `ask`: words that go written in the box, for her to send.
   */
  async discuss(item?: string, ask?: TalkDraft): Promise<void> {
    const doc = this.host.doc()
    if (!doc || this.disposed) return
    const channel = doc.summary.channel
    const quote = this.quoted(item, ask)
    if (!quote) return
    if (channel === undefined) { await this.whereToTalk(item, ask); return }
    if (this.host.converse?.(channel, quote)) return
    this.quickView(channel, quote)
  }

  /**
   * "Conversar" of a waiting deliverable, or (no item) of the issue: the same as discussing it, but an issue with no channel gets one on the click, with no menu.
   * A second click while the channel is being made does nothing (`createChannel` is under the issue's own lock).
   */
  private async talk(item?: string, ask?: TalkDraft): Promise<void> {
    const doc = this.host.doc()
    if (!doc || this.disposed) return
    if (doc.summary.channel !== undefined) { await this.discuss(item, ask); return }
    // No channel is made for an item that already left the issue (`quoted` says so).
    if (!this.quoted(item)) return
    await this.goOn(item, () => this.createChannel(), ask)
  }

  /** The quote in the channel's quick view; a refusal says what to do. */
  quickView(channel: string, quote: OutsideQuote): void {
    if (!discussIn(this.host.channels, channel, quote)) this.refused(channel, 'Reabra o canal, ou ligue a issue a outro com "Trocar de canal…".')
  }

  /**
   * The issue has no channel: the menu that gives it one, at the sign of what is being discussed. To create one, then the open channels
   * with how many issues each has (at most CHANNELS_IN_MENU, then the picker). The discussion goes on by itself after the choice.
   */
  private async whereToTalk(item: string | undefined, ask?: TalkDraft): Promise<void> {
    const at = ask?.at ?? this.host.talkAnchor?.(item)
    const box = at?.getBoundingClientRect()
    const words = await this.channelWords(this.host.channels.list().filter((c) => !c.closed).slice(0, CHANNELS_IN_MENU))
    if (this.disposed || !this.host.doc()) return
    if (this.host.doc()!.summary.channel !== undefined) { await this.discuss(item, ask); return }
    const open = this.host.channels.list().filter((c) => !c.closed)
    const busy = this.running('channel')
    this.host.menu(box?.left ?? 0, (box?.bottom ?? 0) + 4, [
      { heading: TALK_TEXT.where },
      { id: 'issues.talk-create', icon: 'plus', label: 'Criar um canal', run: () => { void this.goOn(item, () => this.createChannel(), ask) }, disabled: busy },
      ...(open.length > 0 ? ['sep' as const] : []),
      ...open.slice(0, CHANNELS_IN_MENU).map((c): ActMenuRow => {
        const hint = words.get(c.id)
        return { id: `issues.talk-in:${c.id}`, icon: 'chats-circle', label: `#${c.name}`, ...(hint ? { hint } : {}), dynamic: true, disabled: busy, run: () => { void this.goOn(item, () => this.tieChannel(c.id), ask) } }
      }),
      ...(open.length > CHANNELS_IN_MENU ? ['sep' as const, { id: 'issues.talk-more', icon: 'magnifying-glass', label: 'Procurar um canal…', dynamic: true, disabled: busy, run: () => { void this.goOn(item, () => this.linkChannel(), ask) } }] : []),
    ], at)
  }

  /** Ties the issue (`tie` answers the channel, or nothing when it did not) and goes on with the discussion that was waiting for one. */
  private async goOn(item: string | undefined, tie: () => Promise<string | undefined>, ask?: TalkDraft): Promise<void> {
    const channel = await tie()
    if (channel === undefined || this.disposed) return
    const quote = this.quoted(item, ask)
    if (quote && !this.host.converseSoon?.(channel, quote)) this.quickView(channel, quote)
  }

  async tags(): Promise<void> {
    const tags = this.host.doc()?.summary.tags ?? []
    type Move = { add: string } | { drop: string }
    const picked = await this.host.pick<Move>({
      title: 'Etiquetas da issue', placeholder: 'Digite uma etiqueta nova, ou escolha uma para tirar', emptyText: 'Sem etiquetas. Digite uma para adicionar.',
      items: tags.map((t) => ({ value: { drop: t } as Move, label: `Tirar ${quoted(t)}`, icon: 'tag' })),
      create: (q) => { const t = q.trim(); return t === '' || tags.includes(t) ? undefined : { value: { add: t } as Move, label: `Adicionar ${quoted(t)}`, icon: 'tag' } },
    })
    if (picked === undefined || this.disposed) return
    const next = 'add' in picked ? [...tags, picked.add] : tags.filter((t) => t !== picked.drop)
    await this.issueAct('tags', () => this.host.client.setTags(this.host.issue, next))
  }

  async closeIssue(): Promise<void> {
    const r = await this.issueAct('close', () => this.tryClose())
    if (!r || this.disposed) return
    if (!('inUse' in r)) { this.sayClosed(r); return }
    const now = this.holding()
    if (now && now.rows.length > 0) this.openRefused(now)
    else this.host.headNote(r.inUse)
  }

  /** The request to close. Refused by what is in use on the machine, it answers the daemon's words, the document read again when it does not have what is in use. */
  private async tryClose(): Promise<CloseResult | { inUse: string }> {
    try { return await this.host.client.close(this.host.issue) } catch (e) {
      if (!(e instanceof Error) || (e as Partial<IssueRequestError>).code !== 'in-use') throw e
      if (!this.holding()?.rows.length) await this.host.reread()
      return { inUse: e.message }
    }
  }

  /** What holds the closing, as the document in hand has it. */
  private holding(): Holding | undefined {
    const doc = this.host.doc()
    return doc && { owner: this.ownerWord() || USED_CLOSE.owner, rows: inUseRows(doc.used, derivePlan(doc.plan)) }
  }

  private openRefused(now: Holding): void {
    if (this.refusedWin) return
    this.refusedWin = openCloseRefused({
      freeze: () => this.host.freeze(),
      ask: () => this.askClean(),
      talk: () => { void this.talk(undefined, { draft: USED_CLOSE.draft }) },
      close: async () => {
        const r = await this.tryClose()
        if ('inUse' in r) {
          // Something came into use meanwhile: the window lists it, or says the daemon's words.
          if (!this.holding()?.rows.length) throw new Error(r.inUse)
          this.follow(this.host.doc())
          return false
        }
        if (!this.disposed) this.sayClosed(r)
        return true
      },
    }, now, () => { this.refusedWin = undefined; this.refusedFrom = [] })
  }

  /** The person's word to the owner: what is in use, by name. What became of it, in words; one only written in its box is never "enviado". */
  private async askClean(): Promise<string> {
    const owner = this.host.doc()?.summary.owner
    const rows = this.holding()?.rows ?? []
    if (owner === undefined) throw new Error(USED_CLOSE.noOwner)
    const told = await this.host.client.discuss(this.host.issue, owner, undefined, USED_CLOSE.request(rows.map((r) => r.text)))
    return told.unsent ? toldWords(told) : USED_CLOSE.sent(told.name)
  }

  /** The document changed, in sight or not (undefined: the issue is gone): the open window follows it, and leaves with an issue closed elsewhere. */
  follow(doc: IssueDocument | undefined): void {
    if (!this.refusedWin) return
    if (!doc || doc.summary.closedAt !== undefined) { this.refusedWin.close(); return }
    const from = [doc.used, doc.plan, doc.summary.owner, doc.summary.ownerName]
    if (from.every((v, i) => v === this.refusedFrom[i]) && this.refusedFrom.length > 0) return
    this.refusedFrom = from
    this.refusedWin.update(this.holding()!)
  }

  private sayClosed(r: CloseResult): void {
    const open = [
      r.open.questions.length > 0 ? plural(r.open.questions.length, 'pergunta', 'perguntas') : '',
      r.open.plan.length > 0 ? plural(r.open.plan.length, 'item do plano', 'itens do plano') : '',
      r.open.deliverables.length > 0 ? plural(r.open.deliverables.length, 'entrega', 'entregas') : '',
    ].filter(Boolean)
    this.host.say(open.length > 0 ? `Issue fechada. Ficou em aberto: ${open.join(', ')}.` : 'Issue fechada.')
  }

  async reopen(): Promise<void> {
    const r = await this.issueAct('reopen', () => this.host.client.reopen(this.host.issue))
    if (r) this.host.say('Issue reaberta.')
  }
}
