// The last kinds that travel (#84), between two real homes over a bare remote, with the real CLI for each cycle: who commands each desk and
// pane (extensions/for-agents/daemon/travel.ts) and the extensions installed from outside (extensions/sync/outside-list.ts). Both arrive only
// to be shown: on B the person still commands, and nothing is installed or turned on.
//
// tetherd draws the id of each pane, so B gets the records of A's three panes before its first start: the same ids on both, on purpose.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { before, describe, test } from 'node:test'
import { ELSEWHERE_REQUEST, type Elsewhere } from '../../app/shared/extension-install.ts'
import { EXTENSIONS_DIR } from '../../app/shared/installed-extensions.ts'
import { effective, OBJECT_KEYS, type Ownership } from '../../extensions/for-agents/rules.ts'
import { AWAY_REQUEST, NOTHING_AWAY, OWNERS_DIR, type AwayState } from '../../extensions/for-agents/travel-rules.ts'
import { OUTSIDE_DIR } from '../../extensions/sync/outside-rules.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { storageRoots } from '../../src/core/storage/areas.ts'
import { EXTERNAL_PROBE, installExternal } from '../install-external-ext.ts'
import { SLOW, until, type Json } from './issues-homes.ts'
import { bareRemote, PROBE } from './sync-homes.ts'
import { filesIn, things, type Files, type ThingsHome } from './things-homes.ts'

const DESK = 'desk-7'
const OUTSIDE = 'external-probe'
const FA = 'for-agents'

