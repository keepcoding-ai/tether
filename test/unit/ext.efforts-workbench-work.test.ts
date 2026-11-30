// What a Workbench would lose if it went away (extensions/efforts/renderer/workbench-work.ts), each instance by itself: its
// two forms, what is in progress, and what nothing of it may touch afterwards. The real extension runs on a stand-in page
// (support/workbench-dom.ts). Read as the core reads it (app/renderer/pane-work.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { captureWork, readPending, restoreWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import { at, BENCH, BenchHouse, FakeElement, label, loadWorkbench, page, pick, settle, summary, type Bench } from './support/workbench-dom.ts'
import { type } from './support/effort-dom.ts'
import { neverLost, noGap } from './support/gap-rig.ts'

const SECRET = 'segredo-do-texto'

let house: BenchHouse
before(loadWorkbench)
beforeEach(() => {
  page.body.replaceChildren()
  page.activeElement = null
  house = new BenchHouse()
  house.start()
})
afterEach(() => { house.end() })

const pending = (bench: Bench): readonly PendingItem[] => {
  const p = readPending('content', bench)
  if (p === 'unknown') throw new Error('the pane did not answer')
  return p
}
const labels = (bench: Bench): string[] => pending(bench).map(i => i.label)
const ids = (bench: Bench): string[] => pending(bench).map(i => i.id)
const capture = (bench: Bench): unknown => captureWork(workOf('content', bench), pending(bench))?.value
const restore = (bench: Bench, draft: unknown): boolean => restoreWork(workOf('content', bench), draft)

/** The pane goes and another takes its place, as a move does. */
const moved = async (bench: Bench): Promise<Bench> => {
  const draft = captureWork(workOf('content', bench), readPending('content', bench))
  house.gone(bench)
  const next = await house.open()
  if (draft) restoreWork(workOf('content', next), draft.value)
  await settle()
  return next
}

// ---- the forms
const CREATE = '.ef-dialog'
const TITLE = '.ef-dialog input[aria-required]'
const OWNER = '.ef-dialog [data-label="Dono"]'
const DESK = '.ef-dialog [data-label="Mesa"]'
const LABEL = '.ef-led'
const TEXT = '.ef-led input[aria-required]'
const has = (bench: { element: FakeElement }, selector: string): boolean => bench.element.querySelector(selector) !== null
const value = (bench: { element: FakeElement }, selector: string): string | undefined => bench.element.querySelector(selector)?.value
const words = (bench: { element: FakeElement }, selector: string): string => at(bench, `${selector} .tsel-t`).textContent
const openCreate = (bench: Bench): void => { at(bench, '.ef-head .ef-btn.pri').click() }
const openPop = (bench: Bench): void => { at(bench, '.ef-fbtn').click() }
const openNewLabel = (bench: Bench): void => { openPop(bench); at(bench, '.ef-pop-new').click() }
const openLabel = (bench: Bench, id = 'l1'): void => { openPop(bench); at(bench, `.ef-pop-row[data-label="${id}"] .edit`).click() }
const submit = (bench: { element: FakeElement }, form: string): void => { at(bench, form).fire('submit') }
const button = (root: FakeElement, text: string): FakeElement => {
  const b = root.querySelectorAll('button').find(x => x.textContent === text)
  if (!b) throw new Error(`no button ${text}`)
  return b
}
const error = (bench: { element: FakeElement }): string => at(bench, '.ef-dialog .ef-err').textContent
const fillCreate = (bench: Bench, title = SECRET): void => { openCreate(bench); type(bench, TITLE, title); pick(at(bench, OWNER), 'ana') }

