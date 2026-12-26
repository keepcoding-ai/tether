// A mirror: things that keep living where they always did (the working copy, which the screens, the agents and other programs read
// and write) and also travel in `api.synced`. Each thing has three sides: the working copy, its files that travel
// (`<root>/<id>/…`), and the base, the hash of the last state in which those two said the same. The base tells who changed.
//
//   <local>/base/<id>.json         the base, and what the listing said of both sides then
//   <local>/antes/<id>/<hash>      every text the mirror wrote over; named by its content, so a pass repeated keeps it once
//
// The order of the writes is what makes a cut harmless: what is written over is kept first, the base goes last, and a lost version is
// settled after everything. Two sides that already say the same only mend the base. The base says beforehand what each file that
// travels was and becomes, so that a write of ours that was cut is not taken for a change of another machine.
import { createHash } from 'node:crypto'
import { extname, join } from 'node:path'
import { mapLimit } from '../../core/limit.ts'
import { SYNCED_FILE_MAX } from '../../core/storage/areas.ts'
import { changedError, errorCode, tooBigError } from '../../exec/atomic-write-async.ts'
import type { DaemonIo, DaemonSynced, SyncedConflict, SyncedFile } from '../ext-api.ts'

/** A working copy, whole. `name`: what it is called on the disk, for things whose name travels too. */
export interface Working { bytes: Uint8Array; name?: string }
/** `removed`: the person removed it. An absence is never that. */
export type State = Working | 'removed'
/** The files of a thing that travel, by path inside its folder (`partes/nome.json`). */
export type Files = ReadonlyMap<string, Uint8Array>

export interface Conflict {
  id: string
  /** Always the same for this thing and this version of ours: make from it the id of the copy, and a pass repeated makes no second one. */
  key: string
  /** This machine's version: the working copy, or the one that lost in a sync (`lost`). */
  ours: State
  /** The version that travels. */
  theirs: State
  /** When ours lost; none for a working copy that was not sent yet. */
  lost?: { at: string }
}
export interface Answer {
  stays: 'ours' | 'theirs'
  /** Another thing to be made first, usually with the version that does not stay. */
  beside?: { id: string; copy: Working }
}

/** What the user of a mirror gives. Anything that throws stops that thing alone, until the next pass. */
export interface MirrorThings {
  /**
   * Every working copy, by its listing only; `name` when the name travels too: a file keeps its size and date under another one.
   * Rejects when their folder is not there: then nothing is done.
   */
  list(): Promise<Iterable<{ id: string; size: number; mtimeMs: number; name?: string }>>
  /** `undefined`: there is none, and nobody said it was removed; the thing is told as `missing` and left alone. */
  read(id: string): Promise<State | undefined>
  /**
   * Writes the working copy, or takes it away (`removed`), only if it still is `was` (null: there is none), asked right before the
   * change; otherwise rejects with `code: 'changed'`. Cut midway, `read` answers the old one or the new one, never a mix.
   */
  write(id: string, to: State, was: State | null): Promise<void>
  /**
   * The files that say `state`, in the order to be written: a new thing's `registro.json` last. `there`: the ones that travel now, for
   * what they hold that the working copy does not. A file left out stays as it is. Throw `Held` for what must not travel.
   */
  toFiles(id: string, state: State, there: Files): Files | Promise<Files>
  /** The working copy that says what the files say, keeping of `here` what is only of this machine. `waiting`: they did not all arrive. */
  fromFiles(id: string, files: Files, here: State | undefined): State | 'waiting' | Promise<State | 'waiting'>
  /** What of a working copy travels, always the same for the same meaning. Default: its name and bytes. */
  said?(id: string, copy: Working): string | Uint8Array
  /** Both changed. May be asked again for the same `key` after a cut. */
  conflict(c: Conflict): Answer | Promise<Answer>
}

/** Thrown by the user of the mirror: this thing stays on this machine for now. */
export class Held extends Error {}

export interface MirrorReport {
  sent: string[]
  brought: string[]
  conflicts: { id: string; stays: Answer['stays']; beside?: string }[]
  /** Its working copy is not there and nobody said it was removed. */
  missing: string[]
  /** Its files did not all arrive yet. */
  waiting: string[]
  /** Kept changing while it was looked at: ask for another pass. */
  moving: string[]
  stopped: { id: string; held: boolean; why: string }[]
}

