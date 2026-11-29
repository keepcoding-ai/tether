// The effort's code (Código): one line per repository (`tether · agent/x → develop · 2 à frente · sem push · worktree limpo`).
// A click on the line unfolds it: the subjects of the commits ahead, where the branch is open, and the gestures (a terminal there,
// the branch name copied, the pull request, change branch/delivery/PR in place, take the repository out). "+ Repositório" asks the
// folder and the branch in place. What git says is read when the pane opens, when the section is unfolded and when the person asks
// (the reload button reads again); never on a clock. Every change is the daemon's own request (`code_add`, `code_set`,
// `code_remove`) and a refusal shows in the section. Nothing here touches git.
import type { CodeRef } from '../code-rules.ts'
import { placeText } from '../code-rules.ts'
import {
  addArgs, addMissing, alignStates, codeBits, codeHead, prHref, removeArgs, setArgs, terminalFolder,
  type CodeState,
} from './code-rules.ts'
import { el, reconcile } from './dom.ts'
import { PLACES, type EffortActs, type EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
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

export function createCode(deps: CodeDeps): Code {
  const section = createSection(PLACES.code,'Código', 'os repositórios e ramos do trabalho')
  const reload = el('button', 'ef-btn ef-cd-reload')
  reload.type = 'button'
  reload.title = 'Ler o git de novo'
  reload.setAttribute('aria-label', 'Ler o git de novo')
  reload.append(glyph('arrows-clockwise'))
  const addBtn = el('button', 'ef-btn ef-cd-add')
  addBtn.type = 'button'
  addBtn.append(glyph('plus'), document.createTextNode('Repositório'))
  section.actions.append(reload, addBtn)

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
  let editing: string | undefined
  let adding = false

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

  const editForm = (c: CodeRef): HTMLElement => {
    const box = el('form', 'ef-cd-edit')
    const b = field('Ramo do trabalho', c.branch, 'agent/…', 'branch')
    const d = field('Ramo de entrega', c.delivery ?? '', 'vazio = o padrão do repositório', 'delivery')
    const p = field('Pedido de mesclagem', c.pr ?? '', 'endereço (opcional)', 'pr')
    const save = el('button', 'ef-btn solid', 'Salvar')
    save.type = 'submit'
    const cancel = el('button', 'ef-btn', 'Cancelar')
    cancel.type = 'button'
    const acts = el('div', 'ef-actions')
    acts.append(cancel, save)
    box.append(b.wrap, d.wrap, p.wrap, acts)
    cancel.addEventListener('click', () => { editing = undefined; paint() })
    box.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); editing = undefined; paint() } })
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      if (!cur) return
      const args = setArgs(cur.effort.id, c, { branch: b.input.value, delivery: d.input.value, pr: p.input.value })
      if (!args) { editing = undefined; paint(); return }
      void refuse(() => deps.acts.request('code_set', args)).then(ok => { if (ok) { editing = undefined; void read(false) } })
    })
    queueMicrotask(() => b.input.focus())
    return box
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
    if (editing === key) { detail.append(editForm(c)); row.append(detail); return row }
    const acts = el('div', 'ef-cd-acts')
    const folder = terminalFolder(state)
    if (folder && deps.openTerminal) {
      acts.append(button('Abrir terminal', 'terminal-window', 'terminal', () => {
        void deps.openTerminal?.(folder).then(refusal => { if (refusal) say(refusal) })
      }))
    }
    acts.append(button('Copiar ramo', 'copy', 'copy', () => { deps.copy?.(c.branch) }))
    if (href) acts.append(button('Abrir PR', 'arrow-square-out', 'pr', () => { deps.openExternal?.(href) }))
    acts.append(button('Trocar…', 'pencil-simple', 'edit', () => { editing = key; paint() }))
    acts.append(button('Tirar', 'trash', 'remove', () => {
      if (!cur) return
      void refuse(() => deps.acts.request('code_remove', removeArgs(cur!.effort.id, c))).then(ok => { if (ok) open.delete(key) })
    }))
    detail.append(acts)
    row.append(detail)
    return row
  }

  // ---- "+ Repositório" --------------------------------------------------------------------------
  const closeForm = (): void => { adding = false; form.hidden = true; form.replaceChildren(); addBtn.focus() }
  const openForm = (): void => {
    adding = true
    form.hidden = false
    const folder = field('Pasta do repositório', '', 'C:\\…\\repositório', 'folder')
    const pick = el('button', 'ef-btn ef-cd-pick')
    pick.type = 'button'
    pick.append(glyph('folder-open'), document.createTextNode('Escolher…'))
    pick.hidden = deps.pickFolder === undefined
    const row = el('div', 'ef-cd-folder')
    row.append(folder.wrap, pick)
    const branch = field('Ramo do trabalho', '', 'agent/…', 'branch')
    const delivery = field('Ramo de entrega (opcional)', '', 'vazio = o padrão do repositório', 'delivery')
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
    // The folder tells the branch it is on: it fills the field unless the person has typed there. Not a repository: nothing, no error.
    let typed = false
    let probing = 0
    branch.input.addEventListener('input', () => { typed = true })
    const suggest = (): void => {
      const path = folder.input.value.trim()
      const mine = ++probing
      if (path === '') return
      deps.acts.request('code_probe', { path }).then(x => {
        const r = x as { repo: boolean; branch?: string }
        if (mine === probing && !typed && r.branch && branch.input.value === '') branch.input.value = r.branch
      }, () => { /* a suggestion only: no answer, no branch */ })
    }
    folder.input.addEventListener('change', suggest)
    pick.addEventListener('click', () => {
      void deps.pickFolder?.().then(p => { if (p) { folder.input.value = p; suggest(); branch.input.focus() } }, (e: unknown) => { fail(words(e)) })
    })
    cancel.addEventListener('click', closeForm)
    form.onkeydown = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); closeForm() } }
    form.onsubmit = ev => {
      ev.preventDefault()
      if (!cur) return
      const missing = addMissing(folder.input.value, branch.input.value)
      if (missing) { fail(missing); return }
      const args = addArgs(cur.effort.id, folder.input.value, branch.input.value, delivery.input.value)!
      ok.disabled = true
      deps.acts.request('code_add', args).then(() => { ok.disabled = false; closeForm(); void read(false) }, (e: unknown) => { ok.disabled = false; fail(words(e)) })
    }
    folder.input.focus()
  }
  addBtn.addEventListener('click', () => { if (adding) closeForm(); else openForm() })

  // ---- painting ---------------------------------------------------------------------------------
  function paint(): void {
    section.setCount(refs.length === 0 ? undefined : refs.length)
    const items = alignStates(refs, states).map((a, i) => ({ c: refs[i]!, ...a }))
    empty.hidden = refs.length > 0
    list.hidden = refs.length === 0
    const sig = (it: (typeof items)[number]): string => {
      const key = keyOf(it.c)
      // A row being edited is not rebuilt under the person's hands.
      if (editing === key) return 'editing'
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
        adding,
        folded: !section.isOpen(),
      }
    },
    dispose() { disposed = true },
  }
}
