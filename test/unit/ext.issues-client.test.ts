// The screen's client of the issues daemon (extensions/issues/renderer/client.ts) over a fake `ui.daemon`: requests, the event
// `issue`, the documents with their references, the cache of summaries, the reading that waits for nobody, and the failures in
// words. No app, no timer: the "retry while tetherd is away" is the fake's, run by hand.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isOffline, type OfflineRetry } from '../../app/renderer/door/ext-requests.ts'
import { NO_DAEMON } from '../../app/shared/api.ts'
import type { ActOutcome } from '../../extensions/issues/daemon/ops.ts'
import type { ListPage } from '../../extensions/issues/daemon/store.ts'
import { IssueRequestError, IssuesClient, MAX_SUMMARIES, requestError, type ActResult, type DocChange, type IssueListPage, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import type { IssueDocument, IssueEvent, Summary } from '../../extensions/issues/schema.ts'
import { ISSUE_ID, PERSON, Scene } from './issues-screen-fixture.ts'

// The client keeps its own copy of the daemon's answer shapes (the renderer cannot import the daemon); these lines fail to compile when they drift.
const _page: IssueListPage = {} as ListPage
const _listBack: ListPage = {} as IssueListPage
const _act: ActResult = {} as ActOutcome
void [_page, _listBack, _act]

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
/** A promise settled from outside, to hold a reading open. */
function gate<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

class Fake implements IssuesDaemon {
  calls: { name: string; args: unknown }[] = []
  handlers = new Map<string, (args: unknown) => unknown>()
  private readonly listeners = new Set<(e: IssueEvent) => void>()
  /** What the retrier was told, and the reads it would run when the connection comes back. */
  retried: (() => void)[] = []
  retryEvents: string[] = []
  request<T>(name: string, args?: unknown): Promise<T> {
    this.calls.push({ name, args })
    try { return Promise.resolve(this.handlers.get(name)?.(args) as T) } catch (e) { return Promise.reject(e) }
  }
  onEvent<T>(name: string, listener: (payload: T) => void): { dispose(): void } {
    if (name === 'workflow') {
      const w = listener as unknown as () => void
      this.wfListeners.add(w)
      return { dispose: () => { this.wfListeners.delete(w) } }
    }
    assert.equal(name, 'issue')
    const l = listener as unknown as (e: IssueEvent) => void
    this.listeners.add(l)
    return { dispose: () => { this.listeners.delete(l) } }
  }
  private readonly wfListeners = new Set<() => void>()
  emitWorkflow(): void { for (const l of [...this.wfListeners]) l() }
  retrier(again: () => void): OfflineRetry {
    return {
      failed: (e) => { if (!isOffline(e)) return false; this.retried.push(again); this.retryEvents.push('failed'); return true },
      succeeded: () => { this.retryEvents.push('succeeded') },
      dispose: () => { this.retryEvents.push('disposed') },
    }
  }
  emit(e: IssueEvent): void { for (const l of [...this.listeners]) l(e) }
  get listening(): number { return this.listeners.size }
  count(name: string): number { return this.calls.filter((c) => c.name === name).length }
  /** The connection is back: runs what the retrier held. */
  reconnect(): void { const run = this.retried; this.retried = []; for (const again of run) again() }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const offline = (): Error => new Error(NO_DAEMON)
const refusal = (code: string, message: string): Error => Object.assign(new Error(message), { code })

function setup(outline = 'M\n  a\n  b'): { fake: Fake; client: IssuesClient; scene: Scene } {
  const fake = new Fake()
  const scene = new Scene(outline)
  fake.handlers.set('read', () => clone(scene.document()))
  const client = new IssuesClient(fake)
  client.start()
  return { fake, client, scene }
}

describe('documents and references', () => {
  test('opening reads the issue once, however many panes hold it; the last one to let go drops the document', async () => {
    const { fake, client } = setup()
    const a = client.open(ISSUE_ID)
    const b = client.open(ISSUE_ID)
    await tick()
    assert.equal(fake.count('read'), 1)
    assert.deepEqual(fake.calls[0], { name: 'read', args: { issue: ISSUE_ID } })
    assert.equal(a.state().status, 'ready')
    assert.equal(b.state(), a.state())
    assert.equal(client.openCount, 1)
    a.dispose()
    a.dispose() // letting go twice counts once
    assert.equal(client.openCount, 1)
    assert.equal(b.state().status, 'ready')
    b.dispose()
    assert.equal(client.openCount, 0)
    assert.equal(client.summary(ISSUE_ID), undefined)
  })

  test('readings of the same issue at the same time are one request', async () => {
    const { fake, client, scene } = setup()
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    const ref = client.open(ISSUE_ID)
    const joined = [ref.reload(), ref.reload(), client.reload(ISSUE_ID)]
    held.resolve(clone(scene.document()))
    await Promise.all(joined)
    assert.equal(fake.count('read'), 1)
    assert.equal(ref.state().status, 'ready')
  })

  test('the first change says `first`; the pane hears only its own issue', async () => {
    const { client } = setup()
    const heard: DocChange[] = []
    const ref = client.open(ISSUE_ID)
    ref.onDidChange((c) => heard.push(c))
    await tick()
    assert.equal(heard.length, 1)
    assert.equal(heard[0]!.first, true)
    assert.equal(heard[0]!.status, true)
    const other = client.open('i_other12')
    await tick()
    assert.equal(heard.length, 1, 'another issue opening is not this one\'s business')
    other.dispose()
  })
})

describe('events', () => {
  test('an event over an open document redoes only its ids; the document is the one the daemon holds', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    const before = ref.state().doc!
    fake.emit(scene.item({ ids: ['p3'], state: 'doing' }))
    assert.deepEqual(heard.map((c) => [c.ids, c.summary, c.status, c.first]), [[['p3'], true, false, false]])
    assert.deepEqual(ref.state().doc, scene.document())
    assert.equal(ref.state().doc!.plan[0], before.plan[0])
    assert.equal(fake.count('read'), 1, 'no reading was needed')
  })

  test('an event of an issue nobody holds is dropped: no request, nothing kept', async () => {
    const { fake, client, scene } = setup()
    fake.emit(scene.item({ ids: ['p3'], state: 'doing' }))
    await tick()
    assert.equal(fake.calls.length, 0)
    assert.equal(client.summary(ISSUE_ID), undefined)
    assert.equal(client.openCount, 0)
  })

  test('an event that comes while the reading is out waits, and is applied over it', async () => {
    const { fake, client, scene } = setup()
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    const ref = client.open(ISSUE_ID)
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    const snapshot = clone(scene.document()) // the daemon answers with the document as it was when it read
    fake.emit(scene.item({ ids: ['p2'], state: 'done' }))
    fake.emit(scene.item({ ids: ['p3'], state: 'doing' }))
    assert.equal(ref.state().status, 'loading', 'nothing is applied to a document that does not exist yet')
    held.resolve(snapshot)
    await tick()
    assert.deepEqual(ref.state().doc, scene.document(), 'neither event was lost')
    assert.equal(heard.length, 1, 'one change for the reading and what waited')
    assert.deepEqual([...heard[0]!.ids].sort(), ['p2', 'p3'])
    assert.equal(fake.count('read'), 1)
  })

  test('an event the reading already holds does not take the document back in time', async () => {
    const { fake, client, scene } = setup()
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    const ref = client.open(ISSUE_ID)
    const first = scene.item({ ids: ['p2'], state: 'done' })
    const second = scene.item({ ids: ['p3'], state: 'doing' })
    fake.emit(first)
    fake.emit(second)
    held.resolve(clone(scene.document())) // the reading came after both writes
    await tick()
    assert.deepEqual(ref.state().doc, scene.document())
    // Late and repeated ones, after the reading, change nothing either.
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    const doc = ref.state().doc
    fake.emit(first)
    fake.emit(second)
    fake.emit(first)
    assert.equal(ref.state().doc, doc)
    assert.equal(heard.length, 0)
  })

  test('a gap asks for a reading, and the document on screen stays until it comes; what did not change keeps its objects', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const before = ref.state().doc!
    scene.item({ ids: ['p2'], state: 'done' }) // this event never arrives
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    fake.emit(scene.item({ ids: ['p3'], state: 'doing' }))
    assert.equal(fake.count('read'), 2)
    assert.equal(ref.state().doc, before, 'the document on screen is not touched while it is read again')
    // Events during that reading wait, in order.
    const during = scene.block('p3')
    fake.emit(during)
    held.resolve(clone(scene.document()))
    await tick()
    assert.equal(fake.count('read'), 2)
    assert.deepEqual(ref.state().doc, scene.document())
    assert.equal(ref.state().doc!.plan[0], before.plan[0], 'the milestone was not touched by any write')
    assert.deepEqual(heard.length, 1)
    assert.deepEqual([...heard[0]!.ids].sort(), ['p2', 'p3'])
  })

  test('an event during a reading that asks for another one: it is made, once, after the first', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    scene.block('p2')
    scene.item({ ids: ['p2'], state: 'done' })
    fake.emit(scene.item({ ids: ['p3'], state: 'doing' })) // gap: reading 1
    const stale = clone(scene.document()) // reading 1 answers... then a newer write happens
    const newer = scene.item({ ids: ['p3'], state: 'done' })
    fake.emit(newer) // waits; and is the next write after `stale`, so it applies over the reading
    held.resolve(stale)
    await tick()
    assert.deepEqual(ref.state().doc, scene.document())
    assert.equal(fake.count('read'), 2)
  })

  test('the description in the event: the summary at once, the whole document read again', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    fake.emit(scene.set({ title: 'Outro', description: true }))
    await tick()
    assert.equal(fake.count('read'), 2)
    assert.equal(ref.state().doc!.description, 'novo corpo')
    assert.equal(ref.state().doc!.summary.title, 'Outro')
  })

  test('the issue gone: the document stays on screen, marked, and the summary listeners hear it', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const heard: [string, Summary | undefined][] = []
    client.onSummary((id, s) => heard.push([id, s]))
    const doc = ref.state().doc
    fake.emit(scene.gone())
    assert.equal(ref.state().status, 'gone')
    assert.equal(ref.state().doc, doc)
    assert.deepEqual(heard, [[ISSUE_ID, undefined]])
  })

  test('the daemon event `workflow` (an agent saved or removed one) tells the listeners of the shared workflows, and stops with dispose', () => {
    const { fake, client } = setup()
    let told = 0
    client.onWorkflowsChanged(() => { told++ })
    fake.emitWorkflow()
    assert.equal(told, 1)
    client.dispose()
    fake.emitWorkflow()
    assert.equal(told, 1)
  })

  test('dispose stops hearing the daemon', async () => {
    const { fake, client } = setup()
    client.open(ISSUE_ID)
    await tick()
    assert.equal(fake.listening, 1)
    client.dispose()
    assert.equal(fake.listening, 0)
    assert.equal(client.openCount, 0)
  })

  test('the last pane lets go while the reading is out: its answer is dropped', async () => {
    const { fake, client, scene } = setup()
    const held = gate<IssueDocument>()
    fake.handlers.set('read', () => held.promise)
    const ref = client.open(ISSUE_ID)
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    ref.dispose()
    held.resolve(clone(scene.document()))
    await tick()
    assert.equal(heard.length, 0)
    assert.equal(client.openCount, 0)
    assert.equal(client.summary(ISSUE_ID), undefined)
  })
})