/** What it needs of `api.io`. */
export type MirrorDisk = Pick<DaemonIo, 'readdir' | 'tryReadText' | 'writeTextAtomic' | 'writeBytes'>
export interface MirrorOptions {
  synced: DaemonSynced
  io: MirrorDisk
  /** `<home>/<ext>-local`. */
  local: string
  /** The folder of the things in the synced area. Default: `registros`. */
  root?: string
  things: MirrorThings
}
export interface Mirror {
  /** One pass over everything. Asked during one, it runs once more after it, however many asked. Rejects when a side cannot be listed. */
  run(): Promise<MirrorReport>
  /**
   * The person wants these `missing` back: a pass that also writes their working copies from what travels. One that is there
   * again is only looked at, one with nothing that travels stays `missing`, and so does one cut before it was written: ask again.
   */
  restore(ids: Iterable<string>): Promise<MirrorReport>
}

interface Base {
  v: 1
  hash?: string
  /** What the listing said of both sides when they were seen equal. */
  seen?: string
  /** Files on their way: what each held and will hold. */
  sending?: Record<string, readonly [was: string | null, to: string]>
  /** Versions decided about together: a half of them left would be asked about as another version. */
  settling?: string[]
}

const ID = /^[a-z0-9_-]{1,64}$/
const READS = 16
/** How many times a thing that changes under our feet is looked at again in a pass. */
const LOOKS = 5

const sha = (...parts: (string | Uint8Array)[]): string => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest('base64url')
}
const same = (a: Uint8Array | undefined, b: Uint8Array): boolean => a !== undefined && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b)
const isMissing = (e: unknown): boolean => errorCode(e) === 'ENOENT'
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)

/** Whether the files are what we were writing, whole or not: each one as it was or as it was going to be, and none besides. */
function halfOfOurs(sending: Base['sending'], files: Files): boolean {
  if (!sending) return false
  return [...files.keys()].every((p) => Object.hasOwn(sending, p))
    && Object.entries(sending).every(([p, [was, to]]) => { const f = files.get(p); return f ? [was, to].includes(sha(f)) : was === null })
}

