// The address of what an issue uses on the machine (u1, u2…): it is an item to the link, the read, the discussion, the citation
// and the screen's events, and it is none of the lists, so the verbs that change items lead to `resource` and `clean` instead.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { itemsArgs } from '../../src/remote/items.ts'
import { issueUrl, parseTetherUrl } from '../../app/shared/tether-url.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { citedQuestions } from '../../extensions/issues/daemon/talk.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { applyEvent, reconcile } from '../../extensions/issues/renderer/doc-rules.ts'
import { cardView, itemFacts, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import { IssueError, isUsedId, listOf, parseIssueRef } from '../../extensions/issues/rules.ts'
import type { IssueDocument, IssueEvent } from '../../extensions/issues/schema.ts'
import type { ActMenuRow } from '../../extensions/issues/renderer/acts.ts'
import { setupActs } from './issues-acts-rig.ts'
import { Scene, stampOf } from './issues-screen-fixture.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const SLOTS = [{ slotId: 'a1', name: 'ana', kind: 'claude', cwd: 'C:/x', status: 'running' } as unknown as SlotState]
const ANA: VerbCaller = { slotId: 'a1', state: SLOTS[0]!, via: 'mcp', proven: true }
const refused = (code: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === code && (words?.test(e.message) ?? true)

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-used-ids-'))
  homes.push(home)
  let n = 0
  const store = openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000 })
  const ctx: ops.IssuesCtx = {
    store, slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier: { tell: () => {} } as never,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(ctx))
  const call = async (name: string, args: Record<string, unknown>): Promise<VerbResult> => verbs.get(name)!.run(ANA, args) as Promise<VerbResult>
  const events: IssueEvent[] = []
  store.onChange((e) => events.push(e as IssueEvent))
  await call('create', { title: 'A', plan: 'Marco\n  passo' })
  const doc = async (): Promise<IssueDocument> => ops.readDocument(ctx, 1)
  const { id } = (await doc()).summary
  const link = async (): Promise<string> => ((await call('resource', { issue: 1, add: { what: 'a pasta do teste', kind: 'folder', where: 'C:/t/x', until: 'p2' } })).data as { items: string[] }).items[0]!
  return { ctx, call, events, doc, link, id }
}

test('the link and the reference take a u-id', () => {
  const url = 'tether://issue/i_abc1234?item=u3'
  assert.deepEqual(parseTetherUrl(url), { kind: 'issue', id: 'i_abc1234', item: 'u3' })
  assert.deepEqual(parseIssueRef(url), { id: 'i_abc1234', item: 'u3' })
  assert.deepEqual(itemsArgs('issues.read', { issue: 'i_abc1234', item: 'u3' }), { issue: 'i_abc1234', item: 'u3' })
  assert.deepEqual([isUsedId('u3'), isUsedId('u0'), isUsedId('v1')], [true, false, false])
})

