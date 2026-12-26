// The issues going to the folder that travels, on the screen: the rules of its words, the watch that asks once, and the pad with its band
// and its view, over the fake DOM and the real client. The data is invented and no text of a finding exists anywhere here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { IssuesPad, type PadDeps } from '../../extensions/issues/renderer/pad.ts'
import { OwnPads, OwnPadView, type OwnPadDeps } from '../../extensions/issues/renderer/own-pad.ts'
import { noticeOf } from '../../extensions/issues/renderer/pane-rules.ts'
import { bandOf, emptyOf, farOf, groupsOf, lateWords, leftGroups, leftToAnswer, linkItem, placeWords, takenWords, TRAVEL } from '../../extensions/issues/renderer/travel-rules.ts'
import { TravelWatch } from '../../extensions/issues/renderer/travel-watch.ts'
import type { FindingView, MigrationEvent, MigrationState } from '../../extensions/issues/daemon/travel.ts'
import type { IssueDocument, IssueEvent, Summary } from '../../extensions/issues/schema.ts'

const NOW = Date.parse('2026-12-26T14:00:00Z')
const JARGON = /migra|registro|commit|tetherd/i
const find = (id: string, o: Partial<FindingView> = {}): FindingView => ({ id, issue: 'i_aaaaaa1', number: 31, field: 'answer', item: 'q4', kind: 'token', words: 'parece um token de acesso', ...o })
const state = (o: Partial<MigrationState> = {}): MigrationState => ({ record: 'today', moving: false, waiting: 0, on: true, left: [], findings: [], unread: 0, taken: [], ...o })
const waits = (findings: FindingView[], o: Partial<MigrationState> = {}): MigrationState => state({ phase: 'scan', stopped: { code: 'findings', words: 'x' }, findings, waiting: findings.filter((f) => !f.answer).length, ...(findings.every((f) => f.answer) ? { ready: true } : {}), ...o })
const COUNTS = { issues: 40, items: 900, attachments: 12, blocks: 3, lines: 5000, workflows: 4 }
const OVER = state({ record: 'new', phase: 'done', counts: { old: COUNTS, new: { ...COUNTS, attachments: 11 } } })
const NONE: MigrationEvent = { record: 'none', moving: false, waiting: 0, stopped: { code: 'bytes', words: 'a cópia de um anexo não ficou igual ao original', next: '2026-12-26T14:05:00Z' } }

