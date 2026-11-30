// The effort's body (Corpo): the text of EFFORT.md drawn as markdown in the app's own theme, in a script-less sandboxed frame like
// the preview tab's; "Editar" swaps it for a Monaco editor in markdown with "Salvar" (the `write` request) and "Cancelar" (Ctrl+S
// saves). If the effort changes from outside while the person edits, a notice asks: keep hers or take the new one; nothing is
// overwritten in silence. No innerHTML here: the HTML of the frame is the markdown renderer's own, sanitized.
import { renderMarkdown } from '../../../app/shared/markdown-render.ts'
import { monaco, colorizeCode, defineTheme, THEME_NAME, tokenColorsCss, type Editor } from '../../../app/renderer/monaco.ts'
import { previewShell, readPreviewTokens, tokensCss } from '../../../app/renderer/preview-style.ts'
import type { ColorScheme } from '../../../app/shared/theme.ts'
import { el } from './dom.ts'
import { bodyConflict, bodyTyped, BODY_EMPTY } from './body-rules.ts'
import type { EffortActs, EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
import { glyph } from './glyphs.ts'

export interface BodyDeps { acts: EffortActs }

export interface BodySnapshot {
  editing: boolean
  /** The text the frame shows (the drawn markdown). */
  text: string
  checkboxes: number
  conflict: boolean
  draft: string
  folded: boolean
}

export interface Body {
  section: Section
  update(r: EffortRead): void
  snapshot(): BodySnapshot
  dispose(): void
}

/** A text being written, the body it was written over, and whether the notice of a change from outside was up. */
interface BodyValue { text: string; base: string; conflict: boolean }

const schemeNow = (): ColorScheme => (getComputedStyle(document.documentElement).colorScheme.includes('light') ? 'light' : 'dark')
const FIT_CSS = 'html,body{background:transparent!important;overflow:hidden}body{padding:0 2px 6px!important;min-height:0!important}'

/** A drawn markdown in a sandboxed frame that grows to its content. */
function createMarkdownView(): { element: HTMLIFrameElement; set(text: string): void; read(): { text: string; checkboxes: number }; dispose(): void } {
  const frame = el('iframe', 'ef-ep-md')
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.title = 'Corpo da frente'
  let version = 0
  let ready = false
  let html: string | undefined
  let observer: ResizeObserver | undefined
  let disposed = false
  const doc = (): Document | null => frame.contentDocument

  const fit = (): void => {
    const root = doc()?.getElementById('root')
    if (root) frame.style.height = `${Math.ceil(root.getBoundingClientRect().height) + 16}px`
  }
  const paint = (): void => {
    const d = doc()
    if (!d || !ready) return
    const set = (id: string, css: string): void => { const n = d.getElementById(id); if (n && n.textContent !== css) n.textContent = css }
    set('tokens', tokensCss(readPreviewTokens(), schemeNow(), getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace'))
    set('syntax', tokenColorsCss())
    const root = d.getElementById('root')
    if (root && html !== undefined && root.innerHTML !== html) root.innerHTML = html
    fit()
  }
  frame.addEventListener('load', () => {
    const d = doc()
    if (!d || disposed) return
    ready = true
    const fitStyle = d.createElement('style')
    fitStyle.textContent = FIT_CSS
    d.head.append(fitStyle)
    // A link of the text never navigates the frame: an address goes to the system's browser, the rest does nothing.
    d.addEventListener('click', ev => {
      const a = (ev.target as Element | null)?.closest('a')
      if (!a) return
      ev.preventDefault()
      const href = a.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) window.tether.openExternal(href)
    })
    observer?.disconnect()
    observer = new ResizeObserver(() => { fit() })
    const root = d.getElementById('root')
    if (root) observer.observe(root)
    paint()
  })
  frame.srcdoc = previewShell()

  return {
    element: frame,
    set(text) {
      const mine = ++version
      void renderMarkdown(text, { noteDir: '', highlight: colorizeCode }).then(out => {
        if (mine !== version || disposed) return
        html = out
        paint()
      }, () => {
        if (mine !== version || disposed) return
        html = ''
        paint()
      })
    },
    read() {
      const root = doc()?.getElementById('root')
      return { text: root?.textContent?.trim() ?? '', checkboxes: root?.querySelectorAll('input[type="checkbox"]').length ?? 0 }
    },
    dispose() { disposed = true; observer?.disconnect(); frame.srcdoc = '' },
  }
}

export function createBody(deps: BodyDeps): Body {
  const section = createSection('ef-place-body', 'Corpo', 'o texto do EFFORT.md')
  const edit = el('button', 'ef-btn ef-bd-edit')
  edit.type = 'button'
  edit.append(glyph('pencil-simple'), document.createTextNode('Editar'))
  const cancel = el('button', 'ef-btn ef-bd-cancel', 'Cancelar')
  cancel.type = 'button'
  const save = el('button', 'ef-btn solid ef-bd-save')
  save.type = 'button'
  save.append(glyph('check'), document.createTextNode('Salvar'))
  cancel.hidden = save.hidden = true
  section.actions.append(edit, cancel, save)

  const view = createMarkdownView()
  const empty = el('p', 'ef-mut ef-bd-empty', BODY_EMPTY)
  empty.hidden = true
  const stale = el('div', 'ef-bd-stale')
  stale.hidden = true
  stale.setAttribute('role', 'alert')
  const staleText = el('span', '', 'Esta frente mudou por fora enquanto você editava.')
  const keep = el('button', 'ef-btn', 'Manter a minha')
  keep.type = 'button'
  const reload = el('button', 'ef-btn', 'Recarregar o novo')
  reload.type = 'button'
  stale.append(staleText, keep, reload)
  const editorHost = el('div', 'ef-bd-editor')
  editorHost.hidden = true
  section.body.append(stale, empty, view.element, editorHost)

  let current: EffortRead | undefined
  let shown: string | undefined
  let editor: Editor | undefined
  let model: ReturnType<typeof monaco.editor.createModel> | undefined
  /** The body the draft started from (or the one the person chose to keep her draft over). */
  let base = ''
  let conflict = false
  /** The text being saved. */
  let saving: string | undefined
  let disposed = false

  const editing = (): boolean => editor !== undefined
  const draft = (): string => model?.getValue() ?? ''

  const show = (text: string): void => {
    if (text === shown) return
    shown = text
    empty.hidden = text.trim() !== ''
    view.element.hidden = text.trim() === ''
    if (text.trim() !== '') view.set(text)
  }

  const setConflict = (on: boolean): void => { conflict = on; stale.hidden = !on }

  const leave = (): void => {
    editor?.dispose()
    model?.dispose()
    editor = undefined
    model = undefined
    editorHost.hidden = true
    edit.hidden = false
    cancel.hidden = save.hidden = true
    setConflict(false)
    if (current) { shown = undefined; show(current.body) }
  }

  const setSaving = (text: string | undefined): void => {
    saving = text
    save.disabled = cancel.disabled = text !== undefined
  }

  const doSave = async (): Promise<void> => {
    if (!current || !editor || saving !== undefined) return
    // Never over what came from outside: the notice asks first.
    if (conflict) { keep.focus(); return }
    const { effort: { id }, body: was } = current
    const text = draft()
    setSaving(text)
    await deps.acts.work.run('body', 'texto sendo salvo', async () => {
      const ok = await deps.acts.act('write', { effort: id, body: text })
      setSaving(undefined)
      if (!ok || disposed || !current) return
      if (current.body === was) current = { ...current, body: text }
      if (draft() === text) { leave(); return }
      // What was written meanwhile is over the text just saved.
      base = text
      setConflict(bodyConflict(base, current.body, draft()))
    })
  }

  /** `typed`: what had been written, and over what; the focus stays where it is then. */
  const start = (typed?: BodyValue): void => {
    if (!current || editor) return
    base = typed?.base ?? current.body
    view.element.hidden = true
    empty.hidden = true
    editorHost.hidden = false
    edit.hidden = true
    cancel.hidden = save.hidden = false
    model = monaco.editor.createModel(typed?.text ?? current.body, 'markdown')
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono')
    editor = monaco.editor.create(editorHost, {
      model, theme: defineTheme(schemeNow()), automaticLayout: true, minimap: { enabled: false }, wordWrap: 'on', wrappingIndent: 'same',
      lineNumbers: 'off', glyphMargin: false, folding: false, scrollBeyondLastLine: false, padding: { top: 8, bottom: 8 },
      renderLineHighlight: 'none', overviewRulerLanes: 0, fixedOverflowWidgets: true, ariaLabel: 'Corpo da frente (markdown)', tabSize: 2, insertSpaces: true,
      quickSuggestions: false, suggestOnTriggerCharacters: false, wordBasedSuggestions: 'off', stickyScroll: { enabled: false },
      ...(mono ? { fontFamily: mono } : {}),
    })
    const size = (): void => {
      if (!editor) return
      const h = Math.min(Math.max(editor.getContentHeight(), 140), 560)
      editorHost.style.height = `${h}px`
      editor.layout()
    }
    editor.onDidContentSizeChange(size)
    size()
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void doSave() })
    if (typed) setConflict(typed.conflict || bodyConflict(typed.base, current.body, typed.text))
    else editor.focus()
  }

  deps.acts.work.add({
    parts: () => {
      if (!editor) return []
      const text = draft()
      if (!bodyTyped(text, base) || text === saving) return []
      return [{ field: 'body', label: 'texto da frente não salvo', text, value: { text, base, conflict } satisfies BodyValue }]
    },
    put: part => {
      if (part.field !== 'body' || !current || (editor && (bodyTyped(draft(), base) || saving !== undefined))) return false
      if (editor) leave() // open and untouched
      start(part.value as BodyValue)
      section.setOpen(true)
      return true
    },
  })

  // Ctrl+S saves from anywhere in the section while editing (the editor has its own binding; this one covers the buttons' focus).
  section.element.addEventListener('keydown', ev => {
    if (editor && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); void doSave() }
  })
  edit.addEventListener('click', () => { start() })
  cancel.addEventListener('click', leave)
  save.addEventListener('click', () => { void doSave() })
  keep.addEventListener('click', () => { if (current) base = current.body; setConflict(false) })
  reload.addEventListener('click', () => { if (current && model) { model.setValue(current.body); base = current.body } setConflict(false) })

  return {
    section,
    update(r) {
      current = r
      if (!editing()) { show(r.body); return }
      // While editing, the drawn text and the editor are the person's: only a change from outside is told.
      if (bodyConflict(base, r.body, draft())) setConflict(true)
    },
    snapshot() {
      const { text, checkboxes } = view.read()
      return { editing: editing(), text, checkboxes, conflict, draft: draft(), folded: !section.isOpen() }
    },
    dispose() {
      disposed = true
      editor?.dispose()
      model?.dispose()
      editor = model = undefined
      view.dispose()
    },
  }
}
