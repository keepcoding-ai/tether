// Candidate B: codemirror-live-markdown, composed as its README says. It offers no mode switch of its own: the three
// modes are three different extension lists. Raw = none; Formatado = styling + class-only live-preview plugin with the
// "collapse" facet off (markers keep their classes, our CSS dims them); Rico = the full documented stack.
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  livePreviewPlugin, markdownStylePlugin, editorTheme, mouseSelectingField, collapseOnSelectionFacet, setMouseSelecting,
  tableField, codeBlockField, linkPlugin, initHighlighter,
} from 'codemirror-live-markdown'
import { mount, type Mode, type Variant } from './shell.ts'
import sample from '../sample.md'

// Required by the library: it must know when the mouse is dragging a selection (no decoration rebuild meanwhile).
const mouseTracking = EditorView.domEventHandlers({
  mousedown(_e, view) {
    view.dispatch({ effects: setMouseSelecting.of(true) })
    const up = () => {
      document.removeEventListener('mouseup', up)
      requestAnimationFrame(() => view.dispatch({ effects: setMouseSelecting.of(false) }))
    }
    document.addEventListener('mouseup', up)
  },
})

void initHighlighter() // lowlight, needed before the first code block renders

const rich: Extension[] = [
  collapseOnSelectionFacet.of(true), mouseSelectingField, mouseTracking,
  livePreviewPlugin, markdownStylePlugin, editorTheme,
  tableField, codeBlockField({ copyButton: false }), linkPlugin(),
]
const formatted: Extension[] = [collapseOnSelectionFacet.of(false), mouseSelectingField, livePreviewPlugin, markdownStylePlugin]

const variant: Variant = {
  base: [],
  mode(mode: Mode) {
    return mode === 'raw' ? [] : mode === 'fmt' ? formatted : rich
  },
}

mount(variant, sample)
