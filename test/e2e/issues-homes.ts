// Machines of sync-homes.ts with the real issues extension: the agents are the fake `claude` of test/fixtures/channels/agent-live.cjs in real
// panes (their verbs go through the door's MCP server, their notices are what its stream carried), the person is a client `app`.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, before } from 'node:test'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { storageRoots } from '../../src/core/storage/areas.ts'
import type { DaemonClient } from '../../src/daemon/client.ts'
import type { MigrationState } from '../../extensions/issues/daemon/travel.ts'
import type { Conflict } from '../../extensions/issues/conflict-rules.ts'
import { pidAlive, sleep } from '../unit/daemon.basics.ts'
import { SyncHome } from './sync-homes.ts'

const AGENT = resolve(import.meta.dirname, '../fixtures/channels/agent-live.cjs')
/** Each cycle is some twenty git processes. */
export const SLOW = { timeout: 300_000 }
export type Json = Record<string, any>

export async function until<T>(what: string, cond: () => Promise<T | undefined | false> | T | undefined | false, ms = 60_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await cond()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await sleep(50)
  }
}

/** An issue as a machine says it: what `read` answers, its blocks, its whole activity and the hash of each attachment's bytes. */
export interface Said { doc: Json; blocks: Record<string, string>; activity: Json[]; files: Record<string, string> }

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

export class IssuesHome extends SyncHome {
  /** The folder of the extension in the synced area. */
  readonly travels: string
  private person_: DaemonClient | undefined
  private nextId = 1