describe('workbench work: what was lost', () => {
  test('the pane is rebuilt: the new effort comes back', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const next = await moved(bench)
    assert.deepEqual([value(next, TITLE), value(next, OWNER)], [SECRET, 'a1'])
  })

  test('the pane is rebuilt: the label comes back', async () => {
    const bench = await house.open()
    openLabel(bench)
    type(bench, TEXT, 'outro texto')
    assert.equal(value(await moved(bench), TEXT), 'outro texto')
  })

  test('Esc while the effort is being created, then a refusal: the title is still there', async () => {
    const bench = await house.open()
    fillCreate(bench)
    submit(bench, CREATE)
    at(bench, TITLE).fire('keydown', { key: 'Escape' })
    house.last('create').reject(new Error('não'))
    await settle()
    assert.deepEqual([value(bench, TITLE), error(bench)], [SECRET, 'não'])
  })

  test('Esc while the label is being saved, then a refusal: the text is still there', async () => {
    const bench = await house.open()
    openNewLabel(bench)
    type(bench, TEXT, SECRET)
    submit(bench, LABEL)
    at(bench, TEXT).fire('keydown', { key: 'Escape' })
    house.last('label').reject(new Error('não'))
    await settle()
    assert.equal(value(bench, TEXT), SECRET)
  })

  test('the owner chosen is gone and another comes: she chooses that one with the title still there', async () => {
    house.agents = [{ id: 'a1', name: 'ana' }]
    const bench = await house.open()
    fillCreate(bench)
    await house.setWorld({ agents: [{ id: 'a3', name: 'caio' }] })
    pick(at(bench, OWNER), 'caio')
    submit(bench, CREATE)
    assert.deepEqual(house.last('create').args, { title: SECRET, owner: 'a3', desk: 'm1' })
  })

  test('a label removed by a pane that is gone already changes no params', async () => {
    const bench = await house.open({ wb: { filter: { labels: ['l1'] } } })
    openLabel(bench)
    button(at(bench, LABEL), 'Remover etiqueta').click()
    button(at(bench, LABEL), 'Remover').click()
    house.gone(bench)
    const before = house.params.length
    house.last('unlabel').resolve()
    await settle()
    assert.equal(house.params.length, before)
  })
})

/** Each form: how to open it untouched, how to write in it, how to read it, how it is as it opened, and its words. */
const FORMS: Array<{ name: string; label: string; form: string; open(b: Bench): void; write(b: Bench, text: string): void; read(b: Bench): string | undefined; back: string }> = [
  { name: 'new effort', label: 'frente não criada', form: CREATE, open: openCreate, write: (b, t) => { type(b, TITLE, t) }, read: b => value(b, TITLE), back: '' },
  { name: 'new label', label: 'etiqueta não criada', form: LABEL, open: openNewLabel, write: (b, t) => { type(b, TEXT, t) }, read: b => value(b, TEXT), back: '' },
  { name: 'label', label: 'etiqueta não salva', form: LABEL, open: b => { openLabel(b) }, write: (b, t) => { type(b, TEXT, t) }, read: b => value(b, TEXT), back: 'Etiqueta l1' },
]
const left = (bench: Bench): FakeElement[] => { const box = at(bench, '.ef-ep-left'); return box.hidden ? [] : box.querySelectorAll('.ef-field') }
const leftTexts = (bench: Bench): string[] => left(bench).map(r => r.querySelector('textarea')?.value ?? '')
const fixed = (bench: Bench): string[] => pending(bench).filter(i => !i.movable).map(i => i.label)
const chip = (bench: Bench, words: string): FakeElement | undefined => bench.element.querySelectorAll('.ef-pickbtn').find(b => b.textContent.startsWith(words))
const pressed = (bench: Bench): string[] => bench.element.querySelectorAll('.ef-pickbtn').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent)
const escape = (bench: Bench): void => { at(bench, '.ef-dialog').fire('keydown', { key: 'Escape' }) }