describe('the words', () => {
  test('the band: none with nothing to say, how far, the stop with its next try, what waits, and the end once', () => {
    const o = { now: NOW, seen: false }
    assert.equal(bandOf(undefined, o), undefined)
    assert.equal(bandOf(state({ on: false }), o), undefined)
    // The steps of every start do not blink.
    for (const phase of [undefined, 'gate', 'late', 'done'] as const) assert.equal(bandOf({ record: 'none', moving: true, waiting: 0, ...(phase ? { phase } : {}) }, o), undefined)
    const moving = bandOf({ record: 'none', moving: true, waiting: 0, phase: 'carry', done: 12, total: 80 }, o)!
    assert.deepEqual([moving.kind, moving.far], ['moving', { text: 'Levando: 12 de 80', part: 0.15 }])
    assert.match(moving.lines.join(' '), /Nada se perde/)
    const stop = bandOf(NONE, o)!
    assert.match(`${stop.title} ${stop.lines.join(' ')}`, /anexo.*Nada se perdeu.*tenta de novo sozinho: hoje, \d\d:05/)
    assert.match(bandOf({ ...NONE, stopped: { code: 'count', words: 'w' } }, o)!.lines.join(' '), /próximo início/)
    assert.match(bandOf(waits([find('a'), find('b')]), o)!.title, /^2 textos parecem segredos e esperam você$/)
    assert.match(bandOf(waits([find('a')]), o)!.title, /^1 texto parece um segredo e espera você$/)
    const ready = bandOf(waits([find('a', { answer: 'hide' })]), o)!
    assert.deepEqual([ready.title, ready.go, ready.dismiss], ['Tudo respondido: falta levar', TRAVEL.review, undefined])
    assert.equal(bandOf(OVER, o)!.dismiss, true)
    assert.equal(bandOf(OVER, { ...o, seen: true }), undefined)
    // The system's error is not for her.
    assert.doesNotMatch(JSON.stringify(bandOf({ ...NONE, stopped: { code: 'record', words: 'o registro não abriu: EPERM' } }, o)), /EPERM|registro/)
    assert.equal(emptyOf(state(), NOW), undefined)
    assert.equal(emptyOf({ record: 'none', moving: true, waiting: 0 }, NOW)!.title, TRAVEL.opening)
    assert.equal(farOf({ phase: 'scan' }).part, undefined)
    assert.doesNotMatch(JSON.stringify([TRAVEL, moving, stop]), JARGON)
  })

  test('the place of a text, in her words; what is not known never shows its name in the file', () => {
    const at = (field: string, item?: string, rest: Partial<FindingView> = {}): string => placeWords({ field, ...(item ? { item } : {}), ...rest })
    assert.equal(at('answer', 'q4'), 'Pergunta q4, a resposta')
    assert.equal(at('passlist[0].text', 'd2'), 'Entrega d2, a conferência 1')
    assert.equal(at('hold.reason', 'p3'), 'Passo p3, o motivo do impedimento')
    assert.equal(at('bloco.text', 'p3'), 'Passo p3, o trecho escrito no item')
    assert.equal(at('bloco.ab12.text', 'p3'), 'Passo p3, um bloco que foi tirado')
    assert.equal(at('bloco.ab12.text', 'f-ab12', { file: 'notas.txt' }), 'Anexo “notas.txt”, um bloco que foi tirado')
    assert.equal(at('visao.text'), 'Visão')
    assert.equal(at('registro.title'), 'Título')
    assert.equal(at('atividade[12].text'), 'Histórico, linha 12')
    assert.equal(at('regras.rules[2].text'), 'Regra 3')
    assert.equal(at('arquivo', 'f-ab12', { file: 'notas.txt' }), 'Anexo “notas.txt”, dentro do arquivo')
    assert.equal(at('name', 'f-ab12'), 'Um anexo, o nome do arquivo')
    assert.equal(at('rules[0]', undefined, { workflow: 'w_1' }), 'Regra 1')
    assert.equal(at('hold.xyz.abc', 'p3'), 'Passo p3, um texto')
    assert.equal(at('registro.extra.foo'), 'Um texto')
    assert.deepEqual([linkItem({ item: 'q4' }), linkItem({ item: 'f-ab', file: 'a.txt' }), linkItem({ item: 'f-ab' }), linkItem({ item: 'u2' }), linkItem({})], ['q4', 'file:a.txt', undefined, undefined, undefined])
  })

  test('grouped by issue in number order, the workflows last; what is left to answer is said', () => {
    const g = groupsOf([find('w', { issue: undefined, workflow: 'w_1', item: undefined, field: 'name' }), find('a'), find('b', { issue: 'i_bbbbbb1', number: 7, answer: 'hide' }), find('c', { item: undefined, field: 'registro.title' })])
    assert.deepEqual(g.map((x) => [x.id, x.items.length, x.answered, x.secretTitle]), [['i_bbbbbb1', 1, 1, false], ['i_aaaaaa1', 2, 0, true], ['w_1', 1, 0, true]])
    assert.match(leftToAnswer([find('a')]), /^Falta 1 resposta\. Você pode mudar/)
    assert.match(leftToAnswer([find('a', { answer: 'hide' })]), /^Tudo respondido\. Você pode mudar/)
    assert.match(leftToAnswer([find('a'), find('b')]), /^Faltam 2 respostas\. Você pode mudar/)
  })

  test('the summary: what stayed by reason, the blocks of numbers, what an older tether wrote', () => {
    assert.deepEqual(leftGroups([
      { issue: 'i_1', number: 12, name: 'filme.mp4', reason: 'too-big', words: 'é grande demais' }, { issue: 'i_2', number: 3, name: 'q4 answer', reason: 'hidden', words: 'você pediu' },
      { issue: 'i_2', number: 3, name: 'visao.text', reason: 'hidden', words: 'você pediu' }, { name: 'sobra', reason: 'unknown', words: 'não é uma issue' }, { issue: 'i_2', number: 3, name: 'blocks/p1.md', reason: 'old-block', words: 'ficou no registro de hoje' },
    ]), [
      { words: 'é grande demais', names: ['#12, filme.mp4'] }, { words: 'você pediu', names: ['#3, Pergunta q4, a resposta', '#3, Visão'] },
      { words: 'não é uma issue', names: ['sobra'] }, { words: 'é o trecho de um anexo que não existe mais, e ficou no original', names: ['#3, blocks/p1.md'] },
    ])
    assert.equal(takenWords([1, 4]), '1 a 100, 301 a 400')
    assert.equal(lateWords({ entered: [], changed: [], choices: 0 }), undefined)
    assert.equal(lateWords({ entered: ['a'], changed: ['b', 'c'], choices: 1 }), '1 issue nova entrou; 2 issues mudaram; 1 parte tem duas versões, para você escolher na própria issue.')
  })

  test('an issue that cannot be read meanwhile: calm words, no retry, over what is on screen when there is something', () => {
    const error = { code: 'moving', message: 'x' } as never
    const n = noticeOf('i_1', { status: 'failed', error, offline: false })!
    assert.deepEqual([n.kind, n.retry, n.blocks, n.text], ['moving', false, true, TRAVEL.tab])
    assert.equal(noticeOf('i_1', { status: 'failed', error, offline: false, doc: {} as IssueDocument })!.blocks, false)
  })
})

