// The mark of a vision an agent changed and its owner has not seen (extensions/issues/vision-change.ts over ops.ts and store.ts): when
// it is made, what it keeps on disk, when it goes, who sees it or puts the vision back, and what the screen and the agents read of it.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFrontmatter, stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { registerIssueRequests } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError, openIssue } from '../../extensions/issues/rules.ts'
import { issueFrontMatter, readIssue, type Issue, type IssueDocument, type IssueEvent } from '../../extensions/issues/schema.ts'
import { IssuesClient } from '../../extensions/issues/renderer/client.ts'
import { readVision, visionText } from '../../extensions/issues/vision-rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia'), slot('c1', 'caio')]
const [ANA, BIA, CAIO] = SLOTS.map((s): VerbCaller => ({ slotId: s.slotId, state: s, via: 'mcp', proven: true })) as [VerbCaller, VerbCaller, VerbCaller]
const ID = 'i_0000000'
const VISION = 'Como Guga eu quero:\n- v1: ler\n- v2: saber'
const BLOCK = `## Visão\n\n${VISION}`

async function bench(create: Record<string, unknown> = { vision: VISION, description: 'o pedido' }) {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-vchange-'))
  homes.push(home)
  let n = 0
  let clock = Date.parse('2026-12-14T10:00:00.000Z')
  const delivered: { slot: string; body: string }[] = []
  const notifier = createNotifier({
    deliver: async (slotId, msg) => { delivered.push({ slot: slotId, body: msg.body }); return { id: `r${delivered.length}`, slotId, state: 'sent', at: '' } as never },
    pending: () => [], cancel: () => false,
  }, () => {})
  const open = () => openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000, now: () => new Date(clock += 60_000) })
  const ctx: ops.IssuesCtx = {
    store: open(), slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), notifier,
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(ctx))
  const handlers = new Map<string, (args: unknown, c: { client: string }) => Promise<unknown>>()
  registerIssueRequests({ requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return { dispose: () => {} } } } } as never, Promise.resolve(ctx))
  const events: IssueEvent[] = []
  ctx.store.onChange((e) => events.push(e))
  const call = (name: string, args: Record<string, unknown>, who = ANA) => verbs.get(name)!.run(who, args) as Promise<VerbResult>
  const ok = async (name: string, args: Record<string, unknown>, who = ANA): Promise<string> => { const r = await call(name, args, who); assert.equal(r.isError, undefined, r.text); return r.text }
  /** The person's request, as the screen's client makes it. */
  const client = new IssuesClient({ request: (name: string, args: unknown) => handlers.get(name)!(args, { client: 'app' }), onEvent: () => ({ dispose: () => {} }) } as never)
  const read = (): Promise<IssueDocument> => client.readOnce(ID)
  const set = (patch: Record<string, unknown>, who = ANA): Promise<string> => ok('set', { issue: 1, ...patch }, who)
  /** The moment of the mark the screen shows now. */
  const at = async (): Promise<string> => (await read()).visionChange!.at
  const acts = async () => (await ctx.store.activity(ID)).map((e) => `${e.act}: ${e.text}`)
  await ok('create', { title: 'A', ...create })
  return { ctx, open, call, ok, set, client, read, at, acts, events, delivered, notifier, file: () => readFile(join(home, 'issues', ID, 'ISSUE.md'), 'utf8'), items: () => readFile(join(home, 'issues', ID, 'items.json'), 'utf8') }
}

