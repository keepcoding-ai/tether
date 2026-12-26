// The shared workflows in the folder that travels between machines (`api.synced`): the same `Workflows`, one file each. Opened by
// daemon.ts once the issues travel (../travel.ts); ../workflows.ts otherwise.
//
//   workflows/<id>.json   { v, id, name, line, rules, maquina, updated, updatedBy, updatedByName, updatedIn, removed?, antes? }
//
// `maquina`: where it was made; `updatedIn`: the machine that wrote it last. `removed`: it was taken away, and what it said stays in the
// file, so another machine that changed it meanwhile has a conflict and nothing disappears. `antes`: the versions that gave way, whole
// and in words: by a choice of the person, or written over here after another machine wrote them.
//
// Nothing is kept of the files: each ask reads the folder, as today. What lost to another machine's version is looked at once, again
// after something arrives or is settled: a rule settles it (the same but for who and when; removed on both), or it waits for the person.
//
// A choice is one write, which names in `antes` the lost versions it settles (`about`), and then `settle`: cut in between, the next
// look finds the names and only settles.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { base36, defaultRandom } from '../../../../app/shared/records/ids.ts'
import { createKeyedQueue } from '../../../../app/shared/records/keyed-queue.ts'
import { mapLimit } from '../../../../src/core/limit.ts'
import type { DaemonIo, DaemonSynced } from '../../../../src/daemon/ext-api.ts'
import { alike, conflictOf, type Conflict } from '../../conflict-rules.ts'
import type { Around, Part } from '../../conflict-words.ts'
import { whenWords } from '../../hold-view.ts'
import { render, same } from '../../../../app/shared/records/json.ts'
import type { PartProblem } from '../../parts-rules.ts'
import { IssueError, touched, USER, type Stamp, type Who } from '../../rules.ts'
import { readStored, SharedWorkflow, type WorkflowEvent } from '../../schema.ts'
import { wfText } from '../../workflow-rules.ts'
import { fold, WF_ID_RE, wfRef, type KeptVersion, type SeenWorkflow, type Workflows } from '../workflows.ts'

export const WORKFLOWS = 'workflows'
const V = 1
const READS = 16
/** How many times an act looks again when the file it writes was changed under it. */
const AGAIN = 3
const ID_TRIES = 50
const FILE = /^(w_[0-9a-z]{7})\.json$/
const pathOf = (id: string): string => `${WORKFLOWS}/${id}.json`
const idOf = (path: string): string | undefined => (path.startsWith(`${WORKFLOWS}/`) ? FILE.exec(path.slice(WORKFLOWS.length + 1))?.[1] : undefined)

const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const isChanged = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'changed'
const isMissing = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'ENOENT'
const hashOf = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 16)
/** A workflow has nothing around it that its words need. */
const ALONE: Around = { textOf: () => undefined, fileOf: () => undefined, numberOf: () => undefined, raw: new Map(), parents: new Map() }

/** A file as it was read: `w` is what of it can be shown. */
interface Read { id: string; text: string; part?: Part; w?: SharedWorkflow; problem?: Pick<PartProblem, 'kind' | 'why'> }
/** A version written here that lost; `text` is absent when it is not a text. */
interface Lost { id: string; at: string; text?: string }

function parse(id: string, text: string): Read {
  const path = pathOf(id)
  const unreadable = (why: string): Read => ({ id, text, problem: { kind: 'unreadable', why } })
  let part: Part
  try { part = JSON.parse(text) as Part } catch (e) { return unreadable(`${path} não é um JSON válido: ${reasonOf(e)}`) }
  if (part === null || typeof part !== 'object' || !Number.isInteger(part.v) || (part.v as number) < 1) return unreadable(`${path} não tem o formato de um workflow`)
  const newer = (part.v as number) > V ? { problem: { kind: 'newer' as const, why: `${path} foi feito por um tether mais novo (v ${part.v as number}); atualize este` } } : {}
  const raw = { id, name: part.name, line: part.line, rules: part.rules, by: part.updatedByName ?? part.updatedBy ?? 'alguém', at: part.updated }
  try { return { id, text, part, w: readStored(SharedWorkflow, raw, path), ...newer } } catch (e) {
    return newer.problem ? { id, text, part, ...newer } : unreadable(reasonOf(e))
  }
}

