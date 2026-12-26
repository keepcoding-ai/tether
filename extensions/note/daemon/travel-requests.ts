// The requests of the notes that travel (#84), the app's only: the one screen of what travels, and the band of a note. The answers
// have absolute paths, so a device from afar gets none of them. Each act answers the state after it. The event `travel` says only that
// the state changed; `travel-renamed` { from, to }, that the mirror gave a file of the folder another name.
//
//   travel { count? }                    the state (NotesTravel, travel-rules.ts)
//   travel-look                          the settings changed: "levar" itself is the setting extensions.sync.travelNotes
//   travel-path { path }                 { removed }: whether the file at `path`, which is not there, is a note removed on some machine
//   travel-touched                       a file of the folder changed (the app's watcher)
//   travel-renamed { from, to }          the app gave a note, or a folder of notes, another name
//   travel-both { note, other }          the editor kept both: `other` has the text that did not stay in `note`
//   travel-held { id, say }              `carry`, it is no secret (refused `sure` when it surely is); `stay`, only here
//   travel-gone { say }                  `removed`, she removed them; `back`, she wants them
//   travel-merged { stays, goes, seen }  she joined the two versions in `stays`; `goes` leaves the folder, on every machine, and the one
//                                        left has the name of the note (refused `changed` when `goes` is not the text of hash `seen`)
import { isAbsolute } from 'node:path'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { TravelRefusal, type NotesTravelling } from './travel.ts'

const fail = (code: string, message: string): never => { throw new DoorError(code as ErrorCode, message) }
type Args = Record<string, unknown>

export function registerTravelRequests(api: Pick<TetherDaemon, 'requests'>, travel: NotesTravelling): IDisposable[] {
  const on = (name: string, run: (a: Args) => unknown): IDisposable => api.requests.handle(name, async (a, ctx) => {
    if (ctx.client !== 'app') return fail('not-moderator', 'só o app pede o que viaja das notas')
    try { return await run((a ?? {}) as Args) ?? {} } catch (e) { return e instanceof TravelRefusal ? fail(e.code, e.message) : Promise.reject(e) }
  })
  const path = (a: Args, key: string): string => { const v = a[key]; return typeof v === 'string' && isAbsolute(v) ? v : fail('bad-arg', `${key} precisa ser um caminho absoluto`) }
  const text = (a: Args, key: string): string => { const v = a[key]; return typeof v === 'string' && v !== '' ? v : fail('bad-arg', `${key} é obrigatório`) }
  const oneOf = <T extends string>(a: Args, key: string, all: readonly T[]): T => { const v = a[key] as T; return all.includes(v) ? v : fail('bad-arg', `${key} precisa ser ${all.join(' ou ')}`) }
  return [
    on('travel', (a) => travel.state({ count: a.count === true })),
    on('travel-look', () => travel.look()),
    on('travel-path', async (a) => ({ removed: await travel.removed(path(a, 'path')) })),
    on('travel-touched', () => { travel.touched() }),
    on('travel-renamed', (a) => { travel.renamed(path(a, 'from'), path(a, 'to')) }),
    on('travel-both', (a) => { travel.both(path(a, 'note'), path(a, 'other')) }),
    on('travel-held', (a) => travel.held(text(a, 'id'), oneOf(a, 'say', ['carry', 'stay']))),
    on('travel-gone', (a) => travel.gone(oneOf(a, 'say', ['removed', 'back']))),
    on('travel-merged', (a) => travel.merged(text(a, 'stays'), text(a, 'goes'), text(a, 'seen'))),
  ]
}
