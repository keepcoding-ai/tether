// The note extension's channels between its renderer and main sides (the bus `ext:note:<channel>`,
// app/shared/ext-ipc.ts). They replace the bespoke `note:*` and `htmlpreview:*` channels of the core. Main validates
// every argument: they come from the renderer.
import type { ImageRead, NotePrepared, NoteRead, NoteRenamed, NoteWritten, PreviewKey, PreviewLoaded, PreviewOpened, PreviewReport } from '../../app/shared/api.ts'

export interface NoteChannels {
  invoke: {
    /**
     * Creates the empty file of a new note: without a destination, under the pane's folder (`<cwd>/.tether/notes/`) or
     * the person's; with one, `project` (`<cwd>/.tether/notes/`), `home` ("Minhas notas") or `other` (`cwd` itself).
     * Remembering it is the renderer's (the habits of the desk where the note is born).
     */
    prepare: (paneCwd?: string, destination?: 'project' | 'home' | 'other') => NotePrepared
    /** Creates a note in the person's own notes folder ("Minhas notas"), named by the title (absent: the date), with its text; answers its path. */
    create: (note: { title?: string; text?: string }) => string
    /** The destination the chooser starts on: `last` (the habits' answer; absent: the project's) checked here, with a warning when its folder is gone. */
    destination: (last?: { id: 'project' | 'home' | 'other'; folder?: string }) => { id: 'project' | 'home' | 'other'; folder?: string; warning?: string }
    /** What this extension kept as its own "last destination" before the habits did (null when nothing); the renderer hands it over once. */
    legacyDestination: () => { id: 'project' | 'home' | 'other'; folder?: string } | null
    /** The old key is dropped (after the habits took it). */
    dropLegacyDestination: () => void
    /** The folder of "Minhas notas" (the setting, or `~/.tether/notes`). */
    personalFolder: () => string
    read: (path: string) => NoteRead
    /** The bytes of an image file (the viewer draws them from a blob); main refuses any other extension and files above 100 MB. */
    readImage: (path: string) => ImageRead
    /** Atomic write. */
    write: (path: string, text: string) => NoteWritten
    /** The text in a new file beside `path`, named as another version of it. */
    writeBeside: (path: string, text: string) => { ok: true; path: string } | { ok: false; message: string }
    rename: (from: string, to: string) => NoteRenamed
    /** The OS file dialogs. */
    pickOpen: (initialDir?: string) => string | null
    pickSaveAs: (currentPath: string) => string | null
    /** A repository's `.gitignore` gets `.tether/` (`add`), or the question is not asked again for it. */
    gitignore: (repoRoot: string, add: boolean) => void
    /** "Abrir no navegador": an existing .html or .pdf file with the system's program. */
    openInBrowser: (path: string) => { ok: true } | { ok: false; message: string }
    /** An HTML preview's folder is opened for its session; the webview may then be mounted with that partition and the answered address, once. */
    htmlOpen: (partition: string, path: string, fragment?: string) => PreviewOpened
  }
  send: {
    /** That preview closed, or shows another page: its folder is taken away. */
    htmlClose: (partition: string) => void
    /** The fire-and-forget write of a page going away (beforeunload cannot await). */
    flush: (path: string, text: string) => void
    watch: (path: string) => void
    unwatch: (path: string) => void
  }
  events: {
    /** A watched file changed on disk (our own save included: the renderer compares). */
    changed: (path: string) => void
    /** What an HTML preview's page loaded from its folder and what the policy refused. */
    htmlReport: (report: PreviewReport) => void
    /** A load of an HTML preview's page ended: the file now showing, or why none is. */
    htmlLoaded: (loaded: PreviewLoaded) => void
    /** An HTML preview's guest ended by itself (its folder was taken away with it). */
    htmlGone: (partition: string) => void
    /** A chord pressed inside an HTML preview's page, to be replayed on the pane. */
    htmlKey: (key: PreviewKey) => void
  }
}

