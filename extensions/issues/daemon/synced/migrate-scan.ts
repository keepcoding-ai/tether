// The secrets in what is about to travel, found before anything is carried. What finds them is a port (`Scan`), by default the rules
// of ../../secret-rules.ts. A finding says where and what kind, never the text: it goes to a screen and may go to a log.
import { createHash } from 'node:crypto'
import { isSecretName } from '../../../channels/attachments.ts'
import { idOfPath, keptOf, keptPath, render } from '../../parts-rules.ts'
import { HIDDEN, hideSecrets, secretsIn } from '../../secret-rules.ts'
import type { Bundle } from './migrate-bundle.ts'
import { diskName, filePart } from './files.ts'
import type { Left } from './migrate-read.ts'

/** `item`: of an attachment, `f-<its id>`. `field`: as the file that travels names it, `answer`, `passlist[0].text`, `visao.text`, `atividade[12].text`; `arquivo` is the content of an attachment. A shared workflow stands where the issue is. */
export interface Where { issue: string; item?: string; field: string }
/** `id`: the same at every start while the text of the field is the same; another text, another id, and she is asked again. `file`: the name of the attachment, when the name itself is not what was found. */
export interface Finding { id: string; where: Where; kind: string; file?: string }
export interface ScanText { where: Where; text: string }
/** `start` and `end`: the piece in the text of that place; without them, all of it. */
export interface Found { where: Where; kind: string; start?: number; end?: number }
export type Scan = (texts: readonly ScanText[]) => readonly Found[] | Promise<readonly Found[]>
/** Ids of findings: `allow`, it is no secret and travels; `hide`, it stays on this machine. */
export interface Answers { allow: readonly string[]; hide: readonly string[] }

export const SECRET_NAME = 'nome-de-segredo'
export const secretsScan: Scan = (texts) => texts.flatMap(({ where, text }): Found[] => [
  ...(where.field === 'name' && where.item?.startsWith('f-') && isSecretName(text) ? [{ where, kind: SECRET_NAME }] : []),
  ...secretsIn(text).map(({ kind, start, end }) => ({ where, kind, start, end })),
])

/** How much of a long text is looked at in one go, and how much of the next piece goes with it: a secret across the cut is still whole. */
const PIECE = 256 * 1024
const OVER = 16 * 1024
const breathe = (): Promise<void> => new Promise((r) => { setImmediate(r) })

/** Every text of a value, with where it is, changed by `by`. */
function mapTexts(value: unknown, by: (text: string, field: string) => string, field = ''): unknown {
  if (typeof value === 'string') return by(value, field)
  if (Array.isArray(value)) return value.map((v, i) => mapTexts(v, by, `${field}[${i}]`))
  return value === null || typeof value !== 'object' ? value : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, by, field === '' ? k : `${field}.${k}`)]))
}

const nameOf = ({ issue, item, field }: Where): string => [issue, item ?? '', field].join('\0')
const findingId = (where: Where, kind: string, order: number, text: string): string => createHash('sha256').update([nameOf(where), kind, order, text].join('\0')).digest('hex').slice(0, 16)

