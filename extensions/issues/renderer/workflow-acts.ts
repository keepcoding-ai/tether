// The gestures of the issue's workflow: write the rules, apply a shared workflow (asking first when the issue already has rules), save
// the rules as a shared workflow. Pure of the DOM: the section's field and the tab's notes are the host's. The shared list is asked
// only when the picker that shows it opens (never at rest, never on a timer); every refusal goes to the header's line in the daemon's
// own words, which say the cause and what to do.
import type { PickItem, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { IssueDocument } from '../schema.ts'
import type { ActMenuRow } from './acts.ts'
import type { IssuesClient } from './client.ts'
import { applyAsk, askTitle, mergeHint, replaceHint, rulesOf, SAME_NOTE, saveName, sharedDetail, type SharedInfo } from './wf-rules.ts'

export interface WfActsHost {
  issue: string
  doc(): IssueDocument | undefined
  client: Pick<IssuesClient, 'workflowSet' | 'workflowApply' | 'workflowSave' | 'workflowList' | 'workflowRead'>
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** A passing notice. */
  say(text: string): void
  /** The header's line for what was refused; undefined takes it away. */
  note(text: string | undefined): void
  /** Opens the section's field (the rules as they are). */
  write(): void
  disposed(): boolean
}

export class WorkflowActs {
  private readonly h: WfActsHost
  private busy = false

  constructor(host: WfActsHost) { this.h = host }

  /** The issue's ⋯: "Escrever o workflow" while there are no rules, and "Aplicar um workflow…". */
  issueRows(): ActMenuRow[] {
    const none = rulesOf(this.h.doc() ?? { workflow: [] }).length === 0
    return [
      ...(none ? [{ id: 'issues.wf-write', icon: 'pencil-simple', label: 'Escrever o workflow', run: () => { this.h.write() } }] : []),
      { id: 'issues.wf-apply', icon: 'checks', label: 'Aplicar um workflow…', run: () => { void this.apply() }, disabled: this.busy },
    ]
  }

  /** The section's ⋯. */
  sectionRows(): ActMenuRow[] {
    const none = rulesOf(this.h.doc() ?? { workflow: [] }).length === 0
    return [
      { id: 'issues.wf-edit', icon: 'pencil-simple', label: 'Editar o workflow', run: () => { this.h.write() } },
      { id: 'issues.wf-apply-shared', icon: 'checks', label: 'Aplicar um compartilhado…', run: () => { void this.apply() }, disabled: this.busy },
      { id: 'issues.wf-save', icon: 'floppy-disk', label: 'Salvar como compartilhado…', run: () => { void this.save() }, disabled: this.busy || none },
    ]
  }

  /** Writes the rules of the person's text. Rejects with the daemon's sentence (the field shows it). */
  async write(text: string): Promise<void> {
    await this.h.client.workflowSet(this.h.issue, text)
  }

  private fail(e: unknown): void {
    if (!this.h.disposed()) this.h.note(e instanceof Error ? e.message : String(e))
  }

  /** The shared workflows by name, with how many rules each has; asked when the picker opens. */
  private sharedItems = async (): Promise<readonly PickItem<SharedInfo>[]> => {
    try {
      return (await this.h.client.workflowList()).map((w) => ({ value: w, label: w.name, detail: sharedDetail(w), icon: 'checks' }))
    } catch (e) {
      this.fail(e)
      return []
    }
  }

  /** Picks a shared workflow and puts its rules in the issue; with rules already there, asks Trocar or Juntar first. */
  async apply(): Promise<void> {
    if (this.busy || this.h.disposed()) return
    this.h.note(undefined)
    const w = await this.h.pick<SharedInfo>({
      title: 'Aplicar um workflow', placeholder: 'Escolha um workflow compartilhado', items: this.sharedItems,
      emptyText: 'Nenhum workflow compartilhado ainda. Escreva as regras da issue e use "Salvar como compartilhado…".',
    })
    if (w === undefined || this.h.disposed()) return
    this.busy = true
    try {
      const have = rulesOf(this.h.doc() ?? { workflow: [] }).map((r) => r.text)
      let merge = false
      if (have.length > 0) {
        const model = (await this.h.client.workflowRead(w.id)).data?.workflow
        if (model === undefined) throw new Error(`O tetherd não devolveu as regras do workflow ${w.name}; abra o menu e tente de novo.`)
        const ask = applyAsk(have, model.rules)
        if (ask.kind === 'same') { this.h.say(SAME_NOTE); return }
        if (ask.kind === 'ask') {
          const choice = await this.h.pick<'replace' | 'merge'>({
            title: askTitle(ask.have), placeholder: 'Trocar ou juntar', emptyText: '',
            items: [
              { value: 'replace', label: 'Trocar', detail: replaceHint(ask.take, w.name), icon: 'swap' },
              ...(ask.merge ? [{ value: 'merge' as const, label: 'Juntar', detail: mergeHint(ask.missing, ask.have), icon: 'plus' }] : []),
            ],
          })
          if (choice === undefined || this.h.disposed()) return
          merge = choice === 'merge'
        }
      }
      const done = await this.h.client.workflowApply(this.h.issue, w.id, merge)
      if (done.data?.unchanged === true) this.h.say(SAME_NOTE)
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy = false
    }
  }

  /** Asks the name (the issue's title is the one offered) and saves the rules as a shared workflow; the issue then follows it. A name that is taken is said, and nothing is saved. */
  async save(): Promise<void> {
    const doc = this.h.doc()
    if (this.busy || !doc || this.h.disposed()) return
    this.h.note(undefined)
    const offered = saveName(doc.summary.title)
    const name = await this.h.pick<string>({
      title: 'Salvar como workflow compartilhado', placeholder: 'Nome do workflow', emptyText: 'Digite o nome do workflow.', items: [],
      ...(offered === '' ? {} : { featured: { value: offered, label: `Salvar como “${offered}”`, icon: 'floppy-disk' } }),
      create: (q) => { const t = q.trim(); return t === '' || t === offered ? undefined : { value: t, label: `Salvar como “${t}”`, icon: 'floppy-disk' } },
    })
    if (name === undefined || this.h.disposed()) return
    this.busy = true
    try {
      await this.h.client.workflowSave(this.h.issue, name)
      this.h.say(`Workflow salvo como “${name}”. A issue passa a segui-lo como modelo.`)
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy = false
    }
  }
}
