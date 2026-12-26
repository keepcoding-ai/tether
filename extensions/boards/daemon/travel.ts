// The boards going to the person's other machines: a mirror (src/daemon/records/mirror.ts) between the records of the store, which
// stay what the screens and the agents read and write, and the files of travel-rules.ts in `api.synced`. It runs only while her
// setting for the boards is `on`; with `off` or `ask` nothing here reads or writes a thing. No clock: a pass is asked at the start,
// after each change of a record, when something arrives, after a send, when a desk comes, goes or is renamed, when the setting changes
// and by the screen. Turned off during a pass, it stops before the next file; a board half sent is finished when it is on again.
//
//   <home>/boards-local/estado.json   the names the desks had, what each part was when both sides last said the same, what she
//                                     allowed, the conflicts to tell and what is still to be sent
import { join } from 'node:path'
import { mapTexts, findingId } from '../../../src/daemon/records/scan.ts'
import { Held, openMirror, type Answer, type Conflict, type Files, type Mirror, type MirrorReport, type State } from '../../../src/daemon/records/mirror.ts'
import { render } from '../../../app/shared/records/json.ts'
import { KIND_WORDS, secretsIn, type SecretKind } from '../../../app/shared/records/secret-rules.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DaemonIo, DaemonSynced, DoorDesks } from '../../../src/daemon/ext-api.ts'
import { farName } from '../away-refs.ts'
import { ownHands } from '../hand-rules.ts'
import { BoardError, readBoard, type BoardRecord } from '../schema.ts'
import { besideOf, boardOf, filesOf, filesOfRemoved, hashesOf, healed, keptPartsChanged, losesTo, mergeBoards, partsOf, saidOf, type PartHashes, type Place } from '../travel-rules.ts'
import type { BoardsStore } from './store.ts'

export type TravelKindState = 'off' | 'ask' | 'on'
/** A secret, or what looks like one, in what would travel. Never the text. `sure`: she cannot allow it. */
export interface TravelFinding { id: string; field: string; kind: SecretKind; sure: boolean }
/** The boards' travel, for one screen: the answer of `travel` and the payload of the event of the same name. */
export interface TravelState {
  kind: TravelKindState
  /** Whether the sync is connected here: without it everything waits in this machine. */
  connected: boolean
  running: boolean
  /** Boards of this machine. */
  total: number
  /** Changed here, and the remote does not have it yet. */
  sending: string[]
  /** Stays on this machine because of what is written in it. */
  held: { id: string; name: string; why: string; findings: TravelFinding[] }[]
  /** Could not be carried or brought; tried again at each pass. */
  stopped: { id: string; name?: string; why: string }[]
  /** `beside`: the board made of the version of `id` that lost. */
  conflicts: { id: string; beside: string; at: string }[]
  /** Its record is not on this disk and nobody removed it: `travel-restore` brings it back. */
  missing: string[]
  /** Its files did not all arrive. */
  waiting: string[]
  /** The whole pass did not run, and why. */
  error?: string
}

export interface BoardTravel {
  kind(): TravelKindState
  /** Asks for a pass (none runs while the kind is not `on`). */
  ask(): void
  /** The state now; the first look at it once the kind is `on` starts the passes. */
  look(): Promise<TravelState>
  /** The setting is another: on, a pass begins; else the one that runs stops before its next write. The new state is told. */
  settingChanged(): void
  restore(ids: readonly string[]): Promise<TravelState>
  allow(id: string, finding: string): Promise<TravelState>
  seen(id: string, beside: string): Promise<TravelState>
  /** No pass is running or asked. */
  idle(): Promise<void>
  dispose(): void
}

export interface TravelDeps {
  io: DaemonIo
  home: string
  synced: DaemonSynced
  store: BoardsStore
  desks: Pick<DoorDesks, 'map' | 'onDidChange' | 'ready'>
  kind(): TravelKindState
  agentName(slot: string): string | undefined
  /** A record was changed by what arrived: an agent of this machine that holds the list hears of its new order as of any other. */
  changed?(before: BoardRecord | undefined, after: BoardRecord | undefined): void
  emit(state: TravelState): void
  now(): number
  log(msg: string): void
}

interface Kept { allow: string[]; conflicts: TravelState['conflicts']; desks: Record<string, string>; parts: Record<string, PartHashes>; sending: string[]; v: 1 }
const ROOT = 'registros'
const NO_DESKS = 'esta máquina ainda não disse quais são as mesas dela: abra o tether uma vez'
/** Passes asked by a pass itself (what moved while it looked) before it waits for the next change. */
const AGAIN = 3