/** The text of an attachment, when it is one, and how it is written back. */
export function textIn(bytes: Uint8Array): { text: string; back: (t: string) => Buffer } | undefined {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe
  if (!wide && bytes.subarray(0, 8000).includes(0)) return undefined
  try { return { text: new TextDecoder(wide ? 'utf-16le' : 'utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), back: (t) => Buffer.from(t, wide ? 'utf16le' : 'utf8') } } catch { return undefined }
}

export interface Looked<T> { findings: Finding[]; /** What travels, with what she said to hide out of it. */ out: T }

export function openScan(o: { scan?: Scan; answers: () => Answers }): {
  texts(texts: readonly ScanText[]): Promise<{ findings: Finding[]; hidden: Map<string, string> }>
  /** `known`: the attachments whose bytes travelled already. */
  bundle(b: Bundle, machine: string, bytesOf: (disk: string) => Promise<Uint8Array>, put: (disk: string, bytes: Uint8Array) => Promise<void>, known?: ReadonlySet<string>): Promise<Looked<Bundle> & { unread: number; hidden: Left[] }>
  part(issue: string, text: string): Promise<Looked<string>>
} {
  const scan = o.scan ?? secretsScan
  /** `hidden`: the new text of each place where something is to be hidden, by `nameOf`. */
  async function texts(all: readonly ScanText[]): Promise<{ findings: Finding[]; hidden: Map<string, string> }> {
    const byName = new Map(all.map((t) => [nameOf(t.where), t]))
    const found = new Map<string, Found[]>()
    for (const t of all) {
      for (let at = 0; at === 0 || at < t.text.length; at += PIECE) {
        const piece = t.text.length > PIECE ? t.text.slice(at, at + PIECE + OVER) : t.text
        if (t.text.length > PIECE) await breathe()
        if (t.text.length > PIECE) add(await scan([{ where: t.where, text: piece }]), at)
      }
    }
    const short = all.filter((t) => t.text.length <= PIECE)
    if (short.length > 0) add(await scan(short), 0)
    function add(list: readonly Found[], at: number): void {
      for (const f of list) {
        const name = nameOf(f.where)
        const own = found.get(name) ?? []
        const next = f.start === undefined || f.end === undefined ? f : { ...f, start: f.start + at, end: f.end + at }
        // The next piece finds again what is in both, or the rest of it.
        if (next.start !== undefined && own.some((x) => x.end !== undefined && x.start !== undefined && next.start! < x.end && x.start < next.end!)) {
          const last = own.find((x) => x.end !== undefined && x.start !== undefined && next.start! < x.end && x.start < next.end!)!
          last.end = Math.max(last.end!, next.end!)
        } else own.push({ ...next })
        found.set(name, own)
      }
    }
    const answers = o.answers()
    const [allow, hide] = [new Set(answers.allow), new Set(answers.hide)]
    const findings: Finding[] = []
    const hidden = new Map<string, string>()
    for (const [name, list] of found) {
      const t = byName.get(name)
      if (!t) continue
      const orders = new Map<string, number>()
      const pieces: { start: number; end: number }[] = []
      for (const f of list) {
        const order = orders.get(f.kind) ?? 0
        orders.set(f.kind, order + 1)
        const id = findingId(t.where, f.kind, order, t.text)
        // Said both ways, it stays: that can be undone.
        if (hide.has(id)) pieces.push({ start: f.start ?? 0, end: f.end ?? t.text.length })
        else if (!allow.has(id)) findings.push({ id, where: t.where, kind: f.kind })
      }
      if (pieces.length > 0) hidden.set(name, hideSecrets(t.text, pieces))
    }
    return { findings, hidden }
  }

  /** The strings of a part that somebody wrote; the name of a file on the disk comes from another of them. */
  const textsOf = (issue: string, item: string | undefined, prefix: string, text: string): ScanText[] => {
    const out: ScanText[] = []
    mapTexts(JSON.parse(text), (t, field) => { if (!(item?.startsWith('f-') && field === 'file') && t !== '') out.push({ where: { issue, ...(item === undefined ? {} : { item }), field: prefix + field }, text: t }); return t })
    return out
  }
  const putBack = (hidden: ReadonlyMap<string, string>, issue: string, item: string | undefined, prefix: string, text: string): unknown =>
    mapTexts(JSON.parse(text), (t, field) => hidden.get(nameOf({ issue, ...(item === undefined ? {} : { item }), field: prefix + field })) ?? t)
  /** An item is named; what is of the issue itself says its part first. */
  const placeOf = (path: string): [item: string | undefined, prefix: string] => {
    const id = idOfPath(path)
    // One of the blocks taken out before: its place is its own, and not the one of the block that is there.
    const kept = keptOf(path)
    if (kept) return [kept.id, `bloco.${kept.print}.`]
    if (id !== undefined && /^(?:[a-z]+\d|f-)/.test(id)) return [id, path.startsWith('blocos/') ? 'bloco.' : '']
    return [undefined, `${id ?? 'registro'}.`]
  }

  return {
    texts,
    async part(issue, text) {
      const { findings, hidden } = await texts(textsOf(issue, undefined, '', text))
      return { findings, out: hidden.size === 0 ? text : render(putBack(hidden, issue, undefined, '', text) as Record<string, unknown>) }
    },
    async bundle(b, machine, bytesOf, put, known = new Set()) {
      await breathe()
      const written = [
        ...b.parts.flatMap(([path, text]) => { const [item, prefix] = placeOf(path); return textsOf(b.id, item, prefix, text) }),
        ...b.activity.flatMap((line, n) => textsOf(b.id, undefined, `atividade[${n + 1}].`, line)),
      ]
      const { findings, hidden } = await texts(written)
      const parts = new Map(b.parts)
      if (hidden.size > 0) for (const [path, text] of b.parts) { const [item, prefix] = placeOf(path); const next = render(putBack(hidden, b.id, item, prefix, text) as Record<string, unknown>); if (next !== text) parts.set(path, next) }
      // Named by what it says now: the name of a text with a secret in it would tell of the secret.
      for (const [path, text] of b.parts) if (keptOf(path) && parts.get(path) !== text) {
        const next = parts.get(path)!
        const said = (JSON.parse(next) as { text: string }).text
        parts.delete(path)
        let to = keptPath(path, said)
        for (let n = 2; parts.has(to); n++) to = keptPath(path, `${said}\0${n}`)
        parts.set(to, next)
      }
      const activity = hidden.size === 0 ? b.activity : b.activity.map((line, n) => JSON.stringify(putBack(hidden, b.id, undefined, `atividade[${n + 1}].`, line)))
      let unread = 0
      const places = [...hidden.keys()]
      const files = []
      for (const f of b.files) {
        if (known.has(f.id)) { files.push(f); continue }
        let next = f
        const item = `f-${f.id}`
        if (hidden.has(nameOf({ issue: b.id, item, field: 'name' }))) {
          // A name that gives away a secret is of a file that is one: its bytes stay here with it.
          next = { ...f, name: HIDDEN, disk: diskName(f.id, HIDDEN), only: true, hidden: true }
          await put(next.disk, await bytesOf(f.disk))
        } else if (!f.only) {
          const bytes = await bytesOf(f.disk)
          const read = textIn(bytes)
          if (!read) unread++
          else {
            const where: Where = { issue: b.id, item, field: 'arquivo' }
            const r = await texts([{ where, text: read.text }])
            const secretName = findings.some((x) => x.where.item === item && x.where.field === 'name')
            findings.push(...r.findings.map((x) => (secretName ? x : { ...x, file: f.name })))
            const text = r.hidden.get(nameOf(where))
            if (text !== undefined) {
              places.push(nameOf(where))
              const clean = read.back(text)
              await put(f.disk, clean)
              next = { ...f, size: clean.byteLength, sha256: createHash('sha256').update(clean).digest('hex') }
            }
          }
        }
        if (next !== f) {
          const path = filePart(f.id)
          parts.set(path, render({ ...JSON.parse(parts.get(path)!) as Record<string, unknown>, name: next.name, file: next.disk, size: next.size, sha256: next.sha256, ...(next.only ? { only: machine } : {}), hidden: next.hidden }))
        }
        files.push(next)
      }
      return { findings, unread, hidden: places.map((p) => ({ issue: b.id, name: p.split('\0').slice(1).filter((x) => x !== '').join(' '), reason: 'hidden' as const })), out: { ...b, parts: [...parts], activity, files } }
    },
  }
}