test('the agent reads the entry and addresses it; one that is not there is refused like any item', async () => {
  const { ctx, call, link, id } = await bench()
  const u = await link()
  const text = (await call('read', { issue: 1, item: u })).text
  for (const w of [/Quem limpa: ana/, /\[pasta, em uso\] a pasta do teste · C:\/t\/x/, /serve até: p2 "passo"/, /como se desfaz: o tether sabe desfazer/]) assert.match(text, w)
  assert.match((await call('read', { issue: 1, item: 'u99' })).text, /u99: não existe na issue #1/)
  assert.equal((await ops.linkTo(ctx, { issue: id, item: u })).url, issueUrl(id, u))
  await assert.rejects(ops.linkTo(ctx, { issue: id, item: 'u99' }), refused('no-item'))
  // A citation of it in a channel is not taken for a question.
  assert.deepEqual(citedQuestions(`${issueUrl(id, u)}\nolha`), [])
})

test('the verbs that change items lead to resource and clean; it has no block', async () => {
  const { ctx, call, link } = await bench()
  const u = await link()
  assert.throws(() => listOf(u), refused('bad-arg', /usa na máquina.*issues_resource.*issues_clean/))
  await assert.rejects(ops.resolve(ctx, { id: 'a1', name: 'ana' }, { issue: 1, item: u }), refused('bad-arg', /issues_resource/))
  for (const args of [{ ids: [u], text: 'x' }, { ids: [u], remove: true }]) assert.match((await call('item', { issue: 1, ...args })).text, /issues_resource/)
  for (const text of ['um trecho', '']) await assert.rejects(ops.setBlock(ctx, { id: 'a1', name: 'ana' }, { issue: 1, item: u, text }), refused('bad-arg', /não tem trecho/))
})

test('the citation says Recursos, the words and the state; warn when left, good in use', async () => {
  const { call, doc, link } = await bench()
  const u = await link()
  assert.deepEqual(itemFacts(await doc(), u), { kind: 'used', part: 'Recursos', text: 'a pasta do teste', state: 'em uso', tone: 'good' })
  assert.equal(cardView(await doc(), u)?.head, `#1 · ${u}`)
  assert.equal(quoteView(await doc(), u)?.state, 'em uso')
  await call('resource', { issue: 1, ids: [u], state: 'left', left: 'ainda em uso' })
  assert.deepEqual([itemFacts(await doc(), u)?.state, itemFacts(await doc(), u)?.tone], ['ficou na máquina', 'warn'])
  assert.equal(cardView(await doc(), 'u99')?.gone, true)
})

test('the events change the list in place, with no re-read; what did not change is the same object', async () => {
  const { call, doc, link, events } = await bench()
  const before = await doc()
  const first = await link()
  const one = applyEvent(before, events.at(-1)!)
  assert.deepEqual([one.reread, one.ids, one.doc.used?.map((x) => x.id)], [false, [first], [first]])
  assert.equal(one.doc.plan, before.plan)
  const second = ((await call('resource', { issue: 1, add: { what: 'o servidor', kind: 'processo', where: 'http://localhost:4100', undo: 'parar', until: 'o fim' } })).data as { items: string[] }).items[0]!
  const two = applyEvent(one.doc, events.at(-1)!)
  assert.deepEqual([two.reread, two.ids], [false, [second]])
  assert.equal(two.doc.used![0], one.doc.used![0])
  await call('resource', { issue: 1, ids: [first], remove: true })
  const three = applyEvent(two.doc, events.at(-1)!)
  assert.deepEqual([three.reread, three.ids, three.doc.used!.map((x) => x.id)], [false, [first], [second]])
  assert.equal(three.doc.used![0], two.doc.used![1])
  // An event of the lists leaves `used` the same array, and so does a reading that found it the same.
  await call('plan', { issue: 1, outline: 'Outro marco' })
  const four = applyEvent(three.doc, events.at(-1)!)
  assert.equal(four.reread, false)
  assert.equal(four.doc.used, three.doc.used)
  const again = reconcile(four.doc, await doc())
  assert.deepEqual(again.ids, [])
  assert.equal(again.doc.used, four.doc.used)
  const changed = reconcile(one.doc, await doc())
  assert.deepEqual(changed.ids.filter(isUsedId).sort(), [first, second].sort())
})

test('its menu has the two acts to discuss and the link: nothing of a block, nothing that changes a state', async () => {
  const scene = new Scene('Marco')
  const at = stampOf(0)
  scene.items = { ...scene.items, used: [{ id: 'u9', text: 'a pasta do teste', at: at.at, by: at.by, byName: at.byName, updated: at.at, kind: 'folder', where: 'C:/t/x', until: { words: 'o fim' }, state: 'in-use' }] }
  const r = await setupActs(scene)
  const acts = (r.pane as unknown as { acts: { itemRows(id: string): ActMenuRow[]; itemMenu(id: string, at: { x: number; y: number }): void } }).acts
  assert.deepEqual(acts.itemRows('u9').flatMap((x) => (x === 'sep' ? [] : [x.id])), ['issues.discuss', 'issues.discuss-other', 'issues.copy-link'])
  acts.itemMenu('u9', { x: 0, y: 0 })
  assert.deepEqual(r.menus.at(-1)!.rows[0], { heading: 'a pasta do teste' })
  r.menuRow('issues.copy-link').run()
  assert.equal(r.copied.at(-1)?.item, 'u9')
  // The link that opens the issue at it: the pane takes it to its row in the section, which flashes.
  r.pane.reveal('u9')
  const row = r.el.querySelectorAll('[data-res]').find((e) => e.dataset.res === 'u9')
  assert.equal(row?.classList.contains('hit'), true)
})
