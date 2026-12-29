// The effort's code (Código): one line per repository (`tether · agent/x → develop · 2 à frente · sem push · worktree limpo`).
// A click on the line unfolds it: the subjects of the commits ahead, where the branch is open, and the gestures (a terminal there,
// the branch name copied, the pull request, change branch/delivery/PR in place, take the repository out). "+ Repositório" asks the
// folder and the branch in place. What git says is read when the pane opens, when the section is unfolded and when the person asks
// (the reload button reads again); never on a clock. Every change is the daemon's own request (`code_add`, `code_set`,
// `code_remove`) and a refusal shows in the section. Nothing here touches git.
import { offers } from '../../../app/renderer/afar-offer.ts'
import type { CodeRef } from '../code-rules.ts'
import { placeText } from '../code-rules.ts'
import {
  addArgs, addMissing, alignStates, codeBits, codeHead, prHref, removeArgs, setArgs, terminalFolder,
  type CodeState,
} from './code-rules.ts'
import { el, reconcile } from './dom.ts'
import { PLACES, type EffortActs, type EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
import type { Part } from './effort-work.ts'
import { glyph, type GlyphName } from './glyphs.ts'

export interface CodeDeps {
  acts: EffortActs
  /** What git says of the effort's repositories now (`fresh`: read again). */
  read(effort: string, fresh: boolean): Promise<CodeState[]>
  /** A terminal in a folder; the words of a refusal, or undefined when it opened. */
  openTerminal?(cwd: string): Promise<string | undefined>
  copy?(text: string): void
  openExternal?(url: string): void
  /** The folder picker; null when cancelled. */
  pickFolder?(): Promise<string | null>
  /** The states after each reading (the header's reminder at "Concluir"). */
  onStates?(states: readonly CodeState[] | undefined): void
}

export interface CodeSnapshot {
  count: number
  empty: string
  rows: Array<{ line: string; expanded: boolean; subjects: string[]; where: string; pr: string; actions: string[]; editing: boolean }>
  note: string
  adding: boolean
  folded: boolean
}

export interface Code {
  section: Section
  update(r: EffortRead): void
  snapshot(): CodeSnapshot
  dispose(): void
}

const words = (e: unknown): string => (e as Error | undefined)?.message || 'Não foi possível fazer isso.'

interface EditTyped { branch: string; delivery: string; pr: string }
/** A repository's change being written, and the repository it was written over. */
interface EditValue { over: CodeRef; typed: EditTyped }
/** `sig` is the row's while its form is there: each form its own. */
interface Edit { over: CodeRef; box: HTMLElement; sig: string; busy: boolean; typed(): EditTyped }

interface AddTyped { folder: string; branch: string; delivery: string }
interface Adding { busy: boolean; typed(): AddTyped }

const EDIT = 'code:'
const ADD = 'code-add'
const textOf = (...said: string[]): string => said.map(s => s.trim()).filter(s => s !== '').join('\n')

export function createCode(deps: CodeDeps): Code {
  const { work } = deps.acts
  const section = createSection(PLACES.code,'Código', 'os repositórios e ramos do trabalho')
  const reload = el('button', 'ef-btn ef-cd-reload')
  reload.type = 'button'
  reload.title = 'Ler o git de novo'
  reload.setAttribute('aria-label', 'Ler o git de novo')
  reload.append(glyph('arrows-clockwise'))
  const addBtn = el('button', 'ef-btn ef-cd-add')
  addBtn.type = 'button'
  addBtn.append(glyph('plus'), document.createTextNode('Repositório'))
  const changes = offers('efforts.code')
  section.actions.append(reload, ...(changes ? [addBtn] : []))

  const form = el('form', 'ef-cd-form')
  form.hidden = true
  const list = el('div', 'ef-cd-list')
  const empty = el('p', 'ef-mut ef-cd-empty', 'sem código ligado')
  const note = el('p', 'ef-at-note ef-cd-note')
  note.hidden = true
  note.setAttribute('role', 'status')
  section.body.append(form, list, empty, note)

  let cur: EffortRead | undefined
  let refs: CodeRef[] = []
  let refsSig = ''
  let states: CodeState[] | undefined
  let disposed = false
  let reading = 0
  const open = new Set<string>()
  /** The row being changed in place. */
  let editing: Edit | undefined
  let edits = 0
  let adding: Adding | undefined

  const keyOf = (c: CodeRef): string => `${placeText(c.repo)}\u0000${c.branch}`
  const say = (text: string | undefined): void => { note.hidden = text === undefined; note.textContent = text ?? '' }

  // ---- reading ----------------------------------------------------------------------------------
  const read = async (fresh: boolean): Promise<void> => {
    if (!cur || disposed) return
    const effort = cur.effort.id
    if (refs.length === 0) { states = []; deps.onStates?.(states); paint(); return }
    const turn = ++reading
    reload.disabled = true
    try {
      const got = await deps.read(effort, fresh)
      if (disposed || turn !== reading || cur?.effort.id !== effort) return
      states = got
      say(undefined)
      deps.onStates?.(got)
    } catch (e) {
      if (!disposed && turn === reading) say(words(e))
    } finally {
      if (turn === reading) reload.disabled = false
    }
    if (!disposed) paint()
  }
  reload.addEventListener('click', () => { void read(true) })
  // The fold toggle of the frame runs first: when this one runs the section already says its new state.
  section.element.querySelector('.ef-ep-doc-fold')?.addEventListener('click', () => { if (section.isOpen()) void read(false) })

  // ---- the gestures -----------------------------------------------------------------------------
  const refuse = async (run: () => Promise<unknown>): Promise<boolean> => {
    try { await run(); say(undefined); return true } catch (e) { say(words(e)); return false }
  }

  const button = (text: string, icon: GlyphName, act: string, run: () => void): HTMLButtonElement => {
    const b = el('button', 'ef-btn ef-cd-act')
    b.type = 'button'
    b.dataset.act = act
    b.append(glyph(icon), document.createTextNode(text))
    b.addEventListener('click', run)
    return b
  }

  const field = (label: string, value: string, placeholder: string, key: string): { wrap: HTMLElement; input: HTMLInputElement } => {
    const wrap = el('label', 'ef-field')
    const input = el('input', 'ef-input')
    input.type = 'text'
    input.value = value
    input.placeholder = placeholder
    input.dataset.field = key
    wrap.append(el('span', 'ef-field-k', label), input)
    return { wrap, input }
  }

  /** A repository is never in an id: each one changed here has a number instead. */
  const numbers = new Map<string, number>()
  const editPart = (c: CodeRef, typed: EditTyped): Part[] => {
    if (!setArgs('', c, typed)) return []
    const key = keyOf(c)
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1)
    return [{ field: `${EDIT}${numbers.get(key)}`, label: 'mudança de código não salva', text: textOf(typed.branch, typed.delivery, typed.pr), value: { over: c, typed } satisfies EditValue }]
  }

  /** The change of a row starts (`typed`: with what had been written, over `c`); what was written in another row's waits. */
  const startEdit = (c: CodeRef, typed?: EditTyped): void => {
    const other = editing
    if (other && !other.busy) for (const p of editPart(other.over, other.typed())) work.keep(p)
    const box = el('form', 'ef-cd-edit')
    const b = field('Ramo do trabalho', typed?.branch ?? c.branch, 'agent/…', 'branch')
    const d = field('Ramo de entrega', typed?.delivery ?? c.delivery ?? '', 'vazio = o padrão do repositório', 'delivery')
    const p = field('Pedido de mesclagem', typed?.pr ?? c.pr ?? '', 'endereço (opcional)', 'pr')
    const save = el('button', 'ef-btn solid', 'Salvar')
    save.type = 'submit'
    const cancel = el('button', 'ef-btn', 'Cancelar')
    cancel.type = 'button'
    const acts = el('div', 'ef-actions')
    acts.append(cancel, save)
    box.append(b.wrap, d.wrap, p.wrap, acts)
    const mine: Edit = { over: c, box, sig: `editing ${++edits}`, busy: false, typed: () => ({ branch: b.input.value, delivery: d.input.value, pr: p.input.value }) }
    const setBusy = (on: boolean): void => {
      mine.busy = save.disabled = cancel.disabled = on
      for (const f of [b, d, p]) f.input.readOnly = on
    }
    const dismiss = (): void => { if (!mine.busy) { editing = undefined; paint() } }
    cancel.addEventListener('click', dismiss)
    box.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); dismiss() } })
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      if (!cur || mine.busy) return
      const args = setArgs(cur.effort.id, c, mine.typed())
      if (!args) { dismiss(); return }
      setBusy(true)
      void work.run('code-set', 'mudança de código sendo salva', async () => {
        const ok = await refuse(() => deps.acts.request('code_set', args))
        setBusy(false)
        if (ok) { if (editing === mine) editing = undefined; void read(false) }
        // Its row went away meanwhile: what was refused waits in the pane's box.
        else if (editing !== mine) for (const part of editPart(c, mine.typed())) work.keep(part)
      })
    })
    editing = mine
    open.add(keyOf(c))
    paint()
    if (!typed) queueMicrotask(() => b.input.focus())
  }

  const buildRow = (item: { c: CodeRef; state: CodeState; read: boolean }): HTMLElement => {
    const { c, state } = item
    const key = keyOf(c)
    const row = el('div', 'ef-cd-row')
    row.dataset.repo = placeText(c.repo)
    row.dataset.branch = c.branch
    const isOpen = open.has(key)
    row.classList.toggle('open', isOpen)
    const head = el('div', 'ef-cd-head')
    const toggle = el('button', 'ef-cd-line')
    toggle.type = 'button'
    toggle.setAttribute('aria-expanded', String(isOpen))
    toggle.append(glyph('caret-down'), el('span', 'ef-cd-h', codeHead(state)))
    const bits = item.read ? codeBits(state) : ['lendo…']
    for (const bit of bits) {
      const merged = /^no /.test(bit)
      const warn = bit === 'sem push' || bit === 'ramo sumiu' || bit === 'ramo de entrega sumiu' || bit === 'não está nesta máquina' || /alteraç/.test(bit)
      toggle.append(el('span', 'ef-cd-sep', ' · '), el('span', `ef-cd-bit${merged ? ' done' : ''}${warn ? ' warn' : ''}`, bit))
    }
    toggle.addEventListener('click', () => {
      if (open.has(key)) open.delete(key); else open.add(key)
      paint()
    })
    head.append(toggle)
    const href = prHref(c.pr)
    if (c.pr) {
      const pr = el('a', 'ef-cd-pr', 'PR')
      pr.title = c.pr
      if (href) {
        pr.href = href
        pr.addEventListener('click', ev => { ev.preventDefault(); deps.openExternal?.(href) })
      }
      head.append(pr)
    }
    row.append(head)
    if (!isOpen) return row

    const detail = el('div', 'ef-cd-detail')
    const subjects = state.subjects ?? []
    if (subjects.length > 0) {
      const ul = el('ul', 'ef-cd-subjects')
      for (const s of subjects) ul.append(el('li', '', s))
      detail.append(ul)
      const more = (state.ahead ?? 0) - subjects.length
      if (more > 0) detail.append(el('p', 'ef-mut ef-cd-more', `e mais ${more}`))
    }
    const where = state.worktree?.path ?? state.path
    if (where) detail.append(el('p', 'ef-mut ef-cd-where', `${state.worktree ? 'worktree' : 'repositório'}: ${where}`))
    if (editing && keyOf(editing.over) === key) { detail.append(editing.box); row.append(detail); return row }
    const acts = el('div', 'ef-cd-acts')
    const folder = terminalFolder(state)
    if (folder && deps.openTerminal) {
      acts.append(button('Abrir terminal', 'terminal-window', 'terminal', () => {
        void deps.openTerminal?.(folder).then(refusal => { if (refusal) say(refusal) })
      }))
    }
    acts.append(button('Copiar ramo', 'copy', 'copy', () => { deps.copy?.(c.branch) }))
    if (href) acts.append(button('Abrir PR', 'arrow-square-out', 'pr', () => { deps.openExternal?.(href) }))
    if (changes) acts.append(button('Trocar…', 'pencil-simple', 'edit', () => { startEdit(c) }))
    if (changes) acts.append(button('Tirar', 'trash', 'remove', () => {
      if (!cur) return
      void work.run('change', 'mudança em andamento', () => refuse(() => deps.acts.request('code_remove', removeArgs(cur!.effort.id, c)))).then(ok => { if (ok) open.delete(key) })
    }))
    detail.append(acts)
    row.append(detail)
    return row
  }

  // ---- "+ Repositório" --------------------------------------------------------------------------
  const closeForm = (): void => { adding = undefined; form.hidden = true; form.replaceChildren(); addBtn.focus() }
  /** `typed`: what had been written; the focus stays where it is then. */
  const openForm = (typed?: AddTyped): void => {
    form.hidden = false
    const folder = field('Pasta do repositório', typed?.folder ?? '', 'C:\\…\\repositório', 'folder')
    const pick = el('button', 'ef-btn ef-cd-pick')
    pick.type = 'button'
    pick.append(glyph('folder-open'), document.createTextNode('Escolher…'))
    pick.hidden = deps.pickFolder === undefined
    const row = el('div', 'ef-cd-folder')
    row.append(folder.wrap, pick)
    const branch = field('Ramo do trabalho', typed?.branch ?? '', 'agent/…', 'branch')
    const delivery = field('Ramo de entrega (opcional)', typed?.delivery ?? '', 'vazio = o padrão do repositório', 'delivery')
    const err = el('p', 'ef-err')
    err.setAttribute('role', 'alert')
    err.hidden = true
    const cancel = el('button', 'ef-btn', 'Cancelar')
    cancel.type = 'button'
    const ok = el('button', 'ef-btn solid', 'Adicionar')
    ok.type = 'submit'
    const acts = el('div', 'ef-actions')
    acts.append(cancel, ok)
    form.replaceChildren(row, branch.wrap, delivery.wrap, err, acts)
    const fail = (t: string): void => { err.textContent = t; err.hidden = false }
    const mine: Adding = { busy: false, typed: () => ({ folder: folder.input.value, branch: branch.input.value, delivery: delivery.input.value }) }
    adding = mine
    const setBusy = (on: boolean): void => {
      mine.busy = ok.disabled = cancel.disabled = pick.disabled = on
      for (const f of [folder, branch, delivery]) f.input.readOnly = on
    }
    // The folder tells the branch it is on: it fills the field unless the person has typed there. Not a repository: nothing, no error.
    let own = false
    let probing = 0
    branch.input.addEventListener('input', () => { own = true })
    const suggest = (): void => {
      const path = folder.input.value.trim()
      const turn = ++probing
      if (path === '') return
      deps.acts.request('code_probe', { path }).then(x => {
        const r = x as { repo: boolean; branch?: string }
        if (turn === probing && !own && !mine.busy && r.branch && branch.input.value === '') branch.input.value = r.branch
      }, () => { /* a suggestion only: no answer, no branch */ })
    }
    folder.input.addEventListener('change', suggest)
    pick.addEventListener('click', () => {
      const choose = deps.pickFolder
      if (!choose) return
      void work.run('folder', 'escolha de pasta em andamento', async () => {
        let p: Awaited<ReturnType<typeof choose>>
        try { p = await choose() } catch (e) { fail(words(e)); return }
        if (!p || mine.busy || adding !== mine) return
        folder.input.value = p
        suggest()
        branch.input.focus()
      })
    })
    cancel.addEventListener('click', dismissForm)
    form.onkeydown = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); dismissForm() } }
    form.onsubmit = ev => {
      ev.preventDefault()
      if (!cur || mine.busy) return
      const missing = addMissing(folder.input.value, branch.input.value)
      if (missing) { fail(missing); return }
      const args = addArgs(cur.effort.id, folder.input.value, branch.input.value, delivery.input.value)!
      setBusy(true)
      void work.run('code-add', 'repositório sendo acrescentado', async () => {
        try { await deps.acts.request('code_add', args) } catch (e) { setBusy(false); fail(words(e)); return }
        closeForm()
        void read(false)
      })
    }
    if (!typed) folder.input.focus()
  }
  const dismissForm = (): void => { if (!adding?.busy) closeForm() }
  addBtn.addEventListener('click', () => { if (adding) dismissForm(); else openForm() })

  const addPart = (): Part[] => {
    if (!adding || adding.busy) return []
    const typed = adding.typed()
    const text = textOf(typed.folder, typed.branch, typed.delivery)
    return text === '' ? [] : [{ field: ADD, label: 'repositório não acrescentado', text, value: typed }]
  }
  work.add({
    parts: () => [...(editing && !editing.busy ? editPart(editing.over, editing.typed()) : []), ...addPart()],
    put: (part, byHand) => {
      if (part.field === ADD) {
        if (adding && (adding.busy || addPart().length > 0)) return false
        openForm(part.value as AddTyped)
        return true
      }
      if (!part.field.startsWith(EDIT)) return false
      const { over, typed } = part.value as EditValue
      const c = refs.find(r => keyOf(r) === keyOf(over))
      if (!c || (editing && (editing.busy || editPart(editing.over, editing.typed()).length > 0))) return false
      if ((c.delivery !== over.delivery || c.pr !== over.pr) && !byHand) return false
      // A field she did not change is as it is now, not as it was.
      const still = (text: string, was = '', now = ''): string => (text.trim() === was ? now : text)
      startEdit(c, { branch: typed.branch, delivery: still(typed.delivery, over.delivery, c.delivery), pr: still(typed.pr, over.pr, c.pr) })
      return true
    },
  })

  // ---- painting ---------------------------------------------------------------------------------
  function paint(): void {
    section.setCount(refs.length === 0 ? undefined : refs.length)
    const items = alignStates(refs, states).map((a, i) => ({ c: refs[i]!, ...a }))
    empty.hidden = refs.length > 0
    list.hidden = refs.length === 0
    const sig = (it: (typeof items)[number]): string => {
      const key = keyOf(it.c)
      // A row being edited is not rebuilt under the person's hands.
      if (editing && keyOf(editing.over) === key) return editing.sig
      return [open.has(key), it.read, JSON.stringify(it.state)].join('|')
    }
    reconcile(list, items, it => keyOf(it.c), sig, buildRow)
  }

  return {
    section,
    update(r) {
      const other = cur !== undefined && cur.effort.id !== r.effort.id
      const first = cur === undefined
      cur = r
      refs = r.effort.code ?? []
      const sig = JSON.stringify(refs)
      const changed = sig !== refsSig
      refsSig = sig
      if (other) { states = undefined; open.clear(); editing = undefined }
      if (editing && !refs.some(c => keyOf(c) === keyOf(editing!.over))) {
        if (!editing.busy) for (const p of editPart(editing.over, editing.typed())) work.keep(p)
        editing = undefined
      }
      paint()
      if (first || other || changed) void read(false)
    },
    snapshot() {
      return {
        count: refs.length,
        empty: empty.hidden ? '' : (empty.textContent ?? ''),
        rows: Array.from(list.querySelectorAll<HTMLElement>('.ef-cd-row')).map(r => ({
          line: r.querySelector('.ef-cd-line')?.textContent ?? '',
          expanded: r.classList.contains('open'),
          subjects: Array.from(r.querySelectorAll('.ef-cd-subjects li')).map(x => x.textContent ?? ''),
          where: r.querySelector('.ef-cd-where')?.textContent ?? '',
          pr: r.querySelector<HTMLAnchorElement>('.ef-cd-pr')?.title ?? '',
          actions: Array.from(r.querySelectorAll<HTMLElement>('.ef-cd-act')).map(b => b.dataset.act ?? ''),
          editing: r.querySelector('.ef-cd-edit') !== null,
        })),
        note: note.hidden ? '' : (note.textContent ?? ''),
        adding: adding !== undefined,
        folded: !section.isOpen(),
      }
    },
    dispose() { disposed = true },
  }
}