  constructor(root: string, name: string, travel = false) {
    super(root, name)
    this.travels = join(storageRoots(this.env).sync, 'extensions', 'issues')
    const shim = join(root, `${name}-bin`)
    mkdirSync(shim)
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${AGENT}" %*\r\n`)
    else { writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${AGENT}" "$@"\n`); chmodSync(join(shim, 'claude'), 0o755) }
    const path = Object.keys(this.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    this.env[path] = `${shim}${delimiter}${this.env[path] ?? ''}`
    this.env.CLAUDE_CONFIG_DIR = join(root, `${name}-claude`)
    delete this.env.NODE_TEST_CONTEXT
    // Only what the issues need: the others have side effects of their own (a browser, a bridge).
    this.settings({ extensions: { enabled: ['issues'], disabled: PRODUCT_EXTENSIONS.default.filter((x) => x !== 'claude' && x !== 'channels'), sync: { travel } } })
  }

  /** settings.json, as the settings screen leaves it. */
  settings(value: Json): void { writeFileSync(join(this.user, 'settings.json'), JSON.stringify(value, null, 2)) }
  setting(): Json { return JSON.parse(readFileSync(join(this.user, 'settings.json'), 'utf8')) as Json }
  travel(on: boolean): void { const s = this.setting(); this.settings({ ...s, extensions: { ...s.extensions, sync: { travel: on } } }) }

  override async start(): Promise<void> {
    await super.start()
    this.person_ = await this.app()
  }
  override async stop(): Promise<void> {
    this.person_?.close()
    this.person_ = undefined
    await super.stop()
  }
  /** Ends tetherd at once, by the pid it said on this home's own pipe, with no warning to it. */
  async kill(client = this.client!): Promise<void> {
    const { pid } = client.hello
    assert.equal(readFileSync(join(this.home, 'tetherd.pid'), 'utf8').trim(), String(pid), 'the pid of this home')
    process.kill(pid, 'SIGKILL')
    this.person_?.close()
    this.person_ = undefined
    client.close()
    this.client = undefined
    await until(`tetherd ${pid} to be gone`, () => !pidAlive(pid))
  }

  /** A request of the person's screen. */
  async person<T = Json>(name: string, args: unknown = {}): Promise<T> {
    return (await this.person_!.request({ t: 'ext-request', ext: 'issues', name, args })).result as T
  }
  /** Before the start: desks have owners here, and each desk with one has its channel. */
  withDeskOwners(): void { const s = this.setting(); this.settings({ ...s, extensions: { ...s.extensions, disabled: s.extensions.disabled.filter((x: string) => x !== 'for-agents') } }) }
  /** The person gives the desk to the agent; answers once the channel of the desk is there, with its room. */
  async give(desk: string, slot: string): Promise<string> {
    await this.person_!.request({ t: 'object-set', ext: 'for-agents', kind: 'desk', objectId: desk, key: 'owner', value: { owner: slot, since: new Date().toISOString(), givenBy: 'user' } })
    return until(`the channel of ${desk} on ${this.name}`, () => {
      const file = join(this.home, 'channels', 'index.json')
      if (!existsSync(file)) return undefined
      return (Object.values((JSON.parse(readFileSync(file, 'utf8')) as Json).channels) as Json[]).find((c) => c.id === `desk_${desk}`)?.name as string | undefined
    })
  }
  async desks(names: Record<string, string>): Promise<void> {
    await this.person_!.request({ t: 'desk-map', map: { desks: Object.entries(names).map(([id, name]) => ({ id, name, kind: 'queue' as const, panes: [] })), drawer: [] } })
  }
  /** Once nothing is being carried. */
  still(): Promise<MigrationState> {
    return until(`${this.name}: the carrying to end`, async () => { const s = await this.person<MigrationState>('migration'); return s.moving ? undefined : s }, 120_000)
  }
  async choices(issue: string): Promise<Conflict[]> { return (await this.person<{ conflicts: Conflict[] }>('conflicts', { issue })).conflicts }

  // ---- the agents ------------------------------------------------------------------------------

  private bench(slot: string, ext: string): string { return join(this.home, 'bench', `${slot}.${ext}`) }
  private lines(slot: string, ext: string): Json[] {
    const f = this.bench(slot, ext)
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l) as Json) : []
  }
  /** A pane with an agent, its stream open. */
  async agent(name: string): Promise<string> {
    const cwd = join(this.home, 'work', name)
    mkdirSync(cwd, { recursive: true })
    const { slotId } = (await this.client!.request({ t: 'create', kind: 'claude', cwd, name, start: true })).slot!
    await until(`${name}'s stream`, () => existsSync(this.bench(slotId, 'ready')))
    return slotId
  }
  /** After a restart of tetherd: the same pane, its agent launched again. */
  async wake(slot: string): Promise<void> {
    for (const ext of ['ready', 'cmd.jsonl']) rmSync(this.bench(slot, ext), { force: true })
    await this.client!.request({ t: 'start', slotId: slot, choice: 'new' })
    await until(`the stream of ${slot}`, () => existsSync(this.bench(slot, 'ready')))
  }
  /** The tool `<ns>_<verb>`, called by the agent on the server its pane opened. */
  async tool(slot: string, name: string, args: Json = {}): Promise<{ error?: string; text: string; data: Json }> {
    const id = `${process.pid}-${this.nextId++}`
    appendFileSync(this.bench(slot, 'cmd.jsonl'), `${JSON.stringify({ id, via: 'mcp', tool: name, arguments: args })}\n`)
    const o = await until(`${name} of ${slot}`, () => this.lines(slot, 'out.jsonl').find((x) => x.id === id))
    assert.equal(o.failed, undefined, `${name}: ${o.failed}`)
    // The words, then the data as one line of JSON (left out by the verbs whose words say it all).
    const parts = ((o.result.content ?? []) as Json[]).map((c) => String(c.text ?? ''))
    const last = parts.at(-1)?.split('\n').at(-1) ?? ''
    const data = (last.startsWith('{') ? JSON.parse(last) : {}) as Json
    return { ...(o.result.isError ? { error: String(data.error ?? 'error') } : {}), text: parts.join('\n'), data }
  }
  /** A verb of the issues that must work. */
  async verb(slot: string, name: string, args: Json = {}): Promise<Json> {
    const r = await this.tool(slot, `issues_${name}`, args)
    assert.equal(r.error, undefined, `issues_${name}: ${r.text}`)
    return r.data
  }
  /** What tetherd told this agent, message by message. */
  notices(slot: string): string[] {
    return this.lines(slot, 'chan.jsonl').filter((n) => n.method === 'notifications/claude/channel').map((n) => String(n.params.content))
  }

  // ---- what it has -----------------------------------------------------------------------------

