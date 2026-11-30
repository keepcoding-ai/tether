// What one Workbench would lose if it went away (app/renderer/pane-work.ts has the contract): its form ("Nova frente" or a
// label's) and what is in progress. The forms are here; the parts, and what waits for its place, are effort-work.ts's. All
// of it is this instance's, in memory only: nothing goes to the pane's params, to disk or to a log.
import { EMBLEM_ICONS } from '../../../app/renderer/emblem-icons.ts'
import type { Label } from '../rules.ts'
import type { EffortsClient } from './client.ts'
import { openCreateDialog, type CreateChoices, type EffortDraft } from './create-dialog.ts'
import { el } from './dom.ts'
import type { EffortWork, Part, WaitingRow, WorkSection } from './effort-work.ts'
import { openLabelEditor, type LabelValues } from './label-editor.ts'
import { toneName, usesByLabel } from './label-rules.ts'

export interface FormsDeps {
  /** Where the forms are drawn (and what gets the focus when one that nobody opened closes). */
  root: HTMLElement
  work: EffortWork
  client: Pick<EffortsClient, 'request' | 'list' | 'label'>
  choices(): CreateChoices
  /** The desk a new effort starts with ('' for none). */
  desk(): string
  /** The label is no more. */
  removed(labelId: string): void
}

const CREATE = 'create'
const NEW_LABEL = 'label'
const EDIT_LABEL = 'label-edit'

/** A label being edited: what was chosen, and what the label was. */
interface LabelEdit { id: string; typed: LabelValues; over: LabelValues }

const LABEL_KEYS = ['text', 'icon', 'fg', 'bg'] as const
const valuesOf = (l: Label): LabelValues => ({ text: l.text, icon: l.icon, fg: l.fg, bg: l.bg })
const sameLabel = (a: LabelValues, b: LabelValues): boolean => LABEL_KEYS.every(k => a[k]?.trim() === b[k]?.trim())

/** What was chosen, over what the label is now: what she did not change stays as it is now. */
export function labelOver({ typed, over }: Pick<LabelEdit, 'typed' | 'over'>, now: LabelValues): LabelValues {
  const of = <K extends keyof LabelValues>(k: K): LabelValues[K] => (typed[k]?.trim() === over[k]?.trim() ? now[k] : typed[k])
  return { text: of('text'), icon: of('icon'), fg: of('fg'), bg: of('bg') }
}

const effortText = (d: EffortDraft): string => [
  ...(d.title.trim() === '' ? [] : [`Título: ${d.title}`]),
  ...(d.owner ? [`Dono: ${d.owner.name}`] : []),
  ...(d.desk ? [`Mesa: ${d.desk.name}`] : d.openedWith === '' ? [] : ['Sem mesa']),
  ...(d.labels.length === 0 ? [] : [`Etiquetas: ${d.labels.map(l => l.text).join(', ')}`]),
].join('\n')

const labelText = (v: LabelValues, over?: LabelValues): string => [
  ...(over ? [`Etiqueta: ${over.text}`] : []),
  `Texto: ${v.text}`,
  `Ícone: ${v.icon ? EMBLEM_ICONS.find(i => i.n === v.icon)?.pt ?? v.icon : 'sem ícone'}`,
  `Fundo: ${toneName(v.bg)}`,
  `Letra: ${toneName(v.fg)}`,
].join('\n')

/** The form of one Workbench: one at a time, since each covers the pane. */
export class WorkbenchForms implements WorkSection {
  private form: { part(): Part | undefined; update?(): void } | undefined
  private readonly deps: FormsDeps

  constructor(deps: FormsDeps) { this.deps = deps }

  /** What there is to choose from may be other now. */
  update(): void { this.form?.update?.() }

  /** "Nova frente". The effort is not opened once it is made: its card comes with the daemon's event. */
  create(opener: HTMLElement, typed?: EffortDraft): void {
    if (this.form) return
    const { root, choices, desk, client } = this.deps
    void openCreateDialog(root, {
      ...choices(), desk: desk(),
      submit: v => this.send('create', 'frente sendo criada', 'Não foi possível criar a frente.', () =>
        client.request('create', { title: v.title, owner: v.owner, ...(v.desk ? { desk: v.desk } : {}), ...(v.labels.length > 0 ? { labels: v.labels } : {}) })),
    }, opener, {
      typed,
      opened: form => {
        this.form = {
          part: () => {
            const d = form.read()
            return d && { field: CREATE, label: 'frente não criada', text: effortText(d), value: d }
          },
          update: () => { form.update(choices()) },
        }
      },
    }).then(() => { this.form = undefined })
  }

