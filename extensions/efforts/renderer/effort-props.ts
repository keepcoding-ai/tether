// The effort's properties: a two-column table, each value edited in place (a click turns it into a field; Enter saves, Esc
// undoes). A save is a `set` (or a `tag` for labels) as the person. A cell being edited is never repainted by an event.
import { offers } from '../../../app/renderer/afar-offer.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import type { Label } from '../rules.ts'
import { labelChip } from './card.ts'
import { DESK_RULE_TEXT, NEW_DESK_RETRY, NEW_DESK_VALUE, deskOptions, isUnknownDeskRefusal, deskView, newDeskName } from './desk-rules.ts'
import { el } from './dom.ts'
import { channelEmbeds } from '../../channels/renderer/embed.ts'
import { linkHref, speechOrigin, TEXT_PROPS, textChange, textTyped, type EffortActs, type EffortRead, type TextProp } from './effort-rules.ts'
import { openPopover } from './effort-ui.ts'
import type { Part } from './effort-work.ts'
import { glyph } from './glyphs.ts'
import type { DeskRef, MountedChannel } from './host.ts'
import { openLabelEditor, type LabelValues } from './label-editor.ts'
import { agentLine } from './agent-line.ts'
import { ownerState } from './workbench-rules.ts'

export interface PropsDeps {
  acts: EffortActs
  /** "ver como arquivo": opens the effort's EFFORT.md. */
  openAsFile(): void
  desks(): readonly DeskRef[]
  /** Makes a desk with this name, at the end of the row and out of sight; its id. Absent: no "Nova mesa" option. */
  createDesk?(name: string): string
  labels(): readonly Label[]
}

export interface Props {
  element: HTMLElement
  update(r: EffortRead): void
  /** The channel's members, as the embedded view reports them. */
  setParticipants(members: ReturnType<MountedChannel['members']>): void
}

const when = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

/** A text being written in a cell, and the value it was written over. */
interface PropValue { text: string; base: string }

const LABEL_FIELD = 'label'

