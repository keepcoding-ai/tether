// The channel's view over a conversation of two (extensions/channels/renderer/pair-host.ts, the Direto's one chat): a fake source
// becomes a channel of the host (lines with `seq = pos`, the person's speech to the source with a quote as `> …`, the pair as the
// members, the card and the degraded state as `pair`), and the real view on the stand-in page (support/channel-dom.ts) draws it
// with the channel's classes: the person on the right, no members, reactions, polls or "#", a line that grows rebuilt alone.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { lineOfPair, pairHost, PAIR_SHAPE, quotedText, type PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import type { PairCard, PairLine, PairPage, PairSource } from '../../extensions/channels/renderer/pair.ts'
import type { HistoryPage } from '../../extensions/channels/renderer/view-model.ts'
import type { FileSource } from '../../extensions/channels/attachments.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const place: PairPlace = {
  files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) as never },
  follow() {}, linkMenu() {}, menu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
  ask: async () => ({}) as never, run: async () => undefined, peek() {},
}

interface Fake extends PairSource {
  said: string[]
  saidFiles: Array<readonly FileSource[] | undefined>
  refuse?: string
  closed: number
  lines(ls: PairLine[]): void
  reset(degraded: boolean): void
  setCard(c: PairCard | undefined): void
  answered: string[]
}

function fakeSource(page: PairPage, o: { degraded?: boolean } = {}): Fake {
  const lineLs = new Set<(l: PairLine[]) => void>()
  const resetLs = new Set<(d: boolean) => void>()
  const cardLs = new Set<() => void>()
  let card: PairCard | undefined
  const f: Fake = {
    id: 'direct:a1', other: { id: 'a1', name: () => 'ana' },
    said: [], saidFiles: [], closed: 0, answered: [],
    open: async () => ({ degraded: o.degraded === true }),
    newest: async () => page,
    before: async () => ({ lines: [], more: false }),
    say: async (text, files) => { if (f.refuse) throw new Error(f.refuse); f.said.push(text); f.saidFiles.push(files) },
    onLines: l => { lineLs.add(l); return { dispose: () => { lineLs.delete(l) } } },
    onReset: l => { resetLs.add(l); return { dispose: () => { resetLs.delete(l) } } },
    card: {
      now: () => card,
      onDidChange: l => { cardLs.add(l); return { dispose: () => { cardLs.delete(l) } } },
      answer: async choice => { f.answered.push(choice); card = undefined; for (const l of cardLs) l(); return undefined },
    },
    back: { label: 'Ver terminal', run() {} },
    close: () => { f.closed++ },
    lines: ls => { for (const l of lineLs) l(ls) },
    reset: d => { for (const l of resetLs) l(d) },
    setCard: c => { card = c; for (const l of cardLs) l() },
  }
  return f
}

const AT = '2026-12-15T10:00:00.000Z'
const PAGE: PairPage = {
  epoch: 'e1', more: true,
  lines: [
    { pos: 1024, id: 'u1', who: 'me', text: 'oi', at: AT },
    { pos: 2048, id: 'a1', who: 'them', text: 'olá **você**', at: AT },
    { pos: 2049, id: 'x1', who: 'activity', text: 'Leu arquivo', detail: 'Read C:/obra/a.ts', at: AT },
    { pos: 4096, id: 'q1', who: 'them', text: 'Posso seguir?', ask: true, at: AT },
  ],
}
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