describe('the cache of summaries', () => {
  const page = (scene: Scene): IssueListPage => ({ issues: [clone(scene.document().summary)], total: 1, counts: { planning: 1, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0 })

  test('list asks with the filters, answers as the daemon did, and keeps what came', async () => {
    const { fake, client, scene } = setup()
    fake.handlers.set('list', () => page(scene))
    const got = await client.list({ text: 'planta', with_you: true, limit: 50 })
    assert.deepEqual(fake.calls[0], { name: 'list', args: { text: 'planta', with_you: true, limit: 50 } })
    assert.equal(got.total, 1)
    assert.equal(client.summary(ISSUE_ID)?.title, 'Levantar a planta')
  })

  test('an event of a cached issue replaces its summary when newer and removes it when the issue is gone; an old one changes nothing', async () => {
    const { fake, client, scene } = setup()
    fake.handlers.set('list', () => page(scene))
    await client.list()
    const heard: [string, Summary | undefined][] = []
    client.onSummary((id, s) => heard.push([id, s]))
    const old = scene.set({ title: 'Primeiro' })
    const newer = scene.set({ title: 'Segundo' })
    fake.emit(newer)
    assert.equal(client.summary(ISSUE_ID)?.title, 'Segundo')
    fake.emit(old)
    assert.equal(client.summary(ISSUE_ID)?.title, 'Segundo')
    assert.equal(heard.length, 1)
    fake.emit(scene.gone())
    assert.equal(client.summary(ISSUE_ID), undefined)
    assert.deepEqual(heard.at(-1), [ISSUE_ID, undefined])
    assert.equal(fake.count('read'), 0, 'no document was read for any of it')
  })

  test('the cache is bounded: the least recently asked-for goes first', async () => {
    const { fake, client, scene } = setup()
    const base = scene.document().summary
    fake.handlers.set('list', () => ({ issues: Array.from({ length: MAX_SUMMARIES + 20 }, (_, i) => ({ ...base, id: `i_${String(i).padStart(7, '0')}` })), total: 0, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0 }))
    await client.list()
    assert.equal(client.summary('i_0000000'), undefined)
    assert.ok(client.summary(`i_${String(MAX_SUMMARIES + 19).padStart(7, '0')}`))
  })

  test('a page that was out when an issue was deleted does not bring it back', async () => {
    const { fake, client, scene } = setup()
    const held = gate<IssueListPage>()
    fake.handlers.set('list', () => held.promise)
    const asked = client.list()
    fake.emit(scene.gone())
    held.resolve(page(scene))
    await asked
    assert.equal(client.summary(ISSUE_ID), undefined)
  })

  test('an open document is the source of its summary, and a list never takes it back in time', async () => {
    const { fake, client, scene } = setup()
    const stale = page(scene)
    const ref = client.open(ISSUE_ID)
    await tick()
    fake.emit(scene.set({ title: 'Mudou' }))
    fake.handlers.set('list', () => stale)
    await client.list()
    assert.equal(client.summary(ISSUE_ID)?.title, 'Mudou')
    ref.dispose()
  })
})

describe('failures, in words', () => {
  test('the daemon refuses an act: the error keeps its code, the act and the issue, and the daemon\'s own words with cause, data and next step', async () => {
    const { fake, client } = setup()
    fake.handlers.set('approve', () => { throw refusal('bad-state', 'd3 não está entregue: está planejado, por ana; só se aprova o que foi entregue') })
    const err = await client.approve(ISSUE_ID, ['d3']).then(() => undefined, (e: unknown) => e)
    assert.ok(err instanceof IssueRequestError)
    assert.equal(err.code, 'bad-state')
    assert.equal(err.act, 'approve')
    assert.equal(err.issue, ISSUE_ID)
    assert.equal(err.offline, false)
    assert.match(err.message, /Não consegui aprovar \(i_abc1234\): d3 não está entregue: está planejado, por ana; só se aprova o que foi entregue/)
  })

  test('the issues of a number: one, none, or the two that share it, the oldest first; another failure is said', async () => {
    const { fake, client, scene } = setup()
    assert.deepEqual((await client.readNumber(16)).map((s) => s.id), [ISSUE_ID])
    fake.handlers.set('read', () => { throw refusal('no-issue', 'x') })
    assert.deepEqual(await client.readNumber(16), [])
    const s = scene.document().summary
    fake.handlers.set('read', () => { throw refusal('ambiguous', 'x') })
    fake.handlers.set('list', () => ({ issues: [{ ...s, id: 'i_2', created: '2026-12-12T00:00:00.000Z' }, { ...s, id: 'i_1', created: '2026-12-11T00:00:00.000Z' }], total: 2, counts: {}, broken: 0 }))
    assert.deepEqual((await client.readNumber(16)).map((x) => x.id), ['i_1', 'i_2'])
    assert.deepEqual(fake.calls.at(-1), { name: 'list', args: { number: 16, closed: true } })
    fake.handlers.set('read', () => { throw refusal('broken', 'o arquivo não abre') })
    await assert.rejects(client.readNumber(16), /o arquivo não abre/)
  })

  test('a refusal without words still says what to do', async () => {
    const { fake, client } = setup()
    fake.handlers.set('close', () => { throw new Error('') })
    const err = await client.close(ISSUE_ID).then(() => undefined, (e: unknown) => e as IssueRequestError)
    assert.match(err!.message, /Não consegui fechar a issue \(i_abc1234\): o tetherd recusou sem explicar o motivo; repita e, se persistir, olhe o log do tetherd/)
    assert.equal(err!.code, 'unknown')
  })

  test('the vision acts say what was being done, not their bare name', () => {
    const said = (act: string): string => requestError(act, ISSUE_ID, new Error('recusou')).message
    assert.match(said('vision-seen'), /^Não consegui marcar a mudança da visão como vista \(i_abc1234\): recusou/)
    assert.match(said('vision-restore'), /^Não consegui voltar a visão como estava \(i_abc1234\): recusou/)
  })

  test('a broken file on reading: the pane gets the daemon\'s words (file, field, what to do) and the document it had stays', async () => {
    const { fake, client } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const doc = ref.state().doc
    fake.handlers.set('read', () => { throw refusal('broken-file', 'i_abc1234/items.json não está no formato da issue. plan[3].state: veio "quase", esperado um destes: planned, doing. Corrija esse campo no arquivo e repita.') })
    await ref.reload()
    const s = ref.state()
    assert.equal(s.status, 'failed')
    assert.equal(s.error?.code, 'broken-file')
    assert.match(s.error!.message, /Não consegui ler a issue \(i_abc1234\): i_abc1234\/items\.json não está no formato.*Corrija esse campo/)
    assert.equal(s.doc, doc)
    assert.equal(s.offline, false)
    assert.equal(fake.retried.length, 0, 'a broken file is not retried by the connection')
  })

  test('a broken file when the pane opens: failed, with no document, and opening again tries again', async () => {
    const { fake, client, scene } = setup()
    fake.handlers.set('read', () => { throw refusal('broken-file', 'items.json quebrado') })
    const ref = client.open(ISSUE_ID)
    await tick()
    assert.equal(ref.state().status, 'failed')
    assert.equal(ref.state().doc, undefined)
    fake.handlers.set('read', () => clone(scene.document()))
    const second = client.open(ISSUE_ID)
    await tick()
    assert.equal(ref.state().status, 'ready')
    assert.equal(second.state().status, 'ready')
  })

  test('the issue deleted: reading says so (gone), not a failure to try again', async () => {
    const { fake, client } = setup()
    fake.handlers.set('read', () => { throw refusal('no-issue', 'não achei a issue i_abc1234; veja `list`') })
    const ref = client.open(ISSUE_ID)
    await tick()
    assert.equal(ref.state().status, 'gone')
    assert.equal(ref.state().error?.code, 'no-issue')
    assert.equal(fake.retried.length, 0)
  })

  test('tetherd away at the first reading: the pane is told, and the reading is made again by itself when the connection comes back', async () => {
    const { fake, client, scene } = setup()
    fake.handlers.set('read', () => { throw offline() })
    const ref = client.open(ISSUE_ID)
    const heard: DocChange[] = []
    ref.onDidChange((c) => heard.push(c))
    await tick()
    assert.equal(ref.state().status, 'failed')
    assert.equal(ref.state().offline, true)
    assert.equal(ref.state().error?.offline, true)
    assert.match(ref.state().error!.message, /sem conexão com o tetherd\. O que está na tela continua; a leitura volta sozinha/)
    fake.handlers.set('read', () => clone(scene.document()))
    fake.reconnect()
    await tick()
    assert.equal(ref.state().status, 'ready')
    assert.equal(ref.state().offline, false)
    assert.ok(fake.retryEvents.includes('succeeded'))
    assert.deepEqual(heard.map((c) => c.status), [true, true])
  })

  test('tetherd away while the document is on screen: it stays, and an act lost to the connection brings the reading back later', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const doc = ref.state().doc
    fake.handlers.set('resolve', () => { throw offline() })
    const err = await client.resolve(ISSUE_ID, 'q9').then(() => undefined, (e: unknown) => e as IssueRequestError)
    assert.equal(err!.offline, true)
    assert.equal(err!.code, 'offline')
    assert.equal(ref.state().doc, doc)
    assert.equal(ref.state().offline, true)
    scene.item({ ids: ['p2'], state: 'done' }) // an event lost while away
    fake.reconnect()
    await tick()
    assert.equal(ref.state().offline, false)
    assert.deepEqual(ref.state().doc, scene.document())
    assert.equal(fake.count('read'), 2)
  })

  test('the pane that goes away disposes its retry', async () => {
    const { fake, client } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    ref.dispose()
    assert.ok(fake.retryEvents.includes('disposed'))
  })
})

