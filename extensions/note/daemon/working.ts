// The working copy of the notes that travel (#84): the files of "Minhas notas", which the editor, the agents and any other program
// write without telling anyone, each known by an id through a map of names. It is the side of the mirror
// (src/daemon/records/mirror.ts) that looks at the folder: what is new, renamed, gone, or not to be touched now.
//
//   <local>/mapa.json          id -> name, and what the file held when it was last seen
//   <local>/mapa.jsonl         what changed in it since, a line each; folded into it at the end of a pass
//   <local>/removidas/…        the files of notes removed on another machine, or taken away here with "tirar a outra"
//
// An entry goes to the map before its file is written: cut in between, the next look finds which of the two is on the disk and never
// takes the file that is not there yet for one she removed.
import { createHash, randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { mapLimit } from '../../../src/core/limit.ts'
import { SYNCED_FILE_MAX } from '../../../src/core/storage/areas.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { Held, type State } from '../../../src/daemon/records/mirror.ts'
import { changedError, errorCode } from '../../../src/exec/atomic-write-async.ts'
import { baseOf, freePath, nameKey, tooManyGone, travels, type NoteRef, type VersionRef } from '../travel-rules.ts'

interface Coming { name: string; disk: string; hash: string; /** The file it takes the place of. */ from?: string }
interface Entry {
  /** What it is called on every machine. */
  name: string
  /** What it is called here, when the name was taken or this disk does not take it. */
  disk?: string
  hash?: string
  size?: number
  mtimeMs?: number
  removed?: string
  /** Not in the folder, and she has not said whether she removed it. */
  gone?: true
  /** It was sent once, or came from another machine. */
  went?: true
  /** The note this one is another version of. */
  twin?: string
  /**
   * Put beside its note, which has not been written yet with the version that travels: the text it was given, and the hash of that
   * version. When she saves the note in between, the next try gives this one her newer text, instead of making one more.
   */
  beside?: { hash: string; theirs: string }
  /** A write of ours on its way. */
  coming?: Coming
  /** She joined the two in this one, and it is taking the place of the note it is a version of, whose text was `was`. */
  over?: { id: string; was: string }
}

/** The folder is not there, and it had notes. */
export class FolderAway extends Error {}
/** Written a moment ago: whoever writes it may not have finished. */
export class Busy extends Error {}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('base64url')
const absent = (e: unknown): boolean => errorCode(e) === 'ENOENT' || errorCode(e) === 'ENOTDIR'
const equal = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b)
const asUuid = (hex: string): string => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
/** An id that comes from what it is made of. */
export const idFrom = (...parts: (string | Uint8Array)[]): string => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p).update('\0')
  return asUuid(h.digest('hex'))
}
const READS = 16

interface Seen { size: number; mtimeMs: number }
/** A thing that travels and has no name here yet. */
export interface Unnamed { id: string; name: string; size: number; bytes(): Promise<Uint8Array> }

export interface WorkingDeps {
  io: DaemonIo
  /** "Minhas notas". */
  folder: string
  local: string
  /** A file written less than this ago is left for later. */
  quiet: number
  now(): number
  /** What travels and is not in the map, asked for only when the folder has files the map does not know. */
  unnamed(known: (id: string) => boolean): Promise<Unnamed[]>
  /** A file of the folder was written (`from`: it had this name before), or taken away, by the mirror. Absolute paths. */
  wrote(path: string, from?: string): void
}

export class WorkingNotes {
  readonly #d: WorkingDeps
  #map = new Map<string, Entry>()
  #loading: Promise<void> | undefined
  #dirty = false
  /** Every file of the folder at the last look, by name key. */
  #taken = new Map<string, string>()
  #renames: { from: string; to: string }[] = []
  #pairs: { note: string; other: string }[] = []
  #takeAway = new Map<string, { stays: string; was: string }>()
  #refused = new Set<string>()
  /** Something was left for a later pass because it was being written. */
  busy = false