describe('pairHost: a conversation of two as a channel', () => {
  test('the lines: seq is pos, the person is the moderator, an ask is "para você", an activity is a notice with its detail', () => {
    const other = { id: 'a1', name: 'ana' }
    assert.deepEqual(lineOfPair(PAGE.lines[0]!, other, 'Guga'), { seq: 1024, at: AT, kind: 'message', from: { seat: 'user', id: 'user', name: 'Guga', role: 'moderator' }, body: 'oi' })
    assert.deepEqual(lineOfPair(PAGE.lines[3]!, other, 'Guga').to, ['Guga'])
    const act = lineOfPair(PAGE.lines[2]!, other, 'Guga')
    assert.equal(act.kind, 'notice')
    assert.equal(act.event?.type, 'activity')
    assert.equal(act.detail, 'Read C:/obra/a.ts')
    assert.equal(lineOfPair({ pos: 7, id: 'z', who: 'them', text: 't' }, other, 'Guga').at, '', 'no time: an empty one')
  })

  test('a quote goes before the text as markdown', () => {
    assert.equal(quotedText('sim', 'linha 1\nlinha 2'), '> linha 1\n> linha 2\n\nsim')
    assert.equal(quotedText('sim', '  '), 'sim')
    assert.equal(quotedText('sim', undefined), 'sim')
  })

  test('history, members and say go to the source; a refusal keeps its words; the shape turns off what a pair has not', async () => {
    const { host, add } = pairHost(place)
    assert.deepEqual(host.shape, PAIR_SHAPE)
    assert.equal(host.talkOnly, true, 'it manages nothing')
    const src = fakeSource(PAGE)
    const d = add(src)
    assert.deepEqual(host.channels().map(c => [c.id, c.name]), [['direct:a1', 'ana']])
    const h = await host.request<HistoryPage & { epoch?: string }>('history', { channel: 'direct:a1', limit: 50 })
    assert.deepEqual(h.lines.map(l => l.seq), [1024, 2048, 2049, 4096])
    assert.equal(h.last, 4096)
    assert.equal(h.more, true)
    assert.equal(h.epoch, 'e1')
    const m = await host.request<{ members: Array<{ id: string; name: string }> }>('members', { channel: 'direct:a1' })
    assert.deepEqual(m.members.map(x => [x.id, x.name]), [['a1', 'ana']])
    await host.request('say', { channel: 'direct:a1', text: 'sim', quote: 'Posso seguir?' })
    assert.deepEqual(src.said, ['> Posso seguir?\n\nsim'])
    src.refuse = 'O agente está recebendo outra mensagem agora; tente enviar de novo.'
    await assert.rejects(host.request('say', { channel: 'direct:a1', text: 'de novo' }), (e: Error & { refusal?: boolean }) => e.refusal === true && e.message === src.refuse)
    await assert.rejects(host.request('history', { channel: 'direct:zz' }), /não está aberta/)
    d.dispose()
    assert.equal(src.closed, 1, 'disposing closes the conversation')
    assert.deepEqual(host.channels(), [])
  })

  test('lines and resets become the view\'s events; a card waiting is never "pensando"', async () => {
    let busy = true
    const { host, add } = pairHost({ ...place, busy: { is: () => busy, onDidChange: () => ({ dispose() {} }) } })
    const src = fakeSource(PAGE)
    add(src)
    const lines: Array<{ channelId: string; line: { seq: number } }> = []
    const resets: string[] = []
    host.onEvent<{ channelId: string; line: { seq: number } }>('line', ev => lines.push(ev))
    host.onEvent<{ channelId: string }>('reset', ev => resets.push(ev.channelId))
    src.lines([{ pos: 5120, id: 'n', who: 'them', text: 'feito' }])
    assert.deepEqual(lines.map(l => [l.channelId, l.line.seq]), [['direct:a1', 5120]])
    src.reset(false)
    assert.deepEqual(resets, ['direct:a1'])
    assert.equal(host.busy!.is('a1'), true, 'the place says it works')
    src.setCard({ id: 'q-1', kind: 'O agente pede permissão', title: 'Rodar npm test?', options: [{ id: 'y', label: 'Sim' }] })
    assert.equal(host.busy!.is('a1'), false, 'the card is the person\'s turn')
    assert.equal(host.pair!.card('direct:a1')?.title, 'Rodar npm test?')
    busy = false
  })

  test('files go to the source only where the host attaches (the PC); elsewhere there is no clip and none go', async () => {
    const files: FileSource[] = [{ path: 'C:/home/channels/.staging/p.png', name: 'Captura de tela.png' }]
    const pc = pairHost(place, { attach: true })
    assert.equal(pc.host.attachTalk, true, 'the box has the clip')
    const src = fakeSource(PAGE)
    pc.add(src)
    await pc.host.request('say', { channel: 'direct:a1', text: 'veja [imagem 1]', files })
    assert.deepEqual([src.said.at(-1), src.saidFiles.at(-1)], ['veja [imagem 1]', files])
    const phone = pairHost(place)
    assert.equal(phone.host.attachTalk, undefined, 'no clip')
    const other = fakeSource(PAGE)
    phone.add(other)
    await phone.host.request('say', { channel: 'direct:a1', text: 'oi', files })
    assert.deepEqual(other.saidFiles, [undefined])
  })

  test('a degraded conversation reads nothing and says why', async () => {
    const { host, add } = pairHost(place)
    add(fakeSource(PAGE, { degraded: true }))
    const h = await host.request<HistoryPage>('history', { channel: 'direct:a1' })
    assert.deepEqual(h.lines, [])
    assert.match(host.pair!.degraded('direct:a1') ?? '', /não pode ser lida/)
  })
})

