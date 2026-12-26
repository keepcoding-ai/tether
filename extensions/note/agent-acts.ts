// The note's commands as an agent runs them (window functions): the note is named by its pane or by its file, nothing opens in
// front of the person, and what the boxes would say is thrown for the agent to read. No editor here: renderer.ts hands it over.
import type { RunContext } from '../../app/renderer/commands.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { JsonSchema } from '../../app/shared/functions.ts'
import { isNotePrefValue, NOTE_PREFS, notePrefsFor, type NotePrefId, type NotePrefs } from '../../app/shared/note-prefs.ts'
import type { NoteRead } from '../../app/shared/api.ts'
import { titledNoteName, type NoteMode } from '../../app/shared/notes.ts'
import { isPreviewablePath } from '../../app/shared/preview.ts'
import { inputOf, optionalText, pathOf, textOf, type AgentInput } from '../command-input.ts'

/** What the acts ask of a note's pane (app/renderer/note-panel.ts). */
export interface ActedNote {
  readonly id: string
  readonly path: string
  readonly isReady: boolean
  readonly isMarkdown: boolean
  /** The text as it is in the editor, saved or not. */
  readonly text: string
  /** There is text not saved yet. */
  readonly dirty: boolean
  /** The file changed outside with text pending: nothing is written until the person chooses. */
  readonly conflictOpen: boolean
  readonly lastError: string | undefined
  /** Resolves when the file was read, or could not be. */
  whenRead(): Promise<void>
  /** Takes in what changed on the disk. */
  onExternalChange(): Promise<void>
  /** One undoable edit through the editor. */
  insertText(text: string, where: 'end' | 'all'): void
  /** Saves; false when something is still pending. */
  settle(): Promise<boolean>
  languageId(): string
  setLanguage(id: string | undefined): void
  setPrefOverride<K extends NotePrefId>(id: K, value: NotePrefs[K] | undefined): void
  effectivePrefs(): NotePrefs
  /** The modes the file offers, and the one in force. */
  modes(): readonly NoteMode[]
  mode(): NoteMode
  setMode(mode: NoteMode): void
  cycleMode(): void
}

export interface NoteActDeps {
  note(pane: string): ActedNote | undefined
  noteByPath(path: string): ActedNote | undefined
  read(path: string): Promise<NoteRead>
  hasDesk(deskId: string): boolean
  /** Creates the file of a note in the person's own notes folder; answers its path. */
  create(note: { title?: string; text?: string }): Promise<string>
  /**
   * Tells tetherd of the file made at `path`. In the call of a being it is recorded as its, and the note's id is answered
   * (daemon/authors.ts); undefined for whoever else.
   */
  born(path: string, call: string | undefined): Promise<string | undefined>
  /** The file of a note recorded as a being's, for the being of the call; rejects with what it must read. */
  locate(note: string, call: string | undefined): Promise<string>
  /** Opens the file on a desk, behind; undefined when the desk refuses. */
  openOnDesk(path: string, deskId: string): { id: string } | undefined
  /** Saves the note at `path`, which becomes its file; answers why not. */
  saveAs(pane: string, path: string): Promise<string | undefined>
  /** The desk a pane is in. */
  deskOf(pane: string): string | undefined
  /** The file of a preview's pane. */
  previewFile(pane: string): string | undefined
  /** The preview, and the note, of a file on that desk; one on another desk is not told. */
  previewOn(path: string, deskId: string): string | undefined
  noteOn(path: string, deskId: string): string | undefined
  /** Opens a preview in the group of `reference`, behind, or to its right; the desk's active pane and the keyboard stay. */
  openPreview(path: string, deskId: string, reference: string, side: boolean): { id: string } | undefined
  /** The languages the editor knows. */
  languages(): readonly string[]
}

const PANE: JsonSchema = { type: 'string', minLength: 1, description: 'The pane id of the note.' }

export const NOTE_INPUT = inputOf(['pane'], { pane: PANE })
export const PREVIEW_INPUT = inputOf(['pane', 'desk'], { pane: PANE, desk: { type: 'string', minLength: 1, description: 'The id of the desk the note is on.' } })
export const SOURCE_INPUT = inputOf(['pane', 'desk'], {
  pane: { type: 'string', minLength: 1, description: 'The pane id of the preview.' }, desk: { type: 'string', minLength: 1, description: 'The id of the desk the note opens on.' },
})

