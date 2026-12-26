// A home with the old record of the issues, with every kind of thing it may hold, and what the tests of the migration ask of both sides.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach } from 'node:test'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import type { DaemonIo, DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openIssuesStore, type IssuesStore } from '../../extensions/issues/daemon/store.ts'
import { withOriginal } from '../../extensions/issues/daemon/synced/migrate-lost.ts'
import { migrateIssues, type MigrateOptions, type MigrateResult } from '../../extensions/issues/daemon/synced/migrate.ts'
import { openSyncedIssuesStore, type SyncedIssuesStore } from '../../extensions/issues/daemon/synced/store.ts'
import { issueFrontMatter } from '../../extensions/issues/schema.ts'
import type { WholeIssue } from '../../extensions/issues/parts-rules.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { ANA, GUGA } from './issues-store-kits.ts'
import { SAMPLES } from './issues-parts-fixture.ts'
import { removeHomes } from './synced-machine.ts'

/** What a test opened and made: closed first, so nothing writes in a folder that is going away. */
const stores: IssuesStore[] = []
const copies: string[] = []
afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((s) => s.dispose()))
  for (const dir of copies.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)
  removeHomes()
})

export const DESKS: Record<string, string> = { desk1: 'tether', 'desk-2': 'Obra' }
export const NAMES = { desk: (id: string) => DESKS[id], channel: (id: string) => ({ c1: 'sala' })[id] }
/** What the memory and the real machines have in common. */
export interface Host { readonly home: string; readonly io?: DaemonIo; readonly synced: DaemonSynced; restart(): DaemonSynced; failWrite(nth?: number): void }

/** The old record over a home, as an older tether opens it. */
export async function oldStore(home: string, o: { seed?: number; hour?: number } = {}): Promise<IssuesStore> {
  let n = o.seed ?? 0
  let tick = 0
  const s = openIssuesStore({ io: fsIo, home, flushMs: 60_000, now: () => new Date(Date.UTC(2026, 11, 12, o.hour ?? 8, tick++)), random: () => (n++).toString(36).padStart(7, '0') })
  stores.push(s)
  await s.ready
  return s
}

/** An issue written as it is, with no act. */
export async function plant(home: string, whole: WholeIssue, id: string, number: number, lines: readonly string[] = []): Promise<void> {
  const dir = join(home, 'issues', id)
  await mkdir(join(dir, 'blocks'), { recursive: true })
  const issue = { ...whole.issue, id, number }
  await writeFile(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), whole.description, Object.keys(issue.extra ?? {})))
  await writeFile(join(dir, 'items.json'), JSON.stringify(whole.doc, null, 1))
  for (const [item, text] of whole.blocks ?? []) await writeFile(join(dir, 'blocks', `${item}.md`), text)
  if (lines.length > 0) await writeFile(join(dir, 'activity.jsonl'), lines.map((l) => `${l}\n`).join(''))
}

const line = (n: number): string => JSON.stringify({ at: new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString(), by: n % 2 ? 'a1' : 'user', byName: n % 2 ? 'ana' : 'Guga', act: 'note', text: `linha ${n}`, sobra: { n } })

export const IDS = { full: 'i_full000', bare: 'i_bare000', marked: 'i_mark000', files: 'i_0000000', closed: 'i_shut000', old: 'i_oldd000', broken: 'i_brok000', half: 'i_half000', hiber: 'i_hibe000' }

