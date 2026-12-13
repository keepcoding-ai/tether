// What an effort's pane would lose if it went away (extensions/efforts/renderer/effort-work.ts), each instance by itself: every
// field, what is in progress, the saving on blur and the channel beside it. The real pane, and the real channel's view, run on
// a stand-in page (support/effort-dom.ts). Read as the core reads it (app/renderer/pane-work.ts).
//
// The stand-in page fires no blur of its own: whether Chromium fires one when a focused field is taken out is not proven, so
// the tests fire it by hand.
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { captureWork, readPending, restoreWork, suspendWork, workOf, type PaneWork, type PendingItem } from '../../app/renderer/pane-work.ts'
import { bodyTyped } from '../../extensions/efforts/renderer/body-rules.ts'
import { textTyped } from '../../extensions/efforts/renderer/effort-rules.ts'
import { ChannelSeat, EffortWork, type Part, type WorkSection } from '../../extensions/efforts/renderer/effort-work.ts'
import { loadChannelViews } from './support/channel-dom.ts'
import { at, attachment, decision, effort, EFFORT, FakeDaemon, FakeElement, loadEffortPane, model, page, settle, type, type EffortModule, type Pane } from './support/effort-dom.ts'
import { neverLost, noGap } from './support/gap-rig.ts'

const SECRET = 'segredo-do-texto'
const ANSWERED = { answer: 'não', answeredAt: '2026-01-02T00:00:00.000Z' }
const CODE = { repo: { place: 'home', rel: 'projetos/obra' }, branch: 'agent/um', delivery: 'develop' }

interface Channels { mountEmbed(place: FakeElement, id: string, opts: object): { work: PaneWork } }

let mod: EffortModule
let createChannelViews: (host: unknown) => unknown
let channels: Channels
let daemon: FakeDaemon
let channelsOn = true
let look: (paths: string[]) => Promise<unknown[]>
/** What the system's pickers answer, when the test says so. */
let picks: Array<(v: unknown) => void> = []
/** What the pane said through the host's passing notice. */
let toasts: string[] = []

/** The channel's host: it loads, has one member and takes no speech. */
const channelOf = (id: string): object => ({ id, name: id, title: id, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: '' })
const channelHost = {
  request: (name: string, { channel: id }: { channel: string }) => {
    if (name === 'members') return Promise.resolve({ channel: channelOf(id), members: [{ id: 'a1', name: 'ana', muted: false, since: '', by: 'user', alive: true, path: 'inside' }], removed: [] })
    if (name === 'history') return Promise.resolve({ channel: channelOf(id), more: false, last: 0, lines: [], polls: [] })
    return new Promise(() => {})
  },
  onEvent: () => ({ dispose() {} }),
  marks: { of: () => ({ unread: 0, toMe: 0, seen: 0 }), asksOf: () => [], owedOf: () => [], viewed() {}, attended() {}, paneChanged() {}, onDidChange: () => ({ dispose() {} }) },
  channels: () => [channelOf('c_1'), channelOf('c_2')],
  agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => ({ dispose() {} }), moderatorName: () => undefined,
  files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) },
  keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
}

before(async () => {
  mod = await loadEffortPane()
  ;({ createChannelViews } = await loadChannelViews())
  Object.assign(window, {
    tether: {
      ext: {
        invoke: (_ext: string, name: string, arg: string[]) => {
          if (name === 'look') return look(arg)
          return new Promise(resolve => { picks.push(resolve) })
        },
      },
      pathForFile: (f: { path?: string }) => f.path ?? '',
    },
  })
})

const alive = new Set<Pane>()
beforeEach(() => {
  daemon = new FakeDaemon()
  channels = createChannelViews(channelHost) as Channels
  channelsOn = true
  look = async () => []
  picks = []
  toasts = []
  page.body.replaceChildren()
  page.activeElement = null
})
afterEach(() => { for (const p of alive) p.dispose(); alive.clear() })

const host = (): object => ({
  client: daemon.client, agents: () => [], agentState: () => undefined, desks: () => [], onDidChangeWorld: () => ({ dispose() {} }),
  mountChannel: (place: FakeElement, id: string, opts: object) => (channelsOn ? channels.mountEmbed(place, id, opts) : undefined),
  pickFolder: () => new Promise(resolve => { picks.push(resolve) }),
  toast: (text: string) => { toasts.push(text) },
})

/** A pane whose effort has not answered yet when `daemon.loading`. */
const open = async (id = `effort:${EFFORT}`): Promise<Pane> => {
  const pane = new mod.EffortPaneShell(host(), new Set())
  alive.add(pane)
  page.body.append(pane.element)
  pane.init({ params: { effortId: EFFORT }, api: { id, title: '', setTitle() {}, updateParameters() {} }, title: 'Obra' })
  await settle()
  return pane
}
const gone = (pane: Pane): void => { alive.delete(pane); pane.dispose(); pane.element.remove() }

const pending = (pane: Pane): readonly PendingItem[] => {
  const p = readPending('content', pane)
  if (p === 'unknown') throw new Error('the pane did not answer')
  return p
}
const labels = (pane: Pane): string[] => pending(pane).map(i => i.label)
const ids = (pane: Pane): string[] => pending(pane).map(i => i.id)
const fixed = (pane: Pane): string[] => pending(pane).filter(i => !i.movable).map(i => i.label)
const capture = (pane: Pane): unknown => captureWork(workOf('content', pane), pending(pane))?.value
const restore = (pane: Pane, draft: unknown): boolean => restoreWork(workOf('content', pane), draft)
const leave = (pane: Pane): (() => void) => suspendWork(workOf('content', pane))

/** The pane goes and another takes its place, as a move does. */
const moved = async (pane: Pane): Promise<Pane> => {
  const draft = captureWork(workOf('content', pane), readPending('content', pane))
  gone(pane)
  const next = await open()
  if (draft) restoreWork(workOf('content', next), draft.value)
  await settle()
  return next
}

// ---- the fields
const title = (pane: Pane): FakeElement => at(pane, '.ef-ep-title')
const cell = (pane: Pane, key: string): FakeElement => at(pane, `[data-prop="${key}"] .ef-pr-input`)
const openCell = (pane: Pane, key: string): void => at(pane, `[data-prop="${key}"] .ef-pr-view`).click()
const answerOf = (pane: Pane, id: string): string => `[data-decision="${id}"] .ef-ep-free`
const openForm = (pane: Pane, button: string): void => at(pane, button).click()
const backButton = (pane: Pane): FakeElement => pane.element.querySelectorAll('.ef-ep-review .ef-btn').at(-1)!
const field = (key: string): string => `.ef-ep-form [data-field="${key}"]`
const openLabel = (pane: Pane): void => { at(pane, '.ef-pr-addlb').click(); at(pane, '.ef-pop-row[data-key="__new"]').fire('click') }
const labelText = '.ef-led input[maxlength]'
const openRename = (pane: Pane, name = 'a.png'): void => at(pane, `.ef-at-row[data-name="${name}"] .ef-at-act`).click()
const renameInput = (pane: Pane): FakeElement | null => pane.element.querySelector('.ef-at-input')
const openCode = (pane: Pane): void => { if (!pane.element.querySelector('.ef-cd-act')) at(pane, '.ef-cd-line').click(); at(pane, '[data-act="edit"]').click() }
const codeField = (key: string): string => `.ef-cd-edit [data-field="${key}"]`
const addField = (key: string): string => `.ef-cd-form [data-field="${key}"]`
const speech = '.ch-field'
const left = (pane: Pane): FakeElement[] => { const box = at(pane, '.ef-ep-left'); return box.hidden ? [] : box.querySelectorAll('.ef-field') }
const leftTexts = (pane: Pane): string[] => left(pane).map(r => r.querySelector('textarea')?.value ?? '')
const leftButton = (pane: Pane, n: number, text: string): FakeElement => left(pane)[n]!.querySelectorAll('button').find(b => b.textContent === text)!

