// The verb `resource` end to end (verbs.ts over ops.ts and a real record in a temporary home): linking, changing and unlinking what
// the issue uses on the machine, what `read` shows of it, the count of the summary, the event and the screen's document.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { inputOf, ISSUE_VERBS, registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { IssueDocument, IssueEvent } from '../../extensions/issues/schema.ts'
import { openIssuesStore, TRAVELS } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const caller = (s: SlotState, proven = true): VerbCaller => ({ slotId: s.slotId, state: s, via: 'mcp', proven })
const ANA = caller(SLOTS[0]!)
const BIA = caller(SLOTS[1]!)
const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-used-'))
  homes.push(home)
  const openStore = () => { let n = 0; return openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000 }) }
  const store = openStore()
  const ctx: ops.IssuesCtx = {
    store, slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier: { tell: () => {} } as never,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(ctx))
  const call = async (name: string, args: Record<string, unknown>, who = ANA): Promise<VerbResult> => verbs.get(name)!.run(who, args) as Promise<VerbResult>
  await call('create', { title: 'A', plan: 'Marco\n  passo' })
  return { ctx, store, call, openStore, home }
}
const FOLDER = { what: 'a pasta do teste', kind: 'pasta', where: 'C:\\t\\x', until: 'p2' }
const SERVER = { what: 'o servidor', kind: 'Processo', where: 'http://localhost:4100', undo: 'parar o processo', until: 'a pessoa conferir' }

test('links, reads, changes and unlinks', async () => {
  const { ctx, store, call } = await bench()
  const events: unknown[] = []
  store.onChange((e) => events.push(IssueEvent.parse(e)))
  assert.doesNotMatch((await call('read', { issue: 1 })).text, /na máquina/, 'nothing at all when there was never one')
  assert.doesNotMatch((await call('read', { issue: 1, all: true })).text, /na máquina/)
  assert.match((await call('read', { issue: 1, section: 'used' })).text, /\(nada vinculado na máquina\)/)

  const linked = await call('resource', { issue: 1, add: [{ ...FOLDER, kind: 'arquivo', where: 'C:/t/x/a.log', what: 'um log' }, SERVER] })
  assert.deepEqual([linked.isError ?? false, data(linked).items], [false, ['u3', 'u4']], linked.text)
  const folder = await call('resource', { issue: 1, add: FOLDER })
  assert.match(folder.text, /A pasta já cobre, e saíram da lista: u3 "um log" em u5\./)
  assert.deepEqual(data(folder).removed, ['u3'])

  const plain = (await call('read', { issue: 1 })).text
  assert.match(plain, /Em uso na máquina \(2\)\. Quem limpa: ana \(a1\), dono da issue\n  u4 \[processo\] o servidor · http:\/\/localhost:4100\n  u5 \[pasta\] a pasta do teste · C:\/t\/x\n/)
  for (const args of [{ section: 'used' }, { all: true }]) {
    const text = (await call('read', { issue: 1, ...args })).text
    for (const w of [/Quem limpa: ana/, /u5 \[pasta, em uso\] a pasta do teste · C:\/t\/x/, /serve até: p2 "passo"/, /como se desfaz: o tether sabe desfazer/, /serve até: a pessoa conferir/, /como se desfaz: parar o processo/]) assert.match(text, w)
  }
  const doc = await ops.readDocument(ctx, 1)
  assert.deepEqual([doc.used?.map((u) => u.id), doc.summary.used], [['u4', 'u5'], 2])
  IssueDocument.parse(doc)

  assert.match((await call('resource', { issue: 1, ids: ['u5'], what: 'a pasta' })).text, /mudou u5 "a pasta do teste" para "a pasta"/)
  const gone = await call('resource', { issue: 1, ids: ['u4', 'u5'], remove: true })
  assert.match(gone.text, /Nada foi removido da máquina/)
  assert.equal('used' in (await ops.readDocument(ctx, 1)).summary, false, 'the count is absent when zero')
  assert.equal(events.length, 4)
  assert.deepEqual((await ops.readActivity(ctx, { issue: 1, limit: 4 })).map((e) => e.act), ['unuse', 'edit-used', 'use', 'use'], 'one line per act')
})

