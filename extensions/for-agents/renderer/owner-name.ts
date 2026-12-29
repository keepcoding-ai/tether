// The name and the type of an owner in the app: a being (an agent living outside the tether) has no slot, so both are in the mark the
// daemon keeps on the pane object of its id (rules.ts `BeingMark`). A mark that says the id says no name.
// An extension reads only its own objects, so the others ask `beingIdentity`, which for-agents feeds while it is on.
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import { OBJECT_KEYS, type BeingMark, type OwnerId } from '../rules.ts'

type Objects = Pick<TetherUi, 'objects'>

let shared: Objects['objects'] | undefined
const listeners = new Set<(id?: OwnerId) => void>()
const tell = (id?: OwnerId): void => { for (const l of [...listeners]) l(id) }

const markOf = (objects: Objects['objects'], id: OwnerId): BeingMark | undefined => (isBeingId(id) ? objects.get<BeingMark>('pane', id, OBJECT_KEYS.being) : undefined)
const nameIn = (mark: BeingMark | undefined, id: OwnerId): string | undefined => (mark?.name === id ? undefined : mark?.name)

export function beingName(ui: Objects, id: OwnerId): string | undefined {
  return nameIn(markOf(ui.objects, id), id)
}

/** The name and the type of a being, for any extension; undefined for what is no being, or has no mark. */
export function beingIdentity(id: OwnerId): { name?: string; type?: BeingMark['type'] } | undefined {
  const mark = shared && markOf(shared, id)
  if (!mark) return undefined
  const name = nameIn(mark, id)
  return { ...(name !== undefined ? { name } : {}), ...(mark.type ? { type: mark.type } : {}) }
}

/** Fires when what `beingIdentity` answers may have changed: for the being `id`, or for any (undefined). */
export function onDidChangeBeings(listener: (id?: OwnerId) => void): Disposable {
  listeners.add(listener)
  return { dispose: () => { listeners.delete(listener) } }
}

/** for-agents lends its marks to `beingIdentity` while it is on. */
export function shareBeings({ objects }: Objects): Disposable[] {
  shared = objects
  tell()
  return [
    objects.onDidChange((e) => { if (e.kind === 'pane' && e.key === OBJECT_KEYS.being) tell(e.id) }),
    { dispose: () => { if (shared === objects) { shared = undefined; tell() } } },
  ]
}