describe('workbench work: the forms', () => {
  test('a pane with no form open has nothing to lose', async () => {
    const bench = await house.open()
    assert.deepEqual([pending(bench), capture(bench)], [[], undefined])
  })

  for (const f of FORMS) {
    test(`${f.name}: opened and untouched is nothing; written is pending; as it was is nothing again`, async () => {
      const bench = await house.open()
      f.open(bench)
      assert.deepEqual([labels(bench), capture(bench)], [[], undefined])
      f.write(bench, SECRET)
      assert.deepEqual(pending(bench).map(i => [i.label, i.movable]), [[f.label, true]])
      f.write(bench, f.back)
      assert.deepEqual(labels(bench), [])
      f.write(bench, SECRET)
      escape(bench)
      await settle()
      assert.deepEqual([labels(bench), capture(bench)], [[], undefined], 'closed by her')
    })

    test(`${f.name}: the id stays while nothing changes, is new on a change, and says nothing of it`, async () => {
      const bench = await house.open()
      f.open(bench)
      f.write(bench, SECRET)
      const first = ids(bench)
      assert.deepEqual(ids(bench), first)
      await house.setEffort(summary('e_2'))
      await house.setLabels([label('l1', { text: 'Renomeada' }), label('l3')])
      await house.setWorld({ agents: [{ id: 'a1', name: 'outra' }], desks: [{ id: 'm1', name: 'Outra' }] })
      assert.deepEqual([ids(bench), f.read(bench)], [first, SECRET], 'an event changes nothing')
      f.write(bench, `${SECRET} 2`)
      assert.notDeepEqual(ids(bench), first)
      const said = JSON.stringify(pending(bench))
      for (const word of [SECRET, 'Etiqueta l1', 'l1', 'Obra', 'ana']) assert.ok(!said.includes(word), said)
    })

    test(`${f.name}: goes to the new pane before it loads, stays through its paintings, and goes on to a third one`, async () => {
      const bench = await house.open()
      f.open(bench)
      f.write(bench, SECRET)
      const draft = capture(bench)
      house.end()

      // The extension starts over, and its lists have not come yet.
      house = new BenchHouse()
      house.loading = true
      house.start()
      const second = await house.open()
      assert.equal(restore(second, draft), true)
      assert.deepEqual([labels(second), fixed(second), f.read(second)], [[f.label], [], undefined], 'pending before it loads')
      assert.equal(restore(second, draft), true, 'the same again')
      assert.equal(pending(second).length, 1)
      const early = capture(second)
      await house.answerLists()
      assert.deepEqual([f.read(second), labels(second), left(second).length], [SECRET, [f.label], 0])
      await house.setEffort(summary('e_2'))
      assert.equal(restore(second, draft), true)
      assert.deepEqual([f.read(second), labels(second), second.element.querySelectorAll('.ef-dialog').length], [SECRET, [f.label], 1], 'not put back twice')
      escape(second)
      await settle()
      assert.equal(restore(second, draft), true)
      assert.deepEqual([f.read(second), labels(second)], [undefined, []], 'nor after she closed it')

      f.open(second)
      f.write(second, SECRET)
      const late = capture(second)
      house.gone(second)
      for (const again of [early, late]) {
        const third = await house.open()
        assert.equal(restore(third, again), true)
        assert.deepEqual([f.read(third), labels(third)], [SECRET, [f.label]])
        f.write(third, f.back)
        assert.deepEqual(labels(third), [])
        house.gone(third)
      }
      assert.deepEqual(house.asked, [], 'nothing was sent')
    })

    test(`${f.name}: given back, it takes the focus from nobody`, async () => {
      const bench = await house.open()
      f.open(bench)
      f.write(bench, SECRET)
      const draft = capture(bench)
      house.gone(bench)
      const other = new FakeElement('input')
      page.body.append(other)
      const next = await house.open()
      other.focus()
      assert.equal(restore(next, draft), true)
      await house.setEffort(summary('e_2'))
      assert.deepEqual([page.activeElement === other, f.read(next)], [true, SECRET])
    })

    test(`${f.name}: what is written after it came back is hers, with the same draft again and any event`, async () => {
      const bench = await house.open()
      f.open(bench)
      f.write(bench, SECRET)
      const draft = capture(bench)
      const next = await moved(bench)
      f.write(next, 'escrito depois')
      restore(next, draft)
      await house.setEffort(summary('e_2'))
      await house.setLabels([])
      assert.deepEqual([f.read(next), labels(next)], ['escrito depois', [f.label]])
    })

    test(`${f.name}: never in the params the layout saves`, async () => {
      const bench = await house.open()
      f.open(bench)
      f.write(bench, SECRET)
      at(bench, '[data-view="list"]').click()
      const next = await moved(bench)
      at(next, '[data-view="mural"]').click()
      at(next, '.ef-pill').click()
      await house.setEffort(summary('e_2'))
      assert.ok(house.params.length >= 3)
      assert.ok(!JSON.stringify(house.params).includes(SECRET))
      assert.ok(house.params.every(p => Object.keys(p).join() === 'wb'))
      assert.deepEqual(Object.keys(house.params.at(-1)!.wb as object).sort(), ['allDone', 'desk', 'filter', 'sort', 'view'])
    })
  }

  test('the new effort starts with the desk of the board or the current one; that alone is nothing, another choice is', async () => {
    for (const [params, desk] of [[{}, 'm1'], [{ wb: { desk: 'm2' } }, 'm2'], [{ wb: { desk: '-' } }, 'm1']] as const) {
      const bench = await house.open(params)
      openCreate(bench)
      assert.deepEqual([value(bench, DESK), labels(bench)], [desk, []])
      house.gone(bench)
    }
    const bench = await house.open({ wb: { filter: { labels: ['l1'] } } })
    openCreate(bench)
    assert.deepEqual([pressed(bench), labels(bench)], [[], []], 'the filter gives it no label')
    const set = (what: string, words: string): void => { pick(at(bench, what), words) }
    for (const [act, undo] of [
      [() => { set(DESK, 'Sem mesa') }, () => { set(DESK, 'Obra') }],
      [() => { set(DESK, 'Horta') }, () => { set(DESK, 'Obra') }],
      [() => { chip(bench, 'Etiqueta l2')!.click() }, () => { chip(bench, 'Etiqueta l2')!.click() }],
    ]) {
      act!()
      assert.deepEqual(labels(bench), ['frente não criada'])
      undo!()
      assert.deepEqual(labels(bench), [])
    }
    set(OWNER, 'bia')
    assert.deepEqual(labels(bench), ['frente não criada'])
  })

  test('the new effort comes back whole, over the desk it had opened with, not the one of now', async () => {
    const bench = await house.open()
    fillCreate(bench)
    chip(bench, 'Etiqueta l2')!.click()
    house.desk = 'm2'
    const next = await moved(bench)
    assert.deepEqual([value(next, TITLE), value(next, OWNER), value(next, DESK), pressed(next)], [SECRET, 'a1', 'm1', ['Etiqueta l2']])
    type(next, TITLE, '')
    chip(next, 'Etiqueta l2')!.click()
    assert.deepEqual(labels(next), ['frente não criada'], 'the owner is still chosen')
    submit(next, CREATE)
    assert.deepEqual([error(next), house.asked.length], ['Dê um título à frente.', 0])
    type(next, TITLE, SECRET)
    submit(next, CREATE)
    assert.deepEqual(house.last('create').args, { title: SECRET, owner: 'a1', desk: 'm1' })
  })

  test('"Sem mesa" chosen comes back as chosen', async () => {
    const bench = await house.open()
    openCreate(bench)
    pick(at(bench, DESK), 'Sem mesa')
    const next = await moved(bench)
    assert.deepEqual([value(next, DESK), labels(next)], ['', ['frente não criada']])
  })

  test('the label takes its icon and colours along; each alone is pending; the search of icons and half a colour are not', async () => {
    const bench = await house.open()
    openNewLabel(bench)
    const search = bench.element.querySelectorAll('.ef-led input').find(i => (i as unknown as { type: string }).type === 'search')!
    search.value = 'casa'
    search.fire('input')
    type(bench, '.ef-led-hex', '#12')
    assert.deepEqual(labels(bench), [])
    type(bench, '.ef-led-hex', '#123456')
    assert.deepEqual(labels(bench), ['etiqueta não criada'])
    const icon = bench.element.querySelectorAll('.ef-led-ic').find(i => i.dataset.icon)!
    icon.click()
    const next = await moved(bench)
    const chosen = next.element.querySelectorAll('.ef-led-ic').find(i => i.getAttribute('aria-checked') === 'true')
    assert.deepEqual([at(next, '.ef-led-hex').value, chosen?.dataset.icon], ['#123456', icon.dataset.icon])
  })

  test('the filter, its search, the view, the order and the question of a removal are nothing to lose', async () => {
    house.labels = Array.from({ length: 12 }, (_, i) => label(`l${i}`))
    house.end()
    house.start()
    const bench = await house.open()
    openPop(bench)
    type(bench, '.ef-pop-q', SECRET)
    at(bench, '[data-view="list"]').click()
    type(bench, '.ef-pop-q', '')
    at(bench, '.ef-pop-row .edit').click()
    button(at(bench, LABEL), 'Remover etiqueta').click()
    assert.deepEqual(labels(bench), [])
  })

  test('one form at a time: another is not opened over it', async () => {
    const bench = await house.open()
    openCreate(bench)
    type(bench, TITLE, SECRET)
    openCreate(bench)
    openNewLabel(bench)
    assert.deepEqual([bench.element.querySelectorAll('.ef-dialog').length, value(bench, TITLE)], [1, SECRET])
    escape(bench)
    await settle()
    openNewLabel(bench)
    assert.ok(has(bench, LABEL))
  })
})