// ---- the pad ----------------------------------------------------------------------------------

const frames: (() => void)[] = []
class Tall {
  private readonly told: (e: object[]) => void
  constructor(told: (e: object[]) => void) { this.told = told }
  observe(target: unknown): void { setImmediate(() => { this.told([{ target, contentRect: { height: 600, width: 300 } }]) }) }
  unobserve(): void {}
  disconnect(): void {}
}
const listens = { addEventListener: (): void => {}, removeEventListener: (): void => {} }
Object.assign(globalThis, {
  ResizeObserver: Tall, window: { ...listens }, getComputedStyle: () => ({ getPropertyValue: () => '' }), HTMLElement: FNode, HTMLInputElement: class {}, HTMLTextAreaElement: class {},
  requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames.length = 0 },
})
Object.assign(document, listens)
const frame = async (): Promise<void> => { for (let i = 0; i < 6; i++) { await new Promise((r) => setImmediate(r)); for (const f of frames.splice(0)) f() } }
const issue = (id: string, number: number, title: string): Summary => ({
  id, number, title, stage: 'doing', owner: 'a1', ownerName: 'Ana', to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você', tags: [],
  created: '2026-12-12T08:00:00.000Z', updated: '2026-12-12T13:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
})
const moving = (): Error => Object.assign(new Error('as issues estão sendo levadas; repita daqui a pouco'), { code: 'moving' })

