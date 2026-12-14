// The gestures of the issue's workflow: write the rules, apply a shared workflow (asking first when the issue already has rules), save
// the rules as a shared workflow. Pure of the DOM: the section's field and the tab's notes are the host's. The shared list is asked
// only when the picker that shows it opens (never at rest, never on a timer); every refusal goes to the header's line in the daemon's
// own words, which say the cause and what to do.
import type { PickItem, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { IssueDocument } from '../schema.ts'
import type { ActMenuRow } from './acts.ts'
import type { IssuesClient } from './client.ts'
import { issueTitled } from '../words.ts'
import { APPLY_EMPTY, issueChoice } from './swf-rules.ts'
import { applyAsk, askTitle, mergeHint, replaceHint, rulesOf, SAME_NOTE, saveName, sharedDetail, type SharedInfo } from './wf-rules.ts'

/** The last row of the apply pick: opens the list of the shared workflows. */
export const SEE_ALL = 'see-all' as const
const SEE_ALL_ITEM: PickItem<typeof SEE_ALL> = { value: SEE_ALL, label: 'Ver todos', icon: 'arrow-square-out' }

/** What putting a shared workflow in an issue asks of the screen. */
export interface ApplyPorts {
  client: Pick<IssuesClient, 'workflowApply' | 'workflowRead'>
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  say(text: string): void
  disposed(): boolean
}

/**
 * Puts the rules of the shared workflow `w` in `issue`, whose rules now are `have`: an issue with none takes them at once, the same
 * rules need no act, and otherwise the person chooses Trocar or Juntar first (the one question the issue's own screen asks too).
 * Rejects with the daemon's sentence; the caller says it where it can. Answers what happened: `done`, `same` (nothing to change, said) or `cancelled`.
 */
export async function applyShared(p: ApplyPorts, issue: string, have: readonly string[], w: Pick<SharedInfo, 'id' | 'name'>): Promise<'done' | 'same' | 'cancelled'> {
  let merge = false
  if (have.length > 0) {
    const model = (await p.client.workflowRead(w.id)).data?.workflow
    if (model === undefined) throw new Error(`O tetherd não devolveu as regras do workflow ${w.name}; abra o menu e tente de novo.`)
    const ask = applyAsk(have, model.rules)
    if (ask.kind === 'same') { p.say(SAME_NOTE); return 'same' }
    if (ask.kind === 'ask') {
      const choice = await p.pick<'replace' | 'merge'>({
        title: askTitle(ask.have), placeholder: 'Trocar ou juntar', emptyText: '',
        items: [
          { value: 'replace', label: 'Trocar', detail: replaceHint(ask.take, w.name), icon: 'swap' },
          ...(ask.merge ? [{ value: 'merge' as const, label: 'Juntar', detail: mergeHint(ask.missing, ask.have), icon: 'plus' }] : []),
        ],
      })
      if (choice === undefined || p.disposed()) return 'cancelled'
      merge = choice === 'merge'
    }
  }
  const done = await p.client.workflowApply(issue, w.id, merge)
  if (done.data?.unchanged === true) { p.say(SAME_NOTE); return 'same' }
  return 'done'
}

/** What "Aplicar" on a shared workflow asks of the screen (the tab's and the pad's are the same gesture). */
export interface ApplyPickPorts extends ApplyPorts {
  client: Pick<IssuesClient, 'workflowApply' | 'workflowRead' | 'list' | 'readOnce'>
}

/**
 * Picks an open issue and puts the rules of `w` in it (an issue that has rules gets the Trocar / Juntar question first), then says it was done.
 * Rejects with the daemon's sentence; the caller says it where it can.
 */
export async function applyPicked(p: ApplyPickPorts, w: Pick<SharedInfo, 'id' | 'name'>): Promise<void> {
  const page = await p.client.list({ limit: 50 })
  const issue = await p.pick<string>({
    title: `Aplicar “${w.name}” em qual issue?`, placeholder: 'Escolha uma issue', emptyText: APPLY_EMPTY,
    items: page.issues.map((s) => ({ ...issueChoice(s), icon: 'flag' })),
  })
  if (issue === undefined || p.disposed()) return
  const have = ((await p.client.readOnce(issue)).workflow ?? []).map((r) => r.text)
  const found = page.issues.find((s) => s.id === issue)
  const title = found ? issueTitled(found) : issue
  const result = await applyShared(p, issue, have, w)
  if (result === 'done') p.say(`Workflow “${w.name}” aplicado em “${title}”.`)
}

export interface WfActsHost {
  issue: string
  doc(): IssueDocument | undefined
  client: Pick<IssuesClient, 'workflowSet' | 'workflowApply' | 'workflowSave' | 'workflowList' | 'workflowRead'>
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** A passing notice. */
  say(text: string): void
  /** The header's line for what was refused; undefined takes it away. */
  note(text: string | undefined): void
  /** Opens the list tab of the shared workflows ("Ver todos"). */
  openAll(): void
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

  /** Picks a shared workflow and puts its rules in the issue; with rules already there, asks Trocar or Juntar first. The last row of the pick, "Ver todos", opens the list tab. */
  async apply(): Promise<void> {
    if (this.busy || this.h.disposed()) return
    this.h.note(undefined)
    const picked = await this.h.pick<SharedInfo | typeof SEE_ALL>({
      title: 'Aplicar um workflow', placeholder: 'Escolha um workflow compartilhado', items: async () => [...await this.sharedItems(), SEE_ALL_ITEM],
      emptyText: 'Nenhum workflow compartilhado ainda. Escreva as regras da issue e use "Salvar como compartilhado…".',
    })
    if (picked === undefined || this.h.disposed()) return
    if (picked === SEE_ALL) { this.h.openAll(); return }
    const w = picked
    this.busy = true
    try {
      await applyShared(this.h, this.h.issue, rulesOf(this.h.doc() ?? { workflow: [] }).map((r) => r.text), w)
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