describe('workbench work: what is gone', () => {
  test('the owner, the desk and a label go away under the form: all stays, each says it is gone, and a refusal takes nothing', async () => {
    const bench = await house.open()
    fillCreate(bench)
    pick(at(bench, DESK), 'Horta')
    chip(bench, 'Etiqueta l2')!.click()
    const id = ids(bench)
    await house.setWorld({ agents: [], desks: [] })
    await house.setLabels([])
    const check = (b: Bench): void => {
      assert.deepEqual([value(b, TITLE), words(b, OWNER), words(b, DESK), pressed(b)], [SECRET, 'ana (guia encerrada)', 'Horta (mesa apagada)', ['Etiqueta l2 etiqueta apagada']])
    }
    check(bench)
    assert.deepEqual(ids(bench), id)
    submit(bench, CREATE)
    assert.deepEqual(house.last('create').args, { title: SECRET, owner: 'a1', desk: 'm2', labels: ['l2'] })
    house.last('create').reject(new Error('não há etiqueta'))
    await settle()
    check(bench)

    const next = await moved(bench)
    check(next)
    assert.deepEqual([labels(next), left(next).length], [['frente não criada'], 0])
    chip(next, 'Etiqueta l2')!.click()
    await house.setWorld({ agents: [{ id: 'a1', name: 'ana' }], desks: [{ id: 'm2', name: 'Horta' }] })
    assert.deepEqual([words(next, OWNER), words(next, DESK), next.element.querySelectorAll('.ef-pickbtn').length], ['ana', 'Horta', 0])
  })

  test('they went while the draft was out of any pane: the title comes back, and what is gone says so', async () => {
    const bench = await house.open()
    fillCreate(bench)
    chip(bench, 'Etiqueta l1')!.click()
    const draft = capture(bench)
    house.gone(bench)
    await house.setWorld({ agents: [{ id: 'a2', name: 'bia' }], desks: [] })
    await house.setLabels([label('l2')])
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual([value(next, TITLE), words(next, OWNER), words(next, DESK), pressed(next)], [SECRET, 'ana (guia encerrada)', 'Obra (mesa apagada)', ['Etiqueta l1 etiqueta apagada']])
  })

  test('opened with no agent: one that comes can be chosen', async () => {
    house.agents = []
    const bench = await house.open()
    openCreate(bench)
    assert.deepEqual([words(bench, OWNER), at(bench, OWNER).disabled], ['Nenhum agente vivo', true])
    await house.setWorld({ agents: [{ id: 'a3', name: 'caio' }] })
    assert.deepEqual([words(bench, OWNER), at(bench, OWNER).disabled, labels(bench)], ['Escolha o dono', false, []])
    pick(at(bench, OWNER), 'caio')
    assert.equal(value(bench, OWNER), 'a3')
  })

  test('the label being edited is removed: what was written stays, and after a move it waits in the box', async () => {
    const bench = await house.open()
    openLabel(bench)
    type(bench, TEXT, SECRET)
    await house.setLabels([])
    assert.deepEqual([value(bench, TEXT), labels(bench)], [SECRET, ['etiqueta não salva']])
    const draft = capture(bench)
    const next = await moved(bench)
    assert.deepEqual([has(next, LABEL), labels(next), left(next).length], [false, ['etiqueta não salva'], 1])
    assert.ok(leftTexts(next)[0]!.startsWith(`Etiqueta: Etiqueta l1\nTexto: ${SECRET}\n`))
    button(left(next)[0]!, 'Pôr de volta').click()
    assert.deepEqual([left(next).length, left(next)[0]!.querySelector('.ef-err')!.hidden], [1, false])
    const id = ids(next)
    await house.setEffort(summary('e_2'))
    assert.deepEqual([restore(next, draft), ids(next)], [false, id], 'another pane already has it')

    const third = await moved(next)
    assert.deepEqual([labels(third), leftTexts(third).length], [['etiqueta não salva'], 1])
    button(left(third)[0]!, 'Descartar').click()
    assert.deepEqual([labels(third), left(third).length, capture(third), house.asked], [[], 0, undefined, []])
  })

  test('the label was changed meanwhile: it waits; by hand, what she did not change stays as it is now', async () => {
    const bench = await house.open()
    openLabel(bench)
    type(bench, TEXT, SECRET)
    const draft = capture(bench)
    house.gone(bench)
    await house.setLabels([label('l1', { text: 'De fora', bg: '#00ff00', pinned: true })])
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual([has(next, LABEL), left(next).length], [false, 1])
    button(left(next)[0]!, 'Pôr de volta').click()
    assert.deepEqual([value(next, TEXT), left(next).length, labels(next), house.asked], [SECRET, 0, ['etiqueta não salva'], []])
    submit(next, LABEL)
    assert.deepEqual(house.last('label').args, { id: 'l1', text: SECRET, fg: '#16181d', bg: '#00ff00', pinned: true })
  })

  test('a label only pinned meanwhile is the same: it goes back by itself', async () => {
    const bench = await house.open()
    openLabel(bench)
    type(bench, TEXT, SECRET)
    house.labels = [label('l1', { pinned: true })]
    await house.setLabels(house.labels)
    const next = await moved(bench)
    assert.deepEqual([value(next, TEXT), left(next).length], [SECRET, 0])
  })

  test('over a form of hers it is never drawn: refused while that has something, in the box while it is untouched', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const draft = capture(bench)
    house.gone(bench)

    const busy = await house.open()
    openNewLabel(busy)
    type(busy, TEXT, 'dela')
    assert.equal(restore(busy, draft), false)
    assert.deepEqual([value(busy, TEXT), labels(busy), left(busy).length], ['dela', ['etiqueta não criada'], 0])
    escape(busy)
    await settle()
    assert.equal(restore(busy, draft), true, 'taken once there is nothing')
    assert.equal(value(busy, TITLE), SECRET)
    const again = capture(busy)
    house.gone(busy)

    const next = await house.open()
    openNewLabel(next)
    const focused = page.activeElement
    assert.equal(restore(next, again), true)
    assert.deepEqual([next.element.querySelectorAll('.ef-dialog').length, has(next, LABEL), page.activeElement === focused], [1, true, true])
    assert.deepEqual([labels(next), leftTexts(next)], [['frente não criada'], [`Título: ${SECRET}\nDono: ana\nMesa: Obra`]])
    type(next, TEXT, 'dela')
    button(left(next)[0]!, 'Pôr de volta').click()
    assert.deepEqual([value(next, TEXT), labels(next)], ['dela', ['etiqueta não criada', 'frente não criada']])
    escape(next)
    await settle()
    button(left(next)[0]!, 'Pôr de volta').click()
    assert.deepEqual([value(next, TITLE), left(next).length, labels(next)], [SECRET, 0, ['frente não criada']])
  })

  test('both of them go on together: one in its form, the other in the box', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const draft = capture(bench)
    house.gone(bench)
    const next = await house.open()
    openNewLabel(next)
    restore(next, draft)
    type(next, TEXT, 'dela')
    const third = await moved(next)
    assert.deepEqual([value(third, TEXT), leftTexts(third).length, labels(third)], ['dela', 1, ['etiqueta não criada', 'frente não criada']])
  })

  test('the lists cannot be read: what is held is shown, and goes to its place once they are', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const draft = capture(bench)
    house.end()
    house = new BenchHouse()
    house.broken = new Error('sem conexão')
    house.start()
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual([labels(next), left(next).length, has(next, CREATE)], [['frente não criada'], 1, false])
    button(left(next)[0]!, 'Pôr de volta').click()
    assert.equal(left(next).length, 1)
    house.broken = undefined
    button(at(next, '.ef-notice'), 'Tentar de novo').click()
    await settle()
    assert.deepEqual([value(next, TITLE), left(next).length, labels(next)], [SECRET, 0, ['frente não criada']])
  })

  test('what is not a draft, or comes to a pane that is gone, is refused', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const draft = capture(bench) as object
    for (const other of [undefined, {}, { ...draft }, 'x']) assert.equal(restore(await house.open(), other), false)
    const next = await house.open()
    house.gone(next)
    assert.equal(restore(next, draft), false)
  })
})

