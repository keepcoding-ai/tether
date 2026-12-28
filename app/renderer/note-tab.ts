// The tabs of the note extension's pane types (PaneType.tab): data and actions only, the core draws them (pane-tab.ts).
// Apart from note-panel.ts and preview-panel.ts so the unit tests can load them without the editor.
import type { PaneTabSpec } from './pane-tab-rules.ts'
import { isAfarFile } from '../shared/afar-file.ts'
import { noteParams } from '../shared/notes.ts'
import { previewParams } from '../shared/preview.ts'

/** What the note's tab asks of the extension. */
export interface NoteTabHost {
  /** Typed text not on disk yet: the tab's "Gravando…" mark. */
  isDirty(id: string): boolean
  /** The file's name now; undefined when there is no note by that id. */
  nameOf(id: string): string | undefined
  /** The rename finished with this (trimmed, changed) text. */
  rename(id: string, typed: string): void
  close(id: string): void
}

/** The part of a file name the rename's field selects: the name without its extension (all of it when there is none). */
export function noteNameSelection(name: string): [number, number] {
  const dot = name.lastIndexOf('.')
  return [0, dot > 0 ? dot : name.length]
}

/** The note's tab: the file name, "Gravando…" while the text is not on disk, the ×; the rename is the file's. */
export function noteTab(host: NoteTabHost): PaneTabSpec {
  return {
    describe: pane => {
      const path = noteParams(pane.params)?.path
      return {
        icon: 'note-pencil',
        tooltip: `${pane.title ?? pane.id}\nNota${path && !isAfarFile(path) ? `\n${path}` : ''}`,
        marks: host.isDirty(pane.id) ? [{ kind: 'saving' }] : [],
      }
    },
    close: { label: 'Fechar nota', run: host.close },
    rename: {
      begin: id => {
        const name = host.nameOf(id)
        return name === undefined ? undefined : { value: name, aria: 'Nome da nota', select: noteNameSelection(name) }
      },
      commit: host.rename,
    },
  }
}

/** What each preview type calls itself in the tab's tooltip. */
export const PREVIEW_LABEL = { md: 'Prévia de markdown', html: 'Prévia de HTML', image: 'Prévia de imagem' } as const

/** The tab of a preview type: the eye, the title, the kind and the file in the tooltip, the ×. */
export function previewTab(kind: keyof typeof PREVIEW_LABEL, close: (id: string) => void): PaneTabSpec {
  return {
    describe: pane => {
      const path = previewParams(pane.params)?.path
      return { icon: 'eye', tooltip: `${pane.title ?? pane.id}\n${PREVIEW_LABEL[kind]}${path && !isAfarFile(path) ? `\n${path}` : ''}` }
    },
    close: { label: 'Fechar prévia', run: close },
  }
}
