// What the person is typing when the issues open again: the tabs of an issue and of a workflow are refused, then read once more over the
// real client (`reread`), and the field is the same element with the same text and the keyboard in it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { doc, refusal, setupActs, tick, type FNode } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'
import { WorkflowPane, type WorkflowHost } from '../../extensions/issues/renderer/workflow-pane.ts'

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick() }
const moving = (): Error => refusal('moving', 'as issues estão sendo levadas; repita daqui a pouco')

test('an answer half typed in the tab of an issue survives the refusal and the reading after it, which brings what changed', async () => {
  const scene = new Scene('a')
  for (const question of ['Qual planta?', 'Quantos andares?']) scene.act((d, st) => askQuestion(d, { question }, st))
  const r = await setupActs(scene)
  const id = scene.items.questions[0]!.id
  r.row(id).querySelectorAll('[data-act]').find((b) => b.dataset.act === 'resolve')!.fire('click')
  r.push(id, 'a nova, com')
  const input = r.input(id)
  const [read, rows] = [r.daemon.request.bind(r.daemon), r.rows().length]
  r.daemon.request = <T>(name: string, args?: unknown): Promise<T> => (name === 'read' ? Promise.reject(moving()) : read<T>(name, args))
  r.client.reread()
  await settle()
  assert.equal(r.input(id), input)
  r.daemon.request = read
  scene.act((d, st) => askQuestion(d, { question: 'E o telhado?' }, st))
  r.client.reread()
  await settle()
  assert.equal(r.rows().length, rows + 1, 'it was read again')
  assert.equal(r.input(id), input, 'the same field')
  assert.deepEqual([input.value, r.pane.hasDraft(), doc.activeElement === input], ['a nova, com', true, true])
  assert.deepEqual(r.daemon.calls, [], 'nothing was sent')
})

test('a text half typed in the tab of a workflow survives it too, and what changed is read once she leaves the editor', async () => {
  let open = true
  let rules = ['medir']
  const daemon: IssuesDaemon = {
    request: async <T>(): Promise<T> => { if (!open) throw moving(); return { data: { workflow: { id: 'w_1', name: 'Obra', line: 'como se faz', rules } } } as T },
    onEvent: () => ({ dispose: () => {} }),
  }
  const client = new IssuesClient(daemon)
  const pane = new WorkflowPane({ client, bar: () => ({ element: doc.createElement('div'), dispose: () => {} }) } as unknown as WorkflowHost, 'w_1')
  pane.init({ api: { id: 'workflow:w_1' } } as never)
  await settle()
  const row = (id: string): { run(): void } => pane.menuRows().find((x) => x !== 'sep' && 'id' in x && x.id === id) as never
  const ids = pane.menuRows().flatMap((x) => (x !== 'sep' && 'id' in x ? [x.id!] : []))
  row(ids.find((x) => /edit/.test(x))!).run()
  const field = (): FNode => (pane.element as unknown as FNode).querySelector('.sw-in')!
  const input = field()
  input.value += '\n- pintar'
  const typed = input.value
  open = false
  client.reread()
  await settle()
  // Hidden and seen again while refused: the refusal is said and the text stays.
  pane.setVisible(false); pane.setVisible(true)
  await settle()
  assert.equal(field(), input)
  open = true
  rules = ['medir duas vezes']
  client.reread()
  await settle()
  pane.setVisible(false); pane.setVisible(true)
  await settle()
  assert.deepEqual([field() === input, input.value, pane.hasDraft()], [true, typed, true])
  row(pane.menuRows().flatMap((x) => (x !== 'sep' && 'id' in x && /cancel/.test(x.id!) ? [x.id!] : []))[0]!).run()
  await settle()
  assert.deepEqual([pane.snapshot().rules, pane.hasDraft()], [['medir duas vezes'], false])
  pane.dispose()
})