  /** The summaries of all: open, closed and paused. */
  async all(): Promise<Json[]> {
    const pages = await Promise.all([{ closed: true, limit: 200 }, { closed: true, pause: 'any', limit: 200 }].map((a) => this.person('list', a)))
    for (const p of pages) assert.deepEqual([p.next, p.broken], [undefined, 0])
    return [...new Map(pages.flatMap((p) => p.issues as Json[]).map((s) => [s.id as string, s])).values()].sort((x, y) => (x.id < y.id ? -1 : 1))
  }
  async said(issue: string): Promise<Said> {
    const doc = await this.person('read', { issue })
    const blocks: Record<string, string> = {}
    const items = [...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...doc.workflow ?? [], ...doc.dev ?? []] as Json[]
    for (const key of [...items.filter((i) => i.block).map((i) => i.id as string), ...(doc.attachments ?? []).filter((f: Json) => f.block).map((f: Json) => `file:${f.name}`)]) {
      blocks[key] = (await this.person('read', { issue, item: key })).block
      assert.equal(typeof blocks[key], 'string', `${issue} ${key}`)
    }
    const files: Record<string, string> = {}
    for (const f of doc.attachments ?? []) files[f.name] = sha(readFileSync((await this.person('path', { issue, name: f.name })).path))
    const activity: Json[] = []
    for (let before: number | undefined; ;) {
      const page = await this.person<Json[]>('activity', { issue, limit: 200, ...(before === undefined ? {} : { before }) })
      activity.push(...page)
      if (page.length < 200) break
      before = page.at(-1)!.n
    }
    return { doc, blocks, activity, files }
  }
  async whole(): Promise<Record<string, Said>> {
    return Object.fromEntries(await Promise.all((await this.all()).map(async (s) => [s.id, await this.said(s.id)] as const)))
  }
  /** Every file of today's record: path, date and content. */
  original(): string[] {
    const dir = join(this.home, 'issues')
    return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const p = join(e.parentPath, e.name); return `${p.slice(dir.length)} ${sha(readFileSync(p))}` }).sort()
  }
  /** The files of the extension that travel. */
  carried(): string[] { return existsSync(this.travels) ? readdirSync(this.travels, { recursive: true, encoding: 'utf8' }).map((p) => p.replaceAll('\\', '/')).sort() : [] }
}

/** Every object the repository has, reachable or not, as git gives it. */
export const objectsOf = (remote: string): Buffer => execFileSync('git', ['-C', remote, 'cat-file', '--batch-all-objects', '--batch'], { windowsHide: true, maxBuffer: 1024 * 1024 * 1024 })
/** The paths of the last commit. */
export const pathsOf = (remote: string): string[] => execFileSync('git', ['-C', remote, 'ls-tree', '-r', '--name-only', 'main'], { windowsHide: true, encoding: 'utf8' }).split('\n').filter(Boolean)

/**
 * What must be the same on every machine. Out go the readings each one makes for itself (the revision, who is away and on
 * which machine, `away` and `awayOn`, the clock's next call, the line number in the joined activity, whether another issue here has the number) and what never leaves: the desk's id, the address of what is in use.
 */
export function shared(said: Said): Json {
  const { rev: _r, summary, used: _u, usedAway: _ua, ask: _k, checks: _c, attachments, ...doc } = said.doc
  const { away: _a, awayOn: _on, desk: _d, used: _n, ask: _q, twin: _t, ...sum } = summary
  const { files, blocks } = said
  return { ...doc, summary: sum, attachments: (attachments ?? []).map(({ id: _i, ...f }: Json) => f), activity: said.activity.map(({ n: _l, away: _w, ...e }) => e), files, blocks }
}
export const sharedAll = (w: Record<string, Said>): Json => Object.fromEntries(Object.entries(w).map(([id, s]) => [id, shared(s)]))

const BINARY = Buffer.from(Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31 + (i >> 8)) % 256))

