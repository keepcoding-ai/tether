// The rules of the workflow changed by somebody else while the person writes them on the issue's tab: the line says who, the new rules
// are there on demand, and her save still writes her text. Her own save coming back as an event is not somebody else's change.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { setupActs, tick, type ActsRig, type FNode } from './issues-acts-rig.ts'
import { ANA, PERSON, Scene } from './issues-screen-fixture.ts'
import { setRules } from '../../extensions/issues/workflow-rules.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick() }
const rulesAs = (s: Scene, texts: string[], by = ANA): IssueEvent => s.act((d, st) => setRules(d, texts, st, { said: 'mudou o workflow' }), by)
const section = (r: ActsRig): FNode => r.el.querySelectorAll('.is-fs').find((e) => e.dataset.sec === 'workflow')!
const input = (r: ActsRig): FNode => section(r).querySelector('.is-wf-in')!
const btn = (r: ActsRig, name: string): FNode => { const b = section(r).querySelectorAll('[data-wf]').find((x) => x.dataset.wf === name); assert.ok(b, `the button ${name}`); return b }
const shown = (r: ActsRig): string[] => section(r).querySelector('.is-fb')!.querySelectorAll('[data-wf]').filter((b) => !b.hidden).map((b) => b.textContent)
const taken = (r: ActsRig): FNode => section(r).querySelector('.is-wf-tk')!
const sent = (r: ActsRig): unknown[] => r.daemon.named('workflow').map((c) => c.args.text)

/** An issue with two rules, the field open, and her text typed in it. */
const writing = async (): Promise<ActsRig> => {
  const s = new Scene('a')
  rulesAs(s, ['testar antes', 'avisar no canal'])
  const r = await setupActs(s)
  section(r).querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 })
  r.menuRow('issues.wf-edit').run()
  assert.equal(r.pane.workflowState().editing, true)
  input(r).value = 'testar antes\navisar a pessoa'
  input(r).fire('input')
  return r
}
/** The daemon does what `workflow set` asks; its event comes before the answer. */
const saving = (r: ActsRig): void => {
  r.daemon.handler = (name, args) => {
    if (name === 'workflow') r.daemon.emit(rulesAs(r.scene, String(args.text).split('\n'), PERSON))
    return name === 'activity' ? [] : { acted: true }
  }
}