  constructor(deps: WorkingDeps) { this.#d = deps }

  #path(disk: string): string { return join(this.#d.folder, ...disk.split('/')) }
  #ref(id: string, e: Entry): NoteRef { const name = e.disk ?? e.name; return { id, name, path: this.#path(name) } }
  ref(id: string): NoteRef | undefined { const e = this.#map.get(id); return e && this.#ref(id, e) }
  name(id: string): string | undefined { return this.#map.get(id)?.name }

  // ---- the map ----

  /** Once, whoever asks first. */
  load(): Promise<void> { return this.#loading ??= this.#read().catch((e: unknown) => { this.#loading = undefined; throw e }) }
  async #read(): Promise<void> {
    const { io, local } = this.#d
    await io.mkdirp(local)
    const text = await io.tryReadText(join(local, 'mapa.json'))
    try { for (const [id, e] of Object.entries((JSON.parse(text ?? '{}') as { notes?: Record<string, Entry> }).notes ?? {})) this.#map.set(id, e) } catch { /* the files find their ids again by what travels */ }
    for (const line of (await io.tryReadText(join(local, 'mapa.jsonl')) ?? '').split('\n')) {
      try {
        const [id, e] = JSON.parse(line) as [string, Entry | null]
        if (e) this.#map.set(id, e); else this.#map.delete(id)
        this.#dirty = true
      } catch { /* empty, or cut short */ }
    }
  }
  async #put(id: string, e: Entry | undefined): Promise<void> {
    await this.#d.io.appendText(join(this.#d.local, 'mapa.jsonl'), `${JSON.stringify([id, e ?? null])}\n`)
    if (e) this.#map.set(id, e); else this.#map.delete(id)
    this.#dirty = true
  }
  async save(): Promise<void> {
    if (!this.#dirty) return
    this.#dirty = false
    try {
      await this.#d.io.writeTextAtomic(join(this.#d.local, 'mapa.json'), `${JSON.stringify({ v: 1, notes: Object.fromEntries(this.#map) })}\n`)
    } catch (e) { this.#dirty = true; throw e }
    await this.#d.io.rm(join(this.#d.local, 'mapa.jsonl'))
  }

  // ---- what she did, told by the app ----

  /** A note, or a folder of them, has another name; paths inside the folder. */
  renamed(from: string, to: string): void { this.#renames.push({ from, to }) }
  /** `other` was made from `note` with the text that did not stay in it. */
  paired(note: string, other: string): void { this.#pairs.push({ note, other }) }
  /**
   * She joined the two: `goes` leaves the folder at the next look, if its text still is `was`, and `stays` has the name of the note.
   * Says whether the two are a pair.
   */
  merged(stays: string, goes: string, was: string): boolean {
    if (!this.pairs().some((p) => (p.note.id === stays && p.other.id === goes) || (p.note.id === goes && p.other.id === stays))) return false
    this.#refused.delete(goes)
    this.#takeAway.set(goes, { stays, was })
    return true
  }
  /** It was not taken away, for it has another text. */
  refused(goes: string): boolean { return this.#refused.delete(goes) }
  /** The ones that are gone were removed by her. */
  async removeGone(): Promise<void> {
    for (const [id, e] of this.#map) if (e.gone) await this.#put(id, { ...e, gone: undefined, removed: this.#stamp() })
  }

  // ---- what is told ----

  /** What the map knows of a file that is not there: `coming` when it may be written, or asked about. */
  missing(name: string): 'removed' | 'coming' | undefined {
    let found: 'removed' | undefined
    for (const e of this.#map.values()) {
      if (nameKey(e.disk ?? e.name) !== nameKey(name)) continue
      // One that was here and is not any more: the next look takes it as removed.
      if (e.removed || (e.hash !== undefined && !e.gone && !e.coming)) found = 'removed'; else return 'coming'
    }
    return found
  }
  gone(): string[] { return [...this.#map].flatMap(([id, e]) => (e.gone ? [id] : [])) }
  pairs(): { note: VersionRef; other: VersionRef }[] {
    const version = (id: string, e: Entry): VersionRef => ({ ...this.#ref(id, e), hash: e.hash ?? '' })
    return [...this.#map].flatMap(([id, e]) => {
      const note = e.twin === undefined ? undefined : this.#map.get(e.twin)
      return note && !e.removed && !e.gone && !note.removed && !note.gone ? [{ note: version(e.twin!, note), other: version(id, e) }] : []
    })
  }
  twin(id: string): string | undefined { return this.#map.get(id)?.twin }
  has(id: string): boolean { return this.#map.has(id) }
  /** Notes that were never sent. */
  fresh(): number { let n = 0; for (const e of this.#map.values()) if (!e.went && !e.removed && !e.gone) n++; return n }
  isFresh(id: string): boolean { const e = this.#map.get(id); return e !== undefined && !e.went }
  went(id: string): void { const e = this.#map.get(id); if (e && !e.went) { e.went = true; this.#dirty = true } }
  async setTwin(id: string, twin: string): Promise<void> { const e = this.#map.get(id); if (e && e.twin !== twin) await this.#put(id, { ...e, twin }) }

  /** `id` was put beside its note, which is about to be written with the version of hash `theirs`. */
  async setBeside(id: string, theirs: string): Promise<void> { const e = this.#map.get(id); if (e?.hash !== undefined) await this.#put(id, { ...e, beside: { hash: e.hash, theirs } }) }
  /** The note was written: what is beside it is a note like any other. */
  async endBeside(note: string): Promise<void> { for (const [id, e] of this.#map) if (e.beside && e.twin === note) await this.#put(id, { ...e, beside: undefined }) }
  /**
   * The one put beside `note` by a try that did not end, over the same version, gets `bytes`; only while nobody wrote in it. The text
   * it had is kept in `antes/`, by its content as the mirror keeps the others. Answers which, if there is one.
   */
  async besideAgain(note: string, theirs: string, bytes: Uint8Array): Promise<string | undefined> {
    const { io, local } = this.#d
    for (const [id, e] of this.#map) {
      if (e.twin !== note || e.beside?.theirs !== theirs || e.removed || e.gone || e.coming) continue
      const disk = e.disk ?? e.name
      const was = await io.readBytes(this.#path(disk)).catch((err: unknown) => { if (absent(err)) return undefined; throw err })
      if (!was || sha(was) !== e.beside.hash) continue
      if (equal(was, bytes)) return id
      await io.writeBytes(join(local, 'antes', id, sha(was).slice(0, 22) + extname(disk)), was)
      await io.writeBytes(this.#path(disk), bytes, { was })
      await this.#seen(id, { ...e, hash: sha(bytes), beside: { hash: sha(bytes), theirs } }, disk)
      this.#d.wrote(this.#path(disk))
      return id
    }
    return undefined
  }

  // ---- the folder ----

  #stamp(): string { return new Date(this.#d.now()).toISOString() }
  #justWritten(f: Seen): boolean { const age = this.#d.now() - f.mtimeMs; return age > -1000 && age < this.#d.quiet }

  /** Every file that can go, by its path inside the folder. Links are not followed. Throws `FolderAway` when there is no folder. */
  async files(): Promise<Map<string, Seen>> {
    const { io, folder } = this.#d
    const names: string[] = []
    let level = ['']
    while (level.length > 0) {
      const next: string[] = []
      await mapLimit(level, READS, async (dir) => {
        const found = await io.readdir(dir === '' ? folder : this.#path(dir)).catch((e: unknown) => { if (absent(e)) return undefined; throw e })
        if (dir === '' && !found) throw new FolderAway(folder)
        for (const f of found ?? []) {
          const name = dir === '' ? f.name : `${dir}/${f.name}`
          if (!travels(name)) continue
          if (f.isDirectory) next.push(name); else if (f.isFile) names.push(name)
        }
      })
      level = next
    }
    const out = new Map<string, Seen>()
    await mapLimit(names.sort(), READS, async (name) => {
      const s = await io.stat(this.#path(name)).catch((e: unknown) => { if (absent(e)) return undefined; throw e })
      if (s?.isFile) out.set(name, { size: s.size, mtimeMs: s.mtimeMs })
    })
    return out
  }

  async #hashOf(disk: string): Promise<string | undefined> {
    return await this.#d.io.readBytes(this.#path(disk)).then(sha, (e: unknown) => { if (absent(e)) return undefined; throw e })
  }

  /** Moves a file out of the folder, to where nothing deletes it, only while it holds what `is` says. */
  async #putAway(disk: string, is: (bytes: Uint8Array) => boolean): Promise<void> {
    const { io, local } = this.#d
    const file = this.#path(disk)
    const to = join(local, 'removidas', `${this.#stamp().replace(/:/g, '')}-${randomUUID().slice(0, 4)}`, baseOf(disk))
    await io.mkdirp(join(to, '..'))
    try { await io.rename(file, to) } catch (e) {
      if (absent(e)) throw changedError()
      if (errorCode(e) !== 'EXDEV') throw e
      // The folder is on another disk.
      const bytes = await io.readBytes(file)
      if (!is(bytes)) throw changedError()
      await io.writeBytes(to, bytes)
      if (!equal(await io.readBytes(file), bytes)) throw changedError()
      await io.rm(file)
      return
    }
    if (is(await io.readBytes(to))) return
    // Written between the look and the move.
    if (!(await io.exists(file))) await io.rename(to, file)
    throw changedError()
  }

  /**
   * The version `id` takes the place of the note it is of: that note goes on being the same one on every machine, with this text, and
   * the version is removed. So no machine ever has two files for one name, whatever arrives first. The entry says it (`over`) from
   * before the first move to after the last: each step finds out by the disk whether it was done.
   */
  async #takePlace(id: string): Promise<void> {
    const { io } = this.#d
    const e = this.#map.get(id)!
    const { id: over, was } = e.over!
    const o = this.#map.get(over)
    const leave = async (): Promise<void> => { this.#refused.add(over); await this.#put(id, { ...e, over: undefined }) }
    if (!o || e.removed) return leave()
    const [from, to] = [e.disk ?? e.name, o.disk ?? o.name]
    const mine = await this.#hashOf(from)
    const there = await this.#hashOf(to)
    if (mine === undefined) {
      // Moved already, or she took it away after a cut.
      if (there === undefined || there === was) return leave()
    } else {
      if (there !== undefined) {
        try { await this.#putAway(to, (b) => sha(b) === was) } catch (err) { if (errorCode(err) !== 'changed') throw err; return leave() }
      }
      // Written again meanwhile.
      if (await io.exists(this.#path(to))) return leave()
      await io.rename(this.#path(from), this.#path(to))
    }
    await this.#seen(over, { ...o, hash: mine ?? there!, gone: undefined, removed: undefined, coming: undefined }, to)
    await this.#put(id, { ...e, over: undefined, gone: undefined, removed: this.#stamp() })
    this.#d.wrote(this.#path(to), this.#path(from))
    this.#d.wrote(this.#path(to))
  }

  /**
   * Looks at the folder and settles which file is which note. Answers the notes that are there. `back`: she wants the ones that are
   * gone, so a folder that is not there is one to be made.
   */
  async look(back = false): Promise<{ id: string; size: number; mtimeMs: number; name: string }[]> {
    await this.load()
    this.busy = false
    const live = (e: Entry): boolean => !e.removed
    const rename = (e: Entry, disk: string): Entry => ({ ...e, name: disk, disk: undefined })

    for (const { from, to } of this.#renames.splice(0)) {
      for (const [id, e] of this.#map) {
        const disk = e.disk ?? e.name
        if (live(e) && (disk === from || disk.startsWith(`${from}/`))) await this.#put(id, rename(e, to + disk.slice(from.length)))
      }
    }
    for (const [id, e] of this.#map) if (e.over) await this.#takePlace(id)
    for (const [id, { stays, was }] of this.#takeAway) {
      const e = this.#map.get(id)
      const s = this.#map.get(stays)
      if (!e || !live(e)) { this.#takeAway.delete(id); continue }
      const disk = e.disk ?? e.name
      if (await this.#hashOf(disk) !== was) this.#refused.add(id)
      else if (s && live(s) && s.twin === id) {
        await this.#put(stays, { ...s, over: { id, was } })
        await this.#takePlace(stays)
      } else {
        try {
          await this.#putAway(disk, (b) => sha(b) === was)
          await this.#put(id, { ...e, gone: undefined, removed: this.#stamp() })
          this.#d.wrote(this.#path(disk))
        } catch (err) { if (errorCode(err) !== 'changed') throw err; this.#refused.add(id) }
      }
      this.#takeAway.delete(id)
    }

    let files: Map<string, Seen>
    try { files = await this.files() } catch (err) {
      if (!(err instanceof FolderAway)) throw err
      const had = [...this.#map].filter(([, e]) => live(e) && e.went && !(e.coming && e.hash === undefined))
      if (had.length > 0 && !back) {
        for (const [id, e] of had) if (!e.gone) await this.#put(id, { ...e, gone: true })
        throw err
      }
      files = new Map()
    }

    // Writes of ours that were cut: the file is there with what it was going to have, or it is as it was.
    for (const [id, e] of this.#map) {
      const c = e.coming
      if (!c) continue
      const f = files.get(c.disk)
      if (f && await this.#hashOf(c.disk) === c.hash) {
        if (c.from !== undefined && c.from !== c.disk && files.has(c.from) && e.hash !== undefined) {
          const was = e.hash
          await this.#putAway(c.from, (b) => sha(b) === was).then(() => { files.delete(c.from!) }, (err: unknown) => { if (errorCode(err) !== 'changed') throw err })
        }
        await this.#put(id, { ...this.#arrived(e, c), ...f })
      } else if (e.hash === undefined && !e.removed) await this.#put(id, undefined)
      else await this.#put(id, { ...e, coming: undefined })
    }

    const free = new Map(files)
    const at = new Map<string, Seen>()
    const claim = async (id: string, disk: string, change: (e: Entry) => Entry = (e) => e): Promise<void> => {
      const f = free.get(disk)!
      free.delete(disk)
      at.set(id, f)
      const e = this.#map.get(id)!
      const next = change({ ...e, gone: undefined })
      if (e.gone || (next.disk ?? next.name) !== (e.disk ?? e.name) || e.removed) await this.#put(id, next)
    }
    const lost: string[] = []
    for (const [id, e] of this.#map) if (live(e)) { if (free.has(e.disk ?? e.name)) await claim(id, e.disk ?? e.name); else lost.push(id) }

    // The same name in other letters: on most disks that is one file.
    const byKey = new Map([...free.keys()].map((d) => [nameKey(d), d]))
    const missing = new Set<string>()
    for (const id of lost) {
      const e = this.#map.get(id)!
      const disk = byKey.get(nameKey(e.disk ?? e.name))
      if (disk !== undefined && free.has(disk)) await claim(id, disk, (x) => rename(x, disk)); else missing.add(id)
    }

    // One being written is no note yet, and what is gone may be it: nothing is said to be removed meanwhile.
    let unsure = false
    for (const [disk, f] of free) if (this.#justWritten(f)) { free.delete(disk); unsure = this.busy = true }

    const hashes = new Map<string, string>()
    const byHash = new Map<string, string[]>()
    await mapLimit([...free].filter(([, f]) => f.size <= SYNCED_FILE_MAX), READS, async ([disk]) => {
      const h = await this.#hashOf(disk)
      if (h !== undefined) { hashes.set(disk, h); byHash.set(h, [...byHash.get(h) ?? [], disk]) }
    })
    const lostBy = new Map<string, string[]>()
    for (const id of missing) { const e = this.#map.get(id)!; if (e.hash !== undefined && e.size !== 0) lostBy.set(e.hash, [...lostBy.get(e.hash) ?? [], id]) }
    for (const [hash, ids] of lostBy) {
      const now = byHash.get(hash) ?? []
      for (const id of ids) {
        const e = this.#map.get(id)!
        const disk = ids.length === 1 && now.length === 1 ? now[0] : now.find((d) => free.has(d) && baseOf(d) === baseOf(e.disk ?? e.name))
        if (disk === undefined || !free.has(disk)) continue
        missing.delete(id)
        await claim(id, disk, (x) => rename(x, disk))
      }
    }

    // A file that comes back under the name of a removed note is that note: an editor that takes it away to write it, or an undo.
    const removed = new Map([...this.#map].filter(([, e]) => e.removed).sort(([, a], [, b]) => (a.removed! < b.removed! ? -1 : 1)).map(([id, e]) => [e.disk ?? e.name, id]))
    for (const disk of [...free.keys()]) { const id = removed.get(disk); if (id !== undefined) await claim(id, disk, (x) => ({ ...x, removed: undefined })) }

    // Notes she copied by hand to more than one machine are one note.
    const unnamed = free.size === 0 ? [] : await this.#d.unnamed((id) => this.#map.has(id))
    for (const u of unnamed) {
      const f = free.get(u.name)
      if (!f || f.size !== u.size || !hashes.has(u.name) || sha(await u.bytes()) !== hashes.get(u.name)) continue
      this.#map.set(u.id, { name: u.name, went: true })
      await this.#put(u.id, this.#map.get(u.id))
      await claim(u.id, u.name)
    }
    for (const [disk] of [...free]) {
      const hash = hashes.get(disk)
      // The first time, from what it holds: a copy on a machine that was not heard of yet gets the same id. An empty one says nothing.
      const same = hash === undefined || free.get(disk)!.size === 0 ? undefined : idFrom('nota', disk, hash)
      const id = same === undefined || this.#map.has(same) || unnamed.some((u) => u.id === same) ? randomUUID() : same
      await this.#put(id, { name: disk, ...(hash === undefined ? {} : { hash }) })
      await claim(id, disk)
    }

    for (const id of missing) if (!this.#map.get(id)!.went) { missing.delete(id); if (!unsure) await this.#put(id, undefined) }
    if (!unsure && !back) {
      const all = [...this.#map.values()].filter((e) => live(e) && e.went).length
      const ask = tooManyGone(missing.size, all)
      for (const id of missing) {
        const e = this.#map.get(id)!
        if (!e.gone) await this.#put(id, ask ? { ...e, gone: true } : { ...e, removed: this.#stamp() })
      }
    }

    this.#pairs = this.#pairs.filter(({ note, other }) => {
      const idOf = (disk: string): string | undefined => [...this.#map].find(([id, e]) => at.has(id) && nameKey(e.disk ?? e.name) === nameKey(disk))?.[0]
      const [a, b] = [idOf(note), idOf(other)]
      if (a === undefined || b === undefined) return this.busy
      this.#map.get(b)!.twin = a
      this.#dirty = true
      return false
    })

    this.#taken = new Map([...files.keys()].map((d) => [nameKey(d), d]))
    // Which file is which is on the disk before anything of it is sent.
    await this.save()
    return [...at].map(([id, f]) => ({ id, ...f, name: this.#map.get(id)!.name }))
  }

  async read(id: string): Promise<State | undefined> {
    const e = this.#map.get(id)
    if (!e || e.gone) return undefined
    if (e.removed) return 'removed'
    const file = this.#path(e.disk ?? e.name)
    const s = await this.#d.io.stat(file).catch((err: unknown) => { if (absent(err)) return undefined; throw err })
    if (!s?.isFile) return undefined
    if (s.mtimeMs !== e.mtimeMs && this.#justWritten(s)) { this.busy = true; throw new Busy() }
    if (s.size > SYNCED_FILE_MAX) throw new Held('passa de 95 MB, o maior que o repositório aceita')
    const bytes = await this.#d.io.readBytes(file).catch((err: unknown) => { throw absent(err) ? changedError() : err })
    const hash = sha(bytes)
    if (e.hash !== hash || e.size !== s.size || e.mtimeMs !== s.mtimeMs) { Object.assign(e, { hash, size: s.size, mtimeMs: s.mtimeMs }); this.#dirty = true }
    return { bytes, name: e.name }
  }

  /** The entry once its write ended. */
  #arrived(e: Entry, c: Coming): Entry {
    return { ...e, name: c.name, disk: c.disk === c.name ? undefined : c.disk, hash: c.hash, removed: undefined, gone: undefined, coming: undefined, went: true }
  }

  async write(id: string, to: State, was: State | null, twin?: string): Promise<void> {
    const { io } = this.#d
    const e = this.#map.get(id)
    const here = was === null || was === 'removed' ? undefined : was
    const old = here && e ? e.disk ?? e.name : undefined
    if (to === 'removed') {
      if (!here || old === undefined) throw changedError()
      await this.#putAway(old, (b) => equal(b, here.bytes))
      await this.#put(id, { ...e!, removed: this.#stamp() })
      this.#taken.delete(nameKey(old))
      this.#d.wrote(this.#path(old))
      return
    }
    const name = to.name!
    if (here && old !== undefined && e!.name === name) {
      await io.writeBytes(this.#path(old), to.bytes, { was: here.bytes })
      await this.#seen(id, { ...e!, hash: sha(to.bytes), went: true }, old)
      this.#d.wrote(this.#path(old))
      return
    }
    const disk = freePath(name, (d) => { const t = this.#taken.get(nameKey(d)); return t !== undefined && t !== old })
    const c: Coming = { name, disk, hash: sha(to.bytes), ...(old === undefined ? {} : { from: old }) }
    const next: Entry = { ...(e ?? { name }), ...(twin === undefined ? {} : { twin }), coming: c }
    await this.#put(id, next)
    try {
      if (!here || old === undefined) await io.writeBytes(this.#path(disk), to.bytes, { was: null })
      else {
        const now = await io.readBytes(this.#path(old)).catch((err: unknown) => { throw absent(err) ? changedError() : err })
        if (!equal(now, here.bytes)) throw changedError()
        const onlyLetters = nameKey(disk) === nameKey(old)
        if (equal(now, to.bytes)) {
          if (!onlyLetters && await io.exists(this.#path(disk))) throw changedError()
          await io.mkdirp(join(this.#path(disk), '..'))
          await io.rename(this.#path(old), this.#path(disk))
        } else {
          if (onlyLetters) await io.rename(this.#path(old), this.#path(disk))
          await io.writeBytes(this.#path(disk), to.bytes, { was: onlyLetters ? here.bytes : null })
          // Written again under the old name meanwhile: that text stays there, as a note of its own.
          if (!onlyLetters) await this.#putAway(old, (b) => equal(b, here.bytes)).catch((err: unknown) => { if (errorCode(err) !== 'changed') throw err })
        }
      }
    } catch (err) {
      // The file may be there already: the next look finds which of the two is.
      if (errorCode(err) !== 'changed') throw err
      // Somebody has that name since the look.
      if ( nameKey(disk) !== nameKey(old ?? '') && await io.exists(this.#path(disk))) this.#taken.set(nameKey(disk), disk)
      await this.#put(id, e)
      throw err
    }
    if (old !== undefined) this.#taken.delete(nameKey(old))
    this.#taken.set(nameKey(disk), disk)
    await this.#seen(id, this.#arrived(next, c), disk)
    this.#d.wrote(this.#path(disk), old === undefined ? undefined : this.#path(old))
  }

  /** Keeps what the file is now, so that a write of ours is not taken for somebody else's. */
  async #seen(id: string, e: Entry, disk: string): Promise<void> {
    const s = await this.#d.io.stat(this.#path(disk)).catch(() => undefined)
    await this.#put(id, { ...e, ...(s ? { size: s.size, mtimeMs: s.mtimeMs } : {}) })
  }
}