/** Undefined: it is no text, and she is told so. */
const textOf = (bytes: Uint8Array): string | undefined => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return undefined } }
const isRemoved = (r: Pick<Read, 'part'> | undefined): boolean => r?.part?.removed !== undefined
const keptIn = (part: Part | undefined): KeptVersion[] => (Array.isArray(part?.antes) ? part.antes as KeptVersion[] : [])
/** The versions kept by both files, each once, the oldest first. */
function bothKept(a: Part | undefined, b: Part | undefined, ...more: KeptVersion[]): KeptVersion[] {
  const out: KeptVersion[] = []
  for (const k of [...keptIn(a), ...keptIn(b), ...more]) if (!out.some((o) => same(o, k))) out.push(k)
  return out.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
}
const withKept = (part: Part, kept: readonly KeptVersion[]): Part => ({ ...part, ...(kept.length > 0 ? { antes: kept } : {}) })
const author = (r: Read): string => (r.w ? `${r.w.by} em ${whenWords(r.w.at)}` : 'alguém')
/** A version that gives way, whole, in the text form the editor takes. */
const keptOf = (r: Read, said: string, stamp: Stamp, about?: readonly string[]): KeptVersion =>
  ({ at: stamp.at, by: stamp.by, byName: stamp.byName, said, text: r.w ? wfText(r.w) : r.text, ...(about ? { about: [...about] } : {}) })
/** Whether what it settled is written in the file already. */
const isTold = (standing: Read | undefined, lost: string): boolean => keptIn(standing?.part).some((k) => k.about?.includes(hashOf(lost)))

/** Today's folder (`<home>/issues/workflows`, and what was taken away in `.removed/`) as the files that travel, by path; nothing is written. The same folder gives the same bytes on the same machine. */
export async function todaysWorkflows(io: Pick<DaemonIo, 'readdir' | 'tryReadText'>, from: string, machine: string): Promise<{ files: Map<string, string>; broken: { file: string; why: string }[] }> {
  const found = new Map<string, { w: SharedWorkflow; removed: boolean }>()
  const broken: { file: string; why: string }[] = []
  for (const [dir, removed] of [[from, false], [join(from, '.removed'), true]] as const) {
    const entries = await io.readdir(dir).catch((e: unknown) => { if (isMissing(e)) return []; throw e })
    for (const f of entries) {
      if (!f.isFile || !f.name.endsWith('.json')) continue
      const file = join(dir, f.name)
      const text = await io.tryReadText(file)
      if (text === undefined) continue
      try {
        const w = readStored(SharedWorkflow, JSON.parse(text) as unknown, file)
        const had = found.get(w.id)
        // One that is there wins over one taken away; of two taken away, the later.
        if (!had || (had.removed && removed && had.w.at < w.at)) found.set(w.id, { w, removed })
      } catch (e) { broken.push({ file, why: reasonOf(e) }) }
    }
  }
  const files = new Map([...found.values()].map(({ w, removed }) => [pathOf(w.id), render({
    v: V, id: w.id, name: w.name, line: w.line, rules: w.rules, maquina: machine, updated: w.at, updatedByName: w.by, updatedIn: machine, ...(removed ? { removed: true } : {}),
  })]))
  return { files, broken }
}

export interface Imported {
  written: string[]
  /** Already there with the same content. */
  there: string[]
  /** There with another content: left as it is. */
  other: string[]
  /** Files of the old folder that could not be read: they are only there. */
  broken: { file: string; why: string }[]
}

export interface SyncedWorkflows extends Required<Workflows> {
  /** Carries the files of today's folder; the original is only read. Run again, it finishes what was cut. */
  importWorkflows(from: string): Promise<Imported>
  /** These files changed under the store, or any may have (no paths). Heard from `onDidChange`; the same news twice does no harm. */
  arrived(paths?: readonly string[]): Promise<void>
  dispose(): void
}

