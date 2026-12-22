// The issue's desk on the screen: the bar's word, the ⋯ rows and the requests they send. Counts and calls, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene } from './issues-screen-fixture.ts'
import { deskWord, propsOf } from '../../extensions/issues/renderer/view-rules.ts'

const inDesk = (id?: string): Scene => { const s = new Scene('a\nb'); if (id) s.issue.desk = id; return s }
const barWords = (r: ActsRig): string[] => r.el.querySelectorAll('.is-pr').map((e) => e.textContent ?? '')
const open = (r: ActsRig): string[] => { r.el.querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 }); return r.menuIds() }

describe('the desk on the bar and in the rules', () => {
  test('the word: the name, "sem mesa" without a desk, "mesa removida" when the id no longer exists', () => {
    assert.deepEqual([deskWord('d1', 'Obra'), deskWord(undefined, undefined), deskWord('d9', undefined)], ['Obra', 'sem mesa', 'mesa removida'])
    const p = propsOf(inDesk('d_obra').document().summary, undefined, (id) => (id === 'd_obra' ? 'Obra' : undefined)).find((x) => x.key === 'desk')
    assert.deepEqual([p?.value, p?.main], [{ kind: 'desk', id: 'd_obra', word: 'Obra' }, false])
    assert.equal(propsOf(inDesk().document().summary).some((x) => x.key === 'desk'), false, 'no desk, no row')
  })

  test('the open table shows the desk\'s name or "mesa removida"; folded, or in no desk, nothing', async () => {
    const opened = async (id?: string): Promise<string[]> => { const r = await setupActs(inDesk(id)); r.el.querySelector('.is-pb-x')!.fire('click'); return barWords(r) }
    assert.ok((await opened('d_obra')).includes('Obra'))
    assert.ok((await opened('d_sumiu')).includes('mesa removida'))
    assert.ok(!(await opened()).some((w) => /mesa/.test(w)))
    assert.ok(!barWords(await setupActs(inDesk('d_obra'))).includes('Obra'), 'folded: the desk is not one of the main values')
  })
})

describe('the ⋯ rows of the desk', () => {
  test('"Levar para" lists the desks; "Fora de mesa" only while the issue is in one, after a separator', async () => {
    const none = await setupActs(inDesk())
    const a = open(none)
    assert.deepEqual(a.slice(a.indexOf('issues.desk-move')).slice(0, 3), ['issues.desk-move', 'issues.desk-to-d_obra', 'issues.desk-to-d_casa'])
    assert.deepEqual(a.slice(a.indexOf('issues.desk-to-d_casa') + 1).slice(0, 2), ['-', 'issues.desk-to-drawer'], 'the drawers after a separator')
    assert.ok(!a.includes('issues.desk-out'))
    assert.notEqual(a[a.indexOf('issues.desk-to-drawer-4') + 1], '-', 'no separator for a "Fora de mesa" that is not there')
    assert.equal(none.menuRow('issues.desk-move').label, 'Levar para')
    const some = await setupActs(inDesk('d_obra'))
    const b = open(some)
    const at = b.indexOf('issues.desk-to-d_casa')
    assert.deepEqual(b.slice(at, at + 3), ['issues.desk-to-d_casa', '-', 'issues.desk-to-drawer'])
    const last = b.indexOf('issues.desk-to-drawer-4')
    assert.deepEqual(b.slice(last, last + 3), ['issues.desk-to-drawer-4', '-', 'issues.desk-out'])
    assert.equal(some.menuRow('issues.desk-out').label, 'Fora de mesa')
  })

  test('a desk row moves the issue there; the current one says "está aqui" and asks nothing', async () => {
    const r = await setupActs(inDesk())
    open(r)
    assert.equal(r.menuRow('issues.desk-to-d_casa').label, '※ Casa')
    r.menuRow('issues.desk-to-d_casa').run()
    await tick()
    assert.deepEqual(r.daemon.named('desk').map((c) => c.args), [{ issue: ISSUE_ID, desk: 'd_casa' }])
    const t = await setupActs(inDesk('d_obra'))
    open(t)
    const here = t.menuRow('issues.desk-to-d_obra')
    assert.deepEqual([here.hint, here.disabled], ['está aqui', true])
    here.run()
    await tick()
    assert.deepEqual(t.daemon.named('desk'), [])
  })

  test('the drawers come with their names and no ※; the one that holds the issue says "está aqui"', async () => {
    const r = await setupActs(inDesk('drawer-2'))
    open(r)
    const here = r.menuRow('issues.desk-to-drawer-2')
    assert.deepEqual([here.label, here.icon, here.hint, here.disabled], ['Recados', 'lightning', 'está aqui', true])
    assert.equal(r.menuRow('issues.desk-to-drawer').label, 'Gaveta')
    r.menuRow('issues.desk-to-drawer').run()
    await tick()
    assert.deepEqual(r.daemon.named('desk').map((c) => c.args), [{ issue: ISSUE_ID, desk: 'drawer' }])
  })

  test('the property reads a drawer by its name, default or renamed', async () => {
    for (const [id, name] of [['drawer', 'Gaveta'], ['drawer-2', 'Recados']] as const) {
      const r = await setupActs(inDesk(id))
      r.el.querySelector('.is-pb-x')!.fire('click')
      assert.ok(barWords(r).includes(name) && !barWords(r).includes('mesa removida'))
    }
  })

  test('taking out sends the empty desk', async () => {
    const r = await setupActs(inDesk('d_obra'))
    open(r)
    r.menuRow('issues.desk-out').run()
    await tick()
    assert.deepEqual(r.daemon.named('desk').map((c) => c.args), [{ issue: ISSUE_ID, desk: '' }])
  })
})
