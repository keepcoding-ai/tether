// The seal of an issue that waits for the person (renderer/seal.ts): raised once, on the owner, while no tab of the issue is open;
// withdrawn when nothing waits, when the tab opens or when the issue closes; not doubled and not touched by events that change
// nothing it says; the start-up reading after the app starts again; and the extension going leaves nothing up. Counts, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { isOffline } from '../../app/renderer/door/ext-requests.ts'
import { IssueSeals, sealMessage, waitingOf, type SealHandle } from '../../extensions/issues/renderer/seal.ts'
import { TabWatch } from '../../extensions/issues/renderer/tabs.ts'
import { IssuesClient, type IssueListPage, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import type { IssueEvent, Summary } from '../../extensions/issues/schema.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'

interface Up { owner: string; message: string; open: boolean; updates: number }

class Rig {
  ups: Up[] = []
  noPane = new Set<string>()
  open = new Set<string>()
  seals = new IssueSeals({
    raise: (owner, message) => {
      if (this.noPane.has(owner)) throw new Error(`painel desconhecido: ${owner}`)
      const up: Up = { owner, message, open: true, updates: 0 }
      this.ups.push(up)
      const handle: SealHandle = { update: (m) => { up.message = m; up.updates++ }, resolve: () => { up.open = false } }
      return handle
    },
    tabOpen: (id) => this.open.has(id),
  })
  get live(): Up[] { return this.ups.filter((u) => u.open) }
}

const asks = (scene: Scene): IssueEvent => scene.ask(`Pergunta ${scene.items.questions.length + 1}?`)
const page = (issues: Summary[], next?: string): IssueListPage => ({ issues, total: issues.length, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0, ...(next ? { next } : {}) })

describe('raising and withdrawing', () => {
  test('one seal on the owner when something starts to wait; later events with the same words add nothing', () => {
    const scene = new Scene('a'), r = new Rig()
    const e1 = asks(scene)
    r.seals.seen(ISSUE_ID, e1.summary)
    assert.equal(r.ups.length, 1)
    assert.equal(r.ups[0]!.owner, 'a1')
    assert.match(r.ups[0]!.message, /1 coisa espera por você/)
    for (let n = 0; n < 5; n++) r.seals.seen(ISSUE_ID, e1.summary)
    assert.equal(r.ups.length, 1, 'not one seal per event')
    assert.equal(r.ups[0]!.updates, 0, 'the same words are not said again')
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    assert.equal(r.ups.length, 1, 'still the one seal')
    assert.match(r.ups[0]!.message, /2 coisas esperam por você/)
    assert.equal(r.ups[0]!.updates, 1)
  })

  test('withdrawn when withYou goes to zero', () => {
    const scene = new Scene('a'), r = new Rig()
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    const q = scene.items.questions[0]!.id
    r.seals.seen(ISSUE_ID, scene.resolve(q, 'sim').summary)
    assert.equal(r.live.length, 0)
    assert.equal(r.seals.raised, 0)
  })

  test('withdrawn when the tab opens, raised again when it closes while something still waits', () => {
    const scene = new Scene('a'), r = new Rig()
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    r.open.add(ISSUE_ID)
    r.seals.tab(ISSUE_ID)
    assert.equal(r.live.length, 0)
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    assert.equal(r.ups.length, 1, 'with the tab open an event raises nothing')
    r.open.delete(ISSUE_ID)
    r.seals.tab(ISSUE_ID)
    assert.equal(r.live.length, 1)
    assert.match(r.live[0]!.message, /2 coisas/)
  })

  test('withdrawn when the issue closes or is gone; an issue with no owner has no seal', () => {
    const scene = new Scene('a'), r = new Rig()
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    r.seals.seen(ISSUE_ID, scene.close().summary)
    assert.equal(r.live.length, 0)
    const again = new Rig()
    again.seals.seen(ISSUE_ID, asks(scene).summary)
    again.seals.seen(ISSUE_ID, undefined)
    assert.equal(again.live.length, 0)
    const orphan = new Scene('a', { owner: null }), none = new Rig()
    none.seals.seen(ISSUE_ID, asks(orphan).summary)
    assert.equal(none.ups.length, 0)
    assert.equal(waitingOf(orphan.document().summary), undefined)
  })

  test('the owner changing moves the seal; an owner with no pane yet gets it when the pane appears', () => {
    const scene = new Scene('a'), r = new Rig()
    r.noPane.add('a1')
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    assert.equal(r.ups.length, 0, 'nothing to put the seal on')
    r.seals.placed('other')
    assert.equal(r.ups.length, 0)
    r.noPane.delete('a1')
    r.seals.placed('a1')
    assert.equal(r.live.length, 1)
    r.seals.placed('a1')
    assert.equal(r.ups.length, 1, 'the pane appearing again adds nothing')
    scene.set({ owner: 'a2' } as never)
    const moved = { ...scene.document().summary, owner: 'a2', ownerName: 'dois' }
    r.seals.seen(ISSUE_ID, moved)
    assert.deepEqual(r.live.map((u) => u.owner), ['a2'])
  })

  test('the extension going leaves nothing up', () => {
    const scene = new Scene('a'), r = new Rig()
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    r.seals.seen('i_other', { ...asks(scene).summary!, id: 'i_other' })
    assert.equal(r.live.length, 2)
    r.seals.dispose()
    assert.equal(r.live.length, 0)
    r.seals.seen(ISSUE_ID, asks(scene).summary)
    assert.equal(r.live.length, 0, 'disposed: not raised again')
  })
})

describe('after the app starts again', () => {
  test('the issues already waiting are read once and sealed; an event heard meanwhile wins over the reading', async () => {
    const scene = new Scene('a'), r = new Rig()
    const waiting = asks(scene).summary!
    const other = { ...waiting, id: 'i_other', title: 'Outra' }
    const calls: unknown[] = []
    await r.seals.reading(async (args) => {
      calls.push(args)
      // The person answered the second one while the reading was out: its event comes before the reading arrives.
      r.seals.seen('i_other', { ...other, withYou: 0 })
      return page([waiting, other])
    })
    assert.deepEqual(calls, [{ with_you: true, limit: 200 }])
    assert.deepEqual(r.live.map((u) => u.message.split(':')[0]), [`#${waiting.number} ${waiting.title}`])
  })

  test('pages are followed; a failure while tetherd is away is retried by the core, nothing else is read', async () => {
    const r = new Rig(), scene = new Scene('a')
    const s = asks(scene).summary!
    const cursors: unknown[] = []
    await r.seals.reading(async (args) => { cursors.push(args.cursor); return args.cursor ? page([{ ...s, id: 'i_p2' }]) : page([s], 'next') })
    assert.deepEqual(cursors, [undefined, 'next'])
    assert.equal(r.live.length, 2)
    const events: string[] = []
    const late = new Rig()
    late.seals.start(async () => { throw Object.assign(new Error('sem conexão'), { code: 'offline', offline: true }) }, { failed: (e) => { events.push(isOffline(e) ? 'failed' : 'other'); return true }, succeeded: () => { events.push('ok') }, dispose: () => { events.push('disposed') } })
    await new Promise((x) => setImmediate(x))
    assert.deepEqual(events, ['failed'])
    late.seals.dispose()
    assert.deepEqual(events, ['failed', 'disposed'])
  })
})

describe('the wires: the client heard everything, the tabs say when they open', () => {
  test('onSeen hears every event, held or not, and holds nothing; the tab watch announces first and last tab only', () => {
    const scene = new Scene('a')
    const handlers = new Set<(e: IssueEvent) => void>()
    const daemon: IssuesDaemon = {
      request: async () => undefined as never,
      onEvent: ((_: string, l: (e: IssueEvent) => void) => { handlers.add(l); return { dispose: () => { handlers.delete(l) } } }) as IssuesDaemon['onEvent'],
    }
    const client = new IssuesClient(daemon)
    client.start()
    const heard: string[] = []
    const sub = client.onSeen((id, s) => { heard.push(`${id}:${s ? s.withYou : 'gone'}`) })
    const emit = (e: IssueEvent): void => { for (const h of handlers) h(e) }
    emit(asks(scene))
    emit(scene.gone())
    assert.deepEqual(heard, [`${ISSUE_ID}:1`, `${ISSUE_ID}:gone`])
    assert.equal(client.openCount, 0, 'no document grew')
    sub.dispose()
    emit(asks(scene))
    assert.equal(heard.length, 2)

    const watch = new TabWatch(), said: string[] = []
    watch.onPresence((id, open) => { said.push(`${id}:${open}`) })
    const a = watch.watch('i_1', () => {}), b = watch.watch('i_1', () => {})
    assert.equal(watch.has('i_1'), true)
    a.dispose()
    assert.deepEqual(said, ['i_1:true'])
    b.dispose()
    assert.deepEqual(said, ['i_1:true', 'i_1:false'])
    assert.equal(watch.has('i_1'), false)
    assert.equal(sealMessage({ owner: 'a', title: 'T', count: 1 }), 'T: 1 coisa espera por você')
  })
})