export const LANGUAGE_INPUT = inputOf(['pane', 'language'], {
  pane: PANE, language: { type: ['string', 'null'], minLength: 1, description: 'The id of the language ("typescript", "markdown", "plaintext"), or null for the one the file name says.' },
})

/** The most text one call puts in a note, and the most one answers. */
const TEXT_MAX = 500_000
export const READ_MAX = 50_000

export const NEW_INPUT = inputOf(['desk'], {
  desk: { type: 'string', minLength: 1, description: 'The id of the desk it opens on.' },
  title: { type: 'string', minLength: 1, maxLength: 120, description: 'What the note is called: it becomes the name of the file, never a path. Without it, the date and time.' },
  text: { type: 'string', maxLength: TEXT_MAX, description: 'What it is born with, in markdown. Without it, empty.' },
})

export const REOPEN_INPUT = inputOf(['note', 'desk'], {
  note: { type: 'string', minLength: 1, description: 'The id of the note (`n_…`), as `command.note.new` or `note.list` gave it.' },
  desk: { type: 'string', minLength: 1, description: 'The id of the desk it opens on.' },
})

/** What the being that made a note is told with its id. */
export const LATER = 'Keep `note`: `note.read` reads it by this id, with the tab open or closed. To write once it is closed, `command.note.reopen` and then `command.note.write` with its pane.'
const UNRECORDED = 'It was not recorded who made this note: if you live outside the tether, once its tab closes you cannot reach it.'

export const WRITE_INPUT = inputOf(['pane', 'text', 'mode'], {
  pane: PANE,
  text: { type: 'string', maxLength: TEXT_MAX, description: 'The text, in markdown when the note is markdown.' },
  mode: { enum: ['append', 'replace'], description: 'append: at the end, starting on a line of its own. replace: in place of everything the note holds.' },
})

export const READ_INPUT = inputOf(['pane'], {
  pane: PANE, from: { type: 'integer', minimum: 0, description: 'The character to start at, to go on from a text that came cut. Without it, the start.' },
})

/** A field per preference of a tab, from the one list of them. */
export const PREFS_INPUT = inputOf(['pane'], {
  pane: PANE,
  ...Object.fromEntries(NOTE_PREFS.map((d): [string, JsonSchema] => [d.id, {
    enum: d.kind === 'switch' ? [true, false, null] : [...d.options.map(o => o.value), null],
    description: `"${d.label}"${d.languages === 'markdown' ? ', in markdown notes' : ''}. null: the general setting.`,
  }])),
})