test('an empty list stays out of items.json, so an older tether still opens the issue; read back, it is always a list', async () => {
  const { store, call, openStore, home } = await bench()
  const id = (await store.list({})).issues[0]!.id
  const onDisk = async (): Promise<Record<string, any>> => JSON.parse(await readFile(join(home, 'issues', id, 'items.json'), 'utf8')) as Record<string, any>
  const readBack = async (): Promise<string[]> => { const s = openStore(); await s.ready; const { used } = (await s.get(id)).doc; await s.dispose(); return used.map((u) => u.id) }
  if (!TRAVELS) assert.equal('used' in await onDisk(), false, 'after create')
  await call('plan', { issue: 1, outline: 'Outro marco' })
  assert.deepEqual(await readBack(), [], 'after an act')
  if (!TRAVELS) assert.deepEqual([(await onDisk()).rev, 'used' in await onDisk()], [2, false])

  const [u] = data(await call('resource', { issue: 1, add: { ...FOLDER, until: 'o fim' } })).items as string[]
  assert.deepEqual(await readBack(), [u])
  if (!TRAVELS) assert.deepEqual((await onDisk()).used.map((x: { id: string }) => x.id), [u])
  await call('resource', { issue: 1, ids: [u], remove: true })
  assert.deepEqual(await readBack(), [], 'after the only one is unlinked')
  if (!TRAVELS) assert.equal('used' in await onDisk(), false)
})

test('one bad one refuses all; another agent, the person and a caller with no proof are refused', async () => {
  const { ctx, call } = await bench()
  const bad = await call('resource', { issue: 1, add: [FOLDER, { ...SERVER, undo: undefined }] })
  assert.equal(data(bad).error, 'empty-text')
  assert.match(bad.text, /add\[1\] "o servidor"/)
  assert.equal(data(await call('resource', { issue: 1, add: FOLDER }, BIA)).error, 'not-owner')
  assert.equal(data(await call('resource', { issue: 1, add: FOLDER }, caller(SLOTS[0]!, false))).error, 'not-proven')
  await assert.rejects(ops.useOnMachine(ctx, await ops.authorOf(ctx, 'user'), { issue: 1, add: FOLDER }), { code: 'not-owner' })
  assert.deepEqual((await ops.readDocument(ctx, 1)).used, [])
  await call('close', { issue: 1 })
  assert.equal(data(await call('resource', { issue: 1, add: FOLDER })).error, 'bad-state')
})

test('the default read lists ten and counts the rest; the record and the count come back at the next start', async () => {
  const { store, call, openStore } = await bench()
  await call('resource', { issue: 1, add: Array.from({ length: 12 }, (_, i) => ({ ...FOLDER, where: `C:/t/${i}` })) })
  assert.match((await call('read', { issue: 1 })).text, /Em uso na máquina \(12\)[\s\S]*… e mais 2 \(`read` com `section` used\)/)
  await store.dispose()
  const again = openStore()
  await again.ready
  const [s] = (await again.list({})).issues
  assert.equal(s!.used, 12)
  assert.equal((await again.get(s!.id)).doc.used.length, 12)
  await again.dispose()
})

test('the tool shows the fields of `add` as a list, which the CLI reads as JSON, and teaches when to link', () => {
  const def = ISSUE_VERBS.find((v) => v.name === 'resource')!
  const add = (inputOf(def).properties as Record<string, any>).add
  assert.equal(add.type, 'array')
  assert.deepEqual([add.items.type, add.items.required], ['object', ['what', 'kind', 'where', 'until']])
  assert.match(def.description, /when you raise it/)
  assert.match(def.description, /link only the folder/)
})
