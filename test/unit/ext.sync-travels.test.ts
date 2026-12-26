// The one screen of what travels (#84), over fakes: each state of each kind as its own extension says it, "levar" saved before anybody is
// asked, one kind failing alone, and the one notice. What the extensions say comes from their real row modules.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { doc, type FNode } from './issues-pane-rig.ts'
import type { TravelState } from '../../extensions/boards/daemon/travel.ts'
import { boardsRow } from '../../extensions/boards/renderer/travel-row.ts'
import { channelsRow } from '../../extensions/channels/renderer/travel-row.ts'
import type { MigrationState } from '../../extensions/issues/daemon/travel.ts'
import { issuesRow } from '../../extensions/issues/renderer/travel-row.ts'
import { TravelWatch } from '../../extensions/issues/renderer/travel-watch.ts'
import type { NotesTravel } from '../../extensions/note/travel-rules.ts'
import { notesRow } from '../../extensions/note/travel-row.ts'
import { createTravelFeed, type TravelFeed, type TravelRowKind } from '../../extensions/sync/renderer/travel-feed.ts'
import { offDialog } from '../../extensions/sync/renderer/travels-rules.ts'
import { TravelNotice, Travels } from '../../extensions/sync/renderer/travels.ts'
import { TravelsView } from '../../extensions/sync/renderer/travels-view.ts'

const NOTES: NotesTravel = { kind: 'notes', state: 'ask', folder: 'D:/notas', elsewhere: false, total: 42, held: [], conflicts: [], failed: [], counts: { held: 0, conflicts: 0, failed: 0 } }
const BOARDS: TravelState = { kind: 'ask', connected: true, running: false, total: 3, sending: [], held: [], stopped: [], conflicts: [], missing: [], waiting: [] }
const ISSUES: MigrationState = { record: 'today', moving: false, waiting: 0, on: true, left: [], findings: [], unread: 0, taken: [] }
const note = (n: string): { id: string; name: string; path: string } => ({ id: n, name: `${n}.md`, path: `D:/notas/${n}.md` })