/** Every kind of thing. */
export async function fillHome(home: string): Promise<void> {
  const root = join(home, 'issues')
  const s = await oldStore(home)
  // i_0000000: made by the old store's own acts.
  const { issue: { id } } = await s.create({ title: 'Anexos', person: GUGA, description: '# Um\r\n\r\nLinha com CRLF\r\n', plan: '- A\n  - B\n  - C\n- D', desk: 'desk-2', deliverables: [{ text: 'Tela', topics: ['v1'], reason: 'w', passlist: ['abre'] }] as never }, ANA)
  assert.equal(id, IDS.files)
  await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'Pode?' }, stamp))
  for (const text of ['um', 'dois']) await s.attach(id, ANA, { name: 'Notas.md', bytes: Buffer.from(text), mark: text })
  await s.attach(id, GUGA, { name: 'foto.png', bytes: Buffer.from([0x89, 0x50, 0, 1, 2]) })
  await s.setBlock(id, ANA, 'file:foto.png', '# da foto')
  await s.setBlock(id, ANA, 'file:Notas.md', '# das notas')
  await s.detach(id, ANA, 'Notas.md')
  await s.attach(id, ANA, { name: 'Notas.md', bytes: Buffer.from('três') })
  await s.setBlock(id, ANA, 'p1', '# passo')
  await s.setBlock(id, ANA, 'p1', '')
  await s.setBlock(id, ANA, 'p1', '# passo de novo')
  await s.setBlock(id, ANA, 'p2', '# sai')
  await s.setBlock(id, ANA, 'p2', '')
  await s.dispose()
  await writeFile(join(root, id, 'attachments', 'à mão.txt'), 'posto à mão')

  const [full, bare, marked] = SAMPLES() as [WholeIssue, WholeIssue, WholeIssue]
  await plant(home, full, IDS.full, 84, Array.from({ length: 3000 }, (_, i) => line(i)).toSpliced(7, 0, '{"at": "2026-11-01T0', '[1]'))
  await mkdir(join(root, IDS.full, 'attachments'), { recursive: true })
  await writeFile(join(root, IDS.full, 'attachments', 'foto.png'), Buffer.from([1, 0, 2]))
  const { closedAt: _a, closedBy: _b, closedByName: _c, closedNote: _d, ...open } = full.issue
  await plant(home, bare, IDS.hiber, 7)
  await plant(home, { ...marked, issue: open }, IDS.marked, 101, [line(1)])
  await plant(home, { ...bare, issue: { ...bare.issue, pause: undefined, started: undefined } as never, description: 'sem fim de linha' }, IDS.bare, 8)
  await plant(home, { ...bare, issue: { ...bare.issue, pause: undefined, closedAt: '2026-12-12T11:00:00.000Z', closedBy: 'user', closedByName: 'Guga' } as never }, IDS.closed, 9)
  // Before the passlist.
  await plant(home, bare, IDS.old, 10)
  const stamp = { at: '2026-01-01T00:00:00.000Z', by: 'a1', byName: 'ana' }
  await writeFile(join(root, IDS.old, 'items.json'), JSON.stringify({ version: 1, rev: 4, next: 3, updated: stamp.at, updatedBy: 'a1', updatedByName: 'ana', questions: [], plan: [], yours: [], deliverables: [{ id: 'd2', ...stamp, updated: stamp.at, updatedBy: 'a1', updatedByName: 'ana', text: 'Tela: a que abre', how: '- abre\n- fecha', state: 'planned', round: 1 }] }))
  // One that does not open, and one whose creation was cut.
  await plant(home, bare, IDS.broken, 205)
  await writeFile(join(root, IDS.broken, 'items.json'), '{"version": 1, "segredo')
  await mkdir(join(root, IDS.half), { recursive: true })
  await writeFile(join(root, IDS.half, 'items.json'), '{}')

  await mkdir(join(root, 'workflows', '.removed'), { recursive: true })
  await writeFile(join(root, 'workflows', 'w_ab12cd3.json'), JSON.stringify({ id: 'w_ab12cd3', name: 'Obra', line: 'l', rules: ['provar'], by: 'ana', at: stamp.at }))
  await writeFile(join(root, 'workflows', '.removed', 'w_zz12cd3.json'), JSON.stringify({ id: 'w_zz12cd3', name: 'Prova', line: '', rules: ['medir'], by: 'ana', at: stamp.at }))
  await writeFile(join(root, 'clock.json'), '{"at":"2026-01-01T00:00:00.000Z"}')
  await writeFile(join(root, 'leia.txt'), 'solto')
}