describe('workbench work: in progress', () => {
  /** What starts each operation, its request, its words, and the form (if any) whose text is being sent. */
  const OPERATIONS: Array<{ name: string; request: string; label: string; start(b: Bench): void; form?: number }> = [
    { name: 'create', request: 'create', label: 'frente sendo criada', start: b => { fillCreate(b); submit(b, CREATE) }, form: 0 },
    { name: 'new label', request: 'label', label: 'etiqueta sendo criada', start: b => { openNewLabel(b); type(b, TEXT, SECRET); submit(b, LABEL) }, form: 1 },
    { name: 'label', request: 'label', label: 'etiqueta sendo salva', start: b => { openLabel(b); type(b, TEXT, SECRET); submit(b, LABEL) }, form: 2 },
    {
      name: 'remove', request: 'unlabel', label: 'etiqueta sendo apagada', form: 2,
      start: b => { openLabel(b); type(b, TEXT, SECRET); button(at(b, LABEL), 'Remover etiqueta').click(); button(at(b, LABEL), 'Remover').click() },
    },
    { name: 'pin', request: 'label', label: 'mudança de etiqueta em andamento', start: b => { openPop(b); at(b, '.ef-pop-row[data-label="l1"] .pin').click() } },
    { name: 'status', request: 'set', label: 'mudança de estado em andamento', start: b => { pick(at(b, '.ef-mc-sel'), 'Parado') } },
  ]
  const mural = { wb: { view: 'mural', filter: { labels: [] } } }

  for (const o of OPERATIONS) {
    const f = o.form === undefined ? undefined : FORMS[o.form]!
    test(`${o.name}: one item that cannot be given back, with nothing to capture; refused, what was written is pending again`, async () => {
      const bench = await house.open(mural)
      o.start(bench)
      assert.deepEqual(pending(bench).map(i => [i.label, i.movable]), [[o.label, false]])
      assert.equal(capture(bench), undefined, 'what is being sent does not come back')
      const id = ids(bench)
      await house.setEffort(summary('e_2'))
      assert.deepEqual(ids(bench), id)
      if (f) {
        escape(bench)
        at(bench, '.ef-veil').fire('pointerdown')
        button(at(bench, f.form), o.name === 'remove' ? 'Não' : 'Cancelar').click()
        assert.ok(has(bench, f.form), 'it does not close by a gesture')
      }
      house.last(o.request).reject(new Error('não'))
      await settle()
      assert.deepEqual(labels(bench), f ? [f.label] : [])
      if (f) {
        assert.deepEqual([f.read(bench), error(bench), button(at(bench, f.form), 'Cancelar').disabled], [SECRET, 'não', false])
        assert.equal(f.read(await moved(bench)), SECRET)
      }
    })

    if (f) {
      for (const [how, refusal] of [['refused', new Error('não')], ['error', new Error('')]] as const) {
        test(`gap: ${o.name}, ${how}`, async () => {
          const bench = await house.open(mural)
          o.start(bench)
          await noGap(bench, () => { house.last(o.request).reject(refusal) })
          assert.deepEqual(labels(bench), [f.label], 'once')
        })
      }

      test(`gap: ${o.name}, the real PaneLeave never closes over what came back`, async () => {
        await neverLost(async () => {
          const bench = await house.open(mural)
          o.start(bench)
          const asked = house.last(o.request)
          return { pane: bench, answer: () => { asked.reject(new Error('não')) } }
        }, b => { house.gone(b) })
      })
    }

    test(`${o.name}: done, nothing is pending and it is asked once`, async () => {
      const bench = await house.open(mural)
      o.start(bench)
      if (f) submit(bench, f.form)
      house.last(o.request).resolve()
      await settle()
      assert.deepEqual([labels(bench), house.asked.length, has(bench, '.ef-dialog')], [[], 1, false])
    })

    for (const how of ['done', 'refused']) {
      test(`${o.name}: ${how} after the pane is gone, it touches nothing`, async () => {
        const bench = await house.open({ wb: { ...mural.wb, filter: { labels: ['l1'] } } })
        house.efforts = [{ ...summary('e_1'), labels: ['l1'] }]
        await house.setEffort(house.efforts[0]!)
        o.start(bench)
        house.gone(bench)
        const other = new FakeElement('input')
        page.body.append(other)
        const next = await house.open()
        openNewLabel(next)
        other.focus()
        // Even where its elements are still in the page: nothing of it may ask for the focus.
        page.body.append(bench.element)
        const before = [bench.element.textContent, next.element.textContent]
        const params = house.params.length
        if (how === 'done') house.last(o.request).resolve()
        else house.last(o.request).reject(new Error('não'))
        await settle()
        assert.deepEqual([bench.element.textContent === before[0], next.element.textContent === before[1], house.params.length], [true, true, params])
        assert.deepEqual([page.activeElement === other, house.opened, labels(next), house.asked.length], [true, [], [], 1])
      })
    }
  }

  test('two at once are two items, and each ends by itself', async () => {
    const bench = await house.open(mural)
    pick(at(bench, '.ef-mc-sel'), 'Parado')
    fillCreate(bench)
    submit(bench, CREATE)
    assert.deepEqual(fixed(bench), ['mudança de estado em andamento', 'frente sendo criada'])
    house.last('set').resolve()
    await settle()
    assert.deepEqual(labels(bench), ['frente sendo criada'])
  })

  test('a draft is refused while something is in progress', async () => {
    const bench = await house.open(mural)
    fillCreate(bench)
    const draft = capture(bench)
    house.gone(bench)
    const next = await house.open(mural)
    pick(at(next, '.ef-mc-sel'), 'Parado')
    assert.equal(restore(next, draft), false)
    house.last('set').resolve()
    await settle()
    assert.equal(restore(next, draft), true)
  })

  test('created: the form closes, the focus goes back to its button, and the effort is not opened', async () => {
    const bench = await house.open()
    fillCreate(bench)
    submit(bench, CREATE)
    house.last('create').resolve({ effort: { id: 'e_9' } })
    await settle()
    assert.deepEqual([has(bench, CREATE), page.activeElement === at(bench, '.ef-head .ef-btn.pri'), house.opened, house.params], [false, true, [], []])
  })

  test('a label removed while the pane stays leaves its filter', async () => {
    const bench = await house.open({ wb: { filter: { labels: ['l1', 'l2'] } } })
    openLabel(bench)
    button(at(bench, LABEL), 'Remover etiqueta').click()
    button(at(bench, LABEL), 'Remover').click()
    house.last('unlabel').resolve()
    await settle()
    assert.deepEqual((house.params.at(-1)!.wb as { filter: { labels: string[] } }).filter.labels, ['l2'])
  })
})

