// "Em uso" of a workflow opened inside the pad: the open issues that follow it (title, state, owner), what each copy changed against the
// model with "Trazer para o modelo", and the closed ones as a link to the pad's closed view. Read from the daemon's `uses` only when the
// workflow is open in sight (never for a list); an event of an issue that follows it, or of the workflow, marks it old and a reading
// is made when it is in sight, one at a time. Hidden, it only marks. No timer, no polling.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { issueNo } from '../words.ts'
import type { IssuesClient, WorkflowUse, WorkflowUses as UsesAnswer } from './client.ts'
import { canBring, changeSay, closedLink, stageWord, useHead, useOrder } from './pad-wf-rules.ts'

export interface UsesDeps {
  client: Pick<IssuesClient, 'workflowUses' | 'workflowBring' | 'onSeen' | 'onWorkflowsChanged'>
  openIssue(id: string): void
  /** The pad's closed view, filtered by this workflow. */
  openClosed(workflow: string): void
  say(text: string): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e))

interface UseRow extends HTMLElement { _sig?: string }

export class WorkflowUses {
  readonly element = el('section', 'ip-uses')
  private readonly id: string
  private readonly deps: UsesDeps
  private readonly head = el('h3', 'ip-uh')
  private readonly note = el('p', 'ip-un')
  private readonly list = el('div', 'ip-ul')
  private readonly closedLink = el('button', 'ip-lnk ip-ucl')
  private readonly subs: IDisposable[] = []
  private visible = false
  private old = true
  private loading = false
  private disposed = false
  private busy = false
  private data: UsesAnswer | undefined
  private failed: string | undefined
  private readonly rows = new Map<string, UseRow>()
  private sig = ''
  /** The order the list opened with: a line that is resolved does not leave from under the mouse. */
  private order: string[] | undefined

  readonly stats = { reads: 0, built: 0, bound: 0 }

  constructor(id: string, deps: UsesDeps) {
    this.id = id
    this.deps = deps
    this.closedLink.type = 'button'
    this.closedLink.dataset.a = 'uclosed'
    this.element.append(this.head, this.note, this.list, this.closedLink)
    this.element.addEventListener('click', this.onClick)
    this.subs.push(
      deps.client.onWorkflowsChanged(() => { this.mark() }),
      deps.client.onSeen((issue, s) => { if (this.rows.has(issue) || s?.wfFrom?.includes(id)) this.mark() }),
    )
    this.paint()
  }

  setVisible(v: boolean): void {
    if (this.visible === v || this.disposed) return
    this.visible = v
    if (v && this.old) void this.load()
  }

  private mark(): void {
    if (this.disposed) return
    this.old = true
    if (this.visible) void this.load()
  }

  private async load(): Promise<void> {
    if (this.loading) return
    this.loading = true
    this.old = false
    this.stats.reads++
    try {
      this.data = await this.deps.client.workflowUses(this.id)
      this.failed = undefined
    } catch (e) {
      if (this.disposed) return
      this.failed = said(e)
      this.old = true
    } finally {
      this.loading = false
    }
    if (this.disposed) return
    this.paint()
    // Something came while the reading was out: one more, never several at once.
    if (this.old && this.visible && this.failed === undefined) void this.load()
  }

  private paint(): void {
    const d = this.data
    if (!d) {
      this.head.textContent = 'Em uso'
      this.note.textContent = this.failed ?? 'Lendo quem usa…'
      this.note.hidden = false
      this.closedLink.hidden = true
      return
    }
    const open = this.sorted(d.open)
    this.head.replaceChildren(document.createTextNode('Em uso'), ...(open.length > 0 ? [el('span', 'ip-dim', ` ${useHead(open.length)}`)] : []))
    const note = open.length === 0
      ? `${useHead(0)}${d.closed === 0 ? ' Ao aplicar, a issue leva uma cópia.' : ''}`
      : `${open.length === 1 ? 'Ela tem a sua cópia: mudar aqui não mexe nela.' : 'Cada uma tem a sua cópia: mudar aqui não mexe nelas.'}`
    this.note.hidden = false
    if (this.note.textContent !== note) this.note.textContent = note
    const keep = new Set<string>()
    const els: HTMLElement[] = []
    for (const u of open) {
      keep.add(u.id)
      let row = this.rows.get(u.id)
      if (!row) { row = this.build(u.id); this.rows.set(u.id, row) }
      this.bind(row, u)
      els.push(row)
    }
    for (const [id, row] of this.rows) if (!keep.has(id)) { row.remove(); this.rows.delete(id) }
    const cur = this.list.children
    let same = cur.length === els.length
    if (same) for (let i = 0; i < els.length; i++) if (cur[i] !== els[i]) { same = false; break }
    if (!same) this.list.replaceChildren(...els)
    const link = closedLink(open.length, d.closed)
    this.closedLink.hidden = link === ''
    if (link !== '' && this.closedLink.textContent !== link) this.closedLink.textContent = link
    this.closedLink.title = 'Ver as fechadas que usaram este'
  }