async function setup(first: MigrationState | undefined, o: { saved?: unknown; open?: boolean } = {}) {
  const w = { state: first, open: o.open ?? true, rows: [issue('i_aaaaaa1', 31, 'Subir a loja'), issue('i_bbbbbb1', 7, 'Trocar o servidor')], calls: [] as { name: string; args: unknown }[], fail: undefined as Error | undefined }
  const heard = new Map<string, ((p: unknown) => void)[]>()
  const daemon: IssuesDaemon = {
    request: async <T>(name: string, args?: unknown): Promise<T> => {
      w.calls.push({ name, args })
      if (name === 'migration') { if (!w.state) throw new Error('unknown'); return w.state as T }
      if (name === 'migration-answer') {
        if (w.fail) throw w.fail
        const a = args as { allow?: string[]; hide?: string[]; go?: true }
        const findings = w.state!.findings.map((f) => (a.allow?.includes(f.id) ? { ...f, answer: 'allow' as const } : a.hide?.includes(f.id) ? { ...f, answer: 'hide' as const } : f))
        w.state = a.go ? state({ moving: true, phase: 'build', done: 0, total: 2 }) : waits(findings, { unread: w.state!.unread })
        return w.state as T
      }
      if (!w.open) throw moving()
      if (name === 'list') { const a = args as { with_you?: boolean }; const issues = a.with_you ? [] : w.rows; return { issues, total: issues.length, counts: { planning: 0, impeded: 0, doing: 2, presenting: 0, closed: 0 }, broken: 0 } as T }
      if (name === 'read') return { summary: w.rows.find((s) => s.id === (args as { issue: string }).issue), rev: 1, questions: [], plan: [], yours: [], deliverables: [] } as T
      return {} as T
    },
    onEvent: (name, l) => { heard.set(name, [...heard.get(name) ?? [], l as never]); return { dispose: () => {} } },
  }
  const client = new IssuesClient(daemon)
  client.start()
  const travel = new TravelWatch(daemon)
  const said: string[] = [], opened: string[] = [], saves: unknown[] = []
  const none = { dispose: (): void => {} }
  const deps = {
    client, travel, desks: { nameOf: () => undefined, onDidChange: () => none, tree: () => ({ desks: [] }), list: () => [], drawers: () => [] },
    agents: { onDidChange: () => none, chip: () => ({ key: '', build: () => undefined }) }, openTabs: { isOpen: () => false, onDidChange: () => () => {} },
    say: (t: string) => { said.push(t) }, linkify: (t: string) => document.createTextNode(t), now: () => NOW, workflows: {}, openTab: (id: string) => { opened.push(id) }, openItem: (id: string, item: string) => { opened.push(`${id} ${item}`) },
  } as unknown as PadDeps
  const pad: IssuesPad = new IssuesPad({ padId: 'p', state: o.saved, persist: () => { saves.push(pad.serialize()) }, title: () => '', menuItems: () => [], setMenuHosted: () => {}, setContext: () => {}, menuChanged: () => {} } as never, deps)
  const root = pad.element as unknown as FNode
  pad.setVisible(true)
  await frame()
  const buttons = (key: string, v: string): FNode[] => root.all().filter((n) => n.dataset[key] === v)
  return {
    w, pad, root, client, travel, said, opened, saves, buttons,
    band: () => root.children.find((n) => n.matches('.ip-tb')),
    nil: () => root.querySelector('.ip-nil')!,
    view: () => root.querySelector('.ip-tv'),
    count: (name: string) => w.calls.filter((c) => c.name === name).length,
    tell: async (s: MigrationState | MigrationEvent, keep = false) => {
      if (!keep && 'findings' in s) w.state = s
      const { record, moving: m, phase, done, total, stopped, waiting, ready } = s
      for (const l of heard.get('migration') ?? []) l({ record, moving: m, waiting, ...(ready ? { ready } : {}), ...(phase ? { phase } : {}), ...(done === undefined ? {} : { done, total }), ...(stopped ? { stopped } : {}) })
      await frame()
    },
    issue: async (e: IssueEvent) => { for (const l of heard.get('issue') ?? []) l(e); await frame() },
    press: async (b: FNode | undefined) => { assert.ok(b, 'the button is there'); b.fire('click'); await frame() },
  }
}

describe('the setting off and never used', () => {
  test('the pad is what it is without any of this, and one request is made, whatever is shown and hidden', async () => {
    const p = await setup(state({ on: false }))
    assert.equal(p.band(), undefined)
    assert.equal(p.view(), null)
    assert.deepEqual(p.root.children.map((n) => n.className), ['ip-strip', 'ip-top', 'ip-list', 'ip-closed', 'ip-detail', 'ip-wf'])
    assert.equal(p.pad.menu().some((r) => r !== 'sep' && 'id' in r && r.id === 'issues.pad-travel'), false)
    assert.deepEqual(p.pad.serialize(), { by: 'moment', order: 'ask', folds: {}, side: 'issues' })
    const lists = p.count('list')
    for (let i = 0; i < 4; i++) { p.pad.setVisible(false); await frame(); p.pad.setVisible(true); await frame(); await p.issue({ id: 'i_aaaaaa1', rev: i + 2, summary: { ...p.w.rows[0]!, updated: `2026-12-13T0${i}:00:00.000Z` } }) }
    assert.deepEqual([p.count('migration'), p.count('list')], [1, lists])
    assert.deepEqual(p.said, [])
  })

  test('a tether that knows nothing of it: the same, and nothing is said', async () => {
    const p = await setup(undefined)
    p.pad.setVisible(false); p.pad.setVisible(true); await frame()
    assert.deepEqual([p.band(), p.count('migration'), p.said.length], [undefined, 1, 0])
  })
})