export function createProps(deps: PropsDeps): Props {
  const { work } = deps.acts
  const element = el('section', 'ef-ep-sec ef-ep-props')
  const head = el('div', 'ef-ep-sec-h')
  const asFile = el('button', 'ef-btn ef-ep-asfile')
  asFile.type = 'button'
  asFile.title = 'Abrir o EFFORT.md como arquivo'
  asFile.addEventListener('click', () => { deps.openAsFile() })
  asFile.append(glyph('file-text'), document.createTextNode('ver como arquivo'))
  head.append(el('h2', 'ef-ep-sec-t', 'Propriedades'), ...(offers('efforts.file') ? [asFile] : []))
  const grid = el('div', 'ef-pr')
  element.append(head, grid)
  let cur: EffortRead | undefined

  const row = (key: string, label: string, wide: boolean): { k: HTMLElement; v: HTMLElement } => {
    const k = el('div', 'ef-pr-k', label)
    const v = el('div', `ef-pr-v${wide ? ' wide' : ''}`)
    v.dataset.prop = key
    grid.append(k, v)
    return { k, v }
  }

  // ---- text cells (Agora, Próximo, Issue)
  const textCells = new Map<TextProp, { view: HTMLElement; input: HTMLInputElement; base: string; open(text: string, base: string): void }>()
  const cells: Record<string, { k: HTMLElement; v: HTMLElement }> = {}
  const place = (key: string, label: string, wide: boolean): { k: HTMLElement; v: HTMLElement } => (cells[key] = row(key, label, wide))
  for (const p of TEXT_PROPS) {
    if (p.key === 'link') continue
    const { v } = place(p.key, p.label, true)
    buildText(v, p)
  }
  // Mesa and Issue share a line.
  const mesa = place('desk', 'Mesa', false)
  const deskSel = createSelect({ label: 'Mesa', className: 'ef-sel', rows: [], value: '' })
  const deskRule = el('span', 'ef-pr-deskrule', DESK_RULE_TEXT)
  const deskErr = el('span', 'ef-pr-deskerr')
  deskErr.setAttribute('role', 'alert')
  deskErr.hidden = true
  mesa.v.append(deskSel.element, deskRule, deskErr)
  deskSel.onChange = picked => {
    if (!cur) return
    const was = cur.effort.desk ?? ''
    deskErr.hidden = true
    // The refusal (a system desk, a repeated name) is worded here, beside the field, with no dialog.
    // "Nova mesa para este effort": the desk is born with the effort's title, then given to it by the same `set`.
    const fresh = picked === NEW_DESK_VALUE && deps.createDesk !== undefined
    const desk = fresh ? deps.createDesk!(newDeskName(cur.effort)) : picked
    const effort = cur.effort.id
    const give = async (): Promise<void> => {
      for (let n = 1; ; n++) {
        try { await deps.acts.request('set', { effort, desk, ...(fresh ? { deskCreated: true } : {}) }); return } catch (e) {
          if (!fresh || n >= NEW_DESK_RETRY.tries || !isUnknownDeskRefusal((e as Error).message)) throw e
          await new Promise(r => setTimeout(r, NEW_DESK_RETRY.waitMs))
        }
      }
    }
    work.run('change', 'mudança em andamento', give).catch((e: unknown) => {
      deskSel.value = was
      deskErr.textContent = (e as Error).message || 'Não foi possível trocar a mesa.'
      deskErr.hidden = false
    })
  }
  const issue = place('link', 'Issue', false)
  buildText(issue.v, TEXT_PROPS[2])

  function buildText(v: HTMLElement, p: (typeof TEXT_PROPS)[number]): void {
    const view = el('div', 'ef-pr-view')
    view.tabIndex = 0
    view.setAttribute('role', 'button')
    view.title = `Editar: ${p.label.toLowerCase()}`
    const input = el('input', 'ef-input ef-pr-input')
    input.type = 'text'
    input.placeholder = p.placeholder
    input.setAttribute('aria-label', p.label)
    input.hidden = true
    v.append(view, input)
    const cell = {
      view, input,
      /** What the cell had when it was opened. */
      base: '',
      open(text: string, base: string): void {
        cell.base = base
        input.value = text
        view.hidden = true
        input.hidden = false
      },
    }
    textCells.set(p.key, cell)
    const edit = (): void => {
      if (!cur) return
      const now = valueOf(p.key, cur)
      cell.open(now, now)
      input.focus()
      input.select()
    }
    const done = (): void => { input.hidden = true; view.hidden = false; if (cur) paintText(p.key, cur) }
    view.addEventListener('click', ev => { if ((ev.target as HTMLElement).closest('a')) return; edit() })
    view.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target === view) { ev.preventDefault(); edit() } })
    let cancelled = false
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); input.blur() }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelled = true; input.blur() }
    })
    input.addEventListener('blur', () => {
      if (work.blurOff) return
      const r = cur
      const cancel = cancelled
      cancelled = false
      if (!r || input.hidden) return
      const { base } = cell
      const text = input.value
      const change = cancel || !textTyped(text, base) ? undefined : textChange(text, valueOf(p.key, r))
      done()
      if (change === undefined) return
      void work.saveField('prop', `${p.label}: sendo salvo`, async () => {
        const ok = await deps.acts.act('set', { effort: r.effort.id, [p.key]: change })
        if (ok || work.ended) return
        // Refused: what was typed stays, in the cell or, with the cell open again or another value in it, waiting for it.
        if (input.hidden && cur && valueOf(p.key, cur) === base) cell.open(text, base)
        else work.keep(partOf(p.key, text, base))
      })
    })
  }

  function valueOf(key: TextProp, r: EffortRead): string { return (r.effort[key] as string | undefined) ?? '' }

  function partOf(key: TextProp, text: string, base: string): Part {
    return { field: `prop:${key}`, label: `${TEXT_PROPS.find(p => p.key === key)!.label}: não salvo`, text, value: { text, base } satisfies PropValue }
  }

  work.add({
    parts: () => [...textCells].flatMap(([key, { input, base }]) => (!input.hidden && textTyped(input.value, base) ? [partOf(key, input.value, base)] : [])),
    put: (part, byHand) => {
      const [key, cell] = [...textCells].find(([k]) => part.field === `prop:${k}`) ?? []
      if (!key || !cell || !cur || (!cell.input.hidden && textTyped(cell.input.value, cell.base))) return false
      const v = part.value as PropValue
      const now = valueOf(key, cur)
      if (now !== v.base && !byHand) return false
      cell.open(v.text, now)
      return true
    },
  })

  function paintText(key: TextProp, r: EffortRead): void {
    const c = textCells.get(key)
    if (!c || !c.input.hidden) return
    const value = r.effort[key] as string | undefined
    c.view.replaceChildren()
    c.view.classList.toggle('ef-mut', !value)
    if (!value) { c.view.textContent = TEXT_PROPS.find(p => p.key === key)!.placeholder; return }
    const href = key === 'link' ? linkHref(value) : undefined
    if (href) {
      const a = el('a', 'ef-pr-link', value)
      a.href = href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      c.view.append(a)
    } else c.view.textContent = value
  }

  // ---- labels
  const lbl = place('labels', 'Etiquetas', true)
  const chips = el('div', 'ef-pr-chips')
  const addWrap = el('span', 'ef-ep-wrap')
  const add = el('button', 'ef-btn ef-pr-addlb')
  add.type = 'button'
  add.append(glyph('plus'), document.createTextNode('Etiqueta'))
  addWrap.append(add)
  lbl.v.append(chips, addWrap)
  add.addEventListener('click', () => {
    if (!cur) return
    const have = new Set(cur.effort.labels)
    const rows = [
      ...(offers('efforts.label') ? [{ key: '__new', text: 'nova etiqueta', node: el('span', 'ef-pr-newlb', 'Nova etiqueta…') }] : []),
      ...deps.labels().filter(l => !have.has(l.id)).map(l => ({ key: l.id, text: l.text, node: labelChip(l) })),
    ]
    openPopover(add, rows, key => {
      if (key !== '__new') { tag({ add: [key] }); return }
      newLabel()
    }, { search: true, empty: 'Nenhuma etiqueta livre.' })
  })

  function tag(args: Record<string, unknown>): void {
    if (cur) void work.run('change', 'mudança em andamento', () => deps.acts.act('tag', { effort: cur!.effort.id, ...args }))
  }

  let labelDraft: (() => LabelValues | undefined) | undefined
  function newLabel(typed?: LabelValues): void {
    if (!cur) return
    const effort = cur.effort.id
    void openLabelEditor(deps.acts.root, {
      label: undefined, uses: 0,
      submit: v => work.runForm('label', 'etiqueta sendo criada', async () => {
        try {
          const made = await deps.acts.request('label', { text: v.text, fg: v.fg, bg: v.bg, ...(v.icon ? { icon: v.icon } : {}) }) as { label: Label }
          await deps.acts.request('tag', { effort, add: [made.label.id] })
          return undefined
        } catch (e) { return (e as Error).message || 'Não foi possível criar a etiqueta.' }
      }),
      remove: async () => undefined,
    }, add, { typed, opened: draft => { labelDraft = draft } }).then(() => { labelDraft = undefined })
  }
  work.add({
    parts: () => {
      const v = labelDraft?.()
      return v ? [{ field: LABEL_FIELD, label: 'etiqueta não criada', text: v.text, value: v }] : []
    },
    put: part => {
      if (part.field !== LABEL_FIELD || !cur || labelDraft) return false
      newLabel(part.value as LabelValues)
      return true
    },
  })

  // ---- request, participants, dates
  const req = place('request', 'Pedido', true)
  const part = place('participants', 'Participantes', true)
  const created = place('created', 'Criado', false)
  const touched = place('updated', 'Mexido', false)

  return {
    element,
    update(r) {
      cur = r
      const e = r.effort
      for (const p of TEXT_PROPS) paintText(p.key, r)
      { // the button keeps the focus after a pick; its menu is a snapshot, so repainting the label is always safe
        const known = deps.desks()
        const view = deskView(e, new Map(known.map(d => [d.id, d.name])))
        // A desk that is gone is not offered, only shown: grey, with its id in the tooltip.
        deskSel.setOptions(deskOptions(known, deps.createDesk !== undefined).map(o => ({ value: o.value, label: o.text })), view?.gone ? { value: view.id, label: view.text } : undefined)
        deskSel.value = e.desk ?? ''
        deskSel.element.classList.toggle('gone', view?.gone === true)
        deskSel.element.dataset.keepTitle = '1'
        deskSel.element.title = view?.gone ? view.id : (deskSel.element.querySelector('.tsel-t')?.textContent ?? '')
        deskRule.hidden = view === undefined || view.gone
      }
      const byId = new Map(deps.labels().map(l => [l.id, l]))
      chips.replaceChildren(...e.labels.map(id => {
        const l = byId.get(id)
        const wrap = el('span', 'ef-pr-chip')
        wrap.dataset.label = id
        wrap.append(l ? labelChip(l) : el('span', 'ef-mut', id))
        const x = el('button', 'ef-pr-x')
        x.type = 'button'
        x.title = 'Tirar a etiqueta'
        x.setAttribute('aria-label', `Tirar a etiqueta ${l?.text ?? id}`)
        x.append(glyph('x'))
        x.addEventListener('click', () => { tag({ remove: [id] }) })
        wrap.append(x)
        return wrap
      }))
      req.k.hidden = req.v.hidden = !e.request
      if (e.request) {
        const q = el('blockquote', 'ef-pr-quote', e.request)
        const origin = speechOrigin(e.requestFrom)
        let from: HTMLElement[] = []
        if (origin) {
          const link = el('button', 'ef-btn ef-pr-origin', 'fala de origem')
          link.type = 'button'
          link.title = `Ir à fala ${origin.seq} de ${origin.channel}`
          link.addEventListener('click', () => { channelEmbeds.openSpeech(origin.channel, origin.seq) })
          from = [link]
        } else if (e.requestFrom) from = [el('div', 'ef-mut', `pedido por ${e.requestFrom}`)]
        req.v.replaceChildren(q, ...from)
      }
      created.v.textContent = `${when(e.created)} · ${e.createdByName}`
      touched.v.textContent = `${when(e.updated)} · ${e.updatedByName}`
    },
    setParticipants(members) {
      // Each participant: identity on the left, its state on the right (its tab lives, waits for the person or ended).
      part.v.replaceChildren(...members.map(m => {
        const w = el('span', 'ef-pr-member')
        w.append(agentLine(m.id || m.name, m.name, ownerState({ alive: m.tone !== 'off', busy: false, attention: m.tone === 'wait' ? 'waiting' : undefined })))
        return w
      }))
      if (members.length === 0) part.v.replaceChildren(el('span', 'ef-mut', '—'))
    },
  }
}
