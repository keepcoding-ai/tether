// The daemon's half of who commands what on the person's other machines (travel-rules.ts): writes this machine's own file in
// `api.synced`, reads the others' and hands them to the app, which only shows them. It writes nothing in `objects`, tells no agent, and
// no other module of this extension asks it anything: what arrived is in memory here and in the answer to the person's app.
//
// No clock: a pass is asked at the start, after a change of an owner, an inventory or a desk, when a file arrives and when the one
// setting changes. With the setting off nothing is written or read, and the app is told of nothing.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { render } from '../../../app/shared/records/json.ts'
import type { DaemonSynced, DoorDesks, DoorObjects, DoorReach } from '../../../src/daemon/ext-api.ts'
import { OBJECT_KEYS, type Inventory, type Ownership } from '../rules.ts'
import { LIMITS, NOTHING_AWAY, OWNERS_DIR, machineOf, meaningOf, mergeOwners, ownersDoc, ownersPath, readOwners, saysNothing, type AwayState } from '../travel-rules.ts'

export interface OwnersTravelDeps {
  synced: DaemonSynced
  objects: Pick<DoorObjects, 'ready' | 'get' | 'entries' | 'onDidChange' | 'onDidDrop'>
  desks: Pick<DoorDesks, 'ready' | 'map' | 'onDidChange'>
  /** A pass asked from inside a being's call has the whole tether in sight, not what that being sees. */
  reach?: Pick<DoorReach, 'outside'> | undefined
  /** Whether what she creates travels: the one setting. */
  on(): boolean
  nameOf(id: string): string
  /** The name of this machine in the sync, when it has one. */
  label(): Promise<string | undefined>
  /** What the app would be shown is another: it asks again. */
  tell(): void
  now(): number
  log(msg: string): void
}

export interface OwnersTravel extends IDisposable {
  /** What the other machines say, for the screen. */
  away(): AwayState
  /** Asks for a pass. */
  look(): void
  /** No pass is running or asked. */
  idle(): Promise<void>
}

export function openOwnersTravel(d: OwnersTravelDeps): OwnersTravel {
  let disposed = false
  let away = NOTHING_AWAY
  /** What the file of this machine says since the last pass; undefined: not looked at yet. */
  let said: string | undefined
  let label: string | undefined
  let due = false

  const here = (): Record<string, unknown> | undefined => {
    const map = d.desks.map()
    // Before the app said its desks once, an empty list would be a lie about them.
    if (!map) return undefined
    const get = <T>(kind: 'desk' | 'pane', id: string, key: string): T | undefined => d.objects.get<T>(kind, id, key)
    const paneOwners = d.objects.entries<unknown>('pane', OBJECT_KEYS.owner).flatMap(([id, v]) => { const o = asOwnership(v); return o ? [[id, o] as const] : [] })
    return ownersDoc({
      desks: map.desks, paneOwners, label,
      deskOwner: (id) => asOwnership(get('desk', id, OBJECT_KEYS.owner)), deskInventory: (id) => get<Inventory>('desk', id, OBJECT_KEYS.inventory),
      paneInventory: (id) => get<Inventory>('pane', id, OBJECT_KEYS.inventory), nameOf: d.nameOf,
    })
  }

  async function write(machine: string): Promise<void> {
    const path = ownersPath(machine)
    const text = await d.synced.tryReadText(path)
    const doc = here()
    if (!doc) return
    let was: string | undefined
    try { const v: unknown = JSON.parse(text ?? ''); if (typeof v === 'object' && v !== null && !Array.isArray(v)) was = meaningOf(v as Record<string, unknown>) } catch { /* no file, or one nobody can read: this machine says it again */ }
    const now = meaningOf(doc)
    if (was !== now && !(text === undefined && saysNothing(doc))) {
      if (!d.on()) return
      await d.synced.write(path, render(doc))
    }
    said = now
    // What changed and changed back while it was being written was compared with the old word.
    const after = here()
    if (after && meaningOf(after) !== now) due = true
  }

  async function read(machine: string): Promise<AwayState> {
    const files = (await d.synced.list(OWNERS_DIR)).flatMap((f) => { const of = machineOf(f.path); return of !== undefined && of !== machine && f.size <= LIMITS.file ? [{ path: f.path, of }] : [] }).slice(0, LIMITS.machines)
    const read = await Promise.all(files.map(async (f) => {
      const owners = readOwners(await d.synced.tryReadText(f.path) ?? '', d.now())
      if (!owners) d.log(`donos: ${f.path} não pôde ser lido e ficou de fora`)
      return owners ? [{ machine: f.of, owners }] : []
    }))
    return mergeOwners(read.flat())
  }

  function show(next: AwayState): void {
    if (disposed || JSON.stringify(next) === JSON.stringify(away)) return
    away = next
    d.tell()
  }

  async function pass(): Promise<void> {
    if (!d.on()) { said = undefined; show(NOTHING_AWAY); return }
    await Promise.all([d.objects.ready, d.desks.ready])
    const machine = await d.synced.machine()
    label = await d.label()
    if (disposed) return
    await write(machine).catch((e: unknown) => { d.log(`donos: o que esta máquina diz não foi gravado: ${(e as Error).message}`) })
    const next = await read(machine)
    show(d.on() ? next : NOTHING_AWAY)
  }

  let running: Promise<void> | undefined
  function look(): void {
    if (disposed) return
    due = true
    running ??= outside(async () => {
      while (due && !disposed) {
        due = false
        await pass().catch((e: unknown) => { d.log(`donos: a leitura parou: ${(e as Error).message}`) })
      }
    }).finally(() => { running = undefined; if (due) look() })
  }
  const outside = <T>(fn: () => T): T => (d.reach ? d.reach.outside(fn) : fn())

  /** The desk map is said again at every pane that moves: only what this machine would say matters. */
  const changedHere = (): void => {
    if (disposed || !d.on()) return
    outside(() => { const doc = here(); if (doc && meaningOf(doc) !== said) look() })
  }
  const offs: IDisposable[] = [
    d.objects.onDidChange((e) => { if (e.key === OBJECT_KEYS.owner || e.key === OBJECT_KEYS.inventory) changedHere() }),
    d.objects.onDidDrop((e) => { if (OBJECT_KEYS.owner in e.data || OBJECT_KEYS.inventory in e.data) changedHere() }),
    d.desks.onDidChange(changedHere),
    d.synced.onDidChange((e) => { if (!e.paths || e.paths.some((p) => machineOf(p) !== undefined)) look() }),
  ]
  return {
    away: () => (d.on() ? away : NOTHING_AWAY),
    look,
    async idle() { while (running) await running },
    dispose() { disposed = true; for (const o of offs) o.dispose() },
  }
}

function asOwnership(v: unknown): Ownership | undefined {
  const o = v as Partial<Ownership> | null
  return typeof o === 'object' && o !== null && typeof o.owner === 'string' && typeof o.since === 'string' ? o as Ownership : undefined
}