export function noteActs(ui: Pick<TetherUi, 'panes'>, deps: NoteActDeps) {
  const noteOf = (input: AgentInput): ActedNote => {
    const pane = textOf(input, 'pane')
    const n = deps.note(pane)
    if (!n) throw new Error(`there is no note in a pane "${pane}"`)
    if (!n.isReady) throw new Error(`the note of the pane "${pane}" was not read from the disk yet`)
    return n
  }

  /** The note of the input, once read: one born a moment ago, or on a desk nobody looks at, is waited for. */
  const readNoteOf = async (input: AgentInput): Promise<ActedNote> => {
    const pane = textOf(input, 'pane')
    const n = deps.note(pane)
    if (n && !n.isReady) {
      await n.whenRead()
      if (!n.isReady && deps.note(pane) === n) throw new Error(`the file "${n.path}" could not be read, so its note holds no text`)
    }
    return noteOf(input)
  }

  const preview = (side: boolean) => (input: AgentInput): unknown => {
    const pane = textOf(input, 'pane')
    const desk = textOf(input, 'desk')
    const n = deps.note(pane)
    if (!n) throw new Error(`there is no note in a pane "${pane}"`)
    if (deps.deskOf(pane) !== desk) throw new Error(`the note of the pane "${pane}" is not on the desk "${desk}"`)
    if (!isPreviewablePath(n.path)) throw new Error(`"${n.path}" has no preview: only markdown, HTML and SVG files do`)
    const existing = deps.previewOn(n.path, desk)
    if (existing !== undefined) return { path: n.path, pane: existing, opened: false }
    const born = deps.openPreview(n.path, desk, pane, side)
    if (!born) throw new Error(`the desk "${desk}" takes no preview`)
    return { path: n.path, pane: born.id, opened: true }
  }

  const inMode = (change: (n: ActedNote) => void) => async (input: AgentInput): Promise<unknown> => {
    const n = await readNoteOf(input)
    change(n)
    return { pane: n.id, mode: n.mode(), modes: [...n.modes()] }
  }
  const setMode = (mode: NoteMode) => inMode(n => {
    if (!n.modes().includes(mode)) throw new Error(`"${n.path}" does not offer that mode; it offers ${n.modes().join(', ')}`)
    n.setMode(mode)
  })

  return {
    preview: preview(false),
    previewSide: preview(true),

    source(input: AgentInput): unknown {
      const pane = textOf(input, 'pane')
      const desk = textOf(input, 'desk')
      const path = deps.previewFile(pane)
      if (path === undefined) throw new Error(`there is no preview in a pane "${pane}"`)
      if (!isPreviewablePath(path)) throw new Error(`"${path}" has no text to open`)
      const existing = deps.noteOn(path, desk)
      if (existing !== undefined) return { path, pane: existing, opened: false }
      const born = deps.openOnDesk(path, desk)
      if (!born) throw new Error(`the desk "${desk}" does not exist or takes no note`)
      return { path, pane: born.id, opened: true }
    },

    async save(input: AgentInput): Promise<unknown> {
      const n = await readNoteOf(input)
      const wasDirty = n.dirty
      // Clean, the editor takes in what is on the disk; with text pending, the save itself looks at the disk before it writes.
      if (!wasDirty) await n.onExternalChange()
      const saved = !n.conflictOpen && await n.settle()
      if (n.conflictOpen) throw new Error(`"${n.path}" changed outside tether while the note held text not saved: nothing was written over it, and the person has to choose a version`)
      if (!saved) throw new Error(`the note was not saved, and its text is still in the editor: ${n.lastError ?? 'it changed while it was being saved'}`)
      return { pane: n.id, path: n.path, saved: true, wrote: wasDirty }
    },

    modeRaw: setMode('raw'),
    modeFormatted: setMode('formatted'),
    modeRich: setMode('rich'),
    modeCycle: inMode(n => {
      if (n.modes().length < 2) throw new Error(`"${n.path}" has one mode only`)
      n.cycleMode()
    }),

    async create(input: AgentInput, ctx?: RunContext): Promise<unknown> {
      const desk = textOf(input, 'desk')
      const title = optionalText(input, 'title')
      if (title !== undefined && titledNoteName(title) === undefined) throw new Error('"title" has no character a file name can hold')
      if (!deps.hasDesk(desk)) throw new Error(`the desk "${desk}" does not exist or takes no note`)
      const path = await deps.create({ ...(title !== undefined ? { title } : {}), ...(typeof input.text === 'string' ? { text: input.text } : {}) })
      const made = await deps.born(path, ctx?.call).then(note => (note === undefined ? {} : { note, later: LATER }), (e: unknown) => {
        console.error('nota: a autoria não foi registrada', e)
        return { later: UNRECORDED }
      })
      const born = deps.openOnDesk(path, desk)
      if (!born) throw new Error(`the note was created at "${path}"${'note' in made ? `, with the id "${made.note}"` : ''}, and the desk "${desk}" did not take it`)
      return { pane: born.id, path, ...made }
    },

    async reopen(input: AgentInput, ctx?: RunContext): Promise<unknown> {
      const note = textOf(input, 'note')
      const desk = textOf(input, 'desk')
      if (!deps.hasDesk(desk)) throw new Error(`the desk "${desk}" does not exist or takes no note`)
      const path = await deps.locate(note, ctx?.call)
      const existing = deps.noteOn(path, desk)
      if (existing !== undefined) return { note, pane: existing, opened: false }
      const born = deps.openOnDesk(path, desk)
      if (!born) throw new Error(`the desk "${desk}" does not exist or takes no note`)
      return { note, pane: born.id, opened: true }
    },

    async write(input: AgentInput): Promise<unknown> {
      const { text, mode } = input
      if (typeof text !== 'string') throw new Error('"text" is a text and is needed')
      if (mode !== 'append' && mode !== 'replace') throw new Error('"mode" is "append" or "replace"')
      const n = await readNoteOf(input)
      if (!n.dirty) await n.onExternalChange()
      // From here to the edit nothing is awaited: what is checked is what is written over.
      if (deps.note(n.id) !== n) throw new Error('the note was closed: nothing was written')
      if (n.conflictOpen) throw new Error(`"${n.path}" changed outside tether and the person has not chosen a version yet: nothing was written`)
      if (mode === 'replace' && n.dirty) throw new Error('the note holds changes that are not saved yet, the person may be typing: nothing was written; "append" keeps them')
      if (mode === 'replace') n.insertText(text, 'all')
      else if (text !== '') n.insertText(n.text === '' || n.text.endsWith('\n') ? text : `\n${text}`, 'end')
      const saved = await n.settle()
      if (!saved && (n.conflictOpen || n.lastError !== undefined)) {
        throw new Error(`the text is in the note's editor and not in its file, so do not write it again: ${n.conflictOpen ? 'the file changed outside tether, and the person has to choose a version' : n.lastError}`)
      }
      return { pane: n.id, path: n.path, characters: n.text.length, saved }
    },

    async read(input: AgentInput): Promise<unknown> {
      const n = await readNoteOf(input)
      const from = typeof input.from === 'number' ? input.from : 0
      const { text } = n
      const end = from + READ_MAX
      return { pane: n.id, path: n.path, text: text.slice(from, end), characters: text.length, saved: !n.dirty, ...(end < text.length ? { cut: true, next: end } : {}) }
    },

    async open(input: AgentInput): Promise<unknown> {
      const path = pathOf(input, 'path')
      const desk = textOf(input, 'desk')
      const existing = deps.noteByPath(path)
      if (existing) return { path: existing.path, pane: existing.id, opened: false }
      const read = await deps.read(path)
      if (!read.ok) throw new Error(read.missing ? `there is no file "${path}"` : `"${path}" could not be read: ${read.message}`)
      const born = deps.openOnDesk(path, desk)
      if (!born) throw new Error(`the desk "${desk}" does not exist or takes no note`)
      return { path, pane: born.id, opened: true, desk }
    },

    async saveAs(input: AgentInput): Promise<unknown> {
      const n = noteOf(input)
      const path = pathOf(input, 'path')
      if (path.toLowerCase() === n.path.toLowerCase()) throw new Error(`the note is already the file "${n.path}"`)
      if (input.overwrite !== true) {
        const there = await deps.read(path)
        if (there.ok || !there.missing) throw new Error(`"${path}" exists already: nothing was saved; "overwrite" replaces what it holds`)
      }
      const from = n.path
      const why = await deps.saveAs(n.id, path)
      if (why !== undefined) throw new Error(why)
      ui.panes.refreshTab(n.id)
      return { pane: n.id, path, was: from }
    },

    language(input: AgentInput): unknown {
      const n = noteOf(input)
      const language = input.language === null ? undefined : textOf(input, 'language')
      if (language !== undefined && !deps.languages().includes(language)) throw new Error(`there is no language "${language}"; the ids are ${deps.languages().join(', ')}`)
      n.setLanguage(language)
      return { pane: n.id, language: n.languageId() }
    },

    prefs(input: AgentInput): unknown {
      const n = noteOf(input)
      const asked = NOTE_PREFS.filter(d => input[d.id] !== undefined)
      if (asked.length === 0) throw new Error(`name at least one preference: ${NOTE_PREFS.map(d => d.id).join(', ')}`)
      const offered = notePrefsFor({ markdown: n.isMarkdown })
      for (const d of asked) {
        if (!offered.includes(d)) throw new Error(`"${d.id}" is of markdown notes, and "${n.path}" is not one`)
        if (input[d.id] !== null && !isNotePrefValue(d.id, input[d.id])) throw new Error(`"${d.id}" does not take that value`)
      }
      for (const d of asked) n.setPrefOverride(d.id, (input[d.id] ?? undefined) as never)
      return { pane: n.id, prefs: { ...n.effectivePrefs() } }
    },
  }
}
