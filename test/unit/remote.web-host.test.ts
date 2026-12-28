// The remote hosts of the Regency's shared screen (remote/web/src/host.ts): what the device holds of the house, the model it
// runs on the published tree, the channel's pages as the view asks for them, and that nothing here acts on the house.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { HistoryPage, MembersAnswer } from '../../extensions/channels/renderer/view-model.ts'
import { fakeHouse } from '../../remote/web/bench/page/fake.ts'
import {
  RemoteHouse, SourceRefused, emblemOf, identityInputOf, paneFactsOf, wearHues, remoteChannelHost, remoteRegencyHost, sealSays, type PageAnswer, type PageLine, type RemoteNotice, type RemoteSource, type RemoteTalk,
} from '../../remote/web/src/host.ts'

const tick = (): Promise<void> => new Promise(done => setTimeout(done, 0))
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await tick() }

const parts = { mount: () => undefined, quick: { open: () => {}, toggle: () => {}, shown: () => undefined, close: () => {} }, visible: () => true }

describe('the house as the device holds it', () => {
  test('reads the tree and the marks at start, and the model runs here on the published entry', async () => {
    const house = new RemoteHouse(fakeHouse())
    const host = remoteRegencyHost(house, parts)
    assert.equal(host.loading(), true)
    house.start()
    await settle()
    assert.equal(host.loading(), false)
    assert.equal(house.live, true)
    const { model, counts } = host.view({ collapsed: [], filter: 'all', query: '' })
    assert.deepEqual(model.tree.map(d => d.name), ['Obra', 'Migração', 'Pesquisa'])
    assert.deepEqual(model.waiting.map(w => w.label), ['revisor', '#extra'])
    assert.equal(counts.waiting, 1)
    assert.equal(counts.asleep, 2)
    // The device's own screen state narrows the model; the house's entry is the same.
    const narrowed = host.view({ collapsed: ['desk-obra'], filter: 'waiting', query: '' }).model
    assert.deepEqual(narrowed.tree.flatMap(d => d.panes.map(p => p.title)), ['revisor'])
  })

  test('the marks the house counts now go over the ones the app last published', async () => {
    const house = new RemoteHouse(fakeHouse())
    house.start()
    await settle()
    const marks = house.input().channelMarks
    assert.deepEqual(marks.extra, { unread: 1, toMe: 1, asks: 0, owed: 0, first: { why: 'to-you', text: 'bancada: Qual das duas telas de filtro fica?' } })
    assert.equal(marks.migra?.unread, 4)
  })

  test('the app closed on the machine: the tree is the last published, with when', async () => {
    const now = (): number => 1_800_000_000_000
    const house = new RemoteHouse(fakeHouse({ appClosed: true, now }))
    house.start()
    await settle()
    assert.equal(house.loaded, true)
    assert.equal(house.live, false)
    assert.equal(house.asOf, now() - 8 * 60_000)
  })

  test('a thin notice reads again: the tree for `regency`, the marks and the open channel for `channels`', async () => {
    const src = fakeHouse()
    const asked = { tree: 0, marks: 0 }
    const counting: RemoteSource = { ...src, tree: () => { asked.tree++; return src.tree() }, marks: () => { asked.marks++; return src.marks() } }
    const house = new RemoteHouse(counting)
    const stale: string[] = []
    let changes = 0
    house.onDidChange(() => { changes++ })
    house.onStale(id => stale.push(id))
    house.start()
    await settle()
    assert.deepEqual(asked, { tree: 1, marks: 1 })
    const before = changes
    src.notify({ what: 'regency' })
    await settle()
    assert.deepEqual(asked, { tree: 2, marks: 1 })
    src.notify({ what: 'channels', channels: ['obra'] })
    await settle()
    assert.deepEqual(asked, { tree: 2, marks: 2 })
    assert.deepEqual(stale, ['obra'])
    assert.ok(changes > before)
    // `all`: every channel with a view open is read again.
    house.openViews.add('migra')
    src.notify({ what: 'channels', channels: [], all: true })
    await settle()
    assert.deepEqual(stale, ['obra', 'migra'])
    house.dispose()
    src.notify({ what: 'regency' })
    await settle()
    assert.equal(asked.tree, 2, 'a disposed house hears nothing')
  })

  test('the channels are known once the tree or the marks came, or once the device cannot read them', async () => {
    const src = fakeHouse()
    let marksDone: () => void = () => {}
    const marksWait = new Promise<void>(done => { marksDone = done })
    const noTree: RemoteSource = {
      ...src,
      tree: () => Promise.reject(new SourceRefused('no-scope')),
      marks: async () => { await marksWait; return src.marks() },
    }
    const house = new RemoteHouse(noTree)
    assert.equal(house.channelsKnown, false)
    house.start()
    await settle()
    assert.equal(house.loaded, true)
    assert.equal(house.channelsKnown, false, 'no tree: the marks are the list, and they have not come')
    marksDone()
    await settle()
    assert.equal(house.channelsKnown, true)
    assert.deepEqual(house.input().channels.map(c => [c.id, c.members]), [['obra', 2], ['extra', 1], ['migra', 2]])

    const noChannels = new RemoteHouse({ ...src, marks: () => Promise.reject(new SourceRefused('no-scope')), tree: () => new Promise(() => {}) })
    noChannels.start()
    await settle()
    assert.equal(noChannels.channelsKnown, true)
    assert.deepEqual(noChannels.input().channels, [])
  })

  test('a reading that fails keeps what was read', async () => {
    const src = fakeHouse()
    let fail = false
    const house = new RemoteHouse({ ...src, tree: () => (fail ? Promise.reject(new Error('cut')) : src.tree()) })
    house.start()
    await settle()
    fail = true
    src.notify({ what: 'regency' })
    await settle()
    assert.equal(house.failed, true)
    assert.equal(house.loaded, true)
    assert.equal(house.input().desks.desks.length, 3)
  })
})