  /** The changed ones first, in the order they had when the section opened. */
  private sorted(open: readonly WorkflowUse[]): WorkflowUse[] {
    const first = useOrder(open)
    if (this.order === undefined) { this.order = first.map((u) => u.id); return first }
    const at = (id: string): number => { const i = this.order!.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i }
    const out = [...open].sort((a, b) => at(a.id) - at(b.id))
    for (const u of out) if (!this.order.includes(u.id)) this.order.push(u.id)
    return out
  }

  private build(id: string): UseRow {
    const r = el('div', 'ip-use') as UseRow
    r.dataset.id = id
    const main = el('button', 'ip-um')
    main.type = 'button'
    main.dataset.a = 'uopen'
    main.append(el('span', 'ip-ut'), el('span', 'ip-us'), el('span', 'ip-ud'))
    const acts = el('span', 'ip-wacts')
    const bring = el('button', 'ip-ic tx', 'Trazer para o modelo')
    bring.type = 'button'
    bring.dataset.a = 'ubring'
    bring.title = 'Põe e tira no modelo o que mudou nesta cópia'
    bring.tabIndex = -1
    acts.append(bring)
    r.append(main, acts)
    this.stats.built++
    return r
  }

  private bind(r: UseRow, u: WorkflowUse): void {
    const bring = canBring(u)
    const say = changeSay(u)
    const sig = [u.number, u.title, u.stage, u.ownerName ?? '', say, bring, this.busy].join('\u0001')
    if (r._sig === sig) return
    r._sig = sig
    this.stats.bound++
    const [main, acts] = Array.from(r.children) as HTMLElement[]
    const [t, s, d] = Array.from(main!.children) as HTMLElement[]
    t!.replaceChildren(el('span', 'ip-no', issueNo(u.number)), document.createTextNode(` ${u.title}`))
    s!.replaceChildren(el('b', `ip-st ${u.stage}`, stageWord(u.stage)), document.createTextNode(u.ownerName ? ` ${u.ownerName}` : ''))
    d!.hidden = say === ''
    d!.textContent = say
    r.classList.toggle('changed', say !== '')
    acts!.hidden = !bring
    const b = acts!.firstElementChild as HTMLButtonElement
    b.disabled = this.busy
  }

  private readonly onClick = (e: MouseEvent): void => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-a]')
    if (!t) return
    const id = t.closest<HTMLElement>('.ip-use')?.dataset.id
    switch (t.dataset.a) {
      case 'uopen': if (id) this.deps.openIssue(id); break
      case 'ubring': if (id) void this.bring(id); break
      case 'uclosed': this.deps.openClosed(this.id); break
    }
  }

  /** Puts what the copy added and took in the model; the answer is the daemon's own words, said once. */
  private async bring(issue: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.touchAll()
    try {
      const done = await this.deps.client.workflowBring(issue)
      this.deps.say(done.text ?? 'A mudança da cópia entrou no modelo.')
    } catch (e) {
      this.deps.say(said(e))
    } finally {
      this.busy = false
      this.touchAll()
      this.mark()
    }
  }

  private touchAll(): void { for (const r of this.rows.values()) r._sig = undefined; if (this.data) this.paint() }

  /** The first row's button, for the keyboard. */
  focus(): void { this.list.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }) }

  view(): { open: string[]; closed: number; changed: string[]; bring: string[]; reads: number; text: string } {
    return {
      open: [...this.list.querySelectorAll<HTMLElement>('.ip-use')].map((r) => r.dataset.id ?? ''),
      closed: this.data?.closed ?? 0,
      changed: [...this.list.querySelectorAll<HTMLElement>('.ip-use.changed')].map((r) => r.dataset.id ?? ''),
      bring: [...this.list.querySelectorAll<HTMLElement>('.ip-use')].filter((r) => !(r.children[1] as HTMLElement).hidden).map((r) => r.dataset.id ?? ''),
      reads: this.stats.reads, text: this.element.textContent ?? '',
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.element.removeEventListener('click', this.onClick)
    for (const s of this.subs) s.dispose()
    this.subs.length = 0
    this.rows.clear()
    this.element.remove()
  }
}
