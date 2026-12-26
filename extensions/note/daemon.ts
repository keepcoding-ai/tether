// The note extension in tetherd (tether de bolso, item 6): the notes and previews open in the app's panes, reached by the
// pane's id for the person (the app, and the remote portal from afar). The file of each pane comes from the app's desk map and
// stays here (daemon/notes.ts). Nothing runs at rest: no watcher, no timer; a request reads the one file it names.
// It also carries "Minhas notas" between the person's machines, once she said so (daemon/travel.ts, daemon/travel-requests.ts).
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { PERSONAL_FOLDER_DEFAULT, personalNotesDir, userNotesDir } from '../../src/core/notes-folder.ts'
import { settingReaderOf, readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { kindOf } from '../sync/travels.ts'
import { manifest } from './manifest.ts'
import { resolve } from 'node:path'
import { registerTravelRequests } from './daemon/travel-requests.ts'
import { openNotesTravel, type TravelDeps } from './daemon/travel.ts'
import { nodeNoteDisk, Notes, registerNoteRequests, type NoteDisk } from './daemon/notes.ts'

export { manifest }

const notesOver = (api: Pick<TetherDaemon, 'desks' | 'events'>, disk: NoteDisk): Notes =>
  new Notes({ map: () => api.desks.map(), disk, changed: (id) => api.events.emit('note', { id }, { to: 'person' }) })

/** The open notes alone, over a disk (the real one by default; the tests give a temp folder's). */
export function wire(api: Pick<TetherDaemon, 'requests' | 'desks' | 'events'>, disk: NoteDisk = nodeNoteDisk): IDisposable[] {
  return registerNoteRequests(api, Promise.resolve(notesOver(api, disk)))
}

/** What the settings say now of the notes that travel. */
export function travelSetting(extensions: unknown, usual: string = userNotesDir()): ReturnType<TravelDeps['setting']> {
  const chosen = settingReaderOf(manifest.contributes!.settings!, readExtensionsSettings(extensions).values.note).get('personalFolder')
  const folder = typeof chosen !== 'string' || chosen.trim() === '' || chosen.trim() === PERSONAL_FOLDER_DEFAULT ? usual : personalNotesDir(chosen)
  return { state: kindOf(extensions, 'notes'), folder, elsewhere: resolve(folder) !== resolve(usual) }
}

export interface ActivateOptions { /** The usual "Minhas notas"; the tests give a temp one. */ folder?: string; quiet?: number }
export function activate(api: TetherDaemon, o: ActivateOptions = {}): IDisposable[] {
  const notes = notesOver(api, nodeNoteDisk)
  const settings = (api as Partial<TetherDaemon>).settings
  const setting = (): ReturnType<TravelDeps['setting']> => travelSetting(settings?.get<unknown>('extensions'), o.folder)
  const travel = openNotesTravel({
    io: api.io, synced: (api as Partial<TetherDaemon>).synced, home: api.home, log: (m) => api.log(m), ...(o.quiet === undefined ? {} : { quiet: o.quiet }),
    setting,
    // Thin: the paths go only in the answer to the app (`travel`).
    tell: (s) => api.events.emit('travel', { kind: s.kind, state: s.state }, { to: 'person' }),
    wrote: (path, from) => {
      if (from !== undefined) api.events.emit('travel-renamed', { from, to: path }, { to: 'person' })
      notes.tell(from ?? path)
    },
  })
  // Her answer may come by the sync, with no screen to ask for a look. A tether before API 1.23 tells nothing: there the screen asks.
  let was = JSON.stringify(setting())
  const changed = settings?.onDidChange?.(() => {
    const is = JSON.stringify(setting())
    if (is === was) return
    was = is
    void travel.look()
  })
  return [...registerNoteRequests(api, Promise.resolve(notes), travel), ...registerTravelRequests(api, travel), travel, api.onStarted(() => { void travel.look() }), ...(changed ? [changed] : [])]
}