const full = (): void => {
  daemon.now = {
    ...daemon.now, effort: effort({ status: 'review', code: [CODE], channel: 'c_1' } as never),
    decisions: [decision('d1'), decision('d2', { rev: 3, options: ['sim', 'não'] })], attachments: [attachment('a.png')],
  }
}

/** Each field: how to open it untouched, how to write in it, how to read it, and its words. */
const FIELDS: Array<{ name: string; label: string; open?(p: Pane): void; write(p: Pane, text: string): void; read(p: Pane): string | undefined; back?: string }> = [
  { name: 'title', label: 'título não salvo', write: (p, t) => { type(p, '.ef-ep-title', t) }, read: p => title(p).value, back: 'Obra' },
  ...(['now', 'next', 'link'] as const).map((key, i) => ({
    name: key, label: `${['Agora', 'Próximo', 'Issue'][i]}: não salvo`,
    open: (p: Pane) => { openCell(p, key) },
    write: (p: Pane, t: string) => { type(p, `[data-prop="${key}"] .ef-pr-input`, t) },
    read: (p: Pane) => (cell(p, key).hidden ? undefined : cell(p, key).value),
    back: key === 'now' ? 'medindo' : '',
  })),
  { name: 'body', label: 'texto da frente não salvo', open: p => at(p, '.ef-bd-edit').click(), write: (p, t) => model(p)!.setValue(t), read: p => model(p)?.getValue(), back: 'texto' },
  { name: 'note', label: 'anotação não enviada', write: (p, t) => { type(p, '.ef-ac-input', t) }, read: p => at(p, '.ef-ac-input').value, back: '' },
  { name: 'answer', label: 'resposta não enviada', write: (p, t) => { type(p, answerOf(p, 'd2'), t) }, read: p => at(p, answerOf(p, 'd2')).value, back: '' },
  { name: 'attachment', label: 'nome do anexo não salvo', open: p => openRename(p), write: (p, t) => { type(p, '.ef-at-input', t) }, read: p => renameInput(p)?.value, back: 'a.png' },
  { name: 'ask', label: 'decisão não aberta', open: p => openForm(p, '.ef-ep-ask'), write: (p, t) => { type(p, field('options'), t) }, read: p => p.element.querySelector(field('options'))?.value, back: '' },
  {
    name: 'edit', label: 'decisão editada não salva', open: p => openForm(p, '[data-decision="d2"] .ef-ep-dec-edit'),
    write: (p, t) => { type(p, field('question'), t) }, read: p => p.element.querySelector(field('question'))?.value, back: 'Pergunta d2',
  },
  { name: 'back', label: 'pedido não enviado', open: p => backButton(p).click(), write: (p, t) => { type(p, field('text'), t) }, read: p => p.element.querySelector(field('text'))?.value, back: '' },
  { name: 'code', label: 'mudança de código não salva', open: p => openCode(p), write: (p, t) => { type(p, codeField('delivery'), t) }, read: p => p.element.querySelector(codeField('delivery'))?.value, back: 'develop' },
  { name: 'add', label: 'repositório não acrescentado', open: p => at(p, '.ef-cd-add').click(), write: (p, t) => { type(p, addField('folder'), t) }, read: p => p.element.querySelector(addField('folder'))?.value, back: '' },
  { name: 'label', label: 'etiqueta não criada', open: p => openLabel(p), write: (p, t) => { type(p, '.ef-led .ef-input', t) }, read: p => p.element.querySelector('.ef-led .ef-input')?.value, back: '' },
  { name: 'channel', label: 'mensagem não enviada', write: (p, t) => { type(p, speech, t) }, read: p => at(p, speech).value, back: '' },
]

describe('effort work: what was lost', () => {
  test('the pane is rebuilt: the body, the note and the answer come back', async () => {
    daemon.now.decisions = [decision('d1')]
    const pane = await open()
    at(pane, '.ef-bd-edit').click()
    model(pane)!.setValue(SECRET)
    type(pane, '.ef-ac-input', 'nota')
    type(pane, '.ef-ep-free', 'sim')
    const next = await moved(pane)
    assert.deepEqual([model(next)?.getValue(), at(next, '.ef-ac-input').value, at(next, '.ef-ep-free').value], [SECRET, 'nota', 'sim'])
  })

  test('a blur after the pane is gone saves nothing', async () => {
    const pane = await open()
    const input = type(pane, '.ef-ep-title', SECRET)
    gone(pane)
    input.fire('blur')
    assert.deepEqual(daemon.acts, [])
  })

  test('a title that was refused stays written', async () => {
    const pane = await open()
    type(pane, '.ef-ep-title', SECRET).blur()
    daemon.last('set').reject(new Error('não'))
    await settle()
    assert.equal(title(pane).value, SECRET)
  })

  test('a property that was refused stays written', async () => {
    const pane = await open()
    openCell(pane, 'now')
    type(pane, '[data-prop="now"] .ef-pr-input', SECRET).blur()
    daemon.last('set').reject(new Error('não'))
    await settle()
    assert.deepEqual([cell(pane, 'now').hidden, cell(pane, 'now').value], [false, SECRET])
  })

  test('what is written in the note while another is sent stays', async () => {
    const pane = await open()
    type(pane, '.ef-ac-input', 'primeira')
    at(pane, '.ef-ac-send').click()
    type(pane, '.ef-ac-input', 'primeira e segunda')
    daemon.last('note').resolve()
    await settle()
    assert.equal(at(pane, '.ef-ac-input').value, ' e segunda')
  })

  test('what is written in the body while it is saved stays', async () => {
    const pane = await open()
    at(pane, '.ef-bd-edit').click()
    model(pane)!.setValue('um')
    at(pane, '.ef-bd-save').click()
    model(pane)!.setValue('um e dois')
    daemon.last('write').resolve()
    await settle()
    assert.equal(model(pane)?.getValue(), 'um e dois')
  })

  test('a thumbnail that arrives does not take the name being written', async () => {
    daemon.now.attachments = [attachment('a.png')]
    let arrive = (): void => {}
    look = paths => new Promise(resolve => { arrive = () => { resolve(paths.map(path => ({ path, thumb: 'data:' }))) } })
    const pane = await open()
    openRename(pane)
    type(pane, '.ef-at-input', SECRET)
    arrive()
    await settle()
    assert.equal(renameInput(pane)?.value, SECRET)
  })

  test('a decision answered by someone else does not take what was written for it', async () => {
    daemon.now.decisions = [decision('d1')]
    const pane = await open()
    type(pane, '.ef-ep-free', SECRET)
    await daemon.change({ decisions: [decision('d1', ANSWERED)] })
    assert.ok(pane.element.querySelectorAll('textarea').some((t: FakeElement) => t.value === SECRET))
  })
})