describe('the rules changed by somebody else while she writes', () => {
  const clash = async (): Promise<ActsRig> => {
    const r = await writing()
    r.daemon.handler = (name) => (name === 'activity' ? [{ n: 4, at: '', by: 'a1', byName: 'ana', act: 'describe', text: 'mudou a descrição' }, { n: 3, at: '', by: 'k2', byName: 'kai', act: 'workflow', text: 'mudou o workflow: 3 regras' }] : { acted: true })
    r.daemon.emit(rulesAs(r.scene, ['testar antes', 'avisar no canal', 'pedir revisão']))
    await settle()
    return r
  }

  test('it says who, her text stays, the new rules show on demand, and "Se você salvar, vale a sua."', async () => {
    const r = await clash()
    assert.equal(taken(r).hidden, false)
    assert.equal(taken(r).textContent, 'kai mudou as regras enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(input(r).value, 'testar antes\navisar a pessoa')
    assert.deepEqual(shown(r), ['Salvar assim mesmo', 'Ver as regras novas', 'Descartar'])
    assert.equal(r.daemon.named('activity').length, 1)
    btn(r, 'see').fire('click')
    assert.equal(taken(r).textContent, 'kai mudou as regras enquanto você escrevia. Se você salvar, vale a sua.testar antesavisar no canalpedir revisão')
    assert.equal(btn(r, 'see').textContent, 'Esconder as regras novas')
    btn(r, 'see').fire('click')
    assert.equal(taken(r).querySelector('.is-wf-new'), null)
  })

  test('saving then writes her text over theirs', async () => {
    const r = await clash()
    saving(r)
    btn(r, 'save').fire('click')
    await settle()
    assert.deepEqual(sent(r), ['testar antes\navisar a pessoa'])
    assert.equal(r.pane.workflowState().editing, false)
    assert.deepEqual(r.scene.document().workflow!.map((x) => x.text), ['testar antes', 'avisar a pessoa'])
  })

  test('a change that says her draft, or that went back to her base, tells nothing', async () => {
    const r = await clash()
    r.daemon.emit(rulesAs(r.scene, ['testar antes', 'avisar no canal']))
    await settle()
    assert.equal(taken(r).hidden, true)
    assert.deepEqual(shown(r), ['Salvar', 'Cancelar'])
    r.daemon.emit(rulesAs(r.scene, ['testar antes', 'avisar a pessoa']))
    await settle()
    assert.equal(taken(r).hidden, true)
  })

  test('her own save coming back as an event shows no line', async () => {
    const r = await writing()
    let line: boolean | undefined
    r.daemon.handler = (name, args) => {
      if (name === 'workflow') { r.daemon.emit(rulesAs(r.scene, String(args.text).split('\n'), PERSON)); line = !taken(r).hidden }
      return name === 'activity' ? [] : { acted: true }
    }
    btn(r, 'save').fire('click')
    await settle()
    assert.equal(line, false)
    assert.deepEqual(sent(r), ['testar antes\navisar a pessoa'])
    assert.equal(r.daemon.named('activity').length, 0, 'nobody is asked who changed it')
    assert.equal(r.pane.workflowState().editing, false)
  })
})

describe('a deviation row of the workflow', () => {
  test('carries the owner\'s badge before "fez diferente" and the deviation mark (the amber border is the CSS\'s)', async () => {
    const s = new Scene('a')
    const by = { at: '2026-12-12T10:00:00.000Z', by: 'a1', byName: 'ana', updated: '2026-12-12T10:00:00.000Z' }
    s.items = { ...s.items, workflow: [{ id: 'r1', text: 'testar antes', ...by }], dev: [{ id: 'dev1', text: 'publicou sem testar', why: 'o hotfix era urgente', ...by }] } as never
    const r = await setupActs(s)
    await settle()
    const row = section(r).querySelectorAll('.wf-it').find((e) => e.dataset.id === 'dev1')!
    assert.ok(row, 'the deviation row is drawn')
    assert.equal(row.dataset.k, 'dev')
    const head = row.querySelector('.is-dv-h')!
    assert.ok(head.querySelector('.aid-view'), 'the owner\'s badge is in the head')
    assert.equal(head.querySelector('.aid-name')!.textContent, 'ana')
    assert.match(head.textContent, /^ana fez diferente, /)
    const rule = section(r).querySelectorAll('.wf-it').find((e) => e.dataset.id === 'r1')!
    assert.equal(rule.querySelector('.aid-view'), null, 'a rule has no badge')
  })
})

describe('the workflow section as the drawing has it', () => {
  const withModel = async (base: string[]): Promise<ActsRig> => {
    const s = new Scene('a')
    const by = { at: '2026-12-12T10:00:00.000Z', by: 'a1', byName: 'ana', updated: '2026-12-12T10:00:00.000Z' }
    s.items = { ...s.items, workflow: [{ id: 'r1', text: 'a', ...by }, { id: 'r2', text: 'b', ...by }] } as never
    const read = s.document.bind(s)
    s.document = () => ({ ...read(), wf: { from: ['w_0000000'], fromName: ['deploy'], base } })
    const r = await setupActs(s)
    await settle()
    return r
  }

  test('the origin line starts with the list-checks icon and, with nothing changed, says only the model', async () => {
    const r = await withModel(['a', 'b'])
    const from = section(r).querySelector('.is-wf-from')!
    assert.ok(from.querySelector('svg'), 'the icon is first in the line')
    assert.equal(from.textContent, 'modelo deploy')
  })

  test('the origin line says what changed here', async () => {
    const r = await withModel(['a'])
    assert.equal(section(r).querySelector('.is-wf-from')!.textContent, 'modelo deploy. Mudou aqui: 1 regra a mais')
  })

  test('each rule is a list item, and the list is the section body', async () => {
    const r = await withModel(['a', 'b'])
    const rows = section(r).querySelectorAll('.wf-it')
    assert.deepEqual(rows.map((e) => e.getAttribute('role')), ['listitem', 'listitem'])
    assert.equal(section(r).querySelector('.is-fbd')!.getAttribute('role'), 'list')
  })
})