describe('when the mark is made', () => {
  test('an agent that is not in `to` changes a vision that was there: who, when, why and the whole text of before', async () => {
    const b = await bench()
    const items = await b.items()
    await b.set({ vision: 'Como Guga eu quero:\n- v1: ler tudo', why: 'ele disse\nna conversa' }, BIA)
    const mark = { by: 'b1', byName: 'bia', at: (await b.read()).summary.updated, why: 'ele disse\nna conversa', before: BLOCK }
    assert.deepEqual((await b.read()).visionChange, mark)
    assert.deepEqual((await b.open().get(ID)).issue.visionChange, mark, 'and after the tether starts again')
    assert.equal(await b.items(), items, 'items.json gains nothing')
    assert.equal('visionChange' in (await b.read()).summary, false)
  })

  test('the first vision, the one the issue is born with, and a change around it make none, and ask no why', async () => {
    const born = await bench()
    assert.equal((await born.read()).visionChange, undefined)
    await born.set({ description: 'outro pedido' }, BIA)
    await born.set({ title: 'B' }, BIA)
    await born.set({ description: '## Visão\n\nComo Guga eu quero:\n\n- ler\n- saber\n\n\n## Descrição\n\noutro' }, BIA)
    assert.equal((await born.read()).visionChange, undefined, 'the same vision written another way')
    for (const description of ['o pedido', '## Visão\n\n## Pedido\n\nx']) {
      const b = await bench({ description })
      await b.set({ vision: VISION }, BIA)
      assert.equal((await b.read()).visionChange, undefined)
    }
  })

  test('a description with its own block counts, and so do the paragraphs besides the topics and a removal', async () => {
    for (const patch of [{ description: '## Visão\n\noutra\n\n## Descrição\n\nx' }, { vision: `${VISION}\n\nmais um parágrafo` }, { vision: '' }]) {
      const b = await bench()
      const r = await b.call('set', { issue: 1, ...patch }, BIA)
      assert.match(r.text, /falta why: a visão da #1 é de Guga.*Nada foi gravado\./)
      assert.deepEqual([r.isError, (r.data as { error: string }).error, (await b.read()).visionChange], [true, 'no-reason', undefined])
      assert.equal(visionText((await b.read()).description), BLOCK)
      await b.set({ ...patch, why: 'w' }, BIA)
      assert.equal((await b.read()).visionChange?.before, BLOCK)
    }
  })

  test('why is required of who is not the owner, blank is none, and nothing of the same call is written', async () => {
    const b = await bench()
    const file = await b.file()
    for (const why of [undefined, '  ']) assert.equal((await b.call('set', { issue: 1, title: 'B', vision: 'x', ...why === undefined ? {} : { why } }, BIA)).isError, true)
    assert.equal(await b.file(), file)
    await b.client.set(ID, { vision: 'x' })
    const mine = await bench({ vision: VISION, to: 'caio' })
    await mine.set({ vision: 'x' }, CAIO)
    assert.deepEqual([(await b.read()).visionChange, (await mine.read()).visionChange], [undefined, undefined])
  })

  test('the vision is of whom the issue was for before the same call', async () => {
    const b = await bench()
    assert.equal((await b.call('set', { issue: 1, to: 'bia', vision: 'x' }, BIA)).isError, true)
    await b.set({ to: 'bia', vision: 'x', why: 'w' }, BIA)
    assert.equal((await b.read()).visionChange?.before, BLOCK)
  })
})

describe('changes in a row, and when it goes', () => {
  test('the first before stays with the last who, when and why; back to that text the mark goes', async () => {
    const b = await bench()
    await b.set({ vision: 'um', why: 'w1' }, BIA)
    await b.set({ vision: '', why: 'w2' }, CAIO)
    await b.set({ vision: 'três', why: 'w3' }, ANA)
    const { at, ...mark } = (await b.read()).visionChange!
    assert.deepEqual(mark, { by: 'a1', byName: 'ana', why: 'w3', before: BLOCK })
    assert.equal(at, (await b.read()).summary.updated)
    await b.set({ vision: VISION, why: 'w4' }, BIA)
    assert.equal((await b.read()).visionChange, undefined)
    assert.doesNotMatch(await b.file(), /vision_/)
  })

  test('the owner changes the vision: the mark goes; another `to`, another title or description keep it', async () => {
    const b = await bench()
    await b.set({ vision: 'um', why: 'w' }, BIA)
    await b.set({ to: 'caio' })
    await b.client.set(ID, { title: 'B', description: 'outro pedido' })
    assert.equal((await b.read()).visionChange?.why, 'w')
    await b.set({ vision: 'dois' }, CAIO)
    assert.equal((await b.read()).visionChange, undefined)
    await b.set({ vision: 'três', why: 'w' }, BIA)
    await b.client.set(ID, { vision: 'quatro' })
    assert.equal((await b.read()).visionChange, undefined, 'the person always, even when it is for an agent')
  })

  test('"vi": the mark goes, the text stays, one quiet line and nobody told; the open screen reads it again; with no mark, nothing', async () => {
    const b = await bench()
    await b.set({ vision: 'um', why: 'w' }, BIA)
    await b.notifier.settled()
    const told = b.delivered.length
    const at = await b.at()
    await b.client.seeVisionChange(ID, at)
    await b.notifier.settled()
    const doc = await b.read()
    assert.deepEqual([doc.visionChange, readVision(doc.description)?.phrase, (await b.acts())[0], b.delivered.length], [undefined, 'um', 'seen: viu a mudança da visão', told])
    assert.equal(b.events.at(-1)!.description, true)
    const lines = (await b.acts()).length
    await b.client.seeVisionChange(ID, at)
    assert.equal((await b.acts()).length, lines)
  })
})

describe('back as it was', () => {
  test('the text of before in the description of now, with the same ids; the activity says it and the owner is told', async () => {
    const b = await bench()
    await b.set({ vision: 'um\n- outro', description: 'pedido novo\n\n## Notas\n\nficam', why: 'w' }, BIA)
    const at = await b.at()
    await b.client.restoreVision(ID, at)
    await b.notifier.settled()
    const doc = await b.read()
    assert.equal(doc.description, `${BLOCK}\n\n## Descrição\n\npedido novo\n\n## Notas\n\nficam`)
    assert.deepEqual([doc.visionChange, readVision(doc.description)!.topics.map((t) => t.id), (await b.acts())[0]], [undefined, ['v1', 'v2'], 'describe: voltou a visão como estava'])
    assert.deepEqual([b.delivered.at(-1)!.slot, /Guga voltou a visão como estava → issues_read/.test(b.delivered.at(-1)!.body)], ['a1', true])
    await assert.rejects(b.client.restoreVision(ID, at), (e: Error & { code?: string }) => e.code === 'bad-state' && /não tem mudança por ver.*Nada foi gravado/.test(e.message))
  })

  test('a vision taken away comes back above the rest', async () => {
    const b = await bench()
    const was = (await b.read()).description
    await b.set({ vision: '', why: 'w' }, BIA)
    await b.client.restoreVision(ID, await b.at())
    assert.equal((await b.read()).description, was)
  })

  test('the agent in `to` may do both; another agent is refused', async () => {
    const [bia, caio] = [{ id: 'b1', name: 'bia' }, { id: 'c1', name: 'caio' }]
    for (const [act, left] of [[ops.seeVisionOf, '## Visão\n\num'], [ops.restoreVisionOf, BLOCK]] as const) {
      const b = await bench({ vision: VISION, to: 'caio' })
      await b.set({ vision: '', why: 'w' }, BIA)
      await b.set({ vision: 'um', why: 'w' }, BIA)
      await assert.rejects(act(b.ctx, bia, { issue: 1, at: await b.at() }), (e: unknown) => e instanceof IssueError && e.code === 'not-to' && /é de caio: só a pessoa ou esse agente/.test(e.message))
      assert.ok((await b.read()).visionChange)
      await act(b.ctx, caio, { issue: 1, at: await b.at() })
      assert.deepEqual([(await b.read()).visionChange, visionText((await b.read()).description)], [undefined, left])
    }
  })
})

describe('the vision changed again after what the person saw', () => {
  test('"vi" and "voltar" are refused, naming who changed it, and write nothing; with the new moment they pass', async () => {
    for (const act of ['seeVisionChange', 'restoreVision'] as const) {
      const b = await bench()
      await b.set({ vision: 'um', why: 'w1' }, BIA)
      const at = await b.at()
      await b.set({ vision: 'dois', why: 'w2' }, CAIO)
      const [file, lines] = [await b.file(), await b.acts()]
      await assert.rejects(b.client[act](ID, at), (e: Error & { code?: string }) => e.code === 'vision-changed-again' && /a visão da #1 mudou de novo, por caio.*Nada foi gravado/.test(e.message))
      assert.deepEqual([await b.file(), await b.acts()], [file, lines])
      await b.client[act](ID, await b.at())
      const doc = await b.read()
      assert.deepEqual([doc.visionChange, visionText(doc.description)], [undefined, act === 'restoreVision' ? BLOCK : '## Visão\n\ndois'])
    }
  })
})

describe('on disk', () => {
  const hard = [
    '## Visão\n\nele disse: "já", e \\ isso\n- v1: a: b\n---\n- v2: \'x\'\n\n  # não é título\n\ttab',
    '## Visão\r\n\r\nfrase: "x"\r\n\r\n- v1: um\r\n---\r\n- v2: dois',
    '  ## Visão\n\n|-\n[a, b]', '## Visão\n\nlinha\u2028separada\u2029aqui\n- v1: \ufeffx', '## Visão',
  ]
  const { issue } = openIssue({ id: ID, number: 1, title: 'A', person: { id: 'user', name: 'Guga' } }, { by: 'a1', byName: 'ana', at: '2026-12-14T10:00:00.000Z' })
  const marked = (before: string): Issue => ({ ...issue, visionChange: { by: 'b1', byName: 'bia: "b"', at: '2026-12-14T11:00:00.000Z', why: 'linha: um\n---\n"dois"', before } })
  const fileOf = (i: Issue): string => stringifyFrontmatter(issueFrontMatter(i), 'corpo\n', Object.keys(i.extra ?? {}))

  test('any text of before comes back byte by byte', () => {
    for (const before of hard) {
      const { meta, body } = parseFrontmatter(fileOf(marked(before)))
      assert.deepEqual([readIssue(meta, 'ISSUE.md'), body], [marked(before), 'corpo\n'], JSON.stringify(before))
    }
  })

  test('a tether from before this reads the keys as unknown, keeps them when it writes, and this one reads the mark again', () => {
    for (const before of hard) {
      const { meta } = parseFrontmatter(fileOf(marked(before)))
      // What the old one holds: the same issue, with the keys it does not know in `extra`.
      const unknown = Object.fromEntries(Object.entries(meta).filter(([k]) => k.startsWith('vision_')))
      assert.deepEqual(Object.keys(unknown), ['vision_changed_by', 'vision_changed_by_name', 'vision_changed_at', 'vision_changed_why', 'vision_before'])
      const old: Issue = { ...issue, title: 'mudado no antigo', extra: unknown }
      assert.deepEqual(readIssue(parseFrontmatter(fileOf(old)).meta, 'ISSUE.md'), { ...marked(before), title: 'mudado no antigo' })
    }
  })

  test('a mark spoiled by hand is named by its key in the file', () => {
    const { meta } = parseFrontmatter(fileOf(marked(hard[0]!)))
    assert.throws(() => readIssue({ ...meta, vision_changed_at: 'ontem' }, 'ISSUE.md'), /vision_changed_at: veio "ontem"/)
  })

  test('a mark that lost a key is none, and the issue still opens', () => {
    const { meta } = parseFrontmatter(fileOf(marked(hard[0]!)))
    for (const key of ['vision_changed_by', 'vision_changed_at', 'vision_changed_why', 'vision_before']) {
      const { [key]: _gone, ...rest } = meta
      assert.deepEqual(readIssue(rest, 'ISSUE.md'), issue, key)
    }
  })

  test('CRLF through the whole way: the mark keeps it and the vision comes back with it', async () => {
    const description = `${BLOCK}\n\n## Pedido\n\ntexto\n`.replace(/\n/g, '\r\n')
    const b = await bench({ description })
    await b.set({ vision: 'um', why: 'w' }, BIA)
    assert.equal((await b.open().get(ID)).issue.visionChange!.before, BLOCK.replace(/\n/g, '\r\n'))
    await b.client.restoreVision(ID, await b.at())
    assert.equal((await b.read()).description, description)
  })
})

describe('what an agent reads', () => {
  test('after the vision: who, when, why and that its owner has not seen it; the old text only in `all`', async () => {
    const b = await bench()
    await b.set({ vision: 'um', why: 'mudou\no rumo' }, BIA)
    const line = /\nVisão: um\nVisão mudada por bia em 2026-12-14 \d\d:\d\d: mudou( |\n)o rumo \(Guga ainda não viu a mudança\)\n/
    const [short, all] = [await b.ok('read', { issue: 1 }), await b.ok('read', { issue: 1, all: true })]
    assert.match(short, line)
    assert.match(all, line)
    assert.doesNotMatch(short, /saber|Como a visão era/)
    assert.doesNotMatch(JSON.stringify((await b.call('read', { issue: 1 })).data), /saber/)
    assert.match(all, /\nComo a visão era antes:\n {2}## Visão\n\n {2}Como Guga eu quero:\n {2}- v1: ler\n/)
    await b.client.seeVisionChange(ID, await b.at())
    assert.doesNotMatch(await b.ok('read', { issue: 1 }), /mudada por/)
  })
})
