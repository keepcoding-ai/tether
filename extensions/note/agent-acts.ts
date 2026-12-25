// The note's commands as an agent runs them (window functions): the note is named by its pane or by its file, nothing opens in
// front of the person, and what the boxes would say is thrown for the agent to read. No editor here: renderer.ts hands it over.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { JsonSchema } from '../../app/shared/functions.ts'
import { isNotePrefValue, NOTE_PREFS, notePrefsFor, type NotePrefId, type NotePrefs } from '../../app/shared/note-prefs.ts'
import type { NoteRead } from '../../app/shared/api.ts'
import { inputOf, pathOf, textOf, type AgentInput } from '../command-input.ts'

/** What the acts ask of a note's pane (app/renderer/note-panel.ts). */
export interface ActedNote {
  readonly id: string
  readonly path: string
  readonly isReady: boolean
  readonly isMarkdown: boolean
  languageId(): string
  setLanguage(id: string | undefined): void
  setPrefOverride<K extends NotePrefId>(id: K, value: NotePrefs[K] | undefined): void
  effectivePrefs(): NotePrefs
}

export interface NoteActDeps {
  note(pane: string): ActedNote | undefined
  noteByPath(path: string): ActedNote | undefined
  read(path: string): Promise<NoteRead>
  /** Opens the file on a desk, behind; undefined when the desk refuses. */
  openOnDesk(path: string, deskId: string): { id: string } | undefined
  /** Saves the note at `path`, which becomes its file; answers why not. */
  saveAs(pane: string, path: string): Promise<string | undefined>
  /** The languages the editor knows. */
  languages(): readonly string[]
}

const PANE: JsonSchema = { type: 'string', minLength: 1, description: 'The pane id of the note.' }

export const LANGUAGE_INPUT = inputOf(['pane', 'language'], {
  pane: PANE, language: { type: ['string', 'null'], minLength: 1, description: 'The id of the language ("typescript", "markdown", "plaintext"), or null for the one the file name says.' },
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

  return {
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
