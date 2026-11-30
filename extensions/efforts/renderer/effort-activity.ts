// The effort's Activity (Atividades): who did what, and what was learned. The field "Anotar o que vale para quem vier depois…"
// writes a note (the `note` request); the filter keeps Tudo, Mudanças or Anotações; the timeline is newest first: a note is a
// highlighted block (coloured initial, name, "anotou", the hour, the text), a change is a thin line ("bia moveu para Andando").
// The pane's read brings the latest entries with each `effort` event and they join the list by their line number, so an event never
// reloads the list; "Carregar mais" asks the older ones by `before`. The person is "você".
import {
  ACTIVITY_FILTERS, ACTIVITY_KEEP, ACTIVITY_PAGE, activityRows, activityTotal, mergeActivity, noteText, olderCursor, whenText,
  type ActivityFilter, type ActivityItem, type ActivityRow,
} from './activity-rules.ts'
import { textLeft } from '../../channels/renderer/channel-work.ts'
import { el, reconcile } from './dom.ts'
import type { EffortActs, EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
import { glyph } from './glyphs.ts'
import { hueOf } from './workbench-rules.ts'

export interface ActivityDeps {
  acts: EffortActs
  /** A label's name by id (the change "pôs a label x"). */
  labelName(id: string): string | undefined
}

export interface ActivitySnapshot {
  total: number
  rows: Array<{ kind: 'change' | 'note'; who: string; text: string }>
  filter: ActivityFilter
  more: boolean
  draft: string
  folded: boolean
}

export interface Activity {
  section: Section
  update(r: EffortRead): void
  snapshot(): ActivitySnapshot
  dispose(): void
}

export function createActivity(deps: ActivityDeps): Activity {
  const section = createSection('ef-place-activity', 'Atividades', 'quem fez o quê, e o que se aprendeu')
  const filters = el('div', 'ef-ac-filters')
  filters.setAttribute('role', 'tablist')
  const filterBtns = new Map<ActivityFilter, HTMLButtonElement>()
  for (const f of ACTIVITY_FILTERS) {
    const b = el('button', 'ef-ac-filter', f.text)
    b.type = 'button'
    b.setAttribute('role', 'tab')
    b.dataset.filter = f.value
    b.addEventListener('click', () => { filter = f.value; paint() })
    filters.append(b)
    filterBtns.set(f.value, b)
  }
  section.actions.append(filters)

  const writer = el('div', 'ef-ac-write')
  const me = el('span', 'ef-aid ef-ac-me', 'V')
  const input = el('input', 'ef-input ef-ac-input')
  input.type = 'text'
  input.placeholder = 'Anotar o que vale para quem vier depois…'
  input.setAttribute('aria-label', 'Anotar o que vale para quem vier depois')
  const send = el('button', 'ef-btn ef-ac-send', 'Anotar')
  send.type = 'button'
  writer.append(me, input, send)
  const list = el('div', 'ef-ac-list')
  const empty = el('p', 'ef-mut ef-ac-empty', 'Nada por aqui ainda.')
  empty.hidden = true
  const moreBtn = el('button', 'ef-btn ef-ac-more', 'Carregar mais')
  moreBtn.type = 'button'
  moreBtn.hidden = true
  section.body.append(writer, list, empty, moreBtn)

  let cur: EffortRead | undefined
  let items: ActivityItem[] = []
  let filter: ActivityFilter = 'all'
  let busy = false
  /** The note being sent, as it was typed ('' when none). */
  let sending = ''
  let disposed = false
  const words = { labelName: (id: string): string | undefined => deps.labelName(id) }

  const buildRow = (r: ActivityRow): HTMLElement => {
    const hue = hueOf(r.whoId || r.who)
    if (r.kind === 'note') {
      const box = el('div', 'ef-ac-item ef-ac-note')
      box.dataset.kind = 'note'
      const head = el('div', 'ef-ac-note-h')
      const aid = el('span', 'ef-aid', r.initial)
      aid.style.background = `var(--x-${hue})`
      aid.style.color = `var(--x-${hue}-foreground)`
      head.append(aid, el('b', 'ef-ac-who', r.who), el('span', 'ef-mut', 'anotou'), el('span', 'ef-ac-when', whenText(r.at)))
      box.append(head, el('div', 'ef-ac-text', r.text))
      box.style.setProperty('--ac-hue', `var(--x-${hue})`)
      return box
    }
    const line = el('div', 'ef-ac-item ef-ac-line')
    line.dataset.kind = 'change'
    const text = el('span', 'ef-ac-lt')
    // What the tether tells of a desk's ownership speaks for itself: the desk's icon, then the sentence.
    if (r.desk) { line.dataset.desk = 'true'; text.append(document.createTextNode(r.text)) } else text.append(el('b', 'ef-ac-who', r.who), document.createTextNode(` ${r.text}`))
    line.append(r.desk ? el('i', 'ef-ac-dot ef-ac-deskic', '') : el('i', 'ef-ac-dot'), text, el('span', 'ef-ac-when', whenText(r.at)))
    if (r.desk) line.querySelector('.ef-ac-deskic')?.append(glyph('desktop'))
    return line
  }

  function paint(): void {
    for (const [f, b] of filterBtns) { b.classList.toggle('on', f === filter); b.setAttribute('aria-selected', String(f === filter)) }
    section.setCount(activityTotal(items))
    const rows = activityRows(items, filter, words)
    reconcile(list, rows, r => String(r.n), r => `${r.kind}|${r.desk ? 'desk' : ''}|${r.who}|${r.at}|${r.text}`, buildRow)
    empty.hidden = rows.length > 0
    const cursor = olderCursor(items)
    moreBtn.hidden = cursor === undefined || items.length >= ACTIVITY_KEEP
  }

  const submit = async (): Promise<void> => {
    const text = noteText(input.value)
    if (text === undefined || !cur || busy) return
    const effort = cur.effort.id
    const sent = input.value
    busy = true
    sending = sent
    send.disabled = true
    await deps.acts.work.run('note', 'anotação sendo enviada', async () => {
      const ok = await deps.acts.act('note', { effort, text })
      busy = false
      sending = ''
      send.disabled = false
      if (ok && !disposed) { input.value = textLeft(sent, input.value, 0); input.focus() }
    })
  }
  deps.acts.work.add({
    parts: () => {
      const left = textLeft(sending, input.value, 0)
      return left.trim() === '' ? [] : [{ field: 'note', label: 'anotação não enviada', text: left, value: left }]
    },
    put: part => {
      if (part.field !== 'note' || input.value.trim() !== '') return false
      input.value = part.value as string
      return true
    },
  })
  send.addEventListener('click', () => { void submit() })
  input.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void submit() } })

  let loadingMore = false
  const loadMore = async (): Promise<void> => {
    const cursor = olderCursor(items)
    if (!cur || cursor === undefined || loadingMore) return
    loadingMore = true
    moreBtn.disabled = true
    try {
      const older = await deps.acts.request('activity', { effort: cur.effort.id, limit: ACTIVITY_PAGE, before: cursor }) as ActivityItem[]
      if (!disposed) { items = mergeActivity(items, older); paint() }
    } catch { /* the button stays: the person asks again */ } finally { loadingMore = false; moreBtn.disabled = false }
  }
  moreBtn.addEventListener('click', () => { void loadMore() })

  /** More new lines than a read brings (a burst between two reads): the gap is filled by one page. */
  const fillGap = async (effort: string, newest: number, oldestIncoming: number): Promise<void> => {
    try {
      const page = await deps.acts.request('activity', { effort, limit: ACTIVITY_PAGE, before: oldestIncoming }) as ActivityItem[]
      if (!disposed && cur?.effort.id === effort) { items = mergeActivity(items, page.filter(p => p.n > newest)); paint() }
    } catch { /* the next read brings the newest again */ }
  }

  return {
    section,
    update(r) {
      const other = cur !== undefined && cur.effort.id !== r.effort.id
      cur = r
      const incoming = (r.activity as ActivityItem[]) ?? []
      if (other) items = []
      const newest = activityTotal(items)
      const oldestIncoming = incoming.length > 0 ? Math.min(...incoming.map(i => i.n)) : 0
      items = mergeActivity(items, incoming)
      if (newest > 0 && oldestIncoming > newest + 1) void fillGap(r.effort.id, newest, oldestIncoming)
      paint()
    },
    snapshot() {
      return {
        total: activityTotal(items),
        rows: activityRows(items, filter, words).map(r => ({ kind: r.kind, who: r.who, text: r.text })),
        filter,
        more: !moreBtn.hidden,
        draft: input.value,
        folded: !section.isOpen(),
      }
    },
    dispose() { disposed = true },
  }
}