/** Every file of a folder: content and date. */
export async function printOf(dir: string): Promise<string> {
  const hash = createHash('sha256')
  const all = (await readdir(dir, { withFileTypes: true, recursive: true })).map((e) => ({ path: join(e.parentPath, e.name), file: e.isFile() })).sort((a, b) => (a.path < b.path ? -1 : 1))
  for (const { path, file } of all) { const s = await stat(path); hash.update(`${path}\0${s.mtimeMs}\0`); if (file) hash.update(await readFile(path)) }
  return hash.digest('hex')
}

export const migrate = (m: Host, o: Partial<MigrateOptions> = {}): Promise<MigrateResult> => migrateIssues({ io: m.io ?? fsIo, synced: m.synced, home: m.home, names: NAMES, now: () => new Date('2026-12-26T00:00:00.000Z'), ...o })
export const reading = async (home: string): Promise<IssuesStore> => {
  const copy = await mkdtemp(join(tmpdir(), 'tether-original-'))
  copies.push(copy)
  await cp(join(home, 'issues'), join(copy, 'issues'), { recursive: true, preserveTimestamps: true })
  return oldStore(copy)
}
export async function newStore(m: Host): Promise<SyncedIssuesStore> {
  const synced = withOriginal(m.restart(), { io: m.io ?? fsIo, home: m.home })
  let tick = 0
  const s = openSyncedIssuesStore({ io: m.io ?? fsIo, home: m.home, synced, names: NAMES, flushMs: 60_000, now: () => new Date(Date.UTC(2026, 11, 26, 8, tick++)) })
  stores.push(s)
  await s.ready
  return s
}

const all = async (s: IssuesStore) => (await s.list({ closed: true, pause: undefined, limit: 200 } as never)).issues
async function lines(s: IssuesStore, id: string): Promise<unknown[]> {
  const out: unknown[] = []
  for (let before: number | undefined; ;) {
    const page = await s.activity(id, { limit: 200, ...(before === undefined ? {} : { before }) })
    if (page.length === 0) return out.map((e) => { const { n: _, ...rest } = e as { n: number }; return rest })
    out.push(...page)
    before = page.at(-1)!.n
  }
}
/** The two records say the same of these issues. */
export async function assertSame(old: IssuesStore, now: IssuesStore, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const [a, b] = [await old.get(id), await now.get(id)]
    const { away: _, twin: _twin, ...issue } = b.issue
    assert.deepEqual(issue, a.issue, id)
    assert.equal(b.description, a.description, id)
    assert.deepEqual(b.doc, a.doc, id)
    const files = async (s: IssuesStore) => (await s.attachments(id)).map(({ id: _id, at, ...f }) => ({ f, at: Date.parse(at) }))
    const [had, has] = [await files(old), await files(now)]
    assert.deepEqual(has.map((x) => x.f), had.map((x) => x.f), id)
    // The copy the old one is read from may keep a date one millisecond off.
    has.forEach((x, i) => assert.ok(Math.abs(x.at - had[i]!.at) <= 2))
    for (const f of await old.attachments(id)) {
      assert.deepEqual(await readFile(await now.attachmentPath(id, f.name)), await readFile(await old.attachmentPath(id, f.name)), f.name)
      assert.equal(await now.readBlock(id, `file:${f.name}`), await old.readBlock(id, `file:${f.name}`))
    }
    for (const i of [...a.doc.questions, ...a.doc.plan, ...a.doc.yours, ...a.doc.deliverables, ...a.doc.workflow, ...a.doc.dev]) if (i.block) assert.equal(await now.readBlock(id, i.id), await old.readBlock(id, i.id))
    const byTime = (l: unknown[]) => l.map((x) => JSON.stringify(x)).sort()
    assert.deepEqual(byTime(await lines(now, id)), byTime(await lines(old, id)), id)
  }
}
export { all }

/** Every file of the synced folder, as text. */
export async function folderOf(m: Host): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const f of await m.synced.list()) out.set(f.path, Buffer.from(await m.synced.readBytes(f.path)).toString('base64'))
  return out
}