/** The four extensions and the app, with a daemon that reads the settings `late` asks after they are saved. */
function rig(o: { on?: boolean; linked?: boolean; late?: number } = {}) {
  const log: string[] = []
  const now = { notes: { ...NOTES }, boards: { ...BOARDS }, issues: { ...ISSUES }, on: o.on ?? true, linked: (o.linked ?? true) as boolean | undefined, sure: true, refuse: undefined as string | undefined, down: new Set<string>() }
  let late = 0
  const saved: Record<string, boolean> = {}
  const settle = (): void => {
    if (late-- > 0) return
    now.notes.state = !now.on ? 'off' : saved.travelNotes ? 'on' : now.notes.state === 'off' ? 'ask' : now.notes.state
    now.boards.kind = !now.on ? 'off' : saved.travelBoards ? 'on' : now.boards.kind === 'off' ? 'ask' : now.boards.kind
  }
  const heard = new Set<() => void>()
  let notes: NotesTravel | undefined
  const feed: TravelFeed = createTravelFeed()
  let tellBoards = (_: TravelState): void => {}
  let tellIssues = (_: MigrationState): void => {}
  const watch = new TravelWatch({
    request: async <T,>(name: string) => { log.push(`issues ${name}`); if (now.down.has('issues')) throw new Error('fora do ar'); return { ...now.issues } as T },
    onEvent: <T,>(_: string, l: (e: T) => void) => { tellIssues = l as never; return { dispose() {} } },
  })
  const subs = {
    channels: feed.provide(channelsRow),
    boards: feed.provide(boardsRow({
      request: async <T,>(name: string, args?: unknown) => { log.push(`boards ${name}${args ? ` ${JSON.stringify(args)}` : ''}`); if (now.down.has('boards')) throw new Error('fora do ar'); settle(); return { ...now.boards } as T },
      onState: (l) => { tellBoards = l; return { dispose() {} } },
      nameOf: (id) => ({ b1: 'Entregas', b2: 'Entregas (outra versão)' })[id], names: async () => {}, open: (id) => { log.push(`open ${id}`) },
    })),
    notes: feed.provide(notesRow({
      state: () => notes, onDidChange: (l) => { heard.add(l); return { dispose: () => { heard.delete(l) } } },
      look: async () => { log.push('notes look'); if (now.down.has('notes')) throw new Error('fora do ar'); settle(); notes = { ...now.notes }; for (const l of heard) l() },
      say: async (name, args) => { log.push(`notes ${name} ${JSON.stringify(args)}`); if (now.refuse) throw new Error(now.refuse); notes = { ...now.notes }; for (const l of heard) l() },
      open: (p) => { log.push(`open ${p}`) }, beside: (a, b) => { log.push(`beside ${a} ${b}`) }, sureRemoved: async () => now.sure,
    })),
    issues: feed.provide(issuesRow({ watch, count: async () => 80, openTravel: () => { log.push('open travel') }, openIssues: () => { log.push('open issues') }, now: () => 0 })),
  }
  const waits: number[] = []
  const travels = new Travels({
    feed, on: () => now.on, linked: () => now.linked, connect: () => { log.push('connect') }, sureOff: async () => now.sure,
    save: async (key, value) => { log.push(`save ${key} ${value}`); if (now.refuse) throw new Error(now.refuse); if (key === 'travel') now.on = value; else saved[key] = value; late = o.late ?? 0 },
    wait: async (ms) => { waits.push(ms) },
  })
  const view = new TravelsView(travels)
  const root = view.element as unknown as FNode
  const row = (k: TravelRowKind): FNode => root.all().find((e) => e.dataset.kind === k)!
  const button = (at: FNode, label: string): FNode => { const b = at.all().find((e) => e.tag === 'button' && e.textContent === label); assert.ok(b, `${label} in: ${at.textContent}`); return b }
  const has = (at: FNode, label: string): boolean => at.all().some((e) => e.tag === 'button' && e.textContent === label)
  const click = async (b: FNode): Promise<void> => { b.fire('click'); await new Promise((r) => { setTimeout(r, 5) }) }
  return { log, now, feed, subs, travels, view, root, row, button, has, click, waits, tellBoards: (s: TravelState) => { tellBoards(s) }, tellIssues: (s: MigrationState) => { tellIssues(s) } }
}

test('one row per kind in the one order, whoever came first; a kind whose extension is off has none', async () => {
  const t = rig()
  await t.travels.look()
  const kinds = (): string[] => t.root.all().flatMap((e) => e.dataset.kind ?? [])
  assert.deepEqual(kinds(), ['issues', 'notes', 'boards', 'channels'])
  assert.match(t.row('channels').textContent, /Ainda não viajam/)
  assert.equal(t.row('channels').querySelectorAll('button').length, 0)
  t.subs.notes.dispose()
  assert.deepEqual(kinds(), ['issues', 'boards', 'channels'])
})

test('asked: how many, what will happen, and "Levar", which saves and only then asks that extension, until it has read the setting', async () => {
  const t = rig({ late: 2 })
  await t.travels.look()
  const notes = t.row('notes')
  assert.match(notes.textContent, /42 notas nesta máquina\..*vão para o repositório da sincronização/)
  assert.match(t.row('boards').textContent, /3 quadros nesta máquina\./)
  assert.equal(t.root.textContent.split('vale para todas as suas máquinas').length, 2, 'said once, not in each row')
  assert.match(t.root.textContent, /pode não ser reconhecida.*Fechar esta tela deixa para depois/s)
  t.log.length = 0
  await t.click(t.button(notes, 'Levar'))
  assert.deepEqual(t.log, ['save travelNotes true', 'notes look', 'notes look', 'notes look'])
  assert.deepEqual(t.waits, [150, 350])
  assert.match(t.row('notes').textContent, /As suas notas viajam: 42 notas\./)
  assert.ok(!t.has(t.row('notes'), 'Levar'))
  assert.ok(t.has(t.row('boards'), 'Levar'), 'the other kind still asks')
})