describe('while they move', () => {
  test('nothing read yet: the state stands in the place of the list, no error; the list comes when they open', async () => {
    const p = await setup(state({ record: 'none', moving: true, phase: 'carry', done: 3, total: 9 }), { open: false })
    assert.deepEqual(p.said, [])
    assert.equal(p.nil().hidden, false)
    assert.match(p.nil().textContent, /sendo levadas.*Nada se perde.*Levando: 3 de 9/)
    assert.equal(p.band(), undefined, 'said once')
    await p.tell({ ...NONE })
    assert.match(p.nil().textContent, /parou no meio.*anexo.*Nada se perdeu.*hoje, \d\d:05/)
    p.w.open = true
    await p.tell(OVER)
    assert.equal(p.nil().hidden, true)
    assert.equal(p.pad.testView().open, 2)
    assert.deepEqual(p.said, [])
  })

  test('with a list on screen: one band, how far it is, and it goes; what she typed stays', async () => {
    const p = await setup(state())
    const input = p.root.querySelector('.ip-q')!
    input.value = 'loja'
    input.fire('input')
    await frame()
    await p.tell({ record: 'none', moving: true, waiting: 0, phase: 'build', done: 1, total: 4 })
    assert.match(p.band()!.textContent, /Copiando: 1 de 4/)
    await p.tell({ record: 'none', moving: true, waiting: 0, phase: 'build', done: 2, total: 4 })
    assert.equal(p.root.querySelectorAll('.ip-tb').length, 1)
    assert.match(p.band()!.textContent, /2 de 4/)
    p.w.rows = [issue('i_aaaaaa1', 31, 'Subir a loja nova')]
    const before = p.count('list')
    await p.tell(state())
    assert.equal(p.band(), undefined)
    assert.ok(p.count('list') > before, 'the list is read again')
    assert.deepEqual([input.value, p.pad.testView().q, p.pad.testView().open], ['loja', 'loja', 1])
    const after = p.count('list')
    await p.tell(state())
    assert.equal(p.count('list'), after, 'the same record told again reads nothing')
  })
})

test('the documents and the workflows are read again when they open, over what is on screen', async () => {
  const p = await setup(state())
  const sub = p.travel.onOpened(() => { p.client.reread() })
  const ref = p.client.open('i_aaaaaa1')
  let flows = 0
  p.client.onWorkflowsChanged(() => { flows++ })
  await frame()
  const doc = ref.state().doc
  p.w.open = false
  await p.tell({ record: 'none', moving: true, waiting: 0, phase: 'carry', done: 0, total: 2 })
  await ref.reload()
  assert.deepEqual([ref.state().status, ref.state().error?.code, ref.state().doc], ['failed', 'moving', doc])
  p.w.open = true
  p.w.rows[0] = { ...p.w.rows[0]!, title: 'Outro título' }
  await p.tell(OVER)
  assert.deepEqual([ref.state().status, ref.state().doc!.summary.title, flows], ['ready', 'Outro título', 1])
  assert.equal(ref.state().doc!.questions, doc!.questions, 'what did not change is the same object, so its row is not redone')
  sub.dispose()
})