const bytesOf = (b: BoardRecord): Uint8Array => new TextEncoder().encode(`${JSON.stringify(b, null, 1)}\n`)
const FIELD_WORDS: Readonly<Record<string, string>> = { 'nome.name': 'o nome do quadro', 'filtro.text': 'o texto do filtro' }
const fieldWord = (field: string): string => FIELD_WORDS[field] ?? (field.startsWith('entregas') ? 'o nome de um agente' : field.startsWith('mesa') ? 'o nome da mesa do quadro' : `o filtro (${field.replace(/^filtro\./, '')})`)
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The kind stopped being on during a pass. */
class TurnedOff extends Error {}

export function openBoardTravel(d: TravelDeps): BoardTravel {
  const { store, synced, io } = d
  const file = join(d.home, 'boards-local', 'estado.json')
  let disposed = false
  let mirror: Mirror | undefined
  let place: Place | undefined
  let kept: Kept | undefined
  let written = ''
  let gone: ReadonlySet<string> = new Set()
  let report: MirrorReport | undefined
  let error: string | undefined
  let told = ''
  /** The pass that is running stopped before its end. */
  let halted = false
  /** Before each step that writes. */
  function goOn(): void {
    if (d.kind() === 'on') return
    halted = true
    throw new TurnedOff('os quadros deixaram de viajar')
  }
  /** What each part is in the state being sent or brought: it is the base once the pass ends well. */
  const next = new Map<string, PartHashes>()
  const findings = new Map<string, TravelFinding[]>()

  async function load(): Promise<Kept> {
    const text = await io.tryReadText(file)
    let raw: unknown
    // One that cannot be read is none: she is asked again, and a part nobody remembers makes a copy instead of a loss.
    try { raw = JSON.parse(text ?? 'null') } catch { raw = undefined }
    const was = (isObject(raw) ? raw : {}) as Partial<Kept>
    written = text ?? ''
    return { allow: was.allow ?? [], conflicts: was.conflicts ?? [], desks: was.desks ?? {}, parts: was.parts ?? {}, sending: was.sending ?? [], v: 1 }
  }
  async function save(k: Kept): Promise<void> {
    const text = render({ ...k })
    if (text === written) return
    await io.writeTextAtomic(file, text)
    written = text
  }

  const record = (s: State): BoardRecord | undefined => (s === 'removed' ? undefined : readBoard(new TextDecoder().decode(s.bytes), 'o quadro'))
  const now = (): string => new Date(d.now()).toISOString()

  function look(k: Kept, b: BoardRecord, here: Place): TravelFinding[] {
    const out: TravelFinding[] = []
    const { nome, filtro, mesa } = partsOf(b, here)
    mapTexts({ nome, filtro, mesa, entregas: ownHands(b.hands ?? []).map((h) => h.name) }, (text, field) => {
      for (const [i, f] of secretsIn(text).entries()) {
        const id = findingId(`${b.id}/${field}`, f.kind, i, text)
        if (f.sure || !k.allow.includes(id)) out.push({ id, field, kind: f.kind, sure: f.sure })
      }
      return text
    })
    return out
  }

  /** The board of the version that lost, once: one she removed since is not made again. */
  const beside = async (k: Kept, lost: BoardRecord, here: Place): Promise<BoardRecord> => {
    const other = besideOf(lost, here)
    if (!k.conflicts.some((c) => c.beside === other.id) && !store.get(other.id) && !gone.has(other.id)) {
      k.conflicts.push({ id: lost.id, beside: other.id, at: now() })
      await save(k) // before the board is made: a cut in between still tells her of it
    }
    return other
  }

  async function conflict(k: Kept, here: Place, c: Conflict): Promise<Answer> {
    const [ours, theirs] = [record(c.ours), record(c.theirs)]
    const base = k.parts[c.id]
    // Removed here: it stays so, unless the other machine gave the board another name or filter since.
    if (!ours) return { stays: !c.lost && theirs && !keptPartsChanged(theirs, base, here) ? 'ours' : 'theirs' }
    const other = async (): Promise<Pick<Answer, 'beside'>> => { const b = await beside(k, ours, here); return { beside: { id: b.id, copy: { bytes: bytesOf(b) } } } }
    if (c.lost) return { stays: 'theirs', ...(!theirs || losesTo(ours, theirs, here) ? await other() : {}) }
    if (!theirs) return { stays: 'theirs', ...(keptPartsChanged(ours, base, here) ? await other() : {}) }
    const merged = mergeBoards(ours, theirs, base, here)
    const said = saidOf(merged.board, here)
    if (said === saidOf(theirs, here)) return { stays: 'theirs', ...(merged.lost ? await other() : {}) }
    if (said === saidOf(ours, here)) return { stays: 'ours' }
    // Neither side as it is: the joined one becomes the working copy, after what it loses is kept, and the mirror looks again.
    if (merged.lost) {
      const b = await beside(k, ours, here)
      if (!store.get(b.id) && !gone.has(b.id)) await store.put(b, null)
    }
    await write(c.id, merged.board, ours)
    throw Object.assign(new Error('os dois lados se juntaram'), { code: 'changed' })
  }

  async function write(id: string, to: BoardRecord | undefined, was: BoardRecord | undefined): Promise<void> {
    goOn()
    if (to) await store.put(to, was ?? null)
    else if (was) await store.take(id, was)
    d.changed?.(was, to)
  }

  function open(k: Kept, here: Place): Mirror {
    return openMirror({
      synced: {
        ...synced,
        write: async (...a) => { goOn(); return synced.write(...a) },
        writeNew: async (files) => { goOn(); return synced.writeNew(files) },
      },
      io, local: join(d.home, 'boards-local'), root: ROOT,
      things: {
        // The records are in memory: what tells one changed is what it says, with the names the desks have now.
        list: async () => store.list().map((b) => { const said = saidOf(b, here); return { id: b.id, size: said.length, mtimeMs: Number.parseInt(findingId('', '', 0, said).slice(0, 12), 16) } }),
        read: async (id) => {
          goOn()
          const b = store.get(id)
          if (b) return { bytes: bytesOf(b) }
          const broken = store.broken().find((x) => x.id === id)
          if (broken) throw new Error(broken.reason)
          return gone.has(id) ? 'removed' : undefined
        },
        write: async (id, to, was) => {
          const b = record(to)
          await write(id, b, was ? record(was) : undefined)
          if (b) next.set(id, hashesOf(b, here))
        },
        toFiles: (id, state, there: Files) => {
          const b = record(state)
          if (!b) return filesOfRemoved(there, now())
          const found = look(k, b, here)
          if (found.length > 0) {
            findings.set(id, found)
            throw new Held(`${fieldWord(found[0]!.field)} ${KIND_WORDS[found[0]!.kind]}`)
          }
          next.set(id, hashesOf(b, here))
          return filesOf(b, there, here)
        },
        fromFiles: (id, files, mine) => {
          const b = boardOf(id, files, mine === undefined ? undefined : record(mine), here, now())
          return typeof b === 'string' ? b : { bytes: bytesOf(b) }
        },
        said: (_, w) => saidOf(record(w)!, here),
        conflict: (c) => conflict(k, here, c),
      },
    })
  }

  /** The names of the desks the boards point at are kept: one that is closed later still goes by its name. */
  function rememberDesks(k: Kept): void {
    const names = new Map(d.desks.map()?.desks.map((x) => [x.id, x.name]))
    for (const b of store.list()) for (const id of [...b.filter.desk ?? [], ...(b.pinDesk ? [b.pinDesk] : [])]) { const name = farName(id) === undefined ? names.get(id) : undefined; if (name) k.desks[id] = name }
  }

  /** The ones the remote has by now are not on their way any more. */
  async function checkSent(k: Kept): Promise<void> {
    const left: string[] = []
    for (const id of k.sending) {
      const files = await synced.list(`${ROOT}/${id}`)
      for (const f of files) if (!await synced.isSent(f.path)) { left.push(id); break }
    }
    k.sending = left
  }

  let sentToCheck = true
  const wanted = new Set<string>()
  async function pass(): Promise<boolean> {
    halted = false
    await d.desks.ready
    if (!d.desks.map()) { error = NO_DESKS; return false }
    const k = kept ??= await load()
    gone = await store.removed()
    goOn()
    rememberDesks(k)
    await save(k)
    const here = place ??= {
      machine: await synced.machine(),
      desks: () => d.desks.map()?.desks ?? [],
      deskName: (id) => d.desks.map()?.desks.find((x) => x.id === id)?.name || kept?.desks[id],
      agentName: d.agentName,
    }
    for (const b of store.list()) {
      const to = healed(b, here)
      if (to) goOn()
      if (to) await store.put(to, b).catch((e: unknown) => { if ((e as { code?: string }).code !== 'changed') throw e })
    }
    mirror ??= open(k, here)
    findings.clear()
    next.clear()
    const ids = [...wanted]
    wanted.clear()
    const r = report = ids.length > 0 ? await mirror.restore(ids) : await mirror.run()
    const unsure = new Set([...r.stopped.map((s) => s.id), ...r.moving, ...r.waiting, ...r.missing])
    for (const b of store.list()) {
      if (unsure.has(b.id)) continue
      const hashes = next.get(b.id) ?? (k.parts[b.id] ? undefined : hashesOf(b, here))
      if (hashes) k.parts[b.id] = hashes
    }
    k.conflicts = k.conflicts.filter((c) => store.get(c.beside))
    if (sentToCheck) { sentToCheck = false; await checkSent(k) }
    k.sending = [...new Set([...k.sending, ...r.sent])]
    await save(k)
    // What a pass cut short found is not what there is: the next one says it.
    if (halted) report = undefined
    return r.moving.length > 0
  }

  let due = false
  let running: Promise<void> | undefined
  async function runAll(): Promise<void> {
    for (let again = 0; due && !disposed && d.kind() === 'on';) {
      due = false
      error = undefined
      try {
        if (await pass() && ++again <= AGAIN) due = true
      } catch (e) {
        if (e instanceof TurnedOff) continue
        error = reasonOf(e)
        d.log(`quadros: a viagem parou: ${error}`)
      }
    }
    if (d.kind() !== 'on') due = false
  }
  function ask(): void {
    if (disposed || d.kind() !== 'on') return
    due = true
    running ??= runAll().finally(() => { running = undefined; if (due) ask() }).then(tell)
  }
  const idle = async (): Promise<void> => { while (running) await running }

  async function state(): Promise<TravelState> {
    const kind = d.kind()
    const r = kind === 'on' ? report : undefined
    const nameOf = (id: string): { name?: string } => { const b = store.get(id); return b ? { name: b.name } : {} }
    return {
      kind, connected: await synced.connected(), running: running !== undefined, total: store.list().length,
      sending: kind === 'on' ? [...kept?.sending ?? []] : [],
      held: r?.stopped.filter((s) => s.held && store.get(s.id)).map((s) => ({ id: s.id, name: store.get(s.id)!.name, why: s.why, findings: findings.get(s.id) ?? [] })) ?? [],
      stopped: [...r?.stopped.filter((s) => !s.held) ?? [], ...(r?.moving ?? []).map((id) => ({ id, why: 'não parou de mudar enquanto era levado' }))].map((s) => ({ id: s.id, ...nameOf(s.id), why: s.why })),
      conflicts: kind === 'on' ? [...kept?.conflicts ?? []] : [],
      missing: [...r?.missing ?? []], waiting: [...r?.waiting ?? []],
      ...(kind === 'on' && error !== undefined ? { error } : {}),
    }
  }
  async function tell(): Promise<void> {
    if (disposed) return
    const s = await state()
    const text = JSON.stringify(s)
    if (text === told || disposed) return
    told = text
    d.emit(s)
  }
  async function settled(): Promise<TravelState> { await idle(); return state() }

  const offs: IDisposable[] = [
    synced.onDidChange(() => { ask() }),
    synced.onDidSend(() => { sentToCheck = true; ask() }),
    { dispose: store.onChange(() => { ask() }) },
  ]
  // Every pane that moves says the map again: only the names matter here.
  const deskNames = (): string => JSON.stringify(d.desks.map()?.desks.map((x) => [x.id, x.name]))
  let names = deskNames()
  offs.push(d.desks.onDidChange(() => { const n = deskNames(); if (n !== names) { names = n; ask() } }))
  ask()

  return {
    kind: d.kind,
    ask,
    async look() { if (!report && !error) ask(); return state() },
    settingChanged() {
      ask()
      tell().catch((e: unknown) => { d.log(`quadros: o estado da viagem não foi dito: ${reasonOf(e)}`) })
    },
    async restore(ids) { for (const id of ids) wanted.add(id); ask(); return settled() },
    async allow(id, finding) {
      await idle()
      const f = findings.get(id)?.find((x) => x.id === finding)
      if (!f) throw new BoardError('bad-arg', 'esse achado não existe mais: o texto do quadro mudou')
      if (f.sure) throw new BoardError('bad-arg', `${fieldWord(f.field)} ${KIND_WORDS[f.kind]}: tire o segredo do texto para o quadro viajar`)
      kept!.allow.push(finding)
      await save(kept!)
      ask()
      return settled()
    },
    async seen(id, other) {
      await idle()
      if (kept) { kept.conflicts = kept.conflicts.filter((c) => c.id !== id || c.beside !== other); await save(kept) }
      await tell()
      return state()
    },
    idle,
    dispose() { disposed = true; for (const o of offs) o.dispose() },
  }
}