test('a "levar" that could not be saved asks nobody and says why; one never seen says it is kept', async () => {
  const t = rig()
  await t.travels.look()
  t.log.length = 0
  t.now.refuse = 'o arquivo de configurações não abre'
  await t.click(t.button(t.row('boards'), 'Levar'))
  assert.deepEqual(t.log, ['save travelBoards true'])
  assert.match(t.row('boards').textContent, /O arquivo de configurações não abre\./)
  const slow = rig({ late: 99 })
  await slow.travels.look()
  await slow.click(slow.button(slow.row('boards'), 'Levar'))
  assert.equal(slow.log.filter((l) => l === 'boards travel').length, 7, 'it does not ask for ever')
  assert.match(slow.row('boards').textContent, /A sua resposta está guardada/)
})

test('one kind fails alone, says so in its row and is asked again alone', async () => {
  const t = rig()
  t.now.down.add('boards').add('issues')
  await t.travels.look()
  assert.match(t.row('boards').textContent, /Não consegui saber como estão os seus quadros\..*Fora do ar\./)
  assert.match(t.row('issues').textContent, /Não consegui saber como estão as suas issues\./)
  assert.match(t.row('notes').textContent, /42 notas/)
  t.now.down.clear()
  t.log.length = 0
  await t.click(t.button(t.row('boards'), 'Tentar de novo'))
  assert.deepEqual(t.log, ['boards travel'])
  assert.match(t.row('boards').textContent, /3 quadros nesta máquina/)
})

