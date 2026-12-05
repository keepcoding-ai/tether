// Demonstration page of the markdown note editor, outside the app: a mode switch, the editor options and a theme
// switch. window.__md exposes the editor to the headless probe (probe.mjs).
import { createMarkdownEditor, type MdEditor, type MdMode } from '../editor.ts'
import sample from './sample.md'

const MODES: readonly { id: MdMode; label: string }[] = [
  { id: 'raw', label: 'Cru' },
  { id: 'formatted', label: 'Formatado' },
  { id: 'rich', label: 'Rico' },
]

const log: { origin: string; changes: number }[] = []
const host = document.getElementById('ed')!
const status = document.getElementById('status')!
const editor: MdEditor = createMarkdownEditor(host, {
  text: sample,
  mode: 'raw',
  appearance: { fontFamily: '"Fira Code", var(--mono)', fontSize: 14, fontWeight: 350, lineHeight: 1.35, ligatures: true },
  wordWrap: true,
  lineNumbers: false,
  bigHeadings: true,
  richFont: 'ui',
  richWidth: 820,
  fitNarrow: true,
  onChange: c => log.push({ origin: c.origin, changes: c.changes.length }),
  onSelection: s => { status.textContent = `Ln ${s.line}, Col ${s.column}` + (s.selected ? ` (${s.selected} selecionados)` : '') },
  collapseFrontmatter: true,
  // The host decides: the demo takes every request of the fold at once.
  onToggleFrontmatter: c => editor.setCollapseFrontmatter(c),
  links: { gesture: (t, ev) => { if (ev.button !== 0 || !ev.ctrlKey) return false; status.textContent = `abrir ${t.kind}: ${t.value}`; return true } },
})

const bar = document.getElementById('modes')!
const buttons = new Map<MdMode, HTMLButtonElement>()
const setMode = (m: MdMode) => {
  editor.setMode(m)
  for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === m))
}
for (const m of MODES) {
  const b = document.createElement('button')
  b.textContent = m.label
  b.dataset.mode = m.id
  // A press on the bar must not take the focus (and the selection highlight) away from the editor.
  b.addEventListener('mousedown', e => e.preventDefault())
  b.addEventListener('click', () => setMode(m.id))
  bar.append(b)
  buttons.set(m.id, b)
}
setMode('raw')

const toggle = (id: string, run: (on: boolean) => void) => {
  const el = document.getElementById(id) as HTMLInputElement
  el.addEventListener('change', () => run(el.checked))
}
toggle('o-big', b => editor.setBigHeadings(b))
toggle('o-wrap', b => editor.setWordWrap(b))
toggle('o-lines', b => editor.setLineNumbers(b))
toggle('o-ro', b => editor.setReadOnly(b))
toggle('o-serif', b => editor.setRichFont(b ? 'serif' : 'ui'))
toggle('o-light', b => { document.documentElement.dataset.theme = b ? 'light' : 'dark' })

;(window as unknown as Record<string, unknown>).__md = { editor, log, setMode }
