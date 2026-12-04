// Shared page shell of the note-modes spike: one EditorView, one buffer, three modes switched by reconfiguring a
// single Compartment. The document is never rewritten when the mode changes; only decorations and the theme do.
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, drawSelection, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, undoDepth } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { LanguageDescription } from '@codemirror/language'
import { GFM } from '@lezer/markdown'

export type Mode = 'raw' | 'fmt' | 'rich'
export const MODES: readonly { id: Mode; label: string }[] = [
  { id: 'raw', label: 'Cru' },
  { id: 'fmt', label: 'Formatado' },
  { id: 'rich', label: 'Rico' },
]

export interface Variant {
  /** Extensions that never change with the mode. */
  base: Extension
  /** Extensions of one mode (swapped through the compartment). */
  mode(mode: Mode): Extension
}

// Same parser for every variant: CommonMark + GFM (tables, task lists, strikethrough), TS/JS inside fences.
const tsFence = LanguageDescription.of({ name: 'TypeScript', alias: ['ts', 'typescript', 'tsx', 'js', 'javascript'], support: javascript({ typescript: true }) })
export const markdownParser = markdown({ extensions: GFM, codeLanguages: [tsFence] })

export function mount(variant: Variant, doc: string): void {
  const compartment = new Compartment()
  const host = document.getElementById('ed')!
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc,
      extensions: [history(), drawSelection(), EditorView.lineWrapping, keymap.of([...defaultKeymap, ...historyKeymap]), markdownParser, variant.base, compartment.of(variant.mode('raw'))],
    }),
  })
  let current: Mode = 'raw'
  const buttons = new Map<Mode, HTMLButtonElement>()

  function setMode(mode: Mode): void {
    current = mode
    host.className = 'm' + (MODES.findIndex((m) => m.id === mode) + 1)
    view.dispatch({ effects: compartment.reconfigure(variant.mode(mode)) })
    view.requestMeasure()
    for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === mode))
  }

  const bar = document.getElementById('modes')!
  for (const m of MODES) {
    const b = document.createElement('button')
    b.textContent = m.label
    b.dataset.mode = m.id
    // mousedown would steal the focus (and with it the selection highlight) from the editor
    b.addEventListener('mousedown', (e) => e.preventDefault())
    b.addEventListener('click', () => setMode(m.id))
    bar.append(b)
    buttons.set(m.id, b)
  }
  setMode('raw')

  // Probe surface for spike/note-modes/probe.mjs (cursor, undo and scroll checks).
  ;(window as unknown as Record<string, unknown>).__spike = {
    view,
    setMode,
    get mode() { return current },
    get undo() { return undoDepth(view.state) },
  }
}