test('notes: going, held by what looks like a secret, two versions, gone, stopped, as she said', async () => {
  const t = rig()
  t.now.notes = {
    ...NOTES, state: 'on', sending: { done: 12, total: 42 }, counts: { held: 3, conflicts: 1, failed: 1 },
    held: [
      { ...note('Contas'), why: 'tem o que parece uma senha escrita por extenso', findings: [{ id: 'f1', kind: 'senha-escrita', sure: false }], asks: true },
      { ...note('Chaves'), why: 'tem o que parece uma chave privada', findings: [{ id: 'f2', kind: 'chave-privada', sure: true }], asks: true },
      { ...note('Diário'), why: 'tem o que parece uma senha escrita por extenso', findings: [{ id: 'f3', kind: 'senha-escrita', sure: false }], asks: false },
    ],
    conflicts: [{ note: { ...note('Roteiro'), hash: 'a' }, other: { ...note('Roteiro (outra versão)'), hash: 'b' } }],
    gone: { why: 'many', count: 8, names: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md', 'f.md'] },
    failed: [{ name: 'Lista.md', why: 'o arquivo está aberto em outro programa' }],
  }
  await t.travels.look()
  const row = t.row('notes')
  assert.match(row.textContent, /Levando: 12 de 42 notas\./)
  assert.equal(row.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow'), '29')
  await t.click(t.button(row, 'Ver mais 1'))
  const items = (): FNode[] => t.row('notes').querySelectorAll('li')
  const item = (word: string): FNode => items().find((e) => e.textContent.includes(word))!
  assert.deepEqual(items().map((e) => e.dataset.wait), ['missing', 'versions', 'secret', 'secret', 'stopped', 'stays'])
  assert.ok(t.has(item('Contas'), 'Não é segredo, levar'))
  assert.ok(!t.has(item('Chaves'), 'Não é segredo, levar'), 'a sure one cannot be allowed')
  assert.match(item('8 notas').textContent, /a\.md, b\.md, c\.md, d\.md, e\.md e mais 3/)
  t.log.length = 0
  await t.click(t.button(item('Contas'), 'Não é segredo, levar'))
  await t.click(t.button(item('Roteiro'), 'Ver lado a lado'))
  await t.click(t.button(item('Contas'), 'Contas.md'))
  await t.click(t.button(item('8 notas'), 'Trazer de volta'))
  await t.click(t.button(item('8 notas'), 'Eu apaguei as notas…'))
  assert.deepEqual(t.log, ['notes travel-held {"id":"Contas","say":"carry"}', 'beside D:/notas/Roteiro.md D:/notas/Roteiro (outra versão).md', 'open D:/notas/Contas.md', 'notes travel-gone {"say":"back"}', 'notes travel-gone {"say":"removed"}'])
  t.now.sure = false
  await t.click(t.button(item('8 notas'), 'Eu apaguei as notas…'))
  assert.equal(t.log.length, 5, 'nothing is removed without her yes')
  t.now.refuse = 'as notas não estão viajando agora'
  await t.click(t.button(item('8 notas'), 'Trazer de volta'))
  assert.match(item('8 notas').textContent, /As notas não estão viajando agora\./)
})

test('a notes folder that is not the usual one says its path and has no "Levar"', async () => {
  const t = rig()
  t.now.notes = { ...NOTES, elsewhere: true, folder: 'E:/meus textos' }
  await t.travels.look()
  assert.match(t.row('notes').textContent, /“E:\/meus textos”.*ficam nesta máquina/)
  assert.ok(!t.has(t.row('notes'), 'Levar'))
})

test('boards: going, held, two versions, not found, stopped', async () => {
  const t = rig()
  t.now.boards = {
    ...BOARDS, kind: 'on', total: 6, sending: ['x', 'y'], missing: ['b8', 'b9'], conflicts: [{ id: 'b1', beside: 'b2', at: '' }], stopped: [{ id: 'b3', name: 'Casa', why: 'não parou de mudar enquanto era levado' }],
    held: [{ id: 'b4', name: 'Acessos', why: 'o texto do filtro parece um token', findings: [{ id: 'g1', field: 'filtro.text', kind: 'token', sure: false }, { id: 'g2', field: 'nome.name', kind: 'token', sure: false }] }],
  }
  await t.travels.look()
  const row = t.row('boards')
  assert.match(row.textContent, /Levando: 2 de 4 quadros\./)
  t.log.length = 0
  await t.click(t.button(row, 'Trazer de volta'))
  await t.click(t.button(t.row('boards'), 'Abrir a outra versão'))
  await t.click(t.button(t.row('boards'), 'Já vi'))
  await t.click(t.button(t.row('boards'), 'Não é segredo, levar'))
  assert.deepEqual(t.log, ['boards travel-restore {"ids":["b8","b9"]}', 'open b2', 'boards travel-seen {"id":"b1","beside":"b2"}', 'boards travel-allow {"id":"b4","finding":"g1"}', 'boards travel-allow {"id":"b4","finding":"g2"}'])
  t.tellBoards({ ...BOARDS, kind: 'on' })
  assert.match(t.row('boards').textContent, /Os seus quadros viajam: 3 quadros\./)
})

test('issues: before the start, going, texts to answer in their own view, carried, and with the setting off', async () => {
  const t = rig()
  await t.travels.look()
  const text = (): string => t.row('issues').textContent
  assert.match(text(), /no próximo início do tether/)
  assert.ok(!t.has(t.row('issues'), 'Levar'))
  t.tellIssues({ ...ISSUES, moving: true, phase: 'build', done: 12, total: 80 })
  assert.match(text(), /Copiando: 12 de 80\./)
  t.now.issues = { ...ISSUES, waiting: 1, findings: [{ id: 'z1' } as never] }
  t.tellIssues({ ...ISSUES, waiting: 1 })
  assert.match(text(), /1 texto parece um segredo/)
  await t.click(t.button(t.row('issues'), 'Responder'))
  assert.equal(t.log.at(-1), 'open travel')
  t.tellIssues({ ...ISSUES, record: 'new' })
  assert.match(text(), /As suas issues viajam: 80 issues\./)
  t.now.on = false
  t.travels.changed()
  assert.match(text(), /desligar não as traz de volta/)
})

test('not connected is said once, at the top, with the way to connect', async () => {
  const t = rig({ linked: false })
  await t.travels.look()
  assert.equal(t.root.textContent.split('não está conectada').length, 2)
  await t.click(t.button(t.root, 'Conectar a um repositório…'))
  assert.equal(t.log.at(-1), 'connect')
  t.now.linked = undefined
  t.travels.changed()
  assert.ok(!t.root.textContent.includes('não está conectada'), 'not said before it is known')
})

test('turning it off says both cases first; giving up changes nothing; turning it on asks each kind', async () => {
  const said = JSON.stringify(offDialog())
  assert.match(said, /desliga em todas.*Tudo fica em cada máquina como está.*não voltam para o lugar antigo.*para de levar e de trazer.*Continua no repositório/)
  const t = rig()
  await t.travels.look()
  t.log.length = 0
  t.now.sure = false
  await t.click(t.button(t.root, 'Parar de levar…'))
  assert.deepEqual(t.log, [])
  t.now.sure = true
  await t.click(t.button(t.root, 'Parar de levar…'))
  assert.equal(t.log[0], 'save travel false')
  assert.match(t.row('notes').textContent, /Ficam só nesta máquina\./)
  assert.match(t.root.textContent, /essa ida não tem volta.*Ligar aqui liga em todas as suas máquinas/)
  await t.click(t.button(t.root, 'Ligar'))
  assert.ok(t.has(t.row('notes'), 'Levar') && t.has(t.row('boards'), 'Levar'))
})

test('a row that did not change keeps its elements, and one that did keeps the focus in the same control', async () => {
  const t = rig()
  await t.travels.look()
  const notes = t.button(t.row('notes'), 'Levar')
  const boards = t.button(t.row('boards'), 'Levar')
  boards.focus()
  t.tellBoards({ ...BOARDS, total: 4 })
  assert.equal(t.button(t.row('notes'), 'Levar'), notes)
  assert.notEqual(t.button(t.row('boards'), 'Levar'), boards)
  assert.equal(doc.activeElement, t.button(t.row('boards'), 'Levar'))
})

test('one notice for all the kinds, never again for the same thing, none while she looks or before it is connected', async () => {
  const t = rig({ linked: false })
  const shown: string[] = []
  let told: readonly string[] = []
  let run: (() => void) | undefined
  let watched = false
  const open = (): TravelNotice => new TravelNotice({ travels: t.travels, told: { read: () => told, write: (k) => { told = k } }, watched: () => watched, show: (s) => { shown.push(s) }, later: (r) => { run = r; return () => { run = undefined } } })
  let notice = open()
  const turn = (): void => { const r = run; run = undefined; r?.() }
  await t.travels.look(); turn()
  assert.deepEqual([shown, told], [[], []])
  t.now.linked = true
  t.travels.changed(); turn()
  assert.deepEqual(shown, ['As suas notas e os seus quadros já podem ir para as suas outras máquinas.'])
  await t.travels.look(); turn()
  notice.dispose()
  notice = open()
  t.travels.changed(); turn()
  assert.equal(shown.length, 1, 'nor after another start')
  const missing = { ...BOARDS, kind: 'on' as const, missing: ['b8', 'b9'], stopped: [{ id: 'b3', why: 'x' }] }
  t.tellBoards(missing); turn()
  assert.equal(shown[1], '1 coisa do que viaja espera você.')
  t.tellBoards({ ...missing, running: true }); turn()
  t.tellBoards({ ...missing, missing: ['b8'] }); turn()
  assert.equal(shown.length, 2)
  watched = true
  t.tellBoards({ ...missing, missing: ['b7'] }); turn()
  watched = false
  t.travels.changed(); turn()
  assert.equal(shown.length, 2, 'what she saw on the screen is not told after')
  notice.dispose()
})
