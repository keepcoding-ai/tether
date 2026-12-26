// The note extension in tetherd (tether de bolso, item 6): the notes and previews open in the app's panes, reached by the
// pane's id for the person (the app, and the remote portal from afar). The file of each pane comes from the app's desk map and
// stays here (daemon/notes.ts). Nothing runs at rest: no watcher, no timer; a request reads the one file it names.
// Which being made each note, and the beings' functions over the notes they made: daemon/authors.ts.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { wireAuthors } from './daemon/authors.ts'
import { nodeNoteDisk, Notes, registerNoteRequests, type NoteDisk } from './daemon/notes.ts'

export { manifest } from './manifest.ts'

/** The extension over a disk (the real one by default; the tests give a temp folder's). */
export function wire(api: Pick<TetherDaemon, 'requests' | 'desks' | 'events'>, disk: NoteDisk = nodeNoteDisk): IDisposable[] {
  const notes = new Notes({ map: () => api.desks.map(), disk, changed: (id) => api.events.emit('note', { id }, { to: 'person' }) })
  return registerNoteRequests(api, Promise.resolve(notes))
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [...wire(api), ...wireAuthors(api)]
}