describe('the person\'s requests', () => {
  test('each gesture is one request with the daemon\'s own argument names', async () => {
    const { fake, client } = setup()
    const ok = { acted: true, summary: {}, rev: 1, items: [], removed: [] }
    for (const name of ['create', 'set', 'item', 'ask', 'resolve', 'approve', 'return', 'close', 'reopen', 'link', 'activity']) fake.handlers.set(name, () => ok)
    const I = ISSUE_ID
    await client.create({ title: 'Nova', owner: 'a1' })
    await client.rename(I, 'Outro')
    await client.setOwner(I, 'a1')
    await client.setTo(I, 'user')
    await client.setTags(I, ['obra'])
    await client.addYours(I, 'ligar')
    await client.markYours(I, 'y3', true)
    await client.editYours(I, 'y3', 'ligar de novo')
    await client.removeYours(I, 'y3')
    await client.askQuestion(I, 'Qual?', { options: ['a', 'b'] })
    await client.resolve(I, 'q2', 'sexta')
    await client.resolve(I, 'q2')
    await client.reopenQuestion(I, 'q2')
    await client.answerAgain(I, 'q2', 'sábado')
    await client.approve(I, ['d3', 'd4'])
    await client.returnDeliverable(I, 'd3', 'falta')
    await client.returnDeliverable(I, 'd3')
    await client.close(I, 'feito')
    await client.reopen(I)
    await client.link(I, 'p3')
    await client.activity(I, { limit: 50, before: 12 })
    assert.deepEqual(fake.calls.map((c) => [c.name, c.args]), [
      ['create', { title: 'Nova', owner: 'a1' }],
      ['set', { issue: I, title: 'Outro' }],
      ['set', { issue: I, owner: 'a1' }],
      ['set', { issue: I, to: 'user' }],
      ['set', { issue: I, tags: ['obra'] }],
      ['item', { issue: I, add: { section: 'yours', text: 'ligar' } }],
      ['item', { issue: I, ids: ['y3'], done: true }],
      ['item', { issue: I, ids: ['y3'], text: 'ligar de novo' }],
      ['item', { issue: I, ids: ['y3'], remove: true }],
      ['ask', { issue: I, question: 'Qual?', options: ['a', 'b'] }],
      ['resolve', { issue: I, item: 'q2', answer: 'sexta' }],
      ['resolve', { issue: I, item: 'q2' }],
      ['resolve', { issue: I, item: 'q2', reopen: true }],
      ['resolve', { issue: I, item: 'q2', answer: 'sábado', reopen: true }],
      ['approve', { issue: I, items: ['d3', 'd4'] }],
      ['return', { issue: I, item: 'd3', note: 'falta' }],
      ['return', { issue: I, item: 'd3' }],
      ['close', { issue: I, note: 'feito' }],
      ['reopen', { issue: I }],
      ['link', { issue: I, item: 'p3' }],
      ['activity', { issue: I, limit: 50, before: 12 }],
    ])
  })

  test('a result is not applied by the client: the document changes by the event alone', async () => {
    const { fake, client, scene } = setup()
    const ref = client.open(ISSUE_ID)
    await tick()
    const doc = ref.state().doc
    const e = scene.item({ ids: ['p2'], state: 'done' })
    fake.handlers.set('item', () => ({ acted: true, summary: e.summary, rev: e.rev, items: e.items, removed: [] }))
    await client.markYours(ISSUE_ID, 'y1', true)
    assert.equal(ref.state().doc, doc)
    fake.emit(e)
    assert.notEqual(ref.state().doc, doc)
  })

  test('the two versions: the list is asked and unwrapped; a choice goes with what she was shown, and its text only when she wrote one', async () => {
    const { fake, client } = setup()
    fake.handlers.set('conflicts', () => ({ conflicts: [{ id: 'l1' }] }))
    assert.deepEqual(await client.conflicts(ISSUE_ID), [{ id: 'l1' }])
    fake.handlers.set('choose', () => ({ acted: true }))
    await client.choose(ISSUE_ID, { id: 'l1', shown: 'abc' }, 'keep')
    await client.choose(ISSUE_ID, { id: 'l1', shown: 'abc' }, 'join', 'as duas')
    assert.deepEqual(fake.calls.slice(-3).map((c) => [c.name, c.args]), [
      ['conflicts', { issue: ISSUE_ID }],
      ['choose', { issue: ISSUE_ID, conflict: 'l1', choice: 'keep', shown: 'abc' }],
      ['choose', { issue: ISSUE_ID, conflict: 'l1', choice: 'join', shown: 'abc', text: 'as duas' }],
    ])
  })

  test('a refused choice is said in the screen\'s words, with its code; any other failure keeps the daemon\'s', async () => {
    const { fake, client } = setup()
    const said = async (code: string): Promise<string> => {
      fake.handlers.set('choose', () => { throw refusal(code, 'o motivo do daemon') })
      const e = await client.choose(ISSUE_ID, { id: 'l1', shown: 'abc' }, 'take').then(() => assert.fail('refused'), (x: unknown) => x as IssueRequestError)
      assert.ok(e instanceof IssueRequestError)
      assert.equal(e.code, code)
      return e.message
    }
    assert.equal(await said('conflict-changed'), 'A versão que está valendo mudou agora. Veja de novo antes de escolher.')
    assert.match(await said('no-conflict'), /^Esta escolha não espera mais/)
    assert.match(await said('empty-text'), /vazio/)
    assert.match(await said('long-text'), /Encurte-o/)
    assert.match(await said('bad-state'), /^Não consegui gravar a sua escolha .*o motivo do daemon$/)
  })

  test('the person\'s id is the daemon\'s', () => assert.equal(PERSON.id, 'user'))
})

test('no timer, no frame loop, no listener on the page in the three files of the model', () => {
  for (const file of ['client', 'doc-rules', 'view-rules']) {
    const text = readFileSync(new URL(`../../extensions/issues/renderer/${file}.ts`, import.meta.url), 'utf8')
    const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    assert.doesNotMatch(code, /setTimeout|setInterval|requestAnimationFrame|addEventListener|document\.|window\./, file)
  }
})