/** Five issues with every kind of thing one may hold, by the acts of an agent of `a` (`ana`) and of the person. `big` has most of it. */
export async function fillEveryKind(a: IssuesHome, root: string): Promise<{ ana: string; big: string }> {
  await a.desks({ 'desk-1': 'Obra de A' })
  const ana = await a.agent('ana')
  const v = (name: string, args: Json): Promise<Json> => a.verb(ana, name, args)
  assert.equal((await a.tool(ana, 'channels_create', { name: 'obra' })).error, undefined)
  await v('workflow', { op: 'save', text: '# Prova\ncomo se prova\n- medir antes\n- medir depois' })
  const made = await v('create', {
    title: 'Nada se perde', vision: 'Tudo o que ela cria fica.\n- v1: Segura. não some\n- v2: Junta. nas duas máquinas', description: 'Primeira linha\r\nsegunda, com acento: ação ✓\n\n```\ncódigo\n```\n',
    tags: ['sync', 'é nossa'], plan: 'Marco um\n  Passo a\n  Passo b\n    Fundo\nMarco dois\n  Passo c\n  Passo d', channel: 'obra', desk: 'desk-1', workflow: 'Prova',
    deliverables: [{ text: 'Tela', description: 'a que mostra', topics: ['v1'], passlist: ['abre', 'fecha'], milestone: 'p1' }, { text: 'Relatório', passlist: ['tem data'] }, { text: 'Guia', passlist: ['lê bem', 'tem índice'] }],
  })
  const big: string = made.issue
  const doc = await a.person('read', { issue: big })
  const step = (text: string): string => doc.plan.find((p: Json) => p.text === text).id
  await v('item', { issue: big, ids: [step('Passo a')], state: 'done' })
  await v('item', { issue: big, ids: [step('Fundo')], state: 'doing' })
  await v('item', { issue: big, ids: [step('Passo c')], state: 'blocked', hold: { reason: 'falta o dia', plan: 'esperar', wait: { date: true }, review: '1d' } })
  await v('item', { issue: big, ids: [step('Passo d')], move: { under: step('Marco um'), before: step('Passo b') } })
  await v('item', { issue: big, add: { section: 'yours', text: 'Comprar o cabo', why: 'só ela pode' } })
  for (const [question, more] of [['Qual cor?', { options: ['azul', 'verde'], suggestion: 'azul', detail: 'do botão' }], ['Quando?', {}], ['Quem?', {}]] as const) await v('ask', { issue: big, question, ...more })
  const qs = (await a.person('read', { issue: big })).questions as Json[]
  await a.person('resolve', { issue: big, item: qs[0]!.id, answer: 'azul' })
  await v('attach', { issue: big, name: 'Notas.md', content: Buffer.from('# Notas\r\n\ndo dia ✓\n').toString('base64'), mark: 'pronto' })
  await v('attach', { issue: big, name: 'Notas.md', content: Buffer.from('outras').toString('base64') })
  const file = join(root, 'foto.bin')
  writeFileSync(file, BINARY)
  await v('attach', { issue: big, path: file })
  await v('attach', { issue: big, name: 'sai.txt', content: Buffer.from('sai').toString('base64') })
  await v('detach', { issue: big, name: 'sai.txt' })
  await v('block', { issue: big, item: step('Passo a'), text: '# Desenho\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' })
  await v('block', { issue: big, item: 'file:foto.bin', text: '# Da foto' })
  await v('workflow', { op: 'deviate', issue: big, text: 'medi só depois', why: 'não havia antes', rule: doc.workflow[0].id })
  const used = join(root, 'used-by-a')
  mkdirSync(used)
  await v('resource', { issue: big, add: { what: 'pasta de prova', kind: 'folder', where: used, until: 'o fim' } })
  const [d1, d2, d3] = doc.deliverables as [Json, Json, Json]
  for (const check of d1.passlist) await v('pass', { issue: big, check: check.id })
  await v('deliver', { issue: big, item: d1.id, file: 'foto.bin' })
  await a.person('return', { issue: big, item: d1.id, note: 'falta o rodapé' })
  await v('pass', { issue: big, check: d2.passlist[0].id })
  await v('deliver', { issue: big, item: d2.id })
  await v('pass', { issue: big, check: d3.passlist[1].id })
  await v('set', { issue: big, vision: 'Tudo o que ela cria fica guardado.\n- v1: Segura. não some\n- v2: Junta. nas duas máquinas', why: 'mais claro' })

  const closed = await v('create', { title: 'Fechada', plan: 'Um\nDois' })
  await v('close', { issue: closed.issue, note: 'ficou pronta' })
  const slept = await v('create', { title: 'Hibernada', plan: 'Um' })
  await v('hibernate', { issue: slept.issue, reason: 'sem demanda', back: { date: '2027-03-01' } })
  const waits = await v('create', { title: 'Suspensa', to: 'user' })
  await a.person('suspend', { issue: waits.issue, reason: 'depois da grande', back: { issue: big } })
  await a.person('create', { title: 'Só o título' })
  return { ana, big }
}

/** Waits until the two say the same of every issue, and compares. */
export async function sameOn(a: IssuesHome, b: IssuesHome, what: string): Promise<Record<string, Said>> {
  let [wa, wb] = [await a.whole(), await b.whole()]
  await until(what, async () => { [wa, wb] = [await a.whole(), await b.whole()]; return JSON.stringify(sharedAll(wa)) === JSON.stringify(sharedAll(wb)) }, 20_000).catch(() => undefined)
  assert.deepEqual(sharedAll(wb), sharedAll(wa), what)
  return wa
}

/** The homes of one suite and the folder they share, all gone at the end. */
export function place(): { root: () => string; home: (name: string, travel?: boolean) => IssuesHome } {
  let root = ''
  const homes: IssuesHome[] = []
  before(() => { root = mkdtempSync(join(tmpdir(), 'tether-issues-')) })
  after(async () => {
    const pids = homes.flatMap((m) => (m.client ? [m.client.hello.pid] : []))
    for (const m of homes) await m.discard()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    assert.deepEqual(pids.filter(pidAlive), [], 'no tetherd left behind')
  }, SLOW)
  return { root: () => root, home: (name, travel) => { const m = new IssuesHome(root, name, travel); homes.push(m); return m } }
}
