// A delivery in the pad's list shows the file the agent delivered, to look at before approving: "Entrega:", a button with the
// file's icon and name, and the delivery's title on a line of its own (a one-line row shows the file alone). A press on the
// button opens the file with the gestures of an attachment's name, and never opens the issue.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './issues-pane-rig.ts'
import type { FNode } from './issues-pane-rig.ts'
import { bindRow, createRow, fileGesture, type FilePorts, type IssueItem, type RowEnv } from '../../extensions/issues/renderer/pad-rows.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const base: Summary = {
  id: 'i_0000001', number: 1, title: 'O menu', stage: 'doing', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: '2026-12-10T10:00:00.000Z', withYou: 1, questions: 0, delivered: 1, approved: 0, deliverables: 1,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, askSince: '2026-12-10T10:00:00.000Z',
}
const you: IssueItem = { kind: 'issue', key: 'g|i_0000001', id: 'i_0000001', you: true, closed: false }

function rig(s: Summary, item: IssueItem = you) {
  let now = s
  const env: RowEnv = {
    summary: () => now,
    now: () => Date.parse('2026-12-14T10:00:00.000Z'),
    terms: () => [],
    loose: () => false,
    chip: () => ({ key: 'none', build: () => undefined }),
    tabOpen: () => false,
    picked: () => false,
    groupPicked: () => false,
    box: () => undefined,
    linkify: (t) => document.createTextNode(t),
    mac: false,
  }
  const row = createRow('issue') as unknown as FNode
  const bind = (next?: Summary): void => { if (next) now = next; bindRow(row as never, item, env) }
  bind()
  const say = row.querySelector('.ip-rs')!
  const file = row.querySelector('.ip-fb')!
  const title = row.querySelector('.ip-rst')!
  return { row, bind, say, file, title, lead: row.querySelector('.ip-al')! }
}

test('a delivery with a file: "Entrega:", the file as a button with its name, the title on its own line', () => {
  const r = rig({ ...base, delivery: { id: 'd1', text: 'O menu medido', file: 'menu.png' } })
  assert.equal(r.lead.textContent, 'Entrega:')
  assert.equal(r.file.hidden, false)
  assert.equal(r.file.dataset.a, 'file')
  assert.equal(r.file.dataset.file, 'menu.png')
  assert.equal(r.file.querySelector('.ip-fbn')!.textContent, 'menu.png')
  assert.ok(r.file.querySelector('svg'), 'the icon of its kind')
  assert.match(r.file.title, /^menu\.png\nClique: espiar\nCtrl\+clique: abrir em guia/)
  assert.equal(r.title.textContent, 'O menu medido')
  assert.equal(r.title.hidden, false)
  assert.equal(r.say.classList.contains('dv'), true, 'the title goes to a line of its own')
  assert.deepEqual(r.say.children.map((c) => c.className.split(' ')[0]), ['ip-al', 'ip-fb', 'ip-rst'])
})

test('a one-line row shows the file alone', () => {
  const r = rig({ ...base, delivery: { id: 'd1', text: 'O menu medido', file: 'menu.png' } }, { ...you, you: false })
  assert.equal(r.file.hidden, false)
  assert.equal(r.title.hidden, true)
})

test('a delivery without a file says its title and shows no button', () => {
  const r = rig({ ...base, delivery: { id: 'd1', text: 'O menu medido' } })
  assert.equal(r.lead.textContent, 'Entrega:')
  assert.equal(r.file.hidden, true)
  assert.equal(r.title.textContent, 'O menu medido')
  assert.equal(r.title.hidden, false)
  assert.equal(r.say.classList.contains('dv'), false)
})

test('a file taken out of the issue (the daemon takes it off the delivery): the button goes, the title stays', () => {
  const r = rig({ ...base, delivery: { id: 'd1', text: 'O menu medido', file: 'menu.png' } })
  r.bind({ ...base, updated: '2026-12-11T10:00:00.000Z', delivery: { id: 'd1', text: 'O menu medido' } })
  assert.equal(r.file.hidden, true)
  assert.equal(r.file.dataset.file, undefined)
  assert.equal(r.title.textContent, 'O menu medido')
  assert.equal(r.title.hidden, false)
})

test('a click on the file peeks it, a modified click opens it in a tab; the issue does not open', async () => {
  const r = rig({ ...base, delivery: { id: 'd1', text: 'O menu medido', file: 'menu.png' } })
  const opened: string[] = []
  const ports: FilePorts = {
    pathOf: (issue, name) => Promise.resolve(`C:/issues/${issue}/${name}`),
    open: (path, how) => { opened.push(`${how} ${path}`) },
    say: () => {},
    mac: false,
  }
  const press = (init: object): { on: boolean; prevented: boolean } => {
    let on = false
    const ev = r.file.querySelector('.ip-fbn')!.fire('click', { button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init })
    on = fileGesture(ev as unknown as MouseEvent, ports)
    return { on, prevented: ev.defaultPrevented }
  }
  assert.deepEqual(press({}), { on: true, prevented: true })
  assert.deepEqual(press({ ctrlKey: true }), { on: true, prevented: true })
  await new Promise((done) => setTimeout(done, 0))
  assert.deepEqual(opened, ['peek C:/issues/i_0000001/menu.png', 'open C:/issues/i_0000001/menu.png'])
  const elsewhere = r.title.fire('click', { button: 0 })
  assert.equal(fileGesture(elsewhere as unknown as MouseEvent, ports), false, 'the rest of the row is the row\'s')
})