describe('workbench work: each instance by itself', () => {
  test('the type declares that its instances answer, and the same fixed in the Regency or loose', async () => {
    assert.equal(house.type.work, 'content')
    for (const docked of [false, true]) {
      const home = docked ? house.dock() : undefined
      const bench = await house.open()
      fillCreate(bench)
      assert.deepEqual(pending(bench).map(i => [i.label, i.movable]), [['frente não criada', true]])
      const next = await moved(bench)
      assert.equal(value(next, TITLE), SECRET)
      submit(next, CREATE)
      assert.deepEqual(fixed(next), ['frente sendo criada'])
      house.gone(next)
      home?.dispose()
    }
  })

  for (const first of [true, false]) {
    test(`two of them, and the ${first ? 'older' : 'newer'} one leaves: the other keeps all of its own`, async () => {
      const [one, two] = [await house.open(), await house.open()]
      fillCreate(one, 'da primeira')
      openLabel(two)
      type(two, TEXT, 'da segunda')
      assert.deepEqual([labels(one), labels(two)], [['frente não criada'], ['etiqueta não salva']])
      const [gone, stays] = first ? [one, two] : [two, one]
      const draft = capture(gone)
      const id = ids(stays)
      house.gone(gone)
      await house.setEffort(summary('e_2'))
      assert.deepEqual(ids(stays), id)
      assert.equal(first ? value(stays, TEXT) : value(stays, TITLE), first ? 'da segunda' : 'da primeira')
      assert.equal(restore(stays, draft), false, 'never over what the other has')
      const next = await moved(stays)
      assert.deepEqual(labels(next), first ? ['etiqueta não salva'] : ['frente não criada'])
    })
  }

  test('"Nova frente" from the Regency is the extension\'s: no pane has it, and it stays when they leave', async () => {
    const bench = await house.open()
    house.createElsewhere()
    const layer = { element: page.body.querySelector('.ef-layer')! }
    type(layer, TITLE, SECRET)
    pick(at(layer, OWNER), 'ana')
    assert.deepEqual([labels(bench), capture(bench)], [[], undefined])
    house.gone(bench)
    const next = await house.open()
    assert.deepEqual([value(layer, TITLE), layer.element.isConnected, labels(next)], [SECRET, true, []])

    // As before: it closes by Esc while it is sent.
    submit(layer, CREATE)
    at(layer, TITLE).fire('keydown', { key: 'Escape' })
    await settle()
    assert.equal(layer.element.isConnected, false)
    house.last('create').resolve()
    await settle()
    assert.deepEqual([labels(next), house.opened], [[], []])
  })
})