export function openSyncedWorkflows(opts: { synced: DaemonSynced; io: Pick<DaemonIo, 'readdir' | 'tryReadText'>; now?: () => Date; random?: () => string; log?: (m: string) => void; onChange?: (e: WorkflowEvent) => void }): SyncedWorkflows {
  const { synced } = opts
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const log = opts.log ?? ((): void => {})
  const queue = createKeyedQueue()
  let asked: Promise<ReadonlyMap<string, Lost[]>> | undefined
  let machineId: Promise<string> | undefined
  const machine = (): Promise<string> => machineId ??= synced.machine()

  const stampOf = (who: Who): Stamp => ({ by: who.id, byName: who.name, at: now().toISOString() })
  const read = async (id: string): Promise<Read | undefined> => { const text = await synced.tryReadText(pathOf(id)); return text === undefined ? undefined : parse(id, text) }
  const write = async (id: string, part: Part, was: string | undefined): Promise<void> => { await synced.write(pathOf(id), render({ ...part }), { was: was ?? null }) }
  const told = (id: string, removed = false): void => { opts.onChange?.({ workflow: id, ...(removed ? { removed: true as const } : {}) }) }

  // ---- what lost to another machine's version --------------------------------------------------

  /** What waits for the person, by workflow, the oldest first. Asked outside the queue of any workflow: it takes them. */
  function waits(): Promise<ReadonlyMap<string, Lost[]>> {
    if (asked) return asked
    const mine: Promise<ReadonlyMap<string, Lost[]>> = asked = look().then(({ left, whole }) => { if (!whole && asked === mine) asked = undefined; return left })
    mine.catch(() => { if (asked === mine) asked = undefined })
    return mine
  }

  async function look(): Promise<{ left: Map<string, Lost[]>; whole: boolean }> {
    const left = new Map<string, Lost[]>()
    let whole = true
    // The list comes before the files are read: a version that loses after it is of the next look, which its arrival asks for.
    for (const { id: lost, path, at } of await synced.conflicts()) {
      const id = idOf(path)
      if (id === undefined) continue
      try {
        const bytes = await synced.readLost(lost)
        const text = textOf(bytes)
        if (text !== undefined && await queue(id, () => byRule(id, text))) await synced.settle(lost)
        else left.set(id, [...left.get(id) ?? [], { id: lost, at, ...(text === undefined ? {} : { text }) }])
      } catch (e) {
        whole = false
        log(`issues: uma versão do workflow ${id}, que perdeu para a de outra máquina, não foi olhada agora: ${reasonOf(e)}; ela segue guardada, e a próxima leitura tenta de novo`)
      }
    }
    return { left, whole }
  }

  /** Whether a rule settles the version; what only it kept goes to the file first. */
  async function byRule(id: string, text: string): Promise<boolean> {
    const [standing, written] = [await read(id), parse(id, text)]
    if (standing?.problem || written.problem) return false
    if (isTold(standing, text)) return true
    if (!standing || !alike(standing.text, text)) return false
    const differ = !same([standing.w!.name, standing.w!.line, standing.w!.rules], [written.w!.name, written.w!.line, written.w!.rules])
    const kept = bothKept(standing.part, written.part, ...(differ ? [keptOf(written, `apagado em duas máquinas; esta é a versão que ${author(written)} apagou`, stampOf({ id: USER, name: 'tether' }), [hashOf(text)])] : []))
    if (!same(kept, keptIn(standing.part))) await write(id, withKept(standing.part!, kept), standing.text)
    return true
  }

  /** Why one of the two cannot be shown as it is. */
  function problemOf(standing: Read | undefined, lost: Lost): Conflict['problem'] {
    if (standing?.problem) return { side: 'standing', ...standing.problem }
    if (lost.text === undefined) return { side: 'written', kind: 'unreadable', why: 'não é um texto' }
    const { problem } = parse('w_0000000', lost.text)
    return problem && { side: 'written', ...problem }
  }

  // ---- reading ---------------------------------------------------------------------------------

  /** As the screens and the agents see it; undefined: it is not here, or was removed and nothing of it waits. */
  async function seen(r: Read | undefined, id: string, waiting: ReadonlyMap<string, Lost[]>): Promise<SeenWorkflow | undefined> {
    const lost = waiting.get(id)
    const gone = r === undefined || isRemoved(r)
    if (gone && !lost) return undefined
    const choices = lost ? { choices: lost.length } : {}
    // Removed on the other side while it was changed here: what it says is what was written here, until she chooses.
    const mine = gone ? lost!.map((l) => (l.text === undefined ? undefined : parse(id, l.text))).find((l) => l?.w) : undefined
    const from = mine ?? r
    const w = from?.w
    const problem = r?.problem ?? (w ? undefined : { kind: 'unreadable' as const, why: `${pathOf(id)} não pôde ser lido` })
    if (!w) return { id, name: `Workflow que não pôde ser lido (${id})`, line: '', rules: [], by: 'alguém', at: new Date(0).toISOString(), problem: problem!, ...choices }
    const before = bothKept(r?.part, mine?.part)
    return {
      ...w, machine: from!.part!.maquina === undefined || from!.part!.maquina === await machine() ? 'this' : 'other',
      ...choices, ...(gone ? { removedAway: true as const } : {}), ...(problem ? { problem } : {}), ...(before.length > 0 ? { before } : {}),
    }
  }

  async function list(): Promise<SeenWorkflow[]> {
    const waiting = await waits()
    const names = (await synced.readdir(WORKFLOWS)).flatMap((f) => { const id = f.isFile ? FILE.exec(f.name)?.[1] : undefined; return id === undefined ? [] : [id] })
    const all = await mapLimit([...new Set([...names, ...waiting.keys()])], READS, async (id) => seen(await read(id), id, waiting))
    return all.filter((w): w is SeenWorkflow => w !== undefined).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
  }

  const sameName = async (name: string): Promise<SeenWorkflow[]> => (await list()).filter((w) => fold(w.name) === fold(name))
  const missing = (ref: string): IssueError => new IssueError('no-workflow', `não existe workflow compartilhado com o nome ou id ${JSON.stringify(ref)}; veja os que existem com workflow op list`)
  const twins = (name: string, all: readonly SeenWorkflow[]): IssueError =>
    new IssueError('ambiguous', `${all.length} workflows se chamam ${JSON.stringify(name)}: ${all.map((w) => `${w.id} (feito ${w.machine === 'other' ? 'em outra máquina' : 'nesta máquina'}, mudado por ${w.by} em ${whenWords(w.at)})`).join('; ')}. Diga qual pelo id`)

  async function get(ref: string): Promise<SeenWorkflow> {
    const text = wfRef(ref)
    if (!WF_ID_RE.test(text)) {
      const all = await sameName(text)
      if (all.length > 1) throw twins(text, all)
      if (!all[0]) throw missing(ref)
      return whole(all[0])
    }
    const waiting = await waits()
    const r = await read(text)
    const w = await seen(r, text, waiting)
    if (w) return whole(w)
    if (r) throw missing(ref)
    // Its own code: "não existe mais" would be said of something that may only be on its way.
    throw new IssueError('bad-state', `o workflow ${text} ainda não chegou nesta máquina, ou o endereço está errado; veja os que existem com workflow op list`)
  }
  /** One that shows nothing is refused with the cause; one of a newer tether gives what is understood of it. */
  function whole(w: SeenWorkflow): SeenWorkflow {
    if (w.problem?.kind === 'unreadable' || (w.problem && w.rules.length === 0)) throw new IssueError('broken-file', `${w.problem.why}. O arquivo fica como está`)
    return w
  }

  async function fate(id: string): Promise<'here' | 'removed' | 'away'> {
    if (!WF_ID_RE.test(id)) return 'removed'
    const r = await read(id)
    if (r && !isRemoved(r)) return 'here'
    return (await waits()).has(id) ? 'here' : r ? 'removed' : 'away'
  }

  // ---- acts ------------------------------------------------------------------------------------

  /** One change over the file as it is now; run again when another machine's version came in between. */
  const act = (id: string, change: (r: Read) => Part): Promise<Read> => queue(id, async () => {
    for (let again = 0; ; again++) {
      const r = await read(id)
      if (!r || isRemoved(r)) throw missing(id)
      if (r.problem) throw new IssueError('broken-file', `${r.problem.why}. Nada foi gravado por cima`)
      const next = change(r)
      try { await write(id, next, r.text) } catch (e) {
        if (!isChanged(e)) throw e
        if (again < AGAIN) continue
        throw new Error(`nada foi gravado: o workflow ${id} mudou, vindo de outra máquina, a cada uma das ${AGAIN + 1} tentativas. Leia-o de novo e repita o pedido`, { cause: e })
      }
      return parse(id, render({ ...next }))
    }
  })

  /** A version removed on another machine and changed here is not written over: that would be the choice, made by accident. */
  const wantChosen = (w: SeenWorkflow | undefined): void => {
    if (w?.removedAway) throw new IssueError('bad-state', `o workflow ${JSON.stringify(w.name)} foi apagado em outra máquina e mudado nesta; escolha antes, na guia dele, se ele fica. Nada foi gravado.`)
  }

  const save: Workflows['save'] = async (input, who) => {
    const holders = await sameName(input.name)
    if (input.id === undefined && holders.length > 1) throw twins(input.name, holders)
    const target = input.id ?? holders[0]?.id
    const [stamp, here] = [stampOf(who), await machine()]
    const said = { name: input.name, line: input.line, rules: input.rules }
    if (target !== undefined) {
      const old = await seen(await read(target), target, await waits())
      if (!old) throw missing(target)
      wantChosen(old)
      const other = holders.find((w) => w.id !== target)
      // Two that already have one name, one from each machine, are changed all the same: only a new name must be free.
      if (other && fold(old.name) !== fold(input.name)) throw new IssueError('name-taken', `já existe um workflow compartilhado chamado ${JSON.stringify(input.name)} (${other.id}); escolha outro nome, ou atualize esse com shared "${other.id}"`)
      const r = await act(target, (was) => {
        const next: Part = { ...was.part, ...said, ...touched(stamp), updatedIn: here }
        const over = was.part!.updatedIn !== here && !same([was.w!.name, was.w!.line, was.w!.rules], [said.name, said.line, said.rules])
        return over ? withKept(next, bothKept(was.part, undefined, keptOf(was, `${who.name} gravou por cima da versão de ${author(was)}, que veio de outra máquina`, stamp))) : next
      })
      told(target)
      return { workflow: r.w!, created: false }
    }
    for (let i = 0; i < ID_TRIES; i++) {
      const id = `w_${base36(random, 7)}`
      if (await synced.exists(pathOf(id))) continue
      const part: Part = { v: V, id, ...said, maquina: here, ...touched(stamp), updatedIn: here }
      try { await write(id, part, undefined) } catch (e) { if (isChanged(e)) continue; throw e }
      told(id)
      return { workflow: parse(id, render({ ...part })).w!, created: true }
    }
    throw new IssueError('bad-workflow', 'não achei um id livre para o workflow; repita')
  }

  async function conflicts(id: string): Promise<Conflict[]> {
    const lost = (await waits()).get(id)
    if (!lost) return []
    const [oldest, ...later] = lost as [Lost, ...Lost[]]
    const standing = await read(id)
    const problem = problemOf(standing, oldest)
    return [conflictOf({
      id: oldest.id, path: pathOf(id), at: oldest.at, more: later.length, shown: shownOf(standing), standing: standing?.text, written: oldest.text,
      machine: standing?.part?.updatedIn === await machine() ? 'this' : 'other', ...(problem ? { problem } : {}),
    }, ALONE)]
  }
  const shownOf = (r: Read | undefined): string => (r ? hashOf(r.text) : 'nada')

  const choose: SyncedWorkflows['choose'] = async (id, who, a) => {
    if (who.id !== USER) throw new IssueError('not-moderator', 'entre duas versões de um workflow só a pessoa escolhe. Nada foi gravado.')
    const all = (await waits()).get(id) ?? []
    const lost = all[0]
    if (lost?.id !== a.conflict) throw new IssueError('no-conflict', 'essa escolha não espera mais: já foi feita, ou as duas versões ficaram iguais. Nada foi gravado.')
    const settles = await queue(id, async (): Promise<Lost[]> => {
      const r = await read(id)
      const moved = (): IssueError => new IssueError('conflict-changed', 'o workflow mudou enquanto você olhava; veja as duas versões de novo e escolha. Nada foi gravado.')
      if (shownOf(r) !== a.shown) throw moved()
      const problem = problemOf(r, lost)
      if (a.choice === 'join' || problem?.side === 'standing' || (problem && a.choice !== 'keep')) throw new IssueError('bad-state', `${problem ? `${problem.why}. ` : ''}Isso não dá para escolher aqui. Nada foi gravado.`)
      // It cannot be read, so it is in no words: it stays in the trash of the sync.
      if (problem) return [lost]
      const w = parse(id, lost.text!)
      const alikes = all.filter((l) => l.text !== undefined && (l === lost || (!problemOf(r, l) && alike(l.text, lost.text!))))
      const about = alikes.map((l) => hashOf(l.text!))
      const stamp = stampOf(who)
      const out = isRemoved(w) ? ' (apagado)' : ''
      let next: Part
      if (a.choice === 'keep') {
        const kept = keptOf(w, `${who.name} escolheu entre duas versões; esta, de ${author(w)}${out}, não ficou`, stamp, about)
        // With no file, what stays is that it was taken away; the mark keeps the words of the one that goes.
        next = r ? withKept(r.part!, bothKept(r.part, w.part, kept)) : withKept({ ...w.part, ...touched(stamp), updatedIn: await machine(), removed: { at: stamp.at, by: stamp.by, byName: stamp.byName } }, bothKept(w.part, undefined, kept))
      } else {
        const { removed: _, ...rest } = (r?.part ?? {}) as Part
        // With no file nothing gives way, and what is written is the lost version itself: the rule of equals settles it after a cut.
        const kept = r ? [keptOf(r, `${who.name} escolheu entre duas versões; esta, de ${author(r)}${isRemoved(r) ? ' (apagado)' : ''}, não ficou`, stamp, about)] : []
        next = withKept({ ...rest, ...w.part, ...touched(stamp), updatedIn: await machine() }, bothKept(r?.part, w.part, ...kept))
      }
      try { await write(id, next, r?.text) } catch (e) { throw isChanged(e) ? moved() : e }
      return alikes
    })
    // Written, the choice is made: what fails from here on is done by the next look.
    try { for (const l of settles) await synced.settle(l.id) } catch (e) { log(`issues: a escolha no workflow ${id} foi gravada, e a versão que ela resolveu ainda não saiu da lista: ${reasonOf(e)}; a próxima leitura a tira`) }
    asked = undefined
    told(id, await fate(id) !== 'here')
  }

  async function arrived(paths?: readonly string[]): Promise<void> {
    const ids = paths ? [...new Set(paths.flatMap((p) => idOf(p) ?? []))] : (await synced.readdir(WORKFLOWS)).flatMap((f) => FILE.exec(f.name)?.[1] ?? [])
    if (paths && ids.length === 0) return
    asked = undefined
    for (const id of ids) told(id, await fate(id).catch(() => 'here') !== 'here')
  }
  const listening = synced.onDidChange(({ paths }) => { arrived(paths).catch((e: unknown) => log(`issues: os workflows que chegaram de outra máquina não foram lidos: ${reasonOf(e)}`)) })

  return {
    list, get, fate, save, conflicts, choose, arrived,
    removedWords: 'o que ele dizia continua guardado no arquivo dele, marcado como apagado, e a remoção vai para as outras máquinas',
    exists: async (id) => await fate(id) === 'here',
    async remove(ref, who) {
      const w = await get(ref)
      wantChosen(w)
      if (w.choices) throw new IssueError('bad-state', `o workflow ${JSON.stringify(w.name)} tem duas versões para escolher; escolha antes, na guia dele, e então apague. Nada foi gravado.`)
      const [stamp, here] = [stampOf(who ?? { id: USER, name: 'alguém' }), await machine()]
      await act(w.id, (r) => ({ ...r.part, ...touched(stamp), removed: { at: stamp.at, by: stamp.by, byName: stamp.byName }, updatedIn: here }))
      told(w.id, true)
      return w
    },
    async importWorkflows(from) {
      const { files, broken } = await todaysWorkflows(opts.io, from, await machine())
      const out: Imported = { written: [], there: [], other: [], broken }
      for (const [path, text] of files) {
        const id = idOf(path)!
        const had = await synced.tryReadText(path)
        if (had !== undefined) { (had === text ? out.there : out.other).push(id); continue }
        try { await synced.write(path, text, { was: null }); out.written.push(id) } catch (e) { if (!isChanged(e)) throw e; out.other.push(id) }
      }
      for (const id of out.written) told(id, await fate(id) !== 'here')
      return out
    },
    dispose: () => { listening.dispose() },
  }
}