describe('what waits for an answer', () => {
  const list = (): FindingView[] => [find('a'), find('b', { field: 'visao.text', item: undefined, words: 'parece uma senha dentro de um endereço' }), find('c', { issue: 'i_bbbbbb1', number: 7, item: 'f-ab12', field: 'arquivo', file: 'notas.txt' })]

  test('the band opens it; grouped, with title, place and kind; it promises nothing; an answer shows and changes', async () => {
    const p = await setup(waits(list(), { unread: 2 }))
    assert.match(p.band()!.textContent, /3 textos parecem segredos/)
    await p.press(p.buttons('a', 'travel')[0])
    const v = p.view()!
    assert.equal(p.band(), undefined)
    assert.match(v.textContent, /chaves, tokens e endereços com senha.*pode não ser reconhecida/)
    assert.match(v.textContent, /2 anexos que não são texto/)
    assert.doesNotMatch(v.textContent, JARGON)
    assert.deepEqual(v.querySelectorAll('.ip-tg').map((g) => g.attrs.get('aria-label')), ['#7 Trocar o servidor', '#31 Subir a loja'])
    assert.match(v.textContent, /Anexo “notas.txt”, dentro do arquivoparece um token/)
    await p.press(p.buttons('f', 'a').find((b) => b.dataset.t === 'open'))
    await p.press(p.buttons('f', 'b').find((b) => b.dataset.t === 'open'))
    assert.deepEqual(p.opened, ['i_aaaaaa1 q4', 'i_aaaaaa1'])
    const card = v.querySelectorAll('.ip-tg')[1]
    const pick = (id: string, how: string): FNode => p.buttons('f', id).find((b) => b.dataset.t === how)!
    await p.press(pick('a', 'hide'))
    assert.deepEqual([pick('a', 'hide').attrs.get('aria-pressed'), pick('a', 'allow').attrs.get('aria-pressed')], ['true', 'false'])
    assert.match(v.textContent, /Fica só nesta máquina/)
    await p.press(pick('a', 'allow'))
    assert.deepEqual([pick('a', 'hide').attrs.get('aria-pressed'), pick('a', 'allow').attrs.get('aria-pressed')], ['false', 'true'])
    assert.equal(v.querySelectorAll('.ip-tg')[1], card, 'the card is the same element')
    const asks = p.count('migration')
    await p.tell(p.w.state!)
    assert.equal(p.count('migration'), asks, 'the event of her own answer asks for nothing')
    await p.press(pick('a', 'allow'))
    assert.equal(p.count('migration-answer'), 2, 'the same answer again writes nothing')
  })

  test('all of one issue at once, never of the whole list; the last one sets nothing going, "Levar agora" does, in the same view, until the summary', async () => {
    const p = await setup(waits(list()))
    await p.press(p.buttons('a', 'travel')[0])
    const all = p.buttons('t', 'hide').filter((b) => b.dataset.f === undefined)
    assert.equal(all.length, 1, 'only the issue with more than one text has it')
    await p.press(all[0])
    assert.deepEqual(p.w.calls.filter((c) => c.name === 'migration-answer').map((c) => c.args), [{ hide: ['a', 'b'] }])
    assert.match(p.view()!.textContent, /Falta 1 resposta\./)
    assert.equal(p.buttons('t', 'go').length, 0)
    await p.press(p.buttons('f', 'c').find((b) => b.dataset.t === 'allow'))
    assert.match(p.view()!.textContent, /Tudo respondido.*não tem volta.*Levar agora/)
    assert.equal(p.view()!.querySelectorAll('.ip-tg').length, 2, 'the answers are still there')
    // One may change still, and the event of it takes nothing away.
    await p.press(p.buttons('f', 'c').find((b) => b.dataset.t === 'hide'))
    await p.tell(p.w.state!)
    assert.equal(p.buttons('f', 'c').find((b) => b.dataset.t === 'hide')!.attrs.get('aria-pressed'), 'true')
    p.w.fail = new Error('sem conexão')
    await p.press(p.buttons('t', 'go')[0])
    assert.match(p.view()!.textContent, /Não consegui levar agora: sem conexão/)
    assert.equal(p.buttons('t', 'go')[0]!.disabled, false)
    p.w.fail = undefined
    await p.press(p.buttons('t', 'go')[0])
    assert.deepEqual(p.w.calls.filter((c) => c.name === 'migration-answer').at(-1)!.args, { go: true })
    assert.equal(p.buttons('t', 'go').length, 0)
    assert.match(p.view()!.textContent, /sendo levadas.*Copiando: 0 de 2/)
    assert.equal(p.view()!.querySelectorAll('.ip-tg').length, 0)
    await p.tell({ ...OVER, left: [{ issue: 'i_aaaaaa1', number: 31, name: 'q4 answer', reason: 'hidden', words: 'você pediu para ficar só nesta máquina' }], taken: [2], unread: 1, late: { entered: [], changed: ['x'], choices: 0 } })
    const text = p.view()!.textContent
    assert.match(text, /viajam entre as suas máquinas.*original continua inteiro/)
    assert.deepEqual(p.view()!.querySelectorAll('tr').slice(1).map((r) => r.children.map((c) => c.textContent)), [['Issues', '40', '40'], ['Itens', '900', '900'], ['Anexos', '12', '11'], ['Workflows', '4', '4']])
    assert.match(text, /mais antigo.*1 issue mudou.*você pediu para ficar só nesta máquina.*#31, Pergunta q4, a resposta.*viajou como estava.*101 a 200/)
    assert.doesNotMatch(text, JARGON)
  })

  test('all answered before a restart: the band says what is missing and opens the answers', async () => {
    const p = await setup(waits(list().map((f) => ({ ...f, answer: 'hide' as const }))))
    assert.match(p.band()!.textContent, /Tudo respondido: falta levar/)
    await p.press(p.buttons('a', 'travel')[0])
    assert.equal(p.view()!.querySelectorAll('.ip-tf').length, 3)
    assert.equal(p.buttons('t', 'go').length, 1)
    assert.equal(p.count('migration-answer'), 0)
  })

  test('a refusal is said on the card and nothing is lost', async () => {
    const p = await setup(waits(list()))
    await p.press(p.buttons('a', 'travel')[0])
    p.w.fail = new Error('a resposta não foi gravada')
    await p.press(p.buttons('f', 'c').find((b) => b.dataset.t === 'hide'))
    assert.match(p.view()!.querySelectorAll('.ip-te').map((n) => n.textContent).join(), /não foi gravada/)
    assert.equal(p.buttons('f', 'c').find((b) => b.dataset.t === 'hide')!.disabled, false)
  })

  test('a title that is itself one of the texts is not shown, nor asked for', async () => {
    const p = await setup(waits([find('t', { item: undefined, field: 'registro.title' })]))
    await p.press(p.buttons('a', 'travel')[0])
    assert.doesNotMatch(p.view()!.textContent, /Subir a loja/)
    assert.match(p.view()!.textContent, /#31\(o nome é um dos textos abaixo\)/)
  })

  test('hundreds of them: few cards and rows are made, the rest when asked', async () => {
    const many = Array.from({ length: 60 }, (_, i) => Array.from({ length: 15 }, (_, n) => find(`${i}-${n}`, { issue: `i_x${i}`, number: i + 1, item: `q${n + 1}` }))).flat()
    const p = await setup(waits(many))
    await p.press(p.buttons('a', 'travel')[0])
    const v = p.view()!
    assert.deepEqual([v.querySelectorAll('.ip-tg').length, v.querySelectorAll('.ip-tf').length], [20, 10])
    assert.ok(p.count('read') <= 20)
    await p.press(p.buttons('t', 'rows')[0])
    assert.equal(v.querySelectorAll('.ip-tf').length, 15)
    await p.press(p.buttons('t', 'cards')[0])
    assert.equal(v.querySelectorAll('.ip-tg').length, 40)
    await p.press(p.buttons('t', 'fold')[0])
    assert.equal(v.querySelectorAll('.ip-tf').length, 0)
  })
})

test('the end: a band until it is seen, kept with the pad, and the summary again from the ⋯; back leaves the list', async () => {
  const p = await setup(OVER)
  assert.match(p.band()!.textContent, /viajam entre as suas máquinas/)
  await p.press(p.buttons('a', 'travel-x')[0])
  assert.equal(p.band(), undefined)
  assert.deepEqual(p.saves.at(-1), { by: 'moment', order: 'ask', folds: {}, side: 'issues', travelSeen: true })
  const row = p.pad.menu().find((r) => r !== 'sep' && 'id' in r && r.id === 'issues.pad-travel') as { run(): void }
  row.run()
  await frame()
  assert.match(p.view()!.textContent, /Issues4040/)
  assert.equal(p.pad.testView().crumb, TRAVEL.crumb)
  p.pad.back()
  await frame()
  assert.deepEqual([p.view(), p.pad.testView().mode, p.pad.testView().open], [null, 'list', 2])
  const q = await setup(OVER, { saved: p.pad.serialize() })
  assert.equal(q.band(), undefined, 'seen once, seen for good')
})

test('"Issue da guia": asked again while its reading was out and then refused, it reads once more by itself', async () => {
  const none = { dispose: (): void => {} }
  let refuse: (e: Error) => void = () => {}
  let reads = 0
  let again: () => void = () => {}
  const deps = {
    client: { list: () => { reads++; return reads === 1 ? new Promise((_, no) => { refuse = no }) : Promise.resolve({ issues: [issue('i_aaaaaa1', 31, 'Subir a loja')] }) }, onSeen: () => none, deskOwnerOf: () => undefined, onDeskOwners: () => none },
    onConnected: (l: () => void) => { again = l; return none },
    agentOf: () => 'a1', activePanel: () => 'p1', activeDesk: () => 'd1', onFocus: () => none, pick: async () => undefined, openTab: () => {}, openPad: () => {}, setBadge: () => {}, body: () => { throw new Error('hidden: no body') },
  } as unknown as OwnPadDeps
  const pads = new OwnPads(deps)
  const v = new OwnPadView('panel', { padId: 'issues.tab-issue', panelId: 'p1', persist: () => {}, menuChanged: () => {} } as never, pads, deps)
  again()
  assert.equal(reads, 1, 'one reading at a time')
  refuse(moving())
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual([reads, pads.openIssues().map((s) => s.id)], [2, ['i_aaaaaa1']])
  v.dispose()
})