describe('who commands, and what is installed from outside, on the other machine', () => {
  const { root, home } = things()
  let remote: string
  let a: ThingsHome
  let b: ThingsHome
  /** The agent, a pane of the desk and a loose one: the same ids on both. */
  let knot: string, inDesk: string, loose: string
  /** The folder the extension was installed from, on A. */
  let source: string
  /** B's folder of extensions, byte by byte, and what is on there; `hadB`: before the first exchange. */
  const installed = (): { files: Files; enabled: string[] } => ({ files: filesIn(join(b.home, EXTENSIONS_DIR)), enabled: b.setting().extensions.enabled })
  let hadB: ReturnType<typeof installed>
  /**
   * B's tetherd marks there that it is running code from outside, here the kit's probe, and takes the mark back a second after it answers
   * (src/core/ext-boot-mark.ts): the folder is compared, whole, once that is over. One that never goes fails.
   */
  const booted = (): Promise<unknown> => until("the end of B's boot", () => !existsSync(join(b.home, EXTENSIONS_DIR, 'boot-daemon.json')), 30_000)

  /** One request of the person's app. */
  async function app(m: ThingsHome, req: Json): Promise<Json> {
    const c = await m.app()
    try { return await c.request(req as never) as Json } finally { c.close() }
  }
  const ask = async <T>(m: ThingsHome, ext: string, name: string): Promise<T> => (await app(m, { t: 'ext-request', ext, name, args: {} })).result as T
  const away = (m: ThingsHome): Promise<AwayState> => ask(m, FA, AWAY_REQUEST)
  const elsewhere = (m: ThingsHome): Promise<Elsewhere> => ask(m, 'sync', ELSEWHERE_REQUEST)
  const objects = async (m: ThingsHome): Promise<Json> => (await app(m, { t: 'object-get', ext: FA })).objects as Json
  const set = (kind: 'desk' | 'pane', objectId: string, key: string, value: unknown): Promise<Json> => app(a, { t: 'object-set', ext: FA, kind, objectId, key, value })
  const own = (since: string): Ownership => ({ owner: knot, since, givenBy: 'user' })
  const desks = (m: ThingsHome): Promise<Json> => app(m, { t: 'desk-map', map: { desks: [{ id: DESK, name: 'Obra', kind: 'queue', panes: [{ id: inDesk, type: 'terminal' }] }], drawer: [knot, loose].map((id) => ({ id, type: 'terminal' })) } })
  const dir = (m: ThingsHome, ext: string, name: string): string => join(storageRoots(m.env).sync, 'extensions', ext, name)
  /** The files of a kind in a home, by name. */
  const said = (m: ThingsHome, ext: string, name: string): Record<string, Json> => {
    const d = dir(m, ext, name)
    return existsSync(d) ? Object.fromEntries(readdirSync(d).map((f) => [f, JSON.parse(readFileSync(join(d, f), 'utf8')) as Json])) : {}
  }
  const owners = (m: ThingsHome): Json[] => Object.values(said(m, FA, OWNERS_DIR))
  /** Once A's own file says this: it is written after the act, by tetherd. */
  const writes = (what: string, cond: (f: Json) => boolean): Promise<unknown> => until(`A's file to say ${what}`, () => owners(a).some(cond), 20_000)

  /** On B: no object, nobody over any pane by the rules on what tetherd holds, no pane held, and the agent itself is refused. */
  async function personCommands(when: string): Promise<void> {
    const o = await objects(b)
    assert.deepEqual([o.desk ?? {}, o.pane ?? {}], [{}, {}], `${when}: nothing in B's objects`)
    const deskOwner = o.desk?.[DESK]?.[OBJECT_KEYS.owner] as Ownership | undefined
    for (const id of [knot, inDesk, loose]) {
      const owner = o.pane?.[id]?.[OBJECT_KEYS.owner] as Ownership | undefined
      const desk = id === inDesk ? { id: DESK, ...(deskOwner ? { owner: deskOwner } : {}) } : undefined
      assert.deepEqual(effective({ id, ...(owner ? { owner } : {}) } as never, desk as never, new Set()), { hand: 'user' }, `${when}: ${id}`)
    }
    const { slots } = await app(b, { t: 'list' })
    for (const id of [knot, inDesk, loose]) {
      const s = (slots as Json[]).find((x) => x.slotId === id)
      assert.ok(s, `${when}: ${id} is a pane of B`)
      assert.equal(s.held, undefined, `${when}: ${id} is not held`)
    }
    for (const id of [inDesk, loose]) assert.equal((await b.tool(knot, 'agents_send', { guia: id, text: 'oi' })).error, 'not-commanded', `${when}: the agent asks for ${id}`)
  }

  before(async () => {
    remote = bareRemote(root())
    ;[a, b] = [home('a', { kinds: 'ask' }), home('b', { kinds: 'ask' })]
    source = join(root(), 'a-pasta-de-origem')
    cpSync(EXTERNAL_PROBE, source, { recursive: true })
    installExternal(a.home, source)
    for (const m of [a, b]) {
      const s = m.setting()
      s.extensions.disabled = s.extensions.disabled.filter((x: string) => x !== FA && x !== 'sync')
      s.extensions.enabled = [...s.extensions.enabled, PROBE, ...(m === a ? [OUTSIDE] : [])]
      m.settings(s)
    }
    await a.start()
    ;[knot, inDesk, loose] = [await a.agent('Knot'), await a.agent('dentro'), await a.agent('solta')]
    for (const id of [knot, inDesk, loose]) {
      const meta = JSON.parse(readFileSync(slotMetaPath(a.home, id), 'utf8')) as Json
      const cwd = join(b.home, 'work', id)
      mkdirSync(cwd, { recursive: true })
      mkdirSync(dirname(slotMetaPath(b.home, id)), { recursive: true })
      writeFileSync(slotMetaPath(b.home, id), JSON.stringify({ v: 1, slotId: id, agent: meta.agent, name: meta.name, cwd, args: [], createdAt: meta.createdAt, creator: meta.creator, hadConversation: false }))
    }
    await b.start()
    await b.wake(knot)
    await Promise.all([desks(a), desks(b)])
    await booted()
    hadB = installed()
    assert.deepEqual(hadB.enabled, ['issues', 'boards', PROBE])
  }, SLOW)

  test('A gives a desk and a loose pane, with lines off: B is told, and there the person commands both, before and after tetherd starts again', SLOW, async () => {
    await personCommands('before')
    await set('desk', DESK, OBJECT_KEYS.inventory, { 'open-close': false })
    await set('pane', inDesk, OBJECT_KEYS.inventory, { keys: false })
    await set('desk', DESK, OBJECT_KEYS.owner, own('2026-12-20T10:00:00.000Z'))
    await set('pane', loose, OBJECT_KEYS.inventory, { type: false })
    await set('pane', loose, OBJECT_KEYS.owner, own('2026-12-21T10:00:00.000Z'))
    for (const id of [inDesk, loose]) assert.equal((await a.tool(knot, 'agents_send', { guia: id, text: 'oi' })).error, undefined, 'on A the agent commands it')
    await writes('both', (f) => f.mesas.length === 1 && f.guias.length === 1 && f.guias[0].desligado.length === 1)

    await a.connect(remote)
    await b.connect(remote)
    const [mine] = Object.entries(said(a, FA, OWNERS_DIR))
    assert.deepEqual(said(b, FA, OWNERS_DIR), Object.fromEntries([mine!]), 'the file of A, and none of B, that gave nothing')
    const want: AwayState = {
      desks: [{ name: 'Obra', owner: { id: knot, name: 'Knot' }, since: '2026-12-20T10:00:00.000Z', off: ['open-close'], panes: [{ id: inDesk, off: ['keys'] }] }],
      panes: [{ id: loose, owner: { id: knot, name: 'Knot' }, since: '2026-12-21T10:00:00.000Z', off: ['type'] }],
    }
    const told = async (): Promise<void> => { await until('B to be told', async () => (await away(b)).desks.length > 0, 20_000); assert.deepEqual(await away(b), want) }
    await told()
    await personCommands('after it arrived')

    await b.stop()
    await b.start()
    await b.wake(knot)
    await desks(b)
    await told()
    await personCommands('after tetherd started again')
    assert.deepEqual(b.notices(knot), [], 'nobody told the agent of B')
  })

  test('an extension from outside on A: B is told of it, and has the same extensions, on and off, as before', SLOW, async () => {
    assert.deepEqual(installed(), hadB)
    assert.equal(a.setting().extensions.enabled.includes(OUTSIDE), true, 'on A it is on')
    assert.deepEqual((await elsewhere(b)).items.find((i) => i.id === OUTSIDE), { id: OUTSIDE, name: 'Sonda de fora', versions: ['1.0.0'], on: 'on' })
    await a.sync()
    await b.sync()
    await b.stop()
    await b.start()
    // Before any comparison: a pane has no agent after a restart, and the next test calls this one.
    await b.wake(knot)
    await desks(b)
    await booted()
    assert.equal((await elsewhere(b)).items.some((i) => i.id === OUTSIDE), true)
    assert.deepEqual(installed(), hadB)
  })

  test('no path of A is in what these two kinds sent', SLOW, () => {
    const git = (...args: string[]): string => execFileSync('git', ['-C', remote, ...args], { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const blobs = git('rev-list', '--objects', '--all').split('\n').filter((l) => l.includes(`/${OWNERS_DIR}/`) || l.includes(`/${OUTSIDE_DIR}/`))
    const texts = blobs.map((l) => git('cat-file', 'blob', l.split(' ')[0]!))
    assert.ok(texts.some((t) => t.includes('Obra')) && texts.some((t) => t.includes(OUTSIDE)), 'the search finds what went')
    for (const t of texts) {
      assert.doesNotMatch(t, /[a-z]:[\\/]|\\\\|\/(?:Users|home|tmp|var|private)\//i)
      for (const p of [a.home, a.user, root(), source]) for (const form of [p, p.replaceAll('\\', '/'), JSON.stringify(p).slice(1, -1)]) assert.equal(t.toLowerCase().includes(form.toLowerCase()), false, 'a path of A')
    }
  })

  test('turned off on B: the files of A arrive by git, and B tells nothing', SLOW, async () => {
    b.say({ travel: false })
    await until('B to know', async () => !(await elsewhere(b)).known, 15_000)
    await set('desk', DESK, OBJECT_KEYS.owner, own('2026-12-22T10:00:00.000Z'))
    await writes('the new giving', (f) => f.mesas[0]?.desde === '2026-12-22T10:00:00.000Z')
    // Its extension turned off there: the other file is another too.
    const offOn = (m: ThingsHome): boolean => Object.values(said(m, 'sync', OUTSIDE_DIR)).some((f) => (f.extensions as Json[]).some((e) => e.id === OUTSIDE && e.on === false))
    const s = a.setting()
    s.extensions.enabled = s.extensions.enabled.filter((x: string) => x !== OUTSIDE)
    a.settings(s)
    await until("A's list to say it is off", () => offOn(a), 20_000)
    assert.equal(offOn(b), false)
    await a.sync()
    await b.sync()
    assert.deepEqual(owners(b).map((f) => f.mesas[0]?.desde), ['2026-12-22T10:00:00.000Z'], 'it arrived')
    assert.equal(offOn(b), true, 'and so did the list')
    await sleep(1500)
    assert.deepEqual([await away(b), await elsewhere(b)], [NOTHING_AWAY, { known: false, machines: 0, items: [] }])
    await personCommands('turned off')
    assert.deepEqual(installed(), hadB)
  })
})
