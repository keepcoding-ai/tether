// The versions of the parts of an issue that lost to another machine's (`conflicts`, `readLost`, `settle` of api.synced): what a rule
// settles, what waits for the person, and the note of a choice being written. The rules are ../../conflict-rules.ts; the queue of
// the issue, its memory and its events are store.ts.
//
//   <home>/issues-local/escolhas/<issue>.json      the choice being written; gone when it is whole
//
// A choice is: the note, the part, the line of the activity, `settle`, the note goes. The version in the folder that is written over
// is in no trash, so the line that tells it whole is owed until it is written: cut anywhere, `finish` takes it from where it stopped.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { SYNCED_FILE_MAX } from '../../../../src/core/storage/areas.ts'
import type { DaemonIo, DaemonSynced } from '../../../../src/daemon/ext-api.ts'
import { alike, conflictOf, keptByRule, reconciled, ruled, type Conflict } from '../../conflict-rules.ts'
import type { Around } from '../../conflict-words.ts'
import { highestIn, type PartProblem } from '../../parts-rules.ts'
import { entryOf, type Stamp } from '../../rules.ts'
import { ActivityEntry } from '../../schema.ts'
import { appendActivity, hasLine, machineOf } from './activity.ts'
import type { AttachmentBytes } from './bytes.ts'
import { changed, diskName, filePart, nameFor } from './files.ts'
import { issueOfPath, withWritten, type FolderFiles, type IssueFolders } from './folder.ts'
import { NUMBERS } from './numbers.ts'
import { openView, type View } from './view.ts'
import { WORKFLOWS } from './workflows.ts'

/** A version that lost: `path` is inside the folder of its issue. */
export interface Lost { id: string; path: string; at: string }
/** What waits for the person in an issue: how many versions, and since when. */
export interface Waiting { count: number; since: string }

const Note = z.object({ v: z.literal(1), lost: z.array(z.string()), path: z.string(), was: z.string().nullable(), text: z.string().nullable(), entry: ActivityEntry })
/** The choice being written. `text`: null when the folder's version stays. `lost`: the version chosen about, and the ones that say the same. */
export type Note = Omit<z.infer<typeof Note>, 'v'>

export interface Reviewed { files: FolderFiles; waiting?: Waiting; /** The highest number an id of a lost version has. */ highest: number }
export interface Pending { conflict: Conflict; path: string; written: string | undefined; standing: string | undefined; /** Every version that says the same as this one. */ same: string[]; around: Around; /** The file of an attachment that is not in the folder, and where on this machine its bytes are: it comes back with the entry. */ restore?: { disk: string; from: string; sha256: string } }

const JSON_PART = /^(?:registro|(?:partes|blocos)\/[^/]+)\.json$/
const FILE_ENTRY = /^partes\/f-[^/]+\.json$/
const BYTES = /^anexos\/([^/]+)$/
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const isMissing = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'ENOENT'
/** What the person was shown of the folder's version. */
const shownOf = (text: string | undefined): string => (text === undefined ? 'nada' : createHash('sha1').update(text).digest('base64url').slice(0, 16))
/** The id of the attachment a lost version becomes: the same one however many times it is made. */
const uuidOf = (lost: string): string => createHash('sha1').update(lost).digest('hex').slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')