describe('workbench: the instance the type answers by', () => {
  const VIEWS = ['list', 'mural', 'panel']
  /** The nth one of a test, told from the others by its view. */
  const nth = (n: number): Promise<Bench> => house.open({ wb: { view: VIEWS[n] } })

  /** `has`, `focus` and `snapshot` all answer by this one, or all by none. */
  const answersBy = (bench: Bench | undefined, n?: number): void => {
    page.activeElement = null
    house.type.focus(BENCH)
    const shown = house.hooks.get('snapshot')!() as { view: string } | undefined
    assert.equal(house.type.has(BENCH), bench !== undefined, 'has')
    assert.ok(page.activeElement === (bench?.element ?? null), 'focus')
    assert.equal(shown?.view, n === undefined ? undefined : VIEWS[n], 'snapshot')
    assert.equal(house.type.has('efforts:another'), false, 'never by another id')
  }

  test('none, one, and none again', async () => {
    answersBy(undefined)
    const one = await nth(0)
    answersBy(one, 0)
    house.gone(one)
    answersBy(undefined)
  })

  test('the newest one answers; the older one leaves, then the newer one', async () => {
    const [one, two] = [await nth(0), await nth(1)]
    answersBy(two, 1)
    house.gone(one)
    answersBy(two, 1)
    house.gone(two)
    answersBy(undefined)
  })

  test('the newer one leaves: the older one answers, until it leaves too', async () => {
    const [one, two] = [await nth(0), await nth(1)]
    house.gone(two)
    answersBy(one, 0)
    house.gone(one)
    answersBy(undefined)
  })

  for (const first of [0, 1]) {
    test(`a third one comes after the ${first === 0 ? 'older' : 'newer'} one left: it answers, and then the one that stayed`, async () => {
      const both = [await nth(0), await nth(1)]
      house.gone(both[first]!)
      const third = await nth(2)
      answersBy(third, 2)
      house.gone(third)
      answersBy(both[1 - first], 1 - first)
    })
  }

  test('three, and the one in the middle leaves first: it is never answered by', async () => {
    const [one, two, three] = [await nth(0), await nth(1), await nth(2)]
    house.gone(two)
    answersBy(three, 2)
    house.gone(three)
    answersBy(one, 0)
  })

  test('a control of the one that answers keeps the keyboard', async () => {
    const [one, two] = [await nth(0), await nth(1)]
    house.gone(two)
    const button = at(one, '.ef-head .ef-btn.pri')
    button.focus()
    house.type.focus(BENCH)
    assert.ok(page.activeElement === button)
  })
})