  /** The label editor: a new label (no id) or the one to edit. Saving and removing are the daemon's requests, as the person. */
  label(id: string | undefined, opener: HTMLElement, typed?: LabelValues): void {
    const { root, client, removed } = this.deps
    const label = id === undefined ? undefined : client.label(id)
    if (this.form || (id !== undefined && !label)) return
    const over = label && valuesOf(label)
    void openLabelEditor(root, {
      label, uses: label ? usesByLabel(client.list()).get(label.id) ?? 0 : 0,
      submit: v => this.send('label', label ? 'etiqueta sendo salva' : 'etiqueta sendo criada', 'Não foi possível salvar a etiqueta.', () =>
        client.request('label', {
          ...(label ? { id: label.id } : {}), text: v.text, fg: v.fg, bg: v.bg,
          ...(v.icon ? { icon: v.icon } : {}), ...(label?.pinned ? { pinned: true } : {}),
        })),
      remove: () => this.send('unlabel', 'etiqueta sendo apagada', 'Não foi possível remover a etiqueta.', async () => {
        await client.request('unlabel', { id: label!.id })
        if (!this.deps.work.ended) removed(label!.id)
      }),
    }, opener, {
      typed,
      opened: read => {
        this.form = {
          part: () => {
            const v = read()
            if (!v) return undefined
            if (!label || !over) return { field: NEW_LABEL, label: 'etiqueta não criada', text: labelText(v), value: v }
            return { field: EDIT_LABEL, label: 'etiqueta não salva', text: labelText(v, over), value: { id: label.id, typed: v, over } satisfies LabelEdit }
          },
        }
      },
    }).then(() => { this.form = undefined })
  }

  /** Answers its form with the words of a refusal, or undefined; never once the pane is gone (nothing of it closes or gets the focus). */
  private send(kind: string, label: string, fallback: string, ask: () => Promise<unknown>): Promise<string | undefined> {
    const { work } = this.deps
    return new Promise(answer => {
      void work.run(kind, label, async () => {
        let refusal: string | undefined
        try { await ask() } catch (e) { refusal = (e as Error).message || fallback }
        if (work.ended) return
        answer(refusal)
        // The form takes the answer before the operation ends: a refused text is never neither in progress nor in the form.
        await undefined
      })
    })
  }

  // ---------- WorkSection

  parts(): Part[] {
    const part = this.form?.part()
    return part ? [part] : []
  }

  put(part: Part, byHand: boolean): boolean {
    if (this.form) return false // it would cover what she has open
    const { root, client } = this.deps
    if (part.field === CREATE) this.create(root, part.value as EffortDraft)
    else if (part.field === NEW_LABEL) this.label(undefined, root, part.value as LabelValues)
    else if (part.field === EDIT_LABEL) {
      const edit = part.value as LabelEdit
      const label = client.label(edit.id)
      if (!label || (!byHand && !sameLabel(valuesOf(label), edit.over))) return false
      this.label(edit.id, root, labelOver(edit, valuesOf(label)))
    } else return false
    return true
  }
}

/** Draws what could not go back to its place, as the effort's pane shows its own. */
export function paintWaiting(box: HTMLElement, rows: readonly WaitingRow[]): void {
  box.hidden = rows.length === 0
  box.replaceChildren(
    el('div', 'ef-ep-dec-k', 'Não voltou para o lugar'),
    el('p', 'ef-mut', 'Isto foi escrito aqui e não foi salvo. O lugar mudou, ou já tem outra coisa aberta.'),
    ...rows.map(r => {
      const err = el('p', 'ef-err', 'Ainda não dá para pôr de volta.')
      err.setAttribute('role', 'status')
      err.hidden = true
      const back = el('button', 'ef-btn', 'Pôr de volta')
      back.type = 'button'
      back.addEventListener('click', () => { if (!r.putBack()) err.hidden = false })
      const discard = el('button', 'ef-btn', 'Descartar')
      discard.type = 'button'
      discard.addEventListener('click', () => { r.discard() })
      const actions = el('div', 'ef-actions')
      actions.append(back, discard)
      const row = el('div', 'ef-field')
      row.append(el('span', 'ef-field-k', r.label))
      if (r.text) {
        const text = el('textarea', 'ef-input ef-ep-area ef-ep-tall')
        text.rows = 3
        text.readOnly = true
        text.value = r.text
        text.setAttribute('aria-label', r.label)
        row.append(text)
      }
      row.append(err, actions)
      return row
    }),
  )
}