/** "Notas.pdf" -> "Notas (outra versão).pdf". */
export function otherVersionName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (outra versão)${name.slice(dot)}` : `${name} (outra versão)`
}

export interface Conflicts {
  /** What lost, of every issue, the oldest first; an issue with a choice half written is there too. The claims of numbers are settled on the way. Asked by many at once, it looks once. */
  all(): Promise<ReadonlyMap<string, Lost[]>>
  /** Takes up a choice that was cut, does what the rules say of the others, and tells what is left for the person. In the issue's queue. */
  review(view: View, files: FolderFiles, lost: readonly Lost[]): Promise<Reviewed>
  /** The choices that wait, one for each part: its oldest version. */
  pending(view: View, files: FolderFiles, lost: readonly Lost[]): Promise<Pending[]>
  /** Before the first write of a choice. */
  note(issue: string, note: Note): Promise<void>
  /** The choice ended: whole, or with nothing written. */
  drop(issue: string): Promise<void>
}

export function openConflicts(o: {
  io: DaemonIo; synced: DaemonSynced; root: string; machine: string; folders: IssueFolders; spare: AttachmentBytes['spare']
  numberOf: (id: string) => number | undefined; stamp: () => Stamp; log: (m: string) => void
}): Conflicts {
  const { io, synced, machine, folders, log } = o
  const dir = join(o.root, 'escolhas')
  const noteOf = (issue: string): string => join(dir, `${issue}.json`)
  const activity = (issue: string): string => folders.path(issue, 'atividade')
  const drop = (issue: string): Promise<void> => io.rm(noteOf(issue))

  async function look(): Promise<ReadonlyMap<string, Lost[]>> {
    const [lost, notes] = await Promise.all([synced.conflicts(), io.readdir(dir).catch((e: unknown) => { if (isMissing(e)) return []; throw e })])
    const out = new Map<string, Lost[]>(notes.flatMap((f) => (f.isFile && f.name.endsWith('.json') ? [[f.name.slice(0, -5), []] as [string, Lost[]]] : [])))
    for (const { id, path, at } of lost) {
      if (path.startsWith(`${NUMBERS}/`)) { await synced.settle(id); continue }
      if (path.startsWith(`${WORKFLOWS}/`)) continue // workflows.ts shows and settles them
      const issue = issueOfPath(path)
      if (issue === undefined) { log(`issues: uma versão de ${path} perdeu para a de outra máquina, e as issues não sabem o que é esse arquivo; ela segue guardada na lixeira da sincronização`); continue }
      const own = out.get(issue)
      const one = { id, at, path: path.slice(folders.path(issue, '').length) }
      if (own) own.push(one); else out.set(issue, [one])
    }
    return out
  }
  let running: Promise<unknown> = Promise.resolve()
  let next: Promise<ReadonlyMap<string, Lost[]>> | undefined

  const around = ({ doc, files, parts }: View): Around => {
    const texts = new Map([...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...doc.workflow, ...doc.dev].map((i) => [i.id, i.text]))
    return {
      textOf: (id) => { const t = texts.get(id) ?? parts.raw.get(`partes/${id}.json`)?.text; return typeof t === 'string' ? t : undefined },
      fileOf: (id) => files.find((f) => f.id === id)?.name, numberOf: o.numberOf,
      raw: parts.raw, parents: new Map(doc.plan.map((p) => [p.id, p.parent])),
    }
  }

  const textOf = (bytes: Uint8Array): string | undefined => { try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return undefined } }

  /** Why one of the two cannot be shown as it is. */
  function problemOf(view: View, files: FolderFiles, path: string, written: string | undefined): Conflict['problem'] {
    const of = (side: 'standing' | 'written', p: PartProblem | undefined): Conflict['problem'] => p && { side, kind: p.kind, why: p.why }
    if (!JSON_PART.test(path)) return { side: 'written', kind: 'unreadable', why: `${path} não é uma parte da issue que se possa mostrar` }
    const here = of('standing', view.problems.find((p) => p.path === path))
    if (here) return here
    if (written === undefined) return { side: 'written', kind: 'unreadable', why: `${path} não é um texto` }
    return of('written', openView(view.issue.id, new Map([...files.texts, [path, written]]), view.local, machine)?.problems.find((p) => p.path === path))
  }

  /** The attachment the lost bytes become; made again after a cut, it is the same one. */
  async function keepBytes(view: View, files: FolderFiles, lost: Lost, stamp: Stamp): Promise<FolderFiles> {
    const id = view.issue.id
    const disk = BYTES.exec(lost.path)![1]!
    const fileId = uuidOf(lost.id)
    if (files.texts.has(filePart(fileId))) return files
    const bytes = await synced.readLost(lost.id)
    if (bytes.byteLength > SYNCED_FILE_MAX) throw new Error(`a versão tem ${bytes.byteLength} bytes e é grande demais para viajar`)
    const was = view.files.find((f) => f.disk === disk)?.name ?? disk
    const name = nameFor(view.files, otherVersionName(was))
    const file = diskName(fileId, name)
    await synced.write(folders.path(id, `anexos/${file}`), bytes)
    const text = changed(view.parts, filePart(fileId), { file, size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), name, at: stamp.at, by: stamp.by, byName: stamp.byName }, stamp)
    const said = entryOf(stamp, 'attach', `anexou ${name}: o arquivo do anexo ${was} foi mudado em duas máquinas, e esta é a versão que não ficou nele`)
    await synced.write(folders.path(id, filePart(fileId)), text, { was: null })
    await appendActivity(synced, activity(id), machine, [said])
    return withWritten(files, new Map([[filePart(fileId), text]]), new Map([[`anexos/${file}`, bytes.byteLength]]))
  }

  /** For an attachment removed on one side only: whether its file is here, or can be put back. `nowhere`: an entry with no file. */
  async function fileOf(issue: string, files: FolderFiles, path: string, standing: string | undefined, written: string): Promise<'here' | 'nowhere' | NonNullable<Pending['restore']>> {
    if (!FILE_ENTRY.test(path)) return 'here'
    const both = [standing, written].map((t) => (t === undefined ? undefined : JSON.parse(t) as Record<string, unknown>)).filter((p) => p !== undefined && p.removed === undefined)
    const [p] = both
    if (both.length !== 1 || typeof p!.file !== 'string') return 'here'
    const [disk, only] = [p!.file, typeof p!.only === 'string' ? p!.only : undefined]
    // One too big to travel is only on the machine that attached it, and its entry says so everywhere.
    if (only === undefined ? files.others.has(`anexos/${disk}`) : only !== machine) return 'here'
    const sha256 = typeof p!.sha256 === 'string' ? p!.sha256 : undefined
    const from = await o.spare(issue, { disk, ...(typeof p!.size === 'number' ? { size: p!.size } : {}), ...(sha256 ? { sha256 } : {}), ...(only ? { only } : {}) })
    return from === undefined ? 'nowhere' : only !== undefined ? 'here' : { disk, from, sha256: sha256! }
  }

  /** A choice that was cut: what was written is told and settled; what was not is asked again. */
  async function finish(issue: string, files: FolderFiles): Promise<Set<string>> {
    const raw = await io.tryReadText(noteOf(issue))
    if (raw === undefined) return new Set()
    let note: Note
    try { note = Note.parse(JSON.parse(raw)) } catch (e) {
      log(`issues: ${noteOf(issue)} não pôde ser lido (${reasonOf(e)}); ficou guardado ao lado, e a escolha é pedida de novo`)
      await io.rename(noteOf(issue), `${noteOf(issue)}.ilegivel`)
      return new Set()
    }
    const now = files.texts.get(note.path) ?? null
    const told = await hasLine(synced, activity(issue), machine, note.entry)
    const done = told || (note.text !== null && now === note.text)
    if (done) {
      if (!told) await appendActivity(synced, activity(issue), machine, [note.entry])
      for (const id of note.lost) await synced.settle(id)
    } else if (note.text !== null && now !== note.was) {
      // It may have been written and then changed by another machine: what it would have covered is kept in words, and she is asked again.
      await appendActivity(synced, activity(issue), machine, [{ ...note.entry, text: `começou a escolher entre duas versões e foi interrompido; a escolha é pedida de novo. O que ia para a atividade: ${note.entry.text}` }])
    }
    await drop(issue)
    return new Set(done ? note.lost : [])
  }

  /** The text of a version that lost; undefined when it is no part, or no text. */
  const readText = async (lost: Lost): Promise<string | undefined> => (JSON_PART.test(lost.path) ? textOf(await synced.readLost(lost.id)) : undefined)

  return {
    drop,
    all() {
      if (next) return next
      const mine = next = running.catch(() => undefined).then(() => { next = undefined; return look() })
      running = mine
      return mine
    },
    async note(issue, note) {
      await io.mkdirp(dir)
      await io.writeTextAtomic(noteOf(issue), `${JSON.stringify({ v: 1, ...note } satisfies z.input<typeof Note>)}\n`)
    },

    async review(first, read, lost) {
      const id = first.issue.id
      const stamp = o.stamp()
      let [view, files] = [first, read]
      const settled = await finish(id, files)
      let highest = 0
      const left: { lost: Lost; text: string | undefined }[] = []
      for (const one of lost) {
        if (settled.has(one.id)) continue
        // One that fails harms no other; it is not settled, so the next look finds it again.
        try {
          if (BYTES.test(one.path)) {
            files = await keepBytes(view, files, one, stamp)
            view = openView(id, files.texts, view.local, machine)!
            await synced.settle(one.id)
            continue
          }
          const text = await readText(one)
          if (text !== undefined && JSON_PART.test(one.path)) highest = Math.max(highest, highestIn(one.path, text))
          if (text === undefined || problemOf(view, files, one.path, text)) { left.push({ lost: one, text }); continue }
          // The folder was read before what lost was listed. Changed in between, the text in hand may be the very one that lost, and
          // would settle it as equal, unseen: it waits for the look that change brings.
          if (await synced.tryReadText(folders.path(id, one.path)) !== files.texts.get(one.path)) { left.push({ lost: one, text }); continue }
          const rule = ruled(one.path, files.texts.get(one.path), text, around(view))
          if (rule.write !== undefined) {
            const parts = new Map([[one.path, rule.write]])
            const wrote = await folders.write(id, parts, files.texts)
            if (wrote.moved !== undefined) throw new Error('a parte mudou nesse instante')
            if (wrote.failed !== undefined) throw wrote.failed
            files = withWritten(files, parts)
            view = openView(id, files.texts, view.local, machine)!
          }
          if (rule.ask) { left.push({ lost: one, text }); continue }
          const kept = keptByRule(one.path, files.texts.get(one.path), text)
          if (kept && !files.texts.has(kept[0])) {
            const parts = new Map([kept])
            const wrote = await folders.write(id, parts, files.texts)
            if (wrote.moved !== undefined) throw new Error('a parte mudou nesse instante')
            if (wrote.failed !== undefined) throw wrote.failed
            files = withWritten(files, parts)
            view = openView(id, files.texts, view.local, machine)!
          }
          if (rule.said) {
            const entry = entryOf(stamp, 'move', rule.said.text, rule.said.item)
            const { at: _, ...words } = entry
            if (!await hasLine(synced, activity(id), machine, words)) await appendActivity(synced, activity(id), machine, [entry])
          }
          await synced.settle(one.id)
        } catch (e) {
          log(`issues: uma versão de ${one.path} de ${id}, que perdeu para a de outra máquina, não foi resolvida agora: ${reasonOf(e)}; ela segue guardada, e a próxima olhada tenta de novo`)
          left.push({ lost: one, text: undefined })
        }
      }
      return { files, highest, ...(left.length > 0 ? { waiting: { count: left.length, since: left.reduce((min, l) => (l.lost.at < min ? l.lost.at : min), left[0]!.lost.at) } } : {}) }
    },

    async pending(view, files, lost) {
      const about = around(view)
      const byPath = new Map<string, { lost: Lost; text: string | undefined }[]>()
      for (const one of lost) {
        const list = byPath.get(one.path) ?? []
        list.push({ lost: one, text: await readText(one) })
        byPath.set(one.path, list)
      }
      const wrote = byPath.size > 0 ? await machineOf(synced, activity(view.issue.id)) : () => undefined
      return Promise.all([...byPath].map(async ([path, [oldest, ...later]]): Promise<Pending> => {
        const standing = files.texts.get(path)
        const problem = problemOf(view, files, path, oldest!.text)
        const written = problem || oldest!.text === undefined ? oldest!.text : reconciled(path, standing, oldest!.text)
        const part = view.parts.raw.get(path)
        const by = part?.updatedBy ?? part?.by
        const file = problem || written === undefined ? 'here' : await fileOf(view.issue.id, files, path, standing, written)
        const conflict = conflictOf({
          id: oldest!.lost.id, path, at: oldest!.lost.at, more: later.length, ...(file === 'nowhere' ? { noFile: true as const } : {}),
          // With no file to go with it the choice is another one: a file that comes or goes meanwhile is a change of what she was shown.
          shown: `${shownOf(standing)}${file === 'here' ? '' : file === 'nowhere' ? '-sem-arquivo' : '-copia'}`, standing, written, ...(problem ? { problem } : {}),
          machine: typeof part?.updated === 'string' && wrote(part.updated, typeof by === 'string' ? by : undefined) === machine ? 'this' : 'other',
        }, about)
        const twins = problem ? [] : later.filter((l) => l.text !== undefined && !problemOf(view, files, path, l.text) && alike(l.text, oldest!.text!)).map((l) => l.lost.id)
        return { conflict, path, standing, written, same: [oldest!.lost.id, ...twins], around: about, ...(typeof file === 'object' ? { restore: file } : {}) }
      }))
    },
  }
}