describe('pairHost: the channel\'s view draws it', () => {
  let createPairMount: (p: PairPlace) => { mount(where: FakeElement, s: PairSource): { element: FakeElement; snapshot(): { rows: Array<{ kind: string; text: string; mine?: boolean }>; built: number } | undefined; dispose(): void }; dispose(): void }
  before(async () => { ({ createPairMount } = await loadView<{ createPairMount: typeof createPairMount }>('extensions/channels/renderer/pair-mount.ts')) })

  test('the person on the right, the agent on the left, nothing of a channel\'s members, a grown line rebuilt alone, the card answered', async () => {
    page.body.replaceChildren()
    const pairs = createPairMount(place)
    const src = fakeSource(PAGE)
    const where = new FakeElement('div')
    page.body.append(where)
    const view = pairs.mount(where, src)
    await tick(); await tick()
    const pane = view.element
    const msgs = pane.querySelectorAll('.ch-msg')
    assert.equal(msgs.length, 3, 'three speeches (the activity is a system line)')
    assert.ok(msgs[0]!.classList.contains('ch-me') && msgs[0]!.classList.contains('mod'), 'the person on the right')
    assert.ok(!msgs[1]!.classList.contains('ch-me'), 'the agent on the left')
    assert.ok(msgs[2]!.classList.contains('to-me'), 'an ask is "para você"')
    const act = pane.querySelector('.ch-sys[data-glyph="activity"]')
    assert.equal(act?.getAttribute('title') ?? (act as unknown as { title?: string })?.title, 'Read C:/obra/a.ts')
    assert.equal(pane.querySelectorAll('.ch-rx, .ch-readers, .ch-pollbtn').length, 0, 'no reactions, readers or poll')
    assert.equal(pane.querySelectorAll('.ch-dest').length, 0, 'no "para todos" or "para você": a conversation of two has no addressee')
    assert.equal(pane.querySelector('.ch-name-title')?.textContent, 'ana', 'the header is the other one\'s name, with no "#"')
    assert.equal((pane.querySelector('.ch-field') as unknown as { placeholder: string }).placeholder, 'Escreva para ana…')
    assert.equal(pane.querySelector('.ch-field')?.getAttribute('aria-label'), 'Mensagem para ana')
    assert.equal(pane.querySelector('.ch-dsel')?.hidden, true, 'the box does not offer recipients')
    assert.equal(pane.querySelector('.ch-count'), null, 'no members count in the header')
    assert.equal(pane.querySelector('.ch-pair-back')?.textContent, 'Ver terminal')

    const built = view.snapshot()!.built
    src.lines([{ pos: 4096, id: 'q1', who: 'them', text: 'Posso seguir? Já testei.', ask: true, at: AT }])
    assert.equal(view.snapshot()!.built - built, 1, 'a grown line builds its own row only')
    assert.match(pane.querySelectorAll('.ch-msg')[2]!.textContent, /Já testei/)
    src.lines([{ pos: 6144, id: 'n2', who: 'me', text: 'ok', at: AT }])
    assert.equal(view.snapshot()!.built - built, 2, 'a new line builds its own row only')
    assert.equal(pane.querySelectorAll('.ch-msg').length, 4)

    src.setCard({ id: 'q-2', kind: 'O agente pergunta', title: 'Qual cor?', options: [{ id: '1', label: 'Verde' }, { id: '2', label: 'Azul' }] })
    const card = pane.querySelector('.ch-pcard')!
    assert.equal(card.hidden, false)
    assert.match(card.textContent, /Qual cor\?/)
    card.querySelectorAll('.ch-pcard-opt').find(b => b.textContent === 'Verde')!.click()
    await tick()
    assert.deepEqual(src.answered, ['1'])
    assert.equal(pane.querySelector('.ch-pcard')!.hidden, true, 'answered: the card goes')

    view.dispose()
    assert.equal(src.closed, 1)
    pairs.dispose()
  })

  test('the agent\'s settings are one pill under the box, at its left; its card sets them; a refusal goes to the box\'s error line; none without controls', async () => {
    page.body.replaceChildren()
    const pairs = createPairMount(place)
    const sets: Array<[string, string | boolean]> = []
    const src = fakeSource(PAGE)
    ;(src as { controls?: PairSource['controls'] }).controls = {
      read: async () => [{ id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus', tone: 'strong' }, { value: 'sonnet', label: 'Sonnet' }], value: 'opus', display: 'Opus 5.5' }, { id: 'fast', label: 'Rápido', kind: 'toggle', mark: '⚡', value: false }],
      set: async (id, value) => { sets.push([id, value]); return { state: 'unsent' } },
    }
    const where = new FakeElement('div')
    page.body.append(where)
    const view = pairs.mount(where, src)
    await tick(); await tick(); await tick()
    const pane = view.element
    const foot = pane.querySelector('.ch-say-foot')!
    assert.ok(foot, 'the line under the box')
    assert.equal(foot.hidden, false)
    assert.ok(foot.firstElementChild?.classList.contains('ch-ctls'), 'the settings at its left')
    assert.equal(foot.querySelector('.ch-say-keys'), null, 'no keys hint')
    const pill = foot.querySelector('.ch-ctl-pill')!
    assert.deepEqual(pill.querySelectorAll('.ch-ctl-w').map(w => w.textContent), ['Opus 5.5'])
    pill.click()
    assert.equal(foot.querySelector('.ch-ctl-card')!.hidden, false, 'the card opens')
    foot.querySelector('.ch-ctl-tog[data-control="fast"]')!.click()
    await tick(); await tick()
    assert.deepEqual(sets, [['fast', true]])
    const error = pane.querySelector('.ch-say-error')!
    assert.equal(error.hidden, true, 'the card is open: the refusal is only in the card')
    assert.equal(foot.querySelector('.ch-ctl-err')!.textContent, 'Rápido: não chegou ao agente.')
    view.dispose()

    const plain = pairs.mount(where, fakeSource(PAGE))
    await tick(); await tick()
    assert.equal(plain.element.querySelector('.ch-ctls'), null, 'a source without controls: no pill')
    plain.dispose()
    pairs.dispose()
  })

  test('at most 150 lines while it reads the end: past it the oldest go, and the top brings the older page back', async () => {
    page.body.replaceChildren()
    const pairs = createPairMount(place)
    const all: PairLine[] = Array.from({ length: 300 }, (_, i) => ({ pos: (i + 1) * 1024, id: `l${i + 1}`, who: i % 2 === 0 ? 'me' as const : 'them' as const, text: `linha ${i + 1}`, at: AT }))
    const src = fakeSource({ lines: all.slice(-150), more: true, epoch: 'e1' })
    const asked: number[] = []
    src.before = async (pos, limit) => {
      asked.push(pos)
      const older = all.filter(l => l.pos < pos)
      return { lines: older.slice(-limit), more: older.length > limit }
    }
    const where = new FakeElement('div')
    page.body.append(where)
    const view = pairs.mount(where, src)
    await tick(); await tick()
    const pane = view.element
    const texts = (): string[] => pane.querySelectorAll('.ch-msg').map(e => e.textContent)
    assert.equal(pane.querySelectorAll('.ch-msg').length, 150, 'the newest page whole: 150')

    let n = 300
    src.lines([{ pos: (++n) * 1024, id: `l${n}`, who: 'them', text: `linha ${n}`, at: AT }])
    assert.equal(pane.querySelectorAll('.ch-msg').length, 100, 'past 150 the oldest go, a step at a time')
    assert.match(texts().at(-1)!, /linha 301/)
    assert.match(texts()[0]!, /linha 202\b/)
    const built = view.snapshot()!.built
    src.lines([{ pos: (++n) * 1024, id: `l${n}`, who: 'me', text: `linha ${n}`, at: AT }])
    assert.equal(view.snapshot()!.built - built, 1, 'under the bound a new line builds its own row only')
    for (let i = 0; i < 60; i++) src.lines([{ pos: (++n) * 1024, id: `l${n}`, who: 'them', text: `linha ${n}`, at: AT }])
    assert.ok(pane.querySelectorAll('.ch-msg').length <= 150, 'never more than 150 at the end')

    const first = Number(pane.querySelectorAll('.ch-msg')[0]!.dataset.seq)
    pane.querySelector('.ch-older')!.click()
    await tick(); await tick()
    assert.equal(asked.at(-1), first, 'the older page is asked from the first line held')
    assert.equal(Number(pane.querySelectorAll('.ch-msg')[0]!.dataset.seq), first - 50 * 1024, 'the older page comes back on top')
    view.dispose()
    pairs.dispose()
  })

  test("the conversation's own words in place of the channel's: loading, start, nothing yet, the failure and each speech's full time", async () => {
    const words = {
      loading: 'Carregando a conversa…', start: 'Início da conversa', empty: 'Nada ainda nesta conversa.',
      failed: (m: string) => `Não foi possível abrir o Direto: ${m}`, when: (at: string) => `quando ${at}`,
    }
    const draw = async (src: Fake): Promise<{ pane: FakeElement; done(): void }> => {
      page.body.replaceChildren()
      const pairs = createPairMount(place)
      const where = new FakeElement('div')
      page.body.append(where)
      const view = pairs.mount(where, src)
      return { pane: view.element, done: () => { view.dispose(); pairs.dispose() } }
    }
    // Loading: the first page has not come.
    let release!: () => void
    const slow = Object.assign(fakeSource({ ...PAGE, more: false }), { words })
    const newest = slow.newest
    slow.newest = limit => new Promise<PairPage>(r => { release = () => { void newest(limit).then(r) } })
    const a = await draw(slow)
    await tick()
    assert.equal(a.pane.querySelector('.ch-msgs .ch-empty')?.textContent, 'Carregando a conversa…')
    release(); await tick(); await tick(); await tick()
    // The start held: said above the first speech; every speech has its full time.
    assert.equal(a.pane.querySelector('.ch-start')?.textContent, 'Início da conversa')
    assert.equal(a.pane.querySelector('.ch-msgs')!.children.findIndex(e => e.classList.contains('ch-start')), 0, 'above the first speech')
    for (const m of a.pane.querySelectorAll('.ch-msg')) assert.equal((m as unknown as { title?: string }).title, `quando ${AT}`)
    a.done()
    // More above: no start yet.
    const b = await draw(Object.assign(fakeSource(PAGE), { words }))
    await tick(); await tick()
    assert.equal(b.pane.querySelector('.ch-start'), null, 'the start is not held yet')
    b.done()
    // Nothing said yet: one line, the conversation's.
    const c = await draw(Object.assign(fakeSource({ lines: [], more: false }), { words }))
    await tick(); await tick()
    assert.equal(c.pane.querySelector('.ch-msgs .ch-empty')?.textContent, 'Nada ainda nesta conversa.')
    c.done()
    // The first page refused: the conversation's words with the reason.
    const failing = Object.assign(fakeSource(PAGE), { words })
    failing.newest = async () => { throw new Error('tetherd fora') }
    const d = await draw(failing)
    await tick(); await tick()
    assert.match(d.pane.querySelector('.ch-msgs .ch-empty p.t')?.textContent ?? '', /^Não foi possível abrir o Direto: tetherd fora$/)
    d.done()
    // Without words: the channel's own.
    const e = await draw(fakeSource({ lines: [], more: false }))
    await tick(); await tick()
    assert.match(e.pane.querySelector('.ch-msgs .ch-empty')?.textContent ?? '', /Ninguém falou ainda/)
    e.done()
  })
})