describe('effort work: the rules', () => {
  test('what is typed is told by what is said, not by its spaces or line breaks', () => {
    assert.deepEqual([textTyped(' a  b ', 'a b'), textTyped('', undefined), textTyped('', 'a'), textTyped('b', 'a')], [false, false, true, true])
    assert.deepEqual([bodyTyped('a\nb', 'a\r\nb'), bodyTyped('a \nb', 'a\nb')], [false, true])
  })

  const part = (name: string, value: unknown = name): Part => ({ field: name, label: name, text: name, value })
  /** A section with one place per name; `full` ones take nothing. */
  const section = (places: Map<string, Part | undefined>, taken: Set<string> = new Set()): WorkSection => ({
    parts: () => [...places.values()].filter(p => p !== undefined),
    put: p => { if (!places.has(p.field) || places.get(p.field) || taken.has(p.field)) return false; places.set(p.field, p); return true },
  })

  test('a place that fails, or is not there, keeps its part; the others go back', () => {
    const work = new EffortWork(() => {})
    const places = new Map<string, Part | undefined>([['a', undefined]])
    work.add({ parts: () => [], put: p => { if (p.field === 'b') throw new Error(SECRET); return false } })
    work.add(section(places))
    const old = new EffortWork(() => {})
    old.add(section(new Map([['a', part('a')], ['b', part('b')], ['c', part('c')]])))
    assert.equal(work.restore(old.capture()), true)
    assert.deepEqual([work.rows().length, work.rows()[0]!.putBack()], [3, false], 'no place before the first painting')
    work.painted(true)
    assert.deepEqual([places.get('a')?.field, work.rows().map(r => r.label), work.pending().map(i => i.label)], ['a', ['b', 'c'], ['a', 'b', 'c']])
  })

  test('two drafts, one after the other: neither is taken twice', () => {
    const places = new Map<string, Part | undefined>([['a', undefined]])
    const work = new EffortWork(() => {})
    work.add(section(places))
    work.painted(true)
    const [one, two] = ['um', 'dois'].map(v => { const w = new EffortWork(() => {}); w.add(section(new Map([['a', part('a', v)]]))); return w.capture() })
    assert.equal(work.restore(one), true)
    assert.equal(work.restore(two), false, 'something is written')
    places.set('a', undefined)
    assert.equal(work.restore(two), true)
    places.set('a', undefined)
    assert.deepEqual([work.restore(one), work.restore(two), work.pending().length], [true, true, 0])
  })

  test('an operation is one item until all of it ends, also when it fails', async () => {
    const work = new EffortWork(() => {})
    let end = (): void => {}
    const running = work.run('x', 'em andamento', () => new Promise<void>((_resolve, reject) => { end = () => { reject(new Error('não')) } }))
    assert.deepEqual(work.pending(), [{ id: 'x:1', label: 'em andamento', movable: false }])
    end()
    await assert.rejects(running)
    assert.deepEqual(work.pending(), [])
  })

  test('two suspensions: the saving on blur comes back with the last one undone, each once; never after the end', () => {
    const work = new EffortWork(() => {})
    const [a, b] = [work.leaving(), work.leaving()]
    a(); a()
    assert.equal(work.blurOff, true)
    b()
    assert.equal(work.blurOff, false)
    const c = work.leaving()
    work.end()
    c()
    assert.equal(work.blurOff, true)
  })

  test('a channel view that cannot tell makes its seat not tell, and one that cannot give what it has stops the capture', () => {
    const seat = new ChannelSeat('c_1', () => {})
    seat.attach({ pending: () => 'unknown' })
    assert.equal(seat.pending(), 'unknown')
    seat.attach({ pending: () => [{ id: 'a', label: 'a', movable: true }], capture: () => { throw new Error('não') }, restore: () => false })
    assert.throws(() => seat.capture())
  })

  test('the type declares that its instances answer', () => {
    const source = readFileSync(new URL('../../extensions/efforts/renderer.ts', import.meta.url), 'utf8')
    assert.match(source, /EFFORT_LAYOUT, hasSlot: false[\s\S]*?new EffortPaneShell\([\s\S]*?work: 'content',/)
  })
})

describe('effort work: the fields', () => {
  for (const f of FIELDS) {
    test(`${f.name}: opened and untouched is nothing; written is pending; as it was is nothing again`, async () => {
      full()
      const pane = await open()
      f.open?.(pane)
      assert.deepEqual(labels(pane), [])
      assert.equal(capture(pane), undefined)
      f.write(pane, SECRET)
      assert.deepEqual(pending(pane).map(i => [i.label, i.movable]), [[f.label, true]])
      f.write(pane, f.back!)
      assert.deepEqual(labels(pane), [])
    })

    test(`${f.name}: the id stays while nothing changes, is new on a change, and says nothing of it`, async () => {
      full()
      const pane = await open()
      f.open?.(pane)
      f.write(pane, SECRET)
      const first = ids(pane)
      assert.deepEqual(ids(pane), first)
      await daemon.change({ activity: [] })
      assert.deepEqual(ids(pane), first, 'an event changes nothing')
      f.write(pane, `${SECRET} 2`)
      assert.notDeepEqual(ids(pane), first)
      const said = JSON.stringify(pending(pane))
      for (const word of [SECRET, 'a.png', 'obra', 'agent/um']) assert.ok(!said.includes(word), said)
    })

    test(`${f.name}: goes to the new pane before it loads, stays through its paintings, and goes on to a third one`, async () => {
      full()
      const pane = await open()
      f.open?.(pane)
      f.write(pane, SECRET)
      const draft = capture(pane)
      gone(pane)

      daemon.loading = true
      const second = await open()
      assert.equal(restore(second, draft), true)
      assert.equal(pending(second).length, 1, 'pending before it loads')
      assert.deepEqual(fixed(second), [])
      assert.equal(restore(second, draft), true, 'the same again')
      assert.equal(pending(second).length, 1)
      const early = capture(second)
      daemon.last('read').resolve()
      daemon.loading = false
      await settle()
      assert.deepEqual([f.read(second), labels(second), left(second).length], [SECRET, [f.label], 0])
      await daemon.change({ activity: [] })
      await daemon.change({})
      assert.deepEqual([f.read(second), labels(second)], [SECRET, [f.label]])
      assert.equal(restore(second, draft), true)
      assert.deepEqual([f.read(second), labels(second)], [SECRET, [f.label]], 'not put back twice')

      const late = capture(second)
      gone(second)
      for (const again of [early, late]) {
        const third = await open()
        assert.equal(restore(third, again), true)
        assert.deepEqual([f.read(third), labels(third)], [SECRET, [f.label]])
        f.write(third, f.back!)
        assert.deepEqual(labels(third), [])
        gone(third)
      }
      assert.deepEqual(daemon.acts.filter(n => n !== 'code_probe'), [], 'nothing was sent')
    })
  }

  test('all of them at once', async () => {
    full()
    const pane = await open()
    const all = FIELDS.filter(f => !['ask', 'edit', 'back', 'label'].includes(f.name))
    for (const f of all) { f.open?.(pane); f.write(pane, `${SECRET} ${f.name}`) }
    assert.equal(pending(pane).length, all.length)
    const next = await moved(pane)
    assert.deepEqual(all.map(f => f.read(next)), all.map(f => `${SECRET} ${f.name}`))
    assert.equal(left(next).length, 0)
  })

  test('folding, searching and filtering are nothing to lose', async () => {
    full()
    const pane = await open()
    for (const b of pane.element.querySelectorAll('.ef-ep-doc-fold')) b.click()
    at(pane, '.ef-ep-fold').click()
    at(pane, '.ef-ac-filter[data-filter="notes"]')?.click()
    at(pane, '.ef-pr-addlb').click()
    type(pane, '.ef-ep-pop input', SECRET)
    openLabel(pane)
    const search = pane.element.querySelectorAll('.ef-led input').find(i => (i as unknown as { type: string }).type === 'search')!
    search.value = 'casa'
    search.fire('input')
    assert.deepEqual(labels(pane), [])
  })

  test('a field given back takes the focus from nobody', async () => {
    for (const f of FIELDS) {
      full()
      const pane = await open()
      f.open?.(pane)
      f.write(pane, SECRET)
      const draft = capture(pane)
      gone(pane)
      const other = new FakeElement('input')
      page.body.append(other)
      const next = await open()
      other.focus()
      restore(next, draft)
      await settle()
      assert.equal(page.activeElement, other, f.name)
      gone(next)
    }
  })

  test('the label takes its icon and colours along; a chosen colour alone is pending', async () => {
    const pane = await open()
    openLabel(pane)
    const original = at(pane, '.ef-led-hex').value
    pane.element.querySelectorAll('.ef-led-sw').find(s => s.dataset.hex !== original)!.fire('click')
    const colour = at(pane, '.ef-led-hex').value
    assert.notEqual(colour, original)
    assert.deepEqual(labels(pane), ['etiqueta não criada'])
    const icon = pane.element.querySelectorAll('.ef-led-ic')[1]!
    icon.fire('click')
    const next = await moved(pane)
    const chosen = next.element.querySelectorAll('.ef-led-ic').find(i => i.getAttribute('aria-checked') === 'true')
    assert.deepEqual([at(next, '.ef-led-hex').value, chosen?.dataset.icon, labels(next)], [colour, icon.dataset.icon, ['etiqueta não criada']])
  })

  test('an edited decision goes on with the revision and the question it was opened over', async () => {
    full()
    const pane = await open()
    openForm(pane, '[data-decision="d2"] .ef-ep-dec-edit')
    type(pane, field('question'), SECRET)
    daemon.now.decisions = [decision('d2', { rev: 4, question: 'Outra', options: ['a'] })]
    const next = await moved(pane)
    at(next, '.ef-ep-form').fire('submit')
    assert.deepEqual(daemon.last('edit_decision').args, { effort: EFFORT, decision: 'd2', rev: 3, question: SECRET })
  })
})

describe('effort work: a place that is not as it was', () => {
  /** Writes a field, changes the effort, and gives the draft to a new pane before it loads. */
  const after = async (name: string, change: () => void): Promise<{ pane: Pane; draft: unknown; label: string }> => {
    full()
    const f = FIELDS.find(x => x.name === name)!
    const first = await open()
    f.open?.(first)
    f.write(first, SECRET)
    const draft = capture(first)
    gone(first)
    change()
    daemon.loading = true
    const pane = await open()
    assert.equal(restore(pane, draft), true)
    daemon.loading = false
    daemon.last('read').resolve()
    await settle()
    return { pane, draft, label: f.label }
  }
  const CASES: Array<[name: string, why: string, change: () => void]> = [
    ['answer', 'answered meanwhile', () => { daemon.now.decisions = [decision('d2', ANSWERED)] }],
    ['answer', 'the question is another', () => { daemon.now.decisions = [decision('d2', { rev: 4 })] }],
    ['edit', 'answered meanwhile', () => { daemon.now.decisions = [decision('d2', ANSWERED)] }],
    ['back', 'no longer to review', () => { daemon.now.effort = effort({ status: 'doing' }) }],
    ['attachment', 'taken out', () => { daemon.now.attachments = [] }],
    ['code', 'taken out', () => { daemon.now.effort = effort({}) }],
    ['code', 'changed', () => { daemon.now.effort = effort({ code: [{ ...CODE, delivery: 'main' }] } as never) }],
    ['title', 'changed', () => { daemon.now.effort = effort({ title: 'Outra' }) }],
    ['now', 'changed', () => { daemon.now.effort = effort({ now: 'outro' }) }],
  ]
  for (const [name, why, change] of CASES) {
    test(`${name}, ${why}: it waits in the box, pending and captured, and only the person takes it out`, async () => {
      const { pane, draft, label } = await after(name, change)
      assert.deepEqual(labels(pane), [label])
      assert.equal(left(pane).length, 1)
      assert.ok(leftTexts(pane)[0]!.includes(SECRET))
      assert.equal(restore(pane, draft), true)
      const id = ids(pane)
      await daemon.change({})
      assert.deepEqual([left(pane).length, ids(pane)], [1, id])

      const next = await moved(pane)
      assert.deepEqual([labels(next), left(next).length], [[label], 1])
      leftButton(next, 0, 'Descartar').click()
      assert.deepEqual([labels(next), left(next).length], [[], 0])
      assert.deepEqual(daemon.acts, [])
    })
  }

  for (const [name, change] of [
    ['answer', () => { daemon.now.decisions = [decision('d2', { rev: 4 })] }],
    ['title', () => { daemon.now.effort = effort({ title: 'Outra' }) }],
    ['now', () => { daemon.now.effort = effort({ now: 'outro' }) }],
    ['code', () => { daemon.now.effort = effort({ code: [{ ...CODE, delivery: 'main' }] } as never) }],
  ] as Array<[string, () => void]>) {
    test(`${name}: by hand it goes to the changed place, and is sent by nobody`, async () => {
      const { pane, label } = await after(name, change)
      leftButton(pane, 0, 'Pôr de volta').click()
      assert.deepEqual([FIELDS.find(f => f.name === name)!.read(pane), labels(pane), left(pane).length], [SECRET, [label], 0])
      assert.deepEqual(daemon.acts, [])
    })
  }

  test('code, by hand: a field she did not change stays as it is now', async () => {
    full()
    const pane = await open()
    openCode(pane)
    type(pane, codeField('pr'), SECRET)
    daemon.now.effort = effort({ code: [{ ...CODE, delivery: 'main' }] } as never)
    const next = await moved(pane)
    leftButton(next, 0, 'Pôr de volta').click()
    at(next, '.ef-cd-edit').fire('submit')
    assert.deepEqual(daemon.last('code_set').args, { effort: EFFORT, repo: CODE.repo, pr: SECRET })
  })

  test('by hand, with no place or over something written, it stays in the box', async () => {
    const { pane } = await after('answer', () => { daemon.now.decisions = [decision('d2', ANSWERED)] })
    leftButton(pane, 0, 'Pôr de volta').click()
    assert.equal(left(pane).length, 1)
    assert.deepEqual(toasts, ['Ainda não dá para pôr de volta.'])
    await daemon.change({ decisions: [decision('d2')] })
    type(pane, answerOf(pane, 'd2'), 'outra')
    leftButton(pane, 0, 'Pôr de volta').click()
    assert.deepEqual([at(pane, answerOf(pane, 'd2')).value, leftTexts(pane)], ['outra', [SECRET]])
    type(pane, answerOf(pane, 'd2'), '')
    leftButton(pane, 0, 'Pôr de volta').click()
    assert.deepEqual([at(pane, answerOf(pane, 'd2')).value, left(pane).length], [SECRET, 0])
  })

  test('one part without its place does not hold the others', async () => {
    full()
    const pane = await open()
    type(pane, answerOf(pane, 'd1'), 'um')
    type(pane, answerOf(pane, 'd2'), 'dois')
    type(pane, speech, 'fala')
    daemon.now.decisions = [decision('d1'), decision('d2', ANSWERED)]
    const next = await moved(pane)
    assert.deepEqual([at(next, answerOf(next, 'd1')).value, at(next, speech).value, leftTexts(next)], ['um', 'fala', ['dois']])
  })

  test('the body changed outside: the notice is up and nothing is saved over it until she says so', async () => {
    const { pane } = await after('body', () => { daemon.now.body = 'de fora' })
    assert.equal(model(pane)?.getValue(), SECRET)
    assert.equal(at(pane, '.ef-bd-stale').hidden, false)
    at(pane, '.ef-bd-save').click()
    assert.deepEqual(daemon.acts, [])
    at(pane, '.ef-bd-stale').querySelectorAll('button')[0]!.click() // "Manter a minha"
    assert.deepEqual(labels(pane), ['texto da frente não salvo'])
    at(pane, '.ef-bd-save').click()
    assert.deepEqual(daemon.last('write').args, { effort: EFFORT, body: SECRET })
  })

  test('the notice of the body goes along, and "Manter a minha" too', async () => {
    const pane = await open()
    at(pane, '.ef-bd-edit').click()
    model(pane)!.setValue(SECRET)
    await daemon.change({ body: 'de fora' })
    const second = await moved(pane)
    assert.equal(at(second, '.ef-bd-stale').hidden, false)
    at(second, '.ef-bd-stale').querySelectorAll('button')[0]!.click()
    const third = await moved(second)
    assert.equal(at(third, '.ef-bd-stale').hidden, true)
    await daemon.change({ body: 'de fora de novo' })
    assert.equal(at(third, '.ef-bd-stale').hidden, false)
  })

  test('the effort does not load: what is held is shown, and goes to its place once it does', async () => {
    full()
    const pane = await open()
    type(pane, '.ef-ac-input', SECRET)
    const draft = capture(pane)
    gone(pane)
    daemon.broken = new Error('sem conexão')
    const next = await open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual(labels(next), ['anotação não enviada'])
    assert.equal(left(next).length, 1)
    leftButton(next, 0, 'Pôr de volta').click()
    assert.equal(left(next).length, 1)
    daemon.broken = undefined
    await daemon.change({})
    assert.deepEqual([at(next, '.ef-ac-input').value, left(next).length, labels(next)], [SECRET, 0, ['anotação não enviada']])
  })

  test('the effort is gone: what was written is still pending, and the next pane shows it', async () => {
    const pane = await open()
    const empty = await open()
    type(pane, '.ef-ac-input', SECRET)
    daemon.broken = Object.assign(new Error('não'), { code: 'no-effort' })
    await daemon.change({})
    assert.deepEqual(labels(pane), ['anotação não enviada'])
    assert.equal(restore(empty, capture(pane)), true)
    assert.deepEqual([labels(empty), leftTexts(empty)], [['anotação não enviada'], [SECRET]])
  })

  test('over something written, or in progress: refused whole; taken once there is nothing', async () => {
    const first = await open()
    type(first, '.ef-ac-input', SECRET)
    const draft = capture(first)
    gone(first)
    const pane = await open()
    type(pane, '.ef-ep-title', 'outra coisa')
    assert.equal(restore(pane, draft), false)
    assert.equal(at(pane, '.ef-ac-input').value, '')
    title(pane).blur()
    assert.equal(restore(pane, draft), false, 'a save under way')
    daemon.last('set').resolve()
    await daemon.change({ effort: effort({ title: 'outra coisa' }) })
    assert.equal(restore(pane, draft), true)
    assert.deepEqual([at(pane, '.ef-ac-input').value, labels(pane)], [SECRET, ['anotação não enviada']])
  })

  test('what is typed afterwards is hers: no painting, event or repeated draft brings the old text back', async () => {
    full()
    const pane = await open()
    for (const f of FIELDS.slice(0, 8)) { f.open?.(pane); f.write(pane, SECRET) }
    const draft = capture(pane)
    const next = await moved(pane)
    for (const f of FIELDS.slice(0, 8)) f.write(next, `${f.name} nova`)
    page.activeElement = null
    await daemon.change({ decisions: [...daemon.now.decisions, decision('d3')], attachments: [attachment('0.png'), attachment('a.png', '2')] })
    restore(next, draft)
    assert.deepEqual(FIELDS.slice(0, 8).map(f => f.read(next)), FIELDS.slice(0, 8).map(f => `${f.name} nova`))
  })

  test('what is not a draft of this effort, or comes to a pane that is gone, is refused', async () => {
    const pane = await open()
    type(pane, '.ef-ac-input', SECRET)
    const draft = capture(pane) as { effortId: string }
    for (const other of [undefined, {}, { ...draft }, 'x']) assert.equal(restore(await open(), other), false)
    const shell = new mod.EffortPaneShell(host(), new Set())
    shell.init({ params: { effortId: 'e_2' }, api: { id: 'effort:e_2', setTitle() {}, updateParameters() {} } })
    alive.add(shell)
    assert.equal(restore(shell, draft), false)
    gone(pane)
    assert.equal(restore(pane, draft), false)
  })
})

describe('effort work: what goes away under what was written', () => {
  test('an attachment taken out, and a repository: what was being written goes to the box', async () => {
    full()
    const pane = await open()
    openRename(pane)
    const input = type(pane, '.ef-at-input', SECRET)
    openCode(pane)
    type(pane, codeField('delivery'), 'outro')
    await daemon.change({ attachments: [], effort: effort({}) })
    input.fire('blur')
    assert.deepEqual(daemon.acts, [])
    assert.deepEqual(leftTexts(pane), [`a.png → ${SECRET}`, 'agent/um\noutro'])
    assert.deepEqual(labels(pane), ['nome do anexo não salvo', 'mudança de código não salva'])
  })

  test('a row that changes place on an event keeps its name field, focused, and saves nothing', async () => {
    daemon.now.attachments = [attachment('a.png'), attachment('b.png')]
    const pane = await open()
    openRename(pane, 'b.png')
    const input = type(pane, '.ef-at-input', SECRET)
    // What a browser may do when the row is taken from its place: the blur.
    const list = at(pane, '.ef-at-list')
    const insert = list.insertBefore.bind(list)
    list.insertBefore = (node, before) => { page.activeElement = null; input.fire('blur'); insert(node, before) }
    await daemon.change({ attachments: [attachment('b.png')] })
    assert.deepEqual(daemon.acts, [])
    assert.deepEqual([renameInput(pane)?.value, page.activeElement === input], [SECRET, true])
  })

  test('another row of code is changed instead: what was written in the first one waits', async () => {
    daemon.now.effort = effort({ code: [CODE, { ...CODE, branch: 'agent/dois' }] } as never)
    const pane = await open()
    for (const line of pane.element.querySelectorAll('.ef-cd-line').length === 2 ? [0, 1] : []) pane.element.querySelectorAll('.ef-cd-line')[line]!.click()
    pane.element.querySelector('[data-act="edit"]')!.click()
    type(pane, codeField('delivery'), SECRET)
    pane.element.querySelector('[data-act="edit"]')!.click()
    assert.deepEqual([leftTexts(pane), at(pane, codeField('branch')).value], [[`agent/um\n${SECRET}`], 'agent/dois'])
  })

  test('the effort gets another channel: what was written in the first one waits for it', async () => {
    full()
    const pane = await open()
    type(pane, speech, SECRET)
    await daemon.change({ effort: effort({ channel: 'c_2' }) })
    assert.deepEqual([at(pane, speech).value, labels(pane), left(pane).length], ['', ['rascunho do canal'], 1])
    type(pane, speech, 'no segundo')
    const next = await moved(pane)
    assert.deepEqual([at(next, speech).value, left(next).length], ['no segundo', 1])
    await daemon.change({ effort: effort({ channel: 'c_1' }) })
    assert.deepEqual([at(next, speech).value, labels(next)], [SECRET, ['rascunho do canal', 'mensagem não enviada'].sort().reverse()])
  })
})

describe('effort work: in progress', () => {
  /** What starts each operation, its request, its words, and the field (if any) whose text is being sent. */
  const OPERATIONS: Array<{ name: string; request: string; label: string; start(p: Pane): void; field?: string }> = [
    { name: 'title', request: 'set', label: 'título sendo salvo', start: p => title(p).blur(), field: 'title' },
    { name: 'property', request: 'set', label: 'Agora: sendo salvo', start: p => cell(p, 'now').blur(), field: 'now' },
    { name: 'body', request: 'write', label: 'texto sendo salvo', start: p => at(p, '.ef-bd-save').click(), field: 'body' },
    { name: 'note', request: 'note', label: 'anotação sendo enviada', start: p => at(p, '.ef-ac-send').click(), field: 'note' },
    { name: 'answer', request: 'answer', label: 'resposta sendo enviada', start: p => at(p, '[data-decision="d2"] .ef-btn.pri').click(), field: 'answer' },
    { name: 'attachment', request: 'rename_attachment', label: 'nome do anexo sendo salvo', start: p => renameInput(p)!.blur(), field: 'attachment' },
    { name: 'edit', request: 'edit_decision', label: 'decisão sendo salva', start: p => at(p, '.ef-ep-form').fire('submit'), field: 'edit' },
    { name: 'back', request: 'note', label: 'pedido sendo enviado', start: p => at(p, '.ef-ep-form').fire('submit'), field: 'back' },
    { name: 'code', request: 'code_set', label: 'mudança de código sendo salva', start: p => at(p, '.ef-cd-edit').fire('submit'), field: 'code' },
    { name: 'label', request: 'label', label: 'etiqueta sendo criada', start: p => at(p, '.ef-led').fire('submit'), field: 'label' },
    { name: 'choice', request: 'answer', label: 'resposta sendo enviada', start: p => at(p, '.ef-ep-opt').click() },
    { name: 'close', request: 'close', label: 'mudança em andamento', start: p => at(p, '.ef-ep-close').click() },
    { name: 'accept', request: 'set', label: 'mudança em andamento', start: p => p.element.querySelectorAll('.ef-ep-review .ef-btn')[0]!.click() },
    { name: 'detach', request: 'detach', label: 'mudança em andamento', start: p => at(p, '.ef-at-out').click() },
  ]
  const started = async (o: (typeof OPERATIONS)[number]): Promise<Pane> => {
    full()
    const pane = await open()
    const f = FIELDS.find(x => x.name === o.field)
    f?.open?.(pane)
    f?.write(pane, SECRET)
    o.start(pane)
    return pane
  }
  for (const o of OPERATIONS) {
    test(`${o.name}: one item that cannot be given back, with nothing to capture; refused, it is as before`, async () => {
      const pane = await started(o)
      assert.deepEqual(pending(pane).map(i => [i.label, i.movable]), [[o.label, false]])
      assert.equal(capture(pane), undefined)
      const id = ids(pane)
      await daemon.change({})
      assert.deepEqual(ids(pane), id)
      daemon.last(o.request).reject(new Error('não'))
      await settle()
      const f = FIELDS.find(x => x.name === o.field)
      assert.deepEqual(labels(pane), f ? [f.label] : [])
      if (f) {
        assert.equal(f.read(pane), SECRET)
        assert.equal(f.read(await moved(pane)), SECRET)
      }
    })

    test(`${o.name}: ends well or not after the pane is gone: the new one keeps what she writes`, async () => {
      for (const ok of [true, false]) {
        const pane = await started(o)
        const asked = daemon.last(o.request)
        gone(pane)
        const next = await open()
        for (const f of FIELDS.slice(0, 8)) { f.open?.(next); f.write(next, 'nova') }
        const before = pending(next)
        if (ok) asked.resolve(o.request === 'label' ? { label: { id: 'l1' } } : {})
        else asked.reject(new Error('não'))
        await settle()
        assert.deepEqual(pending(next), before)
        assert.deepEqual(FIELDS.slice(0, 8).map(f => f.read(next)), Array(8).fill('nova'))
        gone(next)
      }
    })
  }

  // ---- what comes back, with no moment in between (support/gap-rig.ts)
  const addRepo = (p: Pane): void => {
    at(p, '.ef-cd-add').click()
    type(p, addField('folder'), SECRET)
    type(p, addField('branch'), 'b')
    ;(at(p, '.ef-cd-form') as unknown as { onsubmit(ev: object): void }).onsubmit({ preventDefault() {} })
  }
  const RETURNS: Array<{ name: string; request: string; label: string; start(): Promise<Pane> }> = [
    ...OPERATIONS.filter(o => o.field).map(o => ({ name: o.name, request: o.request, label: FIELDS.find(f => f.name === o.field)!.label, start: () => started(o) })),
    {
      name: 'ask', request: 'ask', label: 'decisão não aberta',
      start: async () => { const p = await open(); openForm(p, '.ef-ep-ask'); type(p, field('question'), SECRET); at(p, '.ef-ep-form').fire('submit'); return p },
    },
    { name: 'add', request: 'code_add', label: 'repositório não acrescentado', start: async () => { const p = await open(); addRepo(p); return p } },
  ]
  for (const r of RETURNS) {
    for (const [how, error] of [['refused', new Error('não')], ['error', new Error('')]] as const) {
      test(`gap: ${r.name}, ${how}`, async () => {
        const pane = await r.start()
        await noGap(pane, () => { daemon.last(r.request).reject(error) })
        assert.deepEqual(labels(pane), [r.label], 'once')
      })
    }
    test(`gap: ${r.name}, moved right after the refusal, comes back once`, async () => {
      for (let late = 0; late < 12; late++) {
        const pane = await r.start()
        const before = daemon.acts.length
        daemon.last(r.request).reject(new Error('não'))
        for (let i = 0; i < late || !labels(pane).includes(r.label); i++) await undefined
        const next = await moved(pane)
        assert.deepEqual([labels(next), left(next).length, daemon.acts.length], [[r.label], 0, before], `${late}`)
        gone(next)
      }
    })
  }

  test('gap: the second request of "back" and of a new label is refused', async () => {
    full()
    for (const [name, first, second] of [['back', 'note', 'set'], ['label', 'label', 'tag']] as const) {
      const pane = await RETURNS.find(r => r.name === name)!.start()
      await noGap(pane, () => { daemon.last(first).resolve({ label: { id: 'l1' } }) }, 'between the two')
      await noGap(pane, () => { daemon.last(second).reject(new Error('não')) })
      gone(pane)
    }
  })

  test('gap: an answer whose block goes away, and a change of code whose row does', async () => {
    const answered = await RETURNS.find(r => r.name === 'answer')!.start()
    await daemon.change({ decisions: [decision('d1')] })
    await noGap(answered, () => { daemon.last('answer').reject(new Error('não')) })
    assert.deepEqual(leftTexts(answered), [SECRET])
    gone(answered)
    const code = await RETURNS.find(r => r.name === 'code')!.start()
    await daemon.change({ effort: effort({}) })
    await noGap(code, () => { daemon.last('code_set').reject(new Error('não')) })
    assert.equal(left(code).length, 1)
  })

  test('gap: what is written while it is sent, and it works', async () => {
    for (const [name, request, write] of [
      ['title', 'set', (p: Pane) => { type(p, '.ef-ep-title', 'outro') }],
      ['body', 'write', (p: Pane) => { model(p)!.setValue('outro') }],
      ['note', 'note', (p: Pane) => { type(p, '.ef-ac-input', `${SECRET} e mais`) }],
      ['answer', 'answer', (p: Pane) => { type(p, answerOf(p, 'd2'), `${SECRET} e mais`) }],
      ['property', 'set', (p: Pane) => { openCell(p, 'now'); type(p, '[data-prop="now"] .ef-pr-input', 'outro') }],
      ['attachment', 'rename_attachment', (p: Pane) => { openRename(p); type(p, '.ef-at-input', 'outro.png') }],
    ] as const) {
      const pane = await RETURNS.find(r => r.name === name)!.start()
      write(pane)
      await noGap(pane, () => { daemon.last(request).resolve() }, name)
      gone(pane)
    }
  })

  test('gap: the folder that was picked', async () => {
    const pane = await open()
    at(pane, '.ef-cd-add').click()
    at(pane, '.ef-cd-pick').click()
    await noGap(pane, () => { picks.shift()!(SECRET) })
    assert.equal(at(pane, addField('folder')).value, SECRET)
  })

  for (const name of ['note', 'body', 'ask']) {
    test(`gap: ${name}, the real PaneLeave never closes over what came back`, async () => {
      const r = RETURNS.find(x => x.name === name)!
      await neverLost(async () => {
        const pane = await r.start()
        const asked = daemon.last(r.request)
        return { pane, answer: () => { asked.reject(new Error('não')) } }
      }, gone)
    })
  }

  test('done: nothing is left pending', async () => {
    for (const o of OPERATIONS.filter(x => ['title', 'note', 'answer', 'attachment', 'code', 'edit'].includes(x.name))) {
      const pane = await started(o)
      daemon.last(o.request).resolve()
      await settle()
      assert.deepEqual(labels(pane), [], o.name)
      gone(pane)
    }
  })

  test('opening a decision and adding a repository', async () => {
    const pane = await open()
    openForm(pane, '.ef-ep-ask')
    type(pane, field('question'), SECRET)
    at(pane, '.ef-ep-form').fire('submit')
    assert.deepEqual(fixed(pane), ['decisão sendo aberta'])
    daemon.last('ask').reject(new Error('não'))
    await settle()
    assert.deepEqual(labels(pane), ['decisão não aberta'])
    gone(pane)

    const other = await open()
    at(other, '.ef-cd-add').click()
    type(other, addField('folder'), SECRET)
    type(other, addField('branch'), 'b')
    ;(at(other, '.ef-cd-form') as unknown as { onsubmit(ev: object): void }).onsubmit({ preventDefault() {} })
    assert.deepEqual(pending(other).map(i => [i.label, i.movable]), [['repositório sendo acrescentado', false]])
    daemon.last('code_add').reject(new Error('não'))
    await settle()
    assert.deepEqual(labels(other), ['repositório não acrescentado'])
  })

  test('a form being sent does not close by a gesture; refused, it has what was written', async () => {
    const pane = await open()
    openForm(pane, '.ef-ep-ask')
    type(pane, field('question'), SECRET)
    at(pane, '.ef-ep-form').fire('submit')
    at(pane, field('question')).fire('keydown', { key: 'Escape' })
    at(pane, '.ef-veil').fire('pointerdown')
    assert.equal((at(pane, field('question')) as unknown as { readOnly: boolean }).readOnly, true)
    daemon.last('ask').reject(new Error('não'))
    await settle()
    assert.equal(at(pane, field('question')).value, SECRET)
    at(pane, field('question')).fire('keydown', { key: 'Escape' })
    assert.deepEqual([pane.element.querySelector('.ef-ep-form'), labels(pane)], [null, []], 'then it closes, by her hand')
  })

  test('sending back, and a new label: one item through both requests', async () => {
    full()
    const pane = await open()
    backButton(pane).click()
    type(pane, field('text'), SECRET)
    at(pane, '.ef-ep-form').fire('submit')
    const [id] = ids(pane)
    daemon.last('note').resolve()
    await settle()
    assert.deepEqual([ids(pane), daemon.acts], [[id], ['note', 'set']])
    daemon.last('set').resolve()
    await settle()
    assert.deepEqual(labels(pane), [])

    openLabel(pane)
    type(pane, '.ef-led .ef-input', SECRET)
    at(pane, '.ef-led').fire('submit')
    const [made] = ids(pane)
    daemon.last('label').resolve({ label: { id: 'l1' } })
    await settle()
    assert.deepEqual(ids(pane), [made])
    daemon.last('tag').resolve()
    await settle()
    assert.deepEqual(labels(pane), [])
  })

  const FILES = ['a', 'b', 'c'].map(name => ({ path: `C:\\${SECRET}\\${name}`, name, isDirectory: false, missing: false }))

  test('several files: one item from the picker to the last file, a refused one included', async () => {
    const pane = await open()
    at(pane, '.ef-at-add').click()
    const [id] = ids(pane)
    assert.deepEqual(fixed(pane), ['anexos sendo guardados'])
    picks.shift()!(FILES)
    await settle()
    for (const n of [1, 2, 3]) {
      assert.deepEqual([ids(pane), daemon.acts.length], [[id], n])
      if (n === 2) daemon.last('attach').reject(new Error('não'))
      else daemon.last('attach').resolve()
      await settle()
    }
    assert.deepEqual(labels(pane), [])
    at(pane, '.ef-at-add').click()
    picks.shift()!([])
    await settle()
    assert.deepEqual(labels(pane), [], 'the picker cancelled')
  })

  test('files dropped are in progress from the drop', async () => {
    const pane = await open()
    at(pane, '.ef-place-attachments').fire('drop', { dataTransfer: { types: ['Files'], files: [{ path: 'C:\\a', type: '' }] } })
    assert.deepEqual(fixed(pane), ['anexos sendo guardados'])
    picks.shift()!(FILES.slice(0, 1))
    await settle()
    assert.deepEqual([fixed(pane), daemon.acts], [['anexos sendo guardados'], ['attach']])
    daemon.last('attach').resolve()
    await settle()
    assert.deepEqual(labels(pane), [])
  })

  test('the rest of the files still go after the pane is gone, as before, and the new pane is not touched', async () => {
    const pane = await open()
    at(pane, '.ef-at-add').click()
    picks.shift()!(FILES)
    await settle()
    gone(pane)
    const next = await open()
    for (const n of [1, 2, 3]) {
      assert.equal(daemon.acts.length, n)
      daemon.last('attach').resolve()
      await settle()
    }
    assert.deepEqual(labels(next), [])
  })

  test('a step of the checklist: one item while its clicks are sent one after the other', async () => {
    const step = { id: 's1', text: SECRET, state: 'queued', by: 'a1', byName: 'ana', at: '' }
    daemon.now = { ...daemon.now, checklist: { agent: [], user: [step as never] } }
    const pane = await open()
    at(pane, '.ef-cl-row').click()
    const [id] = ids(pane)
    assert.deepEqual(fixed(pane), ['passo sendo salvo'])
    at(pane, '.ef-cl-row').click()
    daemon.last('check').resolve()
    await settle()
    assert.deepEqual([ids(pane), daemon.acts], [[id], ['check', 'check']])
    const last = daemon.last('check')
    gone(pane)
    const next = await open()
    last.reject(new Error('não'))
    await settle()
    assert.deepEqual(labels(next), [])
  })

  test('the folder being picked', async () => {
    const pane = await open()
    at(pane, '.ef-cd-add').click()
    at(pane, '.ef-cd-pick').click()
    assert.deepEqual(fixed(pane), ['escolha de pasta em andamento'])
    picks.shift()!(SECRET)
    await settle()
    assert.deepEqual([at(pane, addField('folder')).value, labels(pane)], [SECRET, ['repositório não acrescentado']])
  })

  test('what is written after a title or a body is sent is a draft of its own, over what was sent', async () => {
    const pane = await open()
    type(pane, '.ef-ep-title', 'um').blur()
    at(pane, '.ef-bd-edit').click()
    model(pane)!.setValue('texto um')
    at(pane, '.ef-bd-save').click()
    assert.deepEqual(labels(pane), ['título sendo salvo', 'texto sendo salvo'])
    type(pane, '.ef-ep-title', 'um dois')
    model(pane)!.setValue('texto um dois')
    assert.deepEqual(labels(pane), ['título sendo salvo', 'texto sendo salvo', 'título não salvo', 'texto da frente não salvo'])
    daemon.now = { ...daemon.now, effort: effort({ title: 'um' }), body: 'texto um' }
    daemon.last('set').resolve()
    daemon.last('write').resolve()
    await daemon.change({})
    assert.deepEqual([title(pane).value, model(pane)?.getValue(), at(pane, '.ef-bd-stale').hidden], ['um dois', 'texto um dois', true])
    const next = await moved(pane)
    assert.deepEqual([title(next).value, model(next)?.getValue(), at(next, '.ef-bd-stale').hidden, left(next).length], ['um dois', 'texto um dois', true, 0])
  })

  for (const first of ['answer', 'event'] as const) {
    test(`an answer goes through (its ${first} first): only what was written after it is left`, async () => {
      full()
      const pane = await open()
      const send = async (over: () => void): Promise<void> => {
        type(pane, answerOf(pane, 'd2'), 'sim')
        at(pane, '[data-decision="d2"] .ef-btn.pri').click()
        over()
        const asked = daemon.last('answer')
        const steps = [
          async () => { asked.resolve(); await settle() },
          () => daemon.change({ decisions: [decision('d2', { ...ANSWERED, answer: 'sim' })] }),
        ]
        for (const step of first === 'answer' ? steps : steps.reverse()) await step()
      }
      await send(() => {})
      assert.deepEqual([labels(pane), left(pane).length], [[], 0])
      await daemon.change({ decisions: [decision('d2')] })
      await send(() => { type(pane, answerOf(pane, 'd2'), `sim, ${SECRET}`) })
      assert.deepEqual([labels(pane), leftTexts(pane)], [['resposta não enviada'], [`, ${SECRET}`]])
    })
  }

  test('an answer refused because someone else answered: the text waits in the box', async () => {
    full()
    const pane = await open()
    type(pane, answerOf(pane, 'd2'), SECRET)
    at(pane, '[data-decision="d2"] .ef-btn.pri').click()
    at(pane, '[data-decision="d2"] .ef-btn.pri').click()
    assert.deepEqual(daemon.acts, ['answer'], 'sent once')
    await daemon.change({ decisions: [decision('d2', ANSWERED)] })
    assert.deepEqual(labels(pane), ['resposta sendo enviada'])
    daemon.last('answer').reject(new Error('não'))
    await settle()
    assert.deepEqual([labels(pane), leftTexts(pane)], [['resposta não enviada'], [SECRET]])
  })

  test('a property refused with its cell open again: both texts stay', async () => {
    const pane = await open()
    openCell(pane, 'now')
    type(pane, '[data-prop="now"] .ef-pr-input', 'um').blur()
    openCell(pane, 'now')
    type(pane, '[data-prop="now"] .ef-pr-input', 'dois')
    daemon.last('set').reject(new Error('não'))
    await settle()
    assert.deepEqual([cell(pane, 'now').value, leftTexts(pane), labels(pane)], ['dois', ['um'], ['Agora: não salvo', 'Agora: não salvo']])
    assert.equal(new Set(ids(pane)).size, 2)
  })

  test('a title given up while it is saved is not pending once saved', async () => {
    const pane = await open()
    type(pane, '.ef-ep-title', 'um').blur()
    title(pane).fire('keydown', { key: 'Escape' })
    daemon.last('set').resolve()
    await settle()
    assert.deepEqual(labels(pane), [])
  })
})

describe('effort work: saving on blur', () => {
  const BLURS = ['title', 'now', 'next', 'link', 'attachment'].map(name => FIELDS.find(f => f.name === name)!)
  const inputOf = (pane: Pane, name: string): FakeElement => (name === 'title' ? title(pane) : name === 'attachment' ? renameInput(pane)! : cell(pane, name))

  for (const f of BLURS) {
    test(`${f.name}: a click elsewhere saves; leaving does not; undone, what was typed is there and saves again`, async () => {
      full()
      const pane = await open()
      f.open?.(pane)
      f.write(pane, SECRET)
      const undo = leave(pane)
      inputOf(pane, f.name).blur()
      assert.deepEqual([daemon.acts, f.read(pane), labels(pane)], [[], SECRET, [f.label]])
      undo()
      await daemon.change({})
      assert.deepEqual([daemon.acts, f.read(pane), labels(pane)], [[], SECRET, [f.label]], 'undoing saves nothing by itself')
      inputOf(pane, f.name).focus()
      inputOf(pane, f.name).blur()
      assert.equal(daemon.acts.length, 1)
    })

    test(`${f.name}: opened after leaving, and after the pane is gone: no save either`, async () => {
      full()
      const pane = await open()
      const undo = leave(pane)
      f.open?.(pane)
      f.write(pane, SECRET)
      const input = inputOf(pane, f.name)
      input.blur()
      gone(pane)
      input.fire('blur')
      undo()
      input.fire('blur')
      assert.deepEqual(daemon.acts, [])
    })
  }

  test('a title only looked at does not undo a change from outside', async () => {
    const pane = await open()
    title(pane).focus()
    await daemon.change({ effort: effort({ title: 'Outra' }) })
    title(pane).blur()
    assert.deepEqual([daemon.acts, title(pane).value], [[], 'Outra'])
  })

  test('a property only looked at does not undo a change from outside', async () => {
    const pane = await open()
    openCell(pane, 'now')
    await daemon.change({ effort: effort({ now: 'outro' }) })
    cell(pane, 'now').blur()
    assert.deepEqual(daemon.acts, [])
  })
})

describe('effort work: the channel beside', () => {
  const written = async (): Promise<unknown> => {
    full()
    const pane = await open()
    type(pane, speech, SECRET)
    type(pane, '.ef-ac-input', 'nota')
    const draft = capture(pane)
    gone(pane)
    return draft
  }

  test('its items have its id, and leaving reaches it', async () => {
    full()
    const pane = await open()
    type(pane, speech, SECRET)
    assert.deepEqual(ids(pane).map(id => JSON.parse(id)[0]), ['channel:c_1'])
    leave(pane)()
  })

  test('channels is off: its part waits here and is told, the rest goes back, and nothing is taken twice', async () => {
    const draft = await written()
    channelsOn = false
    const pane = await open()
    assert.equal(restore(pane, draft), true)
    assert.equal(restore(pane, draft), true)
    assert.deepEqual([labels(pane), left(pane).length, at(pane, '.ef-ac-input').value], [['anotação não enviada', 'rascunho do canal'], 1, 'nota'])
    assert.ok(!left(pane)[0]!.textContent.includes(SECRET))
    leftButton(pane, 0, 'Pôr de volta').click()
    assert.equal(left(pane).length, 1)

    const next = await moved(pane)
    assert.deepEqual(labels(next), ['anotação não enviada', 'rascunho do canal'])
    channelsOn = true
    await daemon.change({})
    assert.deepEqual([at(next, speech).value, labels(next), left(next).length], [SECRET, ['anotação não enviada', 'mensagem não enviada'], 0])
  })

  test('channels is off and nothing was written in it: nothing waits', async () => {
    full()
    channelsOn = false
    const pane = await open()
    type(pane, '.ef-ac-input', 'nota')
    const next = await moved(pane)
    assert.deepEqual([labels(next), left(next).length], [['anotação não enviada'], 0])
  })

  test('something is written in the channel: its part stays in the draft, the other is taken once, and it goes later', async () => {
    const draft = await written()
    const pane = await open()
    type(pane, speech, 'outra')
    assert.equal(restore(pane, draft), false)
    assert.deepEqual([at(pane, speech).value, at(pane, '.ef-ac-input').value], ['outra', 'nota'])
    type(pane, '.ef-ac-input', '')
    type(pane, speech, '')
    assert.equal(restore(pane, draft), true)
    assert.deepEqual([at(pane, speech).value, at(pane, '.ef-ac-input').value], [SECRET, ''])
  })

  test('a draft thrown away by the person is gone', async () => {
    const draft = await written()
    channelsOn = false
    const pane = await open()
    restore(pane, draft)
    leftButton(pane, 0, 'Descartar').click()
    assert.deepEqual([labels(pane), left(pane).length], [['anotação não enviada'], 0])
  })
})

describe('effort work: the content the core asks', () => {
  test('the tab and a copy of the same effort each answer for their own; the speech is the channel\'s', async () => {
    full()
    const tab = await open()
    const copy = await open(`peek-${EFFORT}`)
    type(tab, '.ef-ac-input', SECRET)
    type(copy, answerOf(copy, 'd1'), 'na cópia')
    type(copy, speech, 'fala da cópia')
    // The speech is the channel's one draft: the tab's box holds it too, so it is nothing to lose in either.
    assert.deepEqual([labels(tab), labels(copy), at(tab, speech).value], [['anotação não enviada'], ['resposta não enviada'], 'fala da cópia'])
    leave(copy)
    type(tab, '.ef-ep-title', 'outro').blur()
    assert.deepEqual(daemon.acts, ['set'], 'leaving the copy does not stop the tab')
    gone(copy)
    const next = await open()
    assert.deepEqual([labels(next), at(next, speech).value], [[], 'fala da cópia'], "nothing is kept by effort; the speech is the channel's")
  })

  test('with no pane yet, no effort named, or no pane any more: nothing to lose, and no draft is taken', async () => {
    const other = await open()
    type(other, '.ef-ac-input', SECRET)
    const draft = capture(other)
    const shell = new mod.EffortPaneShell(host(), new Set())
    const nothing = (): void => {
      assert.deepEqual(pending(shell), [])
      assert.equal(capture(shell), undefined)
      assert.equal(restore(shell, draft), false)
      leave(shell)()
    }
    nothing()
    shell.init({ params: {}, api: { id: 'x' } })
    nothing()
    shell.init({ params: { effortId: EFFORT }, api: { id: 'x', setTitle() {}, updateParameters() {} } })
    assert.equal(restore(shell, draft), true)
    assert.deepEqual(labels(shell), ['anotação não enviada'])
    const undo = leave(shell)
    shell.dispose()
    undo()
    nothing()
  })
})