describe('the channel view over the house', () => {
  const hostOf = (source: RemoteSource): { house: RemoteHouse; host: ReturnType<typeof remoteChannelHost>; quick: string[] } => {
    const house = new RemoteHouse(source)
    const quick: string[] = []
    return { house, host: remoteChannelHost(house, { quick: id => quick.push(id) }), quick }
  }

  test('`history` is the page of the contract as the view reads it; a file is a name, never a path', async () => {
    const { house, host } = hostOf(fakeHouse())
    house.start()
    await settle()
    const page = await host.request<HistoryPage>('history', { channel: 'obra', limit: 50 })
    assert.equal(page.last, 8)
    assert.equal(page.more, false)
    assert.deepEqual(page.lines.map(l => l.seq), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal(page.channel.name, 'obra')
    assert.equal(page.reactions?.[0]?.seq, 3)
    assert.match(page.lines[6]!.body, /<script>alert\(1\)<\/script>/, 'the text is carried as it is: the view writes it as text')
  })

  test('an answer the house cut by size is completed with the cursor it gave', async () => {
    const line = (seq: number): PageLine => ({ seq, at: new Date(seq * 1000).toISOString(), kind: 'message', from: { id: 'a', name: 'a', role: 'member' }, body: `fala ${seq}` })
    const all = Array.from({ length: 120 }, (_, i) => line(i + 1))
    const asked: Array<number | undefined> = []
    const source: RemoteSource = {
      tree: () => fakeHouse().tree(),
      marks: async () => ({ channels: [], more: 0, moderator: { name: '' } }),
      // The house gives at most 20 lines per answer here (as if the page were too big), with the cursor of what is left.
      page: async (_channel, before): Promise<PageAnswer> => {
        asked.push(before)
        const upTo = before === undefined ? all : all.filter(l => l.seq < before)
        const lines = upTo.slice(-20)
        const first = lines[0]!.seq
        return { channel: { id: 'c', name: 'c', title: 'c' }, lines, reactions: [], polls: [], last: 120, members: [], moderator: { name: '' }, ...(first > 1 ? { before: first } : {}) }
      },
      onNotice: () => ({ dispose: () => {} }),
    }
    const { host } = hostOf(source)
    const newest = await host.request<HistoryPage>('history', { channel: 'c', limit: 50 })
    assert.deepEqual(asked, [undefined, 101, 81])
    assert.equal(newest.lines.length, 60)
    assert.equal(newest.lines[0]!.seq, 61)
    assert.equal(newest.more, true)
    // The view's older page: the lines before its cursor, whole too.
    asked.length = 0
    const older = await host.request<HistoryPage>('history', { channel: 'c', before: 71, limit: 50 })
    assert.equal(older.lines[older.lines.length - 1]!.seq, 70)
    assert.ok(older.lines[0]!.seq <= 21)
    assert.deepEqual(asked.slice(0, 3), [71, 51, 31])
  })

  test('users: the lines and the members say who each is, the person stays out of the counts, and a card is only read', async () => {
    const src = fakeHouse()
    const asked: unknown[] = []
    let says = true
    const users: RemoteSource = {
      ...src,
      page: async (c, b) => {
        const a = await src.page(c, b)
        if (!says) return a
        return { ...a, lines: a.lines.map(l => ({ ...l, from: { ...l.from, type: 'agent' as const, userId: l.from.id } })), members: [{ id: 'user', name: 'Guga', type: 'human', userId: 'pessoa' }, ...a.members] }
      },
      card: async user => {
        asked.push(user)
        if (user === 'ninguem') throw new SourceRefused('not-found')
        return { user: { type: 'human', id: 'pessoa', name: 'Guga' }, card: { bio: 'oi' } }
      },
    }
    const { house, host } = hostOf(users)
    assert.deepEqual([host.users!.save, host.users!.freeze], [undefined, undefined])
    says = false
    await host.request<HistoryPage>('history', { channel: 'obra' })
    await assert.rejects(host.users!.card())
    assert.deepEqual(asked, [], 'a house that never said who the users are is not asked')
    says = true
    const page = await host.request<HistoryPage>('history', { channel: 'obra' })
    for (const l of page.lines) assert.deepEqual([l.from.type, l.from.id], ['agent', l.from.seat])
    assert.deepEqual((await host.request<MembersAnswer>('members', { channel: 'obra' })).members.map(m => m.id).includes('user'), false)
    assert.equal(house.membersOf('obra')!.some(m => m.id === 'user'), false, 'no gesture reaches the person')
    assert.equal((await host.users!.card()).user.id, 'pessoa')
    await assert.rejects(host.users!.card('ninguem'), (e: unknown) => (e as { code?: string }).code === 'bad-request')
    assert.equal(host.users!.picture!('https://exemplo.com/a.png'), undefined, 'an address is asked of nobody')
    assert.match(host.users!.picture!('data:image/png;base64,AAAA')!, /^blob:/)
  })

  test('where the person stands and who owns it: the newest page over the tree, until a tree asked after it', async () => {
    const src = fakeHouse()
    let says: Partial<PageAnswer['channel']> = {}
    let treeSays: object = {}
    const { house, host } = hostOf({
      ...src,
      tree: async () => {
        const t = await src.tree()
        return { ...t, input: { ...t.input, channels: t.input.channels.map(c => (c.id === 'obra' ? { ...c, ...treeSays } : c)) } }
      },
      page: async (c, b) => { const a = await src.page(c, b); return { ...a, channel: { ...a.channel, ...says } } },
    })
    const read = async () => (await host.request<HistoryPage>('history', { channel: 'obra' })).channel
    const owner = { kind: 'agent' as const, id: 'a1', name: 'Alma' }
    treeSays = { person: { state: 'muted' } }
    house.start()
    await settle()
    // The page is newer than the tree held: she has her voice again, and the room is the agent's.
    says = { owner, createdAt: '2026-01-01T00:00:00.000Z' }
    const after = await read()
    assert.deepEqual([after.person, after.owner], [undefined, owner])
    // A tree asked after that page wins over it.
    house.dispose()
    house.start()
    await settle()
    const listed = (await host.request<MembersAnswer>('members', { channel: 'obra' })).channel
    assert.deepEqual([listed.person, listed.owner], [{ state: 'muted' }, { kind: 'user' }])
  })

  test('a channel nobody listed has no owner said, until a page brings it', async () => {
    const src = fakeHouse()
    let says: Partial<PageAnswer['channel']> = {}
    const { host } = hostOf({ ...src, page: async (c, b) => { const a = await src.page(c, b); return { ...a, channel: { ...a.channel, ...says } } } })
    const read = async () => (await host.request<HistoryPage>('history', { channel: 'obra' })).channel
    assert.equal((await read()).createdAt, '', 'an old house')
    says = { owner: { kind: 'user' }, createdAt: '2026-01-01T00:00:00.000Z' }
    assert.equal((await read()).createdAt, '2026-01-01T00:00:00.000Z')
  })

  test('`members`: who is in the channel now, as its page says; the lines and the members of a mount share one reading', async () => {
    const src = fakeHouse()
    const pages: string[] = []
    const counted: RemoteSource = { ...src, page: (c, b) => { pages.push(`${c}:${b ?? ''}`); return src.page(c, b) } }
    const { house, host } = hostOf(counted)
    house.start()
    await settle()
    // A channel never read: its page is read for it.
    const a = await host.request<MembersAnswer>('members', { channel: 'migra' })
    assert.deepEqual(a.members.map(m => [m.name, m.muted]), [['migra', false], ['revisor', true]])
    assert.equal(a.channel.id, 'migra')
    assert.deepEqual(pages, ['migra:'])
    // Read again: what the last page said, nothing asked.
    await host.request<MembersAnswer>('members', { channel: 'migra' })
    assert.deepEqual(pages, ['migra:'])
    // The view's mount asks the lines and the members together: one page.
    pages.length = 0
    const [, b] = await Promise.all([host.request<HistoryPage>('history', { channel: 'obra' }), host.request<MembersAnswer>('members', { channel: 'obra' })])
    assert.deepEqual(b.members.map(m => m.name), ['conferente', 'bancada'])
    assert.deepEqual(pages, ['obra:'])
  })

  test('"para você" is by the person\'s name as the house says it; an old house leaves the default', async () => {
    const { house, host } = hostOf(fakeHouse())
    assert.equal(host.moderatorName(), undefined)
    house.start()
    await settle()
    assert.equal(host.moderatorName(), 'usuário')
    const src = fakeHouse()
    const old = hostOf({ ...src, marks: async () => ({ ...(await src.marks()), moderator: { name: '' } }), page: async (c, b) => ({ ...(await src.page(c, b)), moderator: { name: '' } }) })
    old.house.start()
    await settle()
    await old.host.request<HistoryPage>('history', { channel: 'obra' })
    assert.equal(old.host.moderatorName(), undefined)
  })

  test('reading only: every other request is refused, seeing marks nothing, an agent\'s name opens the reading card', async () => {
    const { house, host, quick } = hostOf(fakeHouse())
    house.start()
    await settle()
    assert.equal(host.readOnly, true)
    for (const name of ['say', 'react', 'vote', 'poll', 'seen', 'close']) await assert.rejects(host.request(name, { channel: 'obra' }))
    await assert.rejects(host.ask({ title: 't', message: 'm', choices: [] } as never))
    assert.equal(await host.run('channels.close', { channel: 'obra' }), undefined)
    host.marks.viewed('extra', 99)
    host.marks.attended('extra', 3)
    assert.deepEqual(host.marks.of('extra'), { unread: 1, toMe: 1, seen: 2, firstToMe: 3 })
    assert.deepEqual(host.marks.of('nope'), { unread: 0, toMe: 0, seen: 0 })
    assert.deepEqual(host.marks.asksOf('extra'), [])
    host.peek('p6')
    assert.deepEqual(quick, ['p6'])
    assert.deepEqual(host.agent('p1'), { kind: 'claude' })
    assert.equal(host.agent('nobody'), undefined)
    // A file is asked by its reference to a line (step 4.3); a name or a path is nothing the house is asked for.
    assert.deepEqual(await host.files.look(['a.png']), [{ path: 'a.png', missing: false }])
    assert.equal(host.attachTalk, false, 'a device that only reads attaches nothing')
  })

  test('a device that converses: the four gestures and "seen" go to its talker, managing is still refused, a page confirms', async () => {
    const house = new RemoteHouse(fakeHouse())
    const did: unknown[][] = []
    const talk: RemoteTalk = {
      say: async (...a) => { did.push(['say', ...a]) },
      react: async (...a) => { did.push(['react', ...a]); return { changed: true } },
      vote: async (...a) => { did.push(['vote', ...a]); return { poll: undefined } },
      poll: async (...a) => { did.push(['poll', ...a]); return { seq: 1 } },
      seen: (...a) => { did.push(['seen', ...a]) },
      confirmed: (...a) => { did.push(['confirmed', ...a]) },
    }
    const menus: number[] = []
    const host = remoteChannelHost(house, { quick: () => {}, menu: x => menus.push(x) }, talk)
    house.start()
    await settle()
    assert.deepEqual([host.readOnly, host.talkOnly], [false, true])
    await host.request('say', { channel: 'obra', text: 'oi', to: ['conferente', 3] })
    assert.deepEqual(await host.request('react', { channel: 'obra', seq: 4, reaction: 'agree', remove: true }), { changed: true })
    await host.request('vote', { channel: 'obra', poll: 6, vote: 2, reason: 'não' })
    await host.request('poll', { channel: 'obra', question: 'Sobe?', options: ['a', 'b'], to: ['p1', 'user'], timeoutMs: 600_000 })
    host.marks.viewed('obra', 12)
    for (const name of ['close', 'reopen', 'mute', 'join', 'poll-close', 'seen']) await assert.rejects(host.request(name, { channel: 'obra' }), `${name} is not a gesture of this device`)
    await host.request<HistoryPage>('history', { channel: 'obra' })
    host.menu(5, 6, [])
    assert.deepEqual(did.slice(0, 5), [
      ['say', 'obra', 'oi', ['conferente'], []],
      ['react', 'obra', 4, 'agree', true],
      ['vote', 'obra', 6, 2, 'não'],
      ['poll', 'obra', { question: 'Sobe?', options: ['a', 'b'], to: ['p1', 'user'], timeoutMs: 600_000 }],
      ['seen', 'obra', 12],
    ])
    assert.equal(did[5]![0], 'confirmed', 'the newest page confirms what landed up to its last line')
    assert.deepEqual(menus, [5])
  })

  test('the `stale` event of the view is the house\'s thin notice', async () => {
    const src = fakeHouse()
    const { house, host } = hostOf(src)
    const heard: string[] = []
    const sub = host.onEvent<{ channelId: string }>('stale', ev => heard.push(ev.channelId))
    // The four events of the app's daemon never come from afar.
    for (const name of ['line', 'channel', 'reaction', 'poll']) host.onEvent(name, () => assert.fail(`${name} must not come`))
    house.start()
    await settle()
    src.notify({ what: 'channels', channels: ['extra'] } satisfies RemoteNotice)
    await settle()
    assert.deepEqual(heard, ['extra'])
    sub.dispose()
    src.notify({ what: 'channels', channels: ['extra'] })
    await settle()
    assert.deepEqual(heard, ['extra'])
  })
})

describe('the Regency\'s host over the house', () => {
  test('reading only: the acts ask nothing of the house; a pane or an agent shows its card', async () => {
    const house = new RemoteHouse(fakeHouse())
    const opened: string[] = []
    const host = remoteRegencyHost(house, { ...parts, quick: { ...parts.quick, open: t => opened.push(`${t.kind}:${t.id}`) } })
    house.start()
    await settle()
    assert.equal(host.readOnly, true)
    host.go({ kind: 'pane', id: 'p6' })
    host.go({ kind: 'desk', id: 'desk-obra' })
    host.talk({ kind: 'agent', id: 'p1' })
    assert.deepEqual(opened, ['pane:p6', 'agent:p1'])
    let restored = 0
    host.create({}, () => { restored++ })
    assert.equal(restored, 1, '"+ Novo" opens nothing and gives the keyboard back')
    assert.deepEqual(host.lines('p6'), ['Esperando você', 'Pergunta se aplica a migração 0042'])
    assert.equal(sealSays(host.lines('p6')), 'Pergunta se aplica a migração 0042', 'the core\'s "waiting" is not what it does')
    assert.equal(host.lines('p5'), undefined, 'no line, no seal')
    assert.deepEqual(host.identity('p1'), { kind: 'claude', name: 'conferente', seed: 'p1', emblem: undefined })
    assert.equal(host.identity('p4'), undefined)
    assert.equal(await host.pickChannel(), 'extra', 'the channel that calls the person first')
    assert.deepEqual(host.openChannels().map(c => c.id), ['obra', 'extra', 'migra'])
    assert.equal(host.system.model().dot.show, false)
    assert.deepEqual(await host.system.proc('stop', 'x'), { refusal: 'Daqui você só acompanha.' })
  })

  test('the seal says nothing once the app closed; an agent\'s channels are the marks that name it', async () => {
    const house = new RemoteHouse(fakeHouse({ appClosed: true }))
    const host = remoteRegencyHost(house, parts)
    house.start()
    await settle()
    assert.equal(host.lines('p6'), undefined, 'a closed app\'s tree says what the agent WAS doing')
    assert.deepEqual(house.channelsOf('p2').map(c => c.channel), ['obra', 'extra'])
    assert.deepEqual(house.channelsOf('p6').map(c => c.channel), ['migra'])
    assert.deepEqual(house.channelsOf('p4'), [])
    assert.equal(sealSays(['Esperando você']), undefined)
    assert.equal(sealSays(undefined), undefined)
  })

  test('an emblem whose colour is not one of the 12 hues is not an emblem', () => {
    assert.deepEqual(emblemOf({ id: 'a', kind: 'claude', name: 'a', emblem: { name: 'Rev', color: 'purple', icon: 'wrench' } }), { name: 'Rev', color: 'purple', icon: 'wrench' })
    assert.equal(emblemOf({ id: 'a', kind: 'claude', name: 'a', emblem: { name: 'x', color: 'red;background:url(x)', icon: 'wrench' } }), undefined)
    assert.equal(emblemOf({ id: 'a', kind: 'claude', name: 'a' }), undefined)
    assert.equal(emblemOf(undefined), undefined)
  })

  test('an agent is drawn with the hue it wears: the published one wins, the emblem comes along, no hue stays absent', () => {
    assert.deepEqual(
      identityInputOf({ id: 'a', kind: 'codex', name: 'Rev', hue: 200, emblem: { name: 'Rev', color: 'purple', icon: 'wrench' } }),
      { kind: 'codex', name: 'Rev', seed: 'a', emblem: { name: 'Rev', color: 'purple', icon: 'wrench' }, hue: 200 },
    )
    assert.equal('hue' in identityInputOf({ id: 'a', kind: 'claude', name: 'a' }), false)
  })

  test("a picker's rows wear the hue of the agent (the bound one), and the tree's facts say each pane's state", () => {
    const bound = wearHues([{ value: 'x', hue: 1 }, { value: 'y' }])
    assert.equal(bound[1]!.hue, undefined, 'a row with no hue (no letter) is left alone')
    assert.equal(typeof bound[0]!.hue, 'number')
    const facts = paneFactsOf({ desks: { desks: [{ id: 'd', name: 'D', color: 'blue', kind: 'queue', asleep: false, panes: [{ id: 'p', type: 'agent', icon: 'claude', title: 'P', busy: true }] }] } })
    assert.equal(facts.get('p')?.busy, true)
  })
})