export function openMirror({ synced, io, local, root = 'registros', things }: MirrorOptions): Mirror {
  const baseOf = (id: string): string => join(local, 'base', `${id}.json`)
  let bases: Map<string, Base> | undefined

  async function loadBases(): Promise<Map<string, Base>> {
    const found = await io.readdir(join(local, 'base')).catch((e: unknown) => { if (isMissing(e)) return []; throw e })
    const ids = found.flatMap((f) => (f.isFile && f.name.endsWith('.json') ? [f.name.slice(0, -5)] : []))
    const out = new Map<string, Base>()
    await mapLimit(ids, READS, async (id) => {
      const text = await io.tryReadText(baseOf(id))
      // One that cannot be read is none: sides that differ are then a conflict, and nothing is written over unasked.
      try { const b = JSON.parse(text ?? 'null') as Base | null; if (b?.v === 1) out.set(id, b) } catch { /* none */ }
    })
    return out
  }

  const hashOf = (id: string, s: State): string => {
    if (s === 'removed') return s
    return things.said ? sha(things.said(id, s)) : sha(s.name ?? '', '\0', s.bytes)
  }

  async function keep(id: string, s: State | undefined): Promise<void> {
    if (s === undefined || s === 'removed') return
    const ext = extname(s.name ?? '')
    await io.writeBytes(join(local, 'antes', id, sha(s.bytes).slice(0, 22) + (/^\.[A-Za-z0-9]{1,12}$/.test(ext) ? ext : '')), s.bytes)
  }

  async function filesOf(id: string, listed?: readonly SyncedFile[]): Promise<Files> {
    const dir = `${root}/${id}`
    const files = listed ?? await synced.list(dir)
    // One that went away since the listing is a change under our feet.
    const read = await mapLimit(files, READS, async (f) => [f.path.slice(dir.length + 1), await synced.readBytes(f.path).catch((e: unknown) => { throw isMissing(e) ? changedError() : e })] as const)
    return new Map(read)
  }

  async function pass(wanted: ReadonlySet<string>): Promise<MirrorReport> {
    const known = bases ??= await loadBases()
    const report: MirrorReport = { sent: [], brought: [], conflicts: [], missing: [], waiting: [], moving: [], stopped: [] }
    const listLost = async (): Promise<Map<string, SyncedConflict[]>> => {
      const out = new Map<string, SyncedConflict[]>()
      for (const c of await synced.conflicts()) {
        const id = c.path.startsWith(`${root}/`) ? c.path.slice(root.length + 1).split('/')[0]! : ''
        if (ID.test(id)) out.set(id, [...out.get(id) ?? [], c])
      }
      return out
    }
    // What lost is listed before any file is read: a version equal to what is read later really is in the folder.
    const lostOf = await listLost()
    const here = new Map([...await things.list()].map((w) => [w.id, w]))
    const there = new Map<string, SyncedFile[]>()
    for (const f of await synced.list(root)) {
      const [id, inside] = f.path.slice(root.length + 1).split('/', 2)
      if (inside === undefined || !ID.test(id!)) continue
      const own = there.get(id!)
      if (own) own.push(f); else there.set(id!, [f])
    }

    const put = async (id: string, base: Omit<Base, 'v'>): Promise<void> => {
      const next: Base = { v: 1, ...base }
      await io.writeTextAtomic(baseOf(id), `${JSON.stringify(next)}\n`)
      known.set(id, next)
    }

    /** Writes the files that say `state`; `after`: the hash of the base once they are there. */
    async function send(id: string, state: State, files: Files, after: string | undefined): Promise<void> {
      const want = await things.toFiles(id, state, files)
      const diff = [...want].filter(([p, bytes]) => !same(files.get(p), bytes))
      for (const [, bytes] of diff) if (bytes.byteLength > SYNCED_FILE_MAX) throw tooBigError(SYNCED_FILE_MAX)
      const whole: Files = new Map([...files, ...want])
      const back = await things.fromFiles(id, whole, state)
      // What the files cannot say would come back as a change of another machine, over what the person wrote.
      if (back === 'waiting' || hashOf(id, back) !== hashOf(id, state)) throw new Error('os arquivos que viajam não dizem o mesmo que a cópia de trabalho; nada foi gravado')
      await put(id, { hash: known.get(id)?.hash, sending: Object.fromEntries([...whole].map(([p, bytes]) => { const was = files.get(p); return [p, [was ? sha(was) : null, sha(bytes)]] })) })
      if (files.size === 0) await synced.writeNew(diff.map(([p, bytes]) => [`${root}/${id}/${p}`, bytes]))
      else for (const [p, bytes] of diff) await synced.write(`${root}/${id}/${p}`, bytes, { was: files.get(p) ?? null })
      await put(id, { hash: after })
    }

    /** Makes the copy a conflict asks for, unless an earlier pass did. */
    async function beside(id: string, a: Answer): Promise<void> {
      if (!a.beside) return
      const { id: other, copy } = a.beside
      if (other === id || !ID.test(other)) throw new Error(`id inválido para a cópia ao lado: ${other}`)
      if (known.get(other)?.hash === undefined && await things.read(other) === undefined) await things.write(other, copy, null)
      queue.add(other)
    }

    async function ask(c: Omit<Conflict, 'key'>): Promise<Answer> {
      const a = await things.conflict({ ...c, key: sha(c.id, '\0', hashOf(c.id, c.ours)) })
      await beside(c.id, a)
      report.conflicts.push({ id: c.id, stays: a.stays, ...(a.beside ? { beside: a.beside.id } : {}) })
      return a
    }

    /** One look at a thing, and at most one act. `lost` loses what was settled. Answers whether there is more to look at. */
    async function look(id: string, lost: SyncedConflict[], listed?: readonly SyncedFile[], seen?: string): Promise<boolean> {
      const cut = known.get(id)
      if (cut?.settling) {
        for (const c of cut.settling) await synced.settle(c)
        lost.splice(0, lost.length, ...lost.filter((c) => !cut.settling!.includes(c.id)))
        await put(id, { ...cut, settling: undefined })
      }
      const mine = await things.read(id)
      const files = await filesOf(id, listed)
      const base = known.get(id)
      const b = base?.hash
      const resumed = halfOfOurs(base?.sending, files)

      let theirs: State | 'waiting' | undefined
      if (files.size > 0) {
        try { theirs = await things.fromFiles(id, files, mine) } catch (e) { if (!resumed || mine === undefined) throw e; theirs = 'waiting' }
        if (theirs === 'waiting' && (!resumed || mine === undefined)) { report.waiting.push(id); return false }
      }
      const v = theirs === undefined || theirs === 'waiting' ? undefined : hashOf(id, theirs)
      /** The versions that lost in the same sync are one state of the thing. */
      const lostState = async (group: readonly SyncedConflict[]): Promise<State | 'waiting'> => {
        const over = await Promise.all(group.map(async (c) => [c.path.slice(root.length + id.length + 2), await synced.readLost(c.id)] as const))
        return things.fromFiles(id, new Map([...files, ...over]), mine)
      }
      const settle = async (group: readonly SyncedConflict[]): Promise<void> => {
        const now = known.get(id)
        if (group.length > 1) await put(id, { ...now, settling: group.map((c) => c.id) })
        for (const c of group) { await synced.settle(c.id); lost.splice(lost.indexOf(c), 1) }
        if (group.length > 1) await put(id, { ...now })
      }
      const bring = async (to: State): Promise<void> => {
        await keep(id, mine)
        await things.write(id, to, mine ?? null)
        await put(id, { hash: hashOf(id, to) })
        report.brought.push(id)
      }

      if (mine === undefined) {
        if (theirs === undefined || theirs === 'waiting') { if (b !== undefined && b !== 'removed') report.missing.push(id); return false }
        if (theirs !== 'removed') {
          if (b !== undefined && b !== 'removed' && !wanted.has(id)) { report.missing.push(id); return false }
          await bring(theirs)
          return lost.length > 0
        }
      }
      const ours: State = mine ?? 'removed'
      const t = hashOf(id, ours)

      if (theirs === undefined && ours === 'removed') {
        if (b !== t) await put(id, { hash: t })
        return false
      }
      if (v !== t) {
        // The working copy went on from the version that lost: that one is an earlier text of the same writing, and asks nothing.
        if (b !== undefined && b !== t && theirs !== undefined && theirs !== 'waiting') {
          for (const group of groups(lost)) {
            const state = await lostState(group)
            if (state === 'waiting' || hashOf(id, state) !== b) continue
            await keep(id, state)
            await settle(group)
          }
        }
        if (theirs === undefined || theirs === 'waiting' || resumed || b === v) {
          await send(id, ours, files, t)
          report.sent.push(id)
          // A half of a version that lost may have been in the folder, and what is there is not listed as lost.
          if (resumed) lost.splice(0, lost.length, ...(await listLost()).get(id) ?? [])
        } else if (b === t) await bring(theirs)
        else {
          const a = await ask({ id, ours, theirs })
          if (a.stays === 'theirs') await bring(theirs)
          else {
            await keep(id, theirs)
            await send(id, ours, files, t)
            report.sent.push(id)
          }
        }
        return lost.length > 0
      }

      if (b !== t || base?.sending || (seen !== undefined && base?.seen !== seen)) await put(id, { hash: t, ...(seen !== undefined ? { seen } : {}) })
      const [group] = groups(lost)
      if (!group) return false
      const state = await lostState(group)
      if (state === 'waiting') { report.waiting.push(id); return false }
      if (hashOf(id, state) !== t) {
        const a = await ask({ id, ours: state, theirs: theirs as State, lost: { at: group[0]!.at } })
        if (a.stays === 'ours') {
          // The next look brings it to the working copy, finds this version equal, and settles it.
          await keep(id, theirs as State)
          await send(id, state, files, t)
          return true
        }
      }
      await settle(group)
      return lost.length > 0
    }

    const queue = new Set([...here.keys(), ...there.keys(), ...known.keys(), ...lostOf.keys()])
    for (const id of queue) { // what is added on the way is reached too
      const lost = lostOf.get(id) ?? []
      const w = here.get(id)
      const listed = there.get(id) ?? []
      const seen = sha(JSON.stringify([w ? [w.size, w.mtimeMs, ...(w.name === undefined ? [] : [w.name])] : null, ...listed.map((f) => [f.path, f.size, f.mtimeMs])]))
      const base = known.get(id)
      if (base?.seen === seen && !base.sending && !base.settling && lost.length === 0) continue
      try {
        if (!ID.test(id)) throw new Error(`id inválido: ${id}`)
        let [moved, first, more] = [0, true, true]
        // The acts are few: more than these is a user whose two ways do not agree.
        for (let left = LOOKS + 4 * (1 + lost.length); more; left--) {
          if (moved >= LOOKS || left <= 0) { report.moving.push(id); break }
          try { more = first ? await look(id, lost, listed, seen) : await look(id, lost) } catch (e) {
            if (errorCode(e) !== 'changed') throw e
            moved++
          }
          first = false
        }
      } catch (e) { report.stopped.push({ id, held: e instanceof Held, why: reasonOf(e) }) }
    }
    return report
  }

  let running: Promise<unknown> = Promise.resolve()
  let next: Promise<MirrorReport> | undefined
  let asked = new Set<string>()
  function run(): Promise<MirrorReport> {
    if (next) return next
    const mine = next = running.then(() => {
      const wanted = asked
      asked = new Set()
      next = undefined
      return pass(wanted)
    })
    running = mine.catch(() => undefined)
    return mine
  }
  return { run, restore(ids) { for (const id of ids) asked.add(id); return run() } }
}

/** The versions of one sync together, the oldest first. A second version of the same file (written while the sync resolved the first) is another state. */
function groups(lost: readonly SyncedConflict[]): SyncedConflict[][] {
  const out: SyncedConflict[][] = []
  for (const c of lost) {
    const own = out.find((g) => g[0]!.at === c.at && g.every((o) => o.path !== c.path))
    if (own) own.push(c); else out.push([c])
  }
  return out
}
