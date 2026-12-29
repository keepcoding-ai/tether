// The gestures of the issue's tab (acts.ts): which request each one makes and with which data; that a draft survives an event, a hide
// and show and another item changing; that a second click while a request runs does nothing; that a refusal shows beside the line with
// the draft kept; that an item resolved by someone else says so by the line and keeps the text, with the way to answer over it in one request; where the focus goes after an act;
// and that the light form's items stay within 13 nodes with the acts and the three signs in them. Counts and calls, never time.
import assert from 'node:assert/strict'
import { describe, mock, test } from 'node:test'
import { doc, FNode, refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { NO_DAEMON } from '../../app/shared/api.ts'
import { issueUrl } from '../../app/shared/tether-url.ts'
import { addDeliverables, askQuestion, resolveQuestion } from '../../extensions/issues/item-rules.ts'
import { ANA, ISSUE_ID, PERSON, Scene } from './issues-screen-fixture.ts'

// The fake DOM has no caret: a textarea's own setSelectionRange, just enough to read where it was put.
Object.assign(FNode.prototype, { setSelectionRange(this: { selectionStart?: number; selectionEnd?: number }, a: number, b: number) { this.selectionStart = a; this.selectionEnd = b } })

const qid = (s: Scene, n = 0): string => s.items.questions[n]!.id
const yid = (s: Scene, n = 0): string => s.items.yours[n]!.id

const act = (row: FNode, name: string): FNode => {
  const b = row.querySelectorAll('[data-act]').find((x) => x.dataset.act === name)
  assert.ok(b, `act ${name} in ${row.dataset.id}`)
  return b
}
/** The options of a question are in the row too: they are not among its acts. */
const acts = (row: FNode): string[] => row.querySelectorAll('[data-act]').map((b) => b.dataset.act ?? '').filter((a) => a !== 'chip')
const chipsIn = (row: FNode): FNode[] => row.querySelectorAll('.is-chip')
const fa = (r: ActsRig, id: string, what: string): FNode => {
  const b = r.field(id)!.querySelectorAll('[data-fa]').find((x) => x.dataset.fa === what)
  assert.ok(b, `field button ${what}`)
  return b
}
const noteOf = (row: FNode): string => row.querySelector('.is-ne')?.textContent ?? ''
const more = (r: ActsRig, at = { clientX: 1, clientY: 1 }): void => { r.el.querySelector('.is-more')!.fire('click', at) }
const nodes = (n: FNode): number => n.all().length

/** A scene with two open questions, a deliverable waiting and three of yours: more than a light issue holds, so it has heads. */
function busyScene(): Scene {
  const s = new Scene('a')
  s.act((d, st) => askQuestion(d, { question: 'Qual planta?', options: ['a nova', 'a de 2024'], suggestion: 'a nova' }, st))
  s.act((d, st) => askQuestion(d, { question: 'Quantos andares?' }, st))
  s.act((d, st) => addDeliverables(d, [{ text: 'Planta lida', description: 'abra o arquivo' }], st))
  s.deliver('d4')
  for (const t of ['um', 'dois', 'tres']) s.item({ add: { section: 'yours', text: t } })
  return s
}

describe('a question: answer in place', () => {
  test('Resolver opens the field; the chips fill it; the button sends the answer; the field goes and the focus goes on', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q1 = qid(scene, 0), q2 = qid(scene, 1)
    assert.deepEqual(acts(r.row(q1)), ['resolve', 'talk'])
    assert.ok(r.field(q1) === undefined, 'no field until opened')
    act(r.row(q1), 'resolve').fire('click')
    assert.ok(r.field(q1))
    assert.ok(doc.activeElement === r.input(q1), 'the field has the focus')
    assert.deepEqual(acts(r.row(q1)), [], 'the link gives way to the field')
    const chips = chipsIn(r.row(q1))
    assert.deepEqual(chips.map((c) => c.textContent), ['a nova', 'a de 2024'], 'the suggestion equals an option: one chip')
    chips[1]!.fire('click')
    assert.equal(r.input(q1).value, 'a de 2024')
    fa(r, q1, 'submit').fire('click')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'resolve', args: { issue: ISSUE_ID, item: q1, answer: 'a de 2024' } }])
    assert.ok(r.field(q1) === undefined, 'the field is gone once the request is done')
    assert.ok(doc.activeElement === r.head(q2), 'the focus goes to the next thing that waits')
  })

  test('an empty answer is allowed (no answer in the request); Enter sends and Esc cancels, the draft with it', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q2 = qid(scene, 1)
    act(r.row(q2), 'resolve').fire('click')
    r.press(r.input(q2), 'Enter')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'resolve', args: { issue: ISSUE_ID, item: q2 } }])
    const q1 = qid(scene, 0)
    act(r.row(q1), 'resolve').fire('click')
    r.push(q1, 'rascunho')
    assert.equal(r.pane.hasDraft(), true)
    r.press(r.input(q1), 'Escape')
    assert.ok(r.field(q1) === undefined, 'it is not there')
    assert.equal(r.pane.hasDraft(), false, 'cancelled: nothing is kept')
    assert.equal(r.daemon.calls.length, 1)
    assert.ok(doc.activeElement === r.head(q1), 'the focus stays on the row')
  })

  test('the suggestion is never a button: it is the line above the options, in the order title, why, detail, suggestion, options, field, acts', async () => {
    for (const light of [false, true]) {
      const scene = light ? new Scene('a') : busyScene()
      scene.act((d, st) => askQuestion(d, { question: 'Qual cor?', why: 'a tinta acaba', detail: 'só a sala', suggestion: 'azul', options: ['verde', 'cinza'] }, st))
      const id = scene.items.questions.at(-1)!.id
      const r = await setupActs(scene)
      assert.equal(r.pane.snapshot().light, light)
      act(r.row(id), 'resolve').fire('click')
      const f = r.field(id)!
      assert.deepEqual(chipsIn(r.row(id)).map((c) => c.textContent), ['verde', 'cinza'])
      assert.deepEqual(f.children.map((c) => c.className), ['is-in is-grow', 'is-fb'], 'the field repeats nothing of the row')
      assert.deepEqual(r.row(id).children.slice(0, 6).map((c) => c === f ? 'field' : c.className), ['is-ih', 'is-p', 'is-p is-dt', 'is-p is-sg', 'is-ch', 'field'])
      assert.deepEqual(r.row(id).children.slice(1, 4).map((c) => c.textContent), ['a tinta acaba', 'só a sala', 'Sugestão: azul'])
      assert.deepEqual(f.querySelectorAll('.is-ac').filter((b) => !b.hidden).map((b) => b.textContent), ['Marcar como resolvida', 'Cancelar'])
    }
  })

  test('the field is a text area of one line that grows by the CSS; Shift+Enter breaks the line, a composition keeps its keys, Enter sends every line', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const id = qid(scene)
    act(r.row(id), 'resolve').fire('click')
    const input = r.input(id)
    assert.deepEqual([input.tag, input.rows, input.classList.contains('is-grow')], ['textarea', 1, true])
    const key = (more: object): boolean => input.fire('keydown', { key: 'Enter', ...more }).defaultPrevented
    assert.equal(key({ shiftKey: true }), false, 'the break is the text area\'s own')
    assert.equal(key({ isComposing: true }), false, 'Enter ends the composition')
    input.fire('keydown', { key: 'Escape', isComposing: true })
    assert.ok(r.field(id), 'Esc leaves the composition, not the field')
    assert.equal(r.daemon.calls.length, 0)
    r.push(id, 'uma linha\noutra')
    assert.equal(key({}), true)
    await tick()
    assert.deepEqual(r.daemon.calls.map((c) => c.args.answer), ['uma linha\noutra'])
  })

  test('a chip is selected only while the field text (trimmed) is its value; typing updates it', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const id = qid(scene)
    act(r.row(id), 'resolve').fire('click')
    const pressed = (): (string | null)[] => chipsIn(r.row(id)).map((c) => c.getAttribute('aria-pressed'))
    assert.deepEqual(pressed(), ['false', 'false'], 'empty field: none selected')
    chipsIn(r.row(id))[0]!.fire('click')
    assert.deepEqual(pressed(), ['true', 'false'])
    r.push(id, 'outra coisa')
    r.input(id).fire('input')
    assert.deepEqual(pressed(), ['false', 'false'], 'typed another answer: none stays selected')
    r.push(id, '  a de 2024 ')
    r.input(id).fire('input')
    assert.deepEqual(pressed(), ['false', 'true'])
    assert.equal(chipsIn(r.row(id))[1]!.classList.contains('on'), true)
  })

  test('the options are in the row before any field: a press opens the field with the option in it and sends nothing; pressed again, it is taken out', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const id = qid(scene)
    assert.ok(r.field(id) === undefined)
    chipsIn(r.row(id))[1]!.fire('click')
    assert.equal(r.input(id).value, 'a de 2024')
    assert.equal(chipsIn(r.row(id))[1]!.getAttribute('aria-pressed'), 'true')
    chipsIn(r.row(id))[1]!.fire('click')
    assert.equal(r.input(id).value, '')
    assert.equal(r.daemon.calls.length, 0)
  })
})

describe('a deliverable waiting: Aprovar, Devolver and Conversar', () => {
  test('Aprovar asks approve with the item', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    assert.deepEqual(acts(r.row('d4')), ['approve', 'return', 'talk'])
    act(r.row('d4'), 'approve').fire('click')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'approve', args: { issue: ISSUE_ID, items: ['d4'] } }])
    assert.deepEqual(r.said, ['ana já sabe'])
  })

  test('Devolver needs a note, written in place: empty does not ask; Shift+Enter breaks the line; Enter sends', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    act(r.row('d4'), 'return').fire('click')
    assert.equal(r.input('d4').tag, 'textarea')
    fa(r, 'd4', 'submit').fire('click')
    await tick()
    assert.equal(r.daemon.calls.length, 0, 'nothing is asked without the note')
    assert.match(noteOf(r.row('d4')), /Escreva o que falta/)
    r.push('d4', 'falta a cota')
    r.press(r.input('d4'), 'Enter', { shiftKey: true })
    await tick()
    assert.equal(r.daemon.calls.length, 0, 'Shift+Enter is a line break')
    r.press(r.input('d4'), 'Enter')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'return', args: { issue: ISSUE_ID, item: 'd4', note: 'falta a cota' } }])
    assert.ok(r.field('d4') === undefined, 'it is not there')
  })
})
describe('"Conversar" of a waiting deliverable', () => {
  const talk = (r: ActsRig): void => { act(r.row('d4'), 'talk').fire('click') }
  const quotesOf = (r: ActsRig): unknown[][] => r.chan.quotes.map((q) => [q.how, q.channel, q.quote?.link, q.quote?.card?.to])
  const cited = (channel: string): unknown[] => ['peek', channel, issueUrl(ISSUE_ID, 'd4'), ANA.id]

  test('with a channel: opens it with the deliverable quoted, for the owner; no channel is made, no menu', async () => {
    const scene = busyScene()
    scene.issue.channel = 'c_1'
    const r = await setupActs(scene)
    talk(r)
    await tick()
    assert.deepEqual(quotesOf(r), [cited('c_1')])
    assert.deepEqual([r.chan.created.length, r.daemon.calls.length, r.menus.length], [0, 0, 0])
  })

  test('with no channel: two clicks make one, tie it and open it, with no menu', async () => {
    const r = await setupActs(busyScene())
    talk(r)
    talk(r)
    await tick(); await tick()
    assert.equal(r.chan.created.length, 1)
    assert.deepEqual(r.daemon.calls, [{ name: 'channel', args: { issue: ISSUE_ID, channel: 'c_9' } }])
    assert.deepEqual(quotesOf(r), [cited('c_9')])
    assert.equal(r.menus.length, 0)
  })

  test('a refused creation: the line says why, nothing opens, and the button works again', async () => {
    const r = await setupActs(busyScene())
    r.chan.createAnswer = { refusal: 'o nome já está em uso.' }
    talk(r)
    await tick(); await tick()
    assert.match(r.el.querySelector('.is-anote')!.textContent, /Não consegui criar o canal.*já está em uso/)
    assert.deepEqual([r.chan.quotes.length, r.daemon.calls.length], [0, 0])
    r.chan.createAnswer = { ok: true, id: 'c_9' }
    talk(r)
    await tick(); await tick()
    assert.deepEqual(quotesOf(r), [cited('c_9')])
  })

  test('the item left the issue before the click: it is said, and no channel is made', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const button = act(r.row('d4'), 'talk')
    r.daemon.emit(scene.item({ ids: ['d4'], remove: true }))
    await tick()
    button.fire('click')
    await tick()
    assert.equal(r.chan.created.length, 0)
  })

  test('the item menu keeps one way to discuss, and with no channel it still asks where', async () => {
    const r = await setupActs(busyScene())
    r.row('d4').fire('contextmenu', { clientX: 1, clientY: 1 })
    assert.deepEqual(r.menuIds().filter((id) => /talk|discuss/.test(id)), ['issues.discuss', 'issues.discuss-other'])
    r.menuRow('issues.discuss').run()
    await tick(); await tick()
    assert.ok(r.menuIds().includes('issues.talk-create'))
    assert.equal(r.chan.created.length, 0)
  })
})

describe('yours: mark, add, edit, remove', () => {
  test('the box marks and unmarks with the item verb', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const y1 = yid(scene)
    const box = r.by(r.row(y1), '.is-chk')
    assert.equal(box.checked, false)
    const ev = box.fire('click')
    assert.equal(ev.defaultPrevented, true, 'the box follows the document, not the click')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'item', args: { issue: ISSUE_ID, ids: [y1], done: true } }])
    r.daemon.emit(scene.item({ ids: [y1], done: true }))
    assert.equal(r.by(r.row(y1), '.is-chk').checked, true)
    r.by(r.row(y1), '.is-chk').fire('click')
    await tick()
    assert.deepEqual(r.daemon.calls[1], { name: 'item', args: { issue: ISSUE_ID, ids: [y1], done: false } })
  })

  test('Nova tarefa minha (⋯) opens the field in the yours section; Enter adds and keeps the field; empty closes it', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    more(r, { clientX: 3, clientY: 4 })
    assert.deepEqual([r.menus[0]!.x, r.menus[0]!.y], [3, 4])
    r.menuRow('issues.mine').run()
    const f = r.el.querySelectorAll('.is-fd').find((e) => e.dataset.fk === 'n:')!
    assert.ok(f.parent!.parent!.classList.contains('yours'), 'in the yours section')
    const input = f.querySelector('.is-in')!
    input.value = 'Ligar para a prefeitura'
    r.press(input, 'Enter')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'item', args: { issue: ISSUE_ID, add: { section: 'yours', text: 'Ligar para a prefeitura' } } }])
    assert.equal(input.value, '', 'cleared for the next')
    assert.ok(doc.activeElement === input, 'the keyboard is there')
    r.press(input, 'Enter')
    await tick()
    assert.equal(r.daemon.calls.length, 1)
    assert.equal(r.el.querySelectorAll('.is-fd').length, 0, 'empty Enter closes the field')
  })

  test('the + in the head of yours opens the same field', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const plus = r.el.querySelector('.is-pl')
    assert.ok(plus, 'the sign is in the head of the section')
    plus.fire('click')
    const f = r.el.querySelectorAll('.is-fd').find((e) => e.dataset.fk === 'n:')
    assert.ok(f, 'the new-item field is open')
    assert.ok(f.parent!.parent!.classList.contains('yours'))
  })

  test('with no item of yours yet, the new-item field still has its section', async () => {
    const scene = new Scene('a')
    scene.act((d, st) => askQuestion(d, { question: 'Qual?' }, st))
    const r = await setupActs(scene)
    assert.equal(r.rows().filter((e) => e.dataset.k === 'yours').length, 0)
    more(r)
    r.menuRow('issues.mine').run()
    assert.ok(r.el.querySelectorAll('.is-fd').some((e) => e.dataset.fk === 'n:'))
  })

  test('edit and remove, from the item menu', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const y1 = yid(scene), y2 = yid(scene, 1)
    r.row(y1).fire('contextmenu', { clientX: 1, clientY: 2 })
    assert.deepEqual(r.menuIds(), ['issues.mark', 'issues.edit', 'issues.remove', '-', 'issues.discuss', 'issues.discuss-other', '-', 'issues.copy-link'])
    r.menuRow('issues.edit').run()
    assert.equal(r.input(y1).value, 'um', 'the field starts with the text')
    assert.equal(r.pane.hasDraft(), false, 'an edit untouched is not a draft')
    r.push(y1, 'um, revisto')
    assert.equal(r.pane.hasDraft(), true)
    r.press(r.input(y1), 'Enter')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'item', args: { issue: ISSUE_ID, ids: [y1], text: 'um, revisto' } }])
    r.row(y2).fire('contextmenu', { clientX: 1, clientY: 2 })
    r.menuRow('issues.remove').run()
    await tick()
    assert.deepEqual(r.daemon.calls[1], { name: 'item', args: { issue: ISSUE_ID, ids: [y2], remove: true } })
  })
})

describe('the issue: rename, owner, to, tags, close, reopen, activity', () => {
  test('each menu row asks the right request with the right data', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    more(r)
    assert.deepEqual(r.menuIds(), [
      'issues.rename', '-', 'issues.discuss', 'issues.discuss-other', '-',
      'issues.tags', 'issues.people', 'issues.owner', 'issues.to', 'issues.channel', 'issues.channel-link', 'issues.channel-create', 'issues.desk-move', 'issues.desk-to-d_obra', 'issues.desk-to-d_casa', '-', 'issues.desk-to-drawer', 'issues.desk-to-drawer-2', 'issues.desk-to-drawer-3', 'issues.desk-to-drawer-4',
      'issues.workflow', 'issues.wf-write', 'issues.wf-apply', '-', 'issues.replan', '-',
      'issues.mine', 'group:Dormir', 'issues.suspend', 'issues.hibernate', 'group:Pasta e link', 'issues.copy-link', 'issues.activity', '-', 'issues.close',
    ])

    assert.equal(r.menuRow('issues.suspend').hint, 'ela para')
    assert.equal(r.menuRow('issues.hibernate').hint, 'ela dorme')
    assert.equal(r.menuRow('issues.close').hint, 'encerra')

    r.picked.push({ value: 'Planta nova' })
    r.menuRow('issues.rename').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'set', args: { issue: ISSUE_ID, title: 'Planta nova' } })
    assert.equal(r.picks[0]!.create!('  '), undefined, 'a blank title offers nothing')
    assert.equal(r.picks[0]!.create!('Outro')?.label, 'Renomear para “Outro”')

    r.picked.push({ value: 'k2' })
    r.menuRow('issues.owner').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'set', args: { issue: ISSUE_ID, owner: 'k2' } })
    assert.deepEqual(r.picks[1]!.items.map((i) => (i as { label: string }).label), ['ana', 'kai'])

    r.picked.push({ value: 'user' })
    r.menuRow('issues.to').run()
    await tick()
    assert.deepEqual(r.picks[2]!.items.map((i) => (i as { label: string }).label), ['Você', 'ana', 'kai'])
    assert.equal(r.daemon.calls.length, 0, 'the issue already goes to the person: nothing to ask')

    r.picked.push({ value: 'k2' })
    r.menuRow('issues.to').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'set', args: { issue: ISSUE_ID, to: 'k2' } })

    r.picked.push({ value: { add: 'urgente' } })
    r.menuRow('issues.tags').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'set', args: { issue: ISSUE_ID, tags: ['urgente'] } })

    r.daemon.handler = () => ({ acted: true, open: { questions: [{}, {}], plan: [], deliverables: [{}] } })
    r.menuRow('issues.close').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'close', args: { issue: ISSUE_ID } })
    assert.deepEqual(r.said, ['Issue fechada. Ficou em aberto: 2 perguntas, 1 entrega.'])
  })

  test('closed: the strip has its Reabrir, the menu says Reabrir and offers nothing that does not apply', async () => {
    const scene = busyScene()
    scene.close()
    const r = await setupActs(scene)
    const strip = r.el.querySelector('.is-strip')!
    assert.equal(strip.hidden, false)
    r.by(strip, '[data-reopen]').fire('click')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'reopen', args: { issue: ISSUE_ID } }])
    more(r)
    assert.ok(r.menuIds().includes('issues.reopen'))
    assert.equal(r.menuRow('issues.reopen').hint, 'volta a andar')
    assert.ok(!r.menuIds().includes('issues.close') && !r.menuIds().includes('issues.mine'))
  })

  test('the activity opens from the menu, read only, through the client', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = (name) => (name === 'activity' ? [{ at: '2026-12-12T11:00:00.000Z', by: 'a1', byName: 'ana', act: 'resolve', text: 'resolveu a pergunta', n: 2 }] : {})
    more(r)
    r.menuRow('issues.activity').run()
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'activity', args: { issue: ISSUE_ID, limit: 30 } }])
    const panel = r.el.querySelector('.is-actv')!
    assert.match(panel.textContent, /ana.*resolveu a pergunta/)
    assert.equal(panel.querySelectorAll('button').filter((b) => b.dataset.activity !== 'close').length, 0, 'nothing to change in it')
  })

  test('a refusal of an issue act says cause and next step in the header, and goes away on dismiss', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = () => { throw refusal('bad-state', 'a issue já está fechada') }
    r.picked.push({ value: 'x' })
    more(r)
    r.menuRow('issues.rename').run()
    await tick()
    const note = r.el.querySelector('.is-anote')!
    assert.equal(note.hidden, false)
    assert.match(note.textContent, /Não consegui mudar a issue.*já está fechada/)
    r.by(note, '[data-anote-x]').fire('click')
    assert.equal(note.hidden, true)
  })
})

describe('the right click: only the acts that are valid now', () => {
  test('by the state of the item', async () => {
    const scene = busyScene()
    scene.approve('d4')
    scene.resolve(qid(scene, 1), 'quatro')
    scene.act((d, st) => addDeliverables(d, [{ text: 'Outra', description: 'veja' }], st))
    scene.deliver('d8')
    const r = await setupActs(scene)
    const ids = (id: string): string[] => { r.row(id).fire('contextmenu', { clientX: 1, clientY: 1 }); return r.menuIds() }
    assert.deepEqual(ids(qid(scene, 0)), ['issues.resolve', '-', 'issues.discuss', 'issues.discuss-other', '-', 'issues.copy-link'])
    r.menuRow('issues.copy-link').run()
    assert.deepEqual(r.copied, [{ issue: ISSUE_ID, item: qid(scene, 0) }])
    assert.deepEqual(ids('d8'), ['issues.approve', 'issues.return', '-', 'issues.discuss', 'issues.discuss-other', '-', 'issues.copy-link'])
    assert.deepEqual(ids(yid(scene)), ['issues.mark', 'issues.edit', 'issues.remove', '-', 'issues.discuss', 'issues.discuss-other', '-', 'issues.copy-link'])
  })
})

describe('drafts', () => {
  test('survive an event of the item, an event of another item, and a hide and show; and they block the settle while not empty', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q1 = qid(scene, 0)
    act(r.row(q1), 'resolve').fire('click')
    assert.equal(r.pane.hasDraft(), false, 'an open, empty field blocks nothing')
    r.push(q1, 'a planta nova, mas confirme')
    const input = r.input(q1)
    assert.equal(r.pane.hasDraft(), true)
    r.daemon.emit(scene.item({ ids: [yid(scene)], done: true }))
    r.daemon.emit(scene.item({ ids: [q1], text: 'Qual planta vale?' }))
    assert.match(r.row(q1).textContent, /Qual planta vale\?/, 'the row did change')
    r.show(false)
    r.daemon.emit(scene.item({ ids: [yid(scene, 1)], done: true }))
    r.show(true)
    assert.ok(r.input(q1) === input, 'the same field element')
    assert.equal(input.value, 'a planta nova, mas confirme')
    assert.equal(r.pane.hasDraft(), true)
    assert.ok(doc.activeElement === input, 'and it kept the focus through all of it')
    act(r.row(qid(scene, 1)), 'resolve').fire('click')
    assert.equal(r.input(q1).value, 'a planta nova, mas confirme', 'another field open does not take it')
    r.push(q1, '')
    assert.equal(r.pane.hasDraft(), false, 'emptied: the settle is free again')
  })

  test('the form does not change under an open field, empty or not, and settles when it closes; the content comes in meanwhile', async () => {
    // Light to full: the field is open (empty), six things arrive.
    const small = new Scene('a')
    small.ask('Qual planta?')
    const r = await setupActs(small)
    const q1 = qid(small)
    assert.equal(r.pane.snapshot().light, true)
    act(r.row(q1), 'resolve').fire('click')
    r.push(q1, 'texto')
    const input = r.input(q1)
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis']) r.daemon.emit(small.item({ add: { section: 'yours', text: t } }))
    assert.equal(r.pane.snapshot().light, true, 'held')
    assert.equal(r.el.querySelector('.is-secs')!.classList.contains('light'), true, 'one column yet')
    assert.match(r.el.textContent, /seis/, 'but the new content is in')
    assert.ok(r.input(q1) === input && input.value === 'texto' && doc.activeElement === input, 'text, element and focus where they were')
    r.press(input, 'Escape')
    assert.equal(r.pane.snapshot().light, false, 'closed: the right form enters')
    assert.equal(r.el.querySelector('.is-secs')!.classList.contains('light'), false)
    // Full to light: the empty field is open, the content shrinks.
    const big = busyScene()
    const f = await setupActs(big)
    const b1 = qid(big, 0)
    assert.equal(f.pane.snapshot().light, false)
    act(f.row(b1), 'resolve').fire('click')
    f.daemon.emit(big.resolve(qid(big, 1), 'x'))
    assert.equal(f.pane.snapshot().light, false, 'held')
    f.press(f.input(b1), 'Escape')
    assert.equal(f.pane.snapshot().light, true, 'cancelled: the light form enters')
  })

  test('the form holds under the vision open (nothing typed yet) and settles when it is left', async () => {
    const scene = new Scene('a')
    scene.description = '## Visão\n\nAnotar sem perder o que eu fazia.\n\n- v1: Abro de qualquer guia\n'
    scene.act((d, st) => addDeliverables(d, [{ text: 'Entrega', why: 'v1' }], st))
    const r = await setupActs(scene)
    const vision = (): FNode => r.el.querySelectorAll('.is-sec').find((e) => e.dataset.sec === 'vision')!
    assert.equal(r.pane.snapshot().light, true)
    vision().querySelector('.is-ve-p')!.fire('click')
    assert.ok(vision().querySelector('.is-ve') !== null, 'the writing is open')
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis']) r.daemon.emit(scene.item({ add: { section: 'yours', text: t } }))
    assert.equal(r.pane.snapshot().light, true, 'held')
    assert.match(r.el.textContent, /seis/, 'the new content is in')
    vision().querySelectorAll('[data-ve]').find((b) => b.dataset.ve === 'cancel')!.fire('click')
    assert.equal(r.pane.snapshot().light, false, 'left: the right form enters')
  })

  test('the form holds under the rules of the workflow open, and settles when they are cancelled', async () => {
    const scene = new Scene('a')
    scene.ask('Qual planta?')
    const r = await setupActs(scene)
    assert.equal(r.pane.snapshot().light, true)
    more(r)
    r.menuRow('issues.wf-write').run()
    assert.equal(r.pane.workflowState().editing, true)
    for (const t of ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis']) r.daemon.emit(scene.item({ add: { section: 'yours', text: t } }))
    assert.equal(r.pane.snapshot().light, true, 'held')
    assert.match(r.el.textContent, /seis/, 'the new content is in')
    r.el.querySelectorAll('[data-wf]').find((b) => b.dataset.wf === 'cancel')!.fire('click')
    assert.equal(r.pane.workflowState().editing, false)
    assert.equal(r.pane.snapshot().light, false, 'cancelled: the right form enters')
  })

  test('a draft is not lost when the section is folded and opened again', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q1 = qid(scene, 0)
    act(r.row(q1), 'resolve').fire('click')
    r.push(q1, 'escrito')
    const head = r.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === 'needs')!
    head.fire('click')
    assert.equal(r.row(q1).parent!.hidden, true, 'folded: the row is out of sight, its field with it')
    assert.equal(r.rows().some((e) => e.dataset.id === qid(scene, 1)), false, 'the others are out of the page')
    assert.equal(r.pane.hasDraft(), true)
    head.fire('click')
    assert.equal(r.input(q1).value, 'escrito')
  })
})

describe('no double send', () => {
  test('while a request runs, the links, the field and a second gesture do nothing; at the end the lock is gone', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    let release: (v: unknown) => void = () => {}
    r.daemon.handler = () => new Promise((res) => { release = res })
    act(r.row('d4'), 'approve').fire('click')
    act(r.row('d4'), 'approve').fire('click')
    act(r.row('d4'), 'return').fire('click')
    await tick()
    assert.equal(r.daemon.named('approve').length, 1)
    assert.ok(r.field('d4') === undefined, 'a return is not opened over a running approve')
    assert.equal(act(r.row('d4'), 'approve').disabled, true)
    r.row('d4').fire('contextmenu', { clientX: 1, clientY: 1 })
    assert.equal(r.menuRow('issues.approve').disabled, true)
    release({ acted: true })
    await tick()
    assert.equal(act(r.row('d4'), 'approve').disabled, false)
  })

  test('the answer sent twice (click and Enter) is one request', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    let release: (v: unknown) => void = () => {}
    r.daemon.handler = () => new Promise((res) => { release = res })
    act(r.row('q2'), 'resolve').fire('click')
    r.push('q2', 'sim')
    fa(r, 'q2', 'submit').fire('click')
    r.press(r.input('q2'), 'Enter')
    fa(r, 'q2', 'submit').fire('click')
    await tick()
    assert.equal(r.daemon.named('resolve').length, 1)
    assert.equal(fa(r, 'q2', 'submit').disabled, true)
    release({ acted: true })
    await tick()
  })

  test('an issue act too: the strip\'s Reabrir', async () => {
    const scene = busyScene()
    scene.close()
    const r = await setupActs(scene)
    let release: (v: unknown) => void = () => {}
    r.daemon.handler = () => new Promise((res) => { release = res })
    const b = r.by(r.el.querySelector('.is-strip')!, '[data-reopen]')
    b.fire('click')
    b.fire('click')
    await tick()
    assert.equal(r.daemon.named('reopen').length, 1)
    assert.equal(b.disabled, true)
    release({ acted: true })
    await tick()
    assert.equal(b.disabled, false)
  })
})

describe('refused or offline: beside the line, the draft stays', () => {
  test('a refusal: cause in the words, the field and the text stay, and a new try works', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = () => { throw refusal('bad-state', 'a entrega mudou de estado') }
    act(r.row('d4'), 'return').fire('click')
    r.push('d4', 'falta a cota')
    r.press(r.input('d4'), 'Enter')
    await tick()
    const note = noteOf(r.row('d4'))
    assert.match(note, /Não consegui devolver.*a entrega mudou de estado/)
    assert.match(note, /O seu texto continua aqui/)
    assert.equal(r.input('d4').value, 'falta a cota')
    assert.equal(r.pane.hasDraft(), true)
    r.daemon.handler = () => ({ acted: true })
    r.press(r.input('d4'), 'Enter')
    await tick()
    assert.equal(r.daemon.named('return').length, 2)
    assert.ok(r.field('d4') === undefined, 'it is not there')
    assert.equal(noteOf(r.row('d4')), '')
  })

  test('offline: says so and what to do next; the text is kept', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = () => { throw new Error(NO_DAEMON) }
    act(r.row('q3'), 'resolve').fire('click')
    r.push('q3', 'quatro')
    r.press(r.input('q3'), 'Enter')
    await tick()
    assert.match(noteOf(r.row('q3')), /sem conexão com o tetherd.*repita o gesto/)
    assert.equal(r.input('q3').value, 'quatro')
  })

  test('a refused approve: the note beside the line, the links back, and the note can be dismissed', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = () => { throw refusal('not-to', 'só quem recebe aprova') }
    act(r.row('d4'), 'approve').fire('click')
    await tick()
    assert.match(noteOf(r.row('d4')), /só quem recebe aprova/)
    assert.deepEqual(r.said, [])
    assert.equal(act(r.row('d4'), 'approve').disabled, false)
    r.by(r.row('d4'), '.is-ne-x').fire('click')
    assert.equal(noteOf(r.row('d4')), '')
  })
})

describe('someone else resolved it while the person wrote', () => {
  /** The person wrote `text` on q1 and ana answered it; the daemon then does what the rule does with what the tab asks. */
  const overtaken = async (text = 'a nova', answer = 'a de 2024') => {
    const scene = busyScene()
    // One more of hers: with a question less the issue still has its heads.
    scene.item({ add: { section: 'yours', text: 'quatro' } })
    scene.issue.channel = 'c_1'
    const r = await setupActs(scene)
    const q1 = qid(scene, 0)
    act(r.row(q1), 'resolve').fire('click')
    r.push(q1, text)
    const input = r.input(q1)
    const other = (args: { answer?: string; reopen?: boolean }, by = ANA): void => { r.daemon.emit(scene.act((d, st) => resolveQuestion(d, { item: q1, ...args }, st), by)) }
    other({ answer })
    return { scene, r, q1, input, other }
  }
  const shown = (r: ActsRig, id: string): string[] => r.field(id)!.querySelectorAll('.is-ac').filter((b) => !b.hidden).map((b) => b.textContent)
  const lineOf = (row: FNode): string => row.querySelector('.is-tl')?.textContent ?? ''
  const times = (s: string, of: string): number => s.split(of).length - 1

  test('by an event: the question stays where it was, says who and the answer once, and the field has her text and the three ways out', async () => {
    const { r, q1, input } = await overtaken()
    const row = r.row(q1)
    assert.ok(r.rows()[0] === row, 'still the first of the open ones')
    assert.equal(row.dataset.st, 'taken')
    assert.equal(r.el.querySelector('.is-cnt')!.textContent, '1', 'what waits for her is the daemon\'s count')
    assert.equal(r.el.querySelectorAll('.is-fl').length, 0, 'it is not among the answered')
    assert.equal(lineOf(row), 'respondida por ana enquanto você escrevia')
    assert.equal(row.querySelector('.is-an')!.textContent, 'a de 2024')
    assert.equal(noteOf(row), '', 'no box')
    assert.equal(times(row.children.filter((c) => c !== r.field(q1)).map((c) => c.textContent).join('|'), 'a de 2024'), 1)
    assert.ok(r.input(q1) === input, 'the same element')
    assert.equal(input.value, 'a nova')
    assert.ok(doc.activeElement === input, 'the focus did not move')
    assert.deepEqual(chipsIn(row), [], 'the options go')
    assert.deepEqual(shown(r, q1), ['Responder assim mesmo', 'Conversar', 'Descartar'])
    assert.equal(r.pane.hasDraft(), true)
  })

  test('"Responder assim mesmo" is one request with reopen and her answer, locked while it runs; then the row is answered', async () => {
    for (const how of ['click', 'Enter']) {
      const { scene, r, q1 } = await overtaken()
      r.daemon.handler = (_n, a) => { r.daemon.emit(scene.act((d, st) => resolveQuestion(d, a as never, st), PERSON)); return { acted: true } }
      if (how === 'click') { fa(r, q1, 'submit').fire('click'); fa(r, q1, 'submit').fire('click') } else r.press(r.input(q1), 'Enter')
      await tick()
      assert.deepEqual(r.daemon.calls, [{ name: 'resolve', args: { issue: ISSUE_ID, item: q1, answer: 'a nova', reopen: true } }])
      assert.ok(r.field(q1) === undefined, 'it is not there')
      assert.equal(r.pane.hasDraft(), false)
      assert.match(r.el.querySelector('.is-fl')!.textContent, /1 respondida.*Qual planta\? a nova/)
    }
  })

  test('with the field emptied there is nothing to send, by the button or by Enter; she writes again and it is back', async () => {
    const { r, q1, input, other } = await overtaken()
    input.value = ' '
    input.fire('input')
    assert.equal(fa(r, q1, 'submit').disabled, true)
    r.press(input, 'Enter')
    await tick()
    assert.equal(r.daemon.calls.length, 0)
    other({ answer: 'outra', reopen: true }, PERSON)
    assert.ok(r.input(q1) === input, 'the field she is in does not leave under her')
    assert.equal(fa(r, q1, 'submit').disabled, true)
    input.value = 'a minha'
    input.fire('input')
    assert.equal(fa(r, q1, 'submit').disabled, false)
  })

  test('Esc only takes the focus out of the field: her text stays, also through the next event; open again, Esc cancels as ever', async () => {
    const { r, q1, input, other } = await overtaken()
    assert.equal(input.fire('keydown', { key: 'Escape' }).defaultPrevented, true)
    assert.ok(doc.activeElement === r.head(q1), 'the focus is on the row')
    other({ answer: 'outra', reopen: true }, PERSON)
    assert.ok(r.input(q1) === input, 'the same element')
    assert.equal(input.value, 'a nova')
    assert.equal(r.pane.hasDraft(), true)
    assert.equal(r.daemon.calls.length, 0)
    other({ reopen: true })
    r.press(input, 'Escape')
    assert.ok(r.field(q1) === undefined, 'it is not there')
  })

  test('a refused answer over: the cause by the line, the text in the field, and a new try works', async () => {
    const { r, q1 } = await overtaken()
    r.daemon.handler = () => { throw new Error(NO_DAEMON) }
    fa(r, q1, 'submit').fire('click')
    await tick()
    assert.match(noteOf(r.row(q1)), /sem conexão com o tetherd.*O seu texto continua aqui/)
    assert.equal(r.input(q1).value, 'a nova')
    assert.deepEqual(shown(r, q1), ['Responder assim mesmo', 'Conversar', 'Descartar'])
    r.daemon.handler = () => ({ acted: true })
    fa(r, q1, 'submit').fire('click')
    await tick()
    assert.equal(r.daemon.calls.length, 2)
    assert.ok(r.field(q1) === undefined, 'it is not there')
  })

  test('"Conversar" is the sign\'s own act, and her text stays', async () => {
    const { r, q1 } = await overtaken()
    r.by(r.row(q1), '.is-tk').fire('click')
    await tick()
    fa(r, q1, 'talk').fire('click')
    await tick()
    assert.equal(r.chan.quotes.length, 2)
    assert.deepEqual(r.chan.quotes[1], r.chan.quotes[0])
    assert.equal(r.input(q1).value, 'a nova')
  })

  test('her text lives through any run of events: another answer, open again, answered in another tab, other items, hidden and back', async () => {
    const { scene, r, q1, input, other } = await overtaken()
    const still = (where: string): void => { assert.ok(r.input(q1) === input, where); assert.equal(input.value, 'a nova', where); assert.ok(r.rows()[0] === r.row(q1), where) }
    other({ reopen: true })
    still('open again')
    assert.equal(r.row(q1).dataset.st, 'open')
    assert.deepEqual(shown(r, q1), ['Marcar como resolvida', 'Cancelar'])
    assert.equal(chipsIn(r.row(q1)).length, 2, 'the options are back')
    other({ answer: 'nenhuma das duas' })
    still('another answer')
    assert.equal(r.row(q1).querySelector('.is-an')!.textContent, 'nenhuma das duas')
    other({ answer: 'a velha', reopen: true }, PERSON)
    still('answered in another tab')
    assert.equal(lineOf(r.row(q1)), 'respondida por você noutra guia')
    assert.equal(r.row(q1).querySelector('.is-an')!.textContent, 'a velha')
    r.daemon.emit(scene.ask('Mais uma?'))
    r.daemon.emit(scene.item({ ids: [yid(scene)], done: true }))
    r.show(false)
    other({ reopen: true }); other({})
    r.show(true)
    still('hidden and back')
    assert.equal(lineOf(r.row(q1)), 'resolvida por ana enquanto você escrevia', 'resolved with no answer')
    assert.ok(r.row(q1).querySelector('.is-an') === null, 'it is not there')
  })

  test('her answer lost the race: the refusal and the event, in any order, end in the same row, with no box', async () => {
    for (const first of ['event', 'refusal']) {
      const scene = busyScene()
      const r = await setupActs(scene)
      const q1 = qid(scene, 0)
      const event = scene.act((d, st) => resolveQuestion(d, { item: q1, answer: 'a de 2024' }, st))
      r.daemon.handler = () => { if (first === 'event') r.daemon.emit(event); throw refusal('bad-state', 'já foi resolvida por ana') }
      act(r.row(q1), 'resolve').fire('click')
      r.push(q1, 'a nova')
      r.press(r.input(q1), 'Enter')
      await tick()
      if (first === 'refusal') r.daemon.emit(event)
      assert.equal(lineOf(r.row(q1)), 'respondida por ana enquanto você escrevia', first)
      assert.equal(noteOf(r.row(q1)), '', first)
      assert.equal(r.input(q1).value, 'a nova', first)
      assert.equal(fa(r, q1, 'submit').disabled, false, first)
    }
  })

  test('discard takes the text away and the row goes to the answered', async () => {
    const { r, q1 } = await overtaken()
    fa(r, q1, 'cancel').fire('click')
    assert.equal(r.rows().some((e) => e.dataset.id === q1), false, 'the answered row folds back into its group')
    assert.equal(r.pane.hasDraft(), false)
    assert.equal(r.daemon.calls.length, 0)
  })

  test('with nothing typed, or the very answer it got, there is nothing to keep: the row is resolved at once', async () => {
    for (const typed of ['', 'a de 2024']) {
      const scene = busyScene()
      const r = await setupActs(scene)
      const q1 = qid(scene, 0)
      act(r.row(q1), 'resolve').fire('click')
      r.push(q1, typed)
      r.daemon.emit(scene.act((d, st) => resolveQuestion(d, { item: q1, answer: 'a de 2024' }, st)))
      assert.ok(r.field(q1) === undefined, 'it is not there')
      assert.equal(r.rows().some((e) => e.dataset.id === q1), false, 'it is in the group of the answered')
      assert.match(r.el.textContent ?? '', /respondida.*a de 2024/)
      assert.equal(r.pane.hasDraft(), false)
    }
  })

  test('by the daemon\'s refusal when sending: the same words, the text kept', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = () => { throw refusal('bad-state', 'q2 “Quantos andares?” já foi resolvida por ana: “três”') }
    act(r.row('q3'), 'resolve').fire('click')
    r.push('q3', 'quatro')
    r.press(r.input('q3'), 'Enter')
    await tick()
    assert.match(noteOf(r.row('q3')), /já foi resolvida por ana: “três”.*O seu texto continua aqui/)
    assert.equal(r.input('q3').value, 'quatro')
  })

  test('the person\'s own answer arriving by event before the response is not "someone else"', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q2 = qid(scene, 1)
    r.daemon.handler = () => { r.daemon.emit(scene.resolve(q2, 'quatro')); return { acted: true } }
    act(r.row(q2), 'resolve').fire('click')
    r.push(q2, 'quatro')
    r.press(r.input(q2), 'Enter')
    await tick()
    assert.ok(r.field(q2) === undefined, 'it is not there')
    assert.equal(r.el.querySelectorAll('.is-ne').length, 0)
  })

})

describe('the text of a field whose item is taken out of the issue', () => {
  const gone = (words: string): string => `“${words}” foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.`
  const kinds: [string, (r: ActsRig, s: Scene) => string, string][] = [
    ['an answer', (r, s) => { const id = qid(s, 1); act(r.row(id), 'resolve').fire('click'); return id }, 'Quantos andares?'],
    ['a return note', (r) => { act(r.row('d4'), 'return').fire('click'); return 'd4' }, 'Planta lida'],
    ['the text of one of hers', (r, s) => { const id = yid(s); r.row(id).fire('contextmenu', { clientX: 1, clientY: 1 }); r.menuRow('issues.edit').run(); return id }, 'um'],
  ]
  for (const [name, open, words] of kinds) {
    test(`${name}: it lands in a field of its own under the header, with the focus and the cursor; a later header note leaves it; "Fechar" takes it away`, async () => {
      const scene = busyScene()
      const r = await setupActs(scene)
      const id = open(r, scene)
      const input = r.input(id) as FNode & { selectionStart?: number; selectionEnd?: number }
      r.push(id, 'meu texto com mudança')
      input.focus(); input.selectionStart = 3; input.selectionEnd = 8
      r.daemon.emit(scene.item({ ids: [id], remove: true }))
      await tick()
      assert.ok(r.field(id) === undefined, 'the field of the row is not there')
      const box = r.el.querySelectorAll('.is-left')
      assert.equal(box.length, 1)
      const kept = box[0]!.querySelectorAll('.is-fl')
      assert.equal(kept.length, 1)
      const text = kept[0]!.querySelector('textarea.is-in') as (FNode & { selectionStart?: number; selectionEnd?: number }) | null
      assert.ok(text, 'a field holds the text')
      assert.deepEqual([text.value, text.readOnly, kept[0]!.querySelector('.is-blk-gone-t')!.textContent], ['meu texto com mudança', false, gone(words)])
      assert.deepEqual([doc.activeElement === text, text.selectionStart, text.selectionEnd], [true, 3, 8], 'the focus and the cursor went with it')
      assert.equal(r.el.querySelector('.is-anote')!.textContent.includes('meu texto'), false, 'not in the header\'s line')
      r.daemon.handler = () => { throw refusal('bad-state', 'a issue já está fechada') }
      r.picked.push({ value: 'x' })
      more(r)
      r.menuRow('issues.rename').run()
      await tick()
      assert.match(r.el.querySelector('.is-anote')!.textContent, /já está fechada/)
      assert.deepEqual([r.el.querySelectorAll('.is-fl').length, text.value], [1, 'meu texto com mudança'], 'a header note does not take it')
      const calls = r.daemon.calls.length
      kept[0]!.querySelector('.is-blk-shut')!.fire('click')
      assert.deepEqual([r.el.querySelectorAll('.is-left').length, r.el.querySelectorAll('.is-fl').length, r.daemon.calls.length], [0, 0, calls], '"Fechar": gone, nothing sent')
    })
  }

  test('a field without focus keeps the text too, and the focus is not taken; an untouched one leaves nothing', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const y1 = yid(scene), y2 = yid(scene, 1)
    for (const id of [y1, y2]) { r.row(id).fire('contextmenu', { clientX: 1, clientY: 1 }); r.menuRow('issues.edit').run() }
    r.push(y1, 'um com mudança')
    r.row(qid(scene)).focus()
    r.daemon.emit(scene.item({ ids: [y1, y2], remove: true }))
    await tick()
    const kept = r.el.querySelectorAll('.is-fl')
    assert.equal(kept.length, 1, 'only the changed one')
    assert.equal(kept[0]!.querySelector('textarea.is-in')!.value, 'um com mudança')
    assert.ok(doc.activeElement === r.row(qid(scene)), 'the focus stays where it was')
  })
})

describe('the focus after an act', () => {
  test('goes to the next thing waiting, else to the one before it; with none left, stays inside the tab', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.daemon.handler = (name, a) => {
      if (name === 'resolve') r.daemon.emit(scene.resolve((a as { item: string }).item, 'x'))
      if (name === 'approve') r.daemon.emit(scene.approve('d4'))
      return { acted: true }
    }
    act(r.row('d4'), 'approve').fire('click')
    await tick()
    assert.ok(doc.activeElement === r.head('q3'), 'nothing waits after the delivery: the question right before it')
    act(r.row('q2'), 'resolve').fire('click')
    r.press(r.input('q2'), 'Enter')
    await tick()
    assert.ok(doc.activeElement === r.head('q3'), 'the keyboard is there')
    act(r.row('q3'), 'resolve').fire('click')
    r.press(r.input('q3'), 'Enter')
    await tick()
    assert.ok(r.el.contains(doc.activeElement), 'nothing waits now: the focus is somewhere in the tab')
  })

  test('the row that held the focus leaves the page: a neighbour takes it', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    r.head('q3').focus()
    r.daemon.emit(scene.resolve('q3', 'x'))
    assert.equal(r.rows().some((e) => e.dataset.id === 'q3'), false, 'q2 left the page (folded group)')
    assert.ok(r.rows().some((e) => e.dataset.id !== 'q3' && e.querySelector('.is-ih') === doc.activeElement), 'a row has the focus')
  })
})

describe('light form', () => {
  test('a row has a bounded number of nodes, with its line, its signs and its acts; a deliverable has its description and passlist besides', async () => {
    const scene = new Scene('a\nb')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?', detail: 'a de 2024 ou a nova' }, s))
    scene.act((d, s) => addDeliverables(d, [{ text: 'Planta lida', description: 'abra o arquivo' }], s))
    scene.deliver('d4')
    scene.item({ add: { section: 'yours', text: 'Ver o orçamento' } })
    const r = await setupActs(scene)
    assert.equal(r.pane.snapshot().light, true)
    const costs = r.rows().map(nodes)
    console.log(`  nodes per item with the acts (light form): ${costs.join(', ')}`)
    for (const c of [costs[0]!, costs[2]!]) assert.ok(c <= 27 + 3, `${c} nodes`)
    assert.ok(costs[1]! <= 45 + 3 + 5, `${costs[1]} nodes with one check`)
    assert.deepEqual(acts(r.row('q3')), ['resolve', 'talk'])
    assert.deepEqual(acts(r.row('d4')), ['approve', 'return', 'talk'])
    assert.deepEqual(acts(r.row('y5')), ['mark'])
    assert.deepEqual(r.el.querySelector('.is-secs')!.listening, { click: 1, contextmenu: 1, keydown: 2, input: 1, auxclick: 1, focusin: 1, animationend: 1 }, 'still one listener per kind')
  })
})

describe('an answered question with a long answer', () => {
  const LONG = 'Retirada por mim: '.repeat(12).trim()
  /** Sizes of the blocks, as the page would give them; the observer is told by hand. */
  const withObserver = async (run: (o: { tell: (shown: number, whole: number) => void; watched: Set<unknown>; reads: () => number }) => Promise<void>): Promise<void> => {
    let cb: (e: { target: unknown }[]) => void = () => {}
    let reads = 0
    const watched = new Set<unknown>()
    class Observer { constructor(f: typeof cb) { cb = f } observe(e: unknown): void { watched.add(e) } unobserve(e: unknown): void { watched.delete(e) } disconnect(): void { watched.clear() } }
    Object.assign(globalThis, { ResizeObserver: Observer })
    try {
      await run({ watched, reads: () => reads, tell: (shown, whole) => {
        for (const e of watched) Object.defineProperties(e as object, { clientHeight: { configurable: true, get: () => { reads++; return shown } }, scrollHeight: { configurable: true, get: () => whole } })
        cb([...watched].map((target) => ({ target })))
      } })
    } finally { delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver }
  }
  const answered = async (answer: string): Promise<{ r: ActsRig; scene: Scene; q1: string }> => {
    const scene = busyScene()
    const q1 = qid(scene)
    scene.resolve(q1, answer)
    const r = await setupActs(scene)
    r.el.querySelector('.is-fl')!.fire('click')
    return { r, scene, q1 }
  }

  test('a short one follows the question in its line, as before', async () => {
    const { r, q1 } = await answered('a nova')
    assert.equal(r.row(q1).querySelector('.is-an')!.className, 'is-an')
    assert.ok(r.row(q1).querySelector('.is-vt') === null, 'it is not there')
  })

  test('a long one folds; "ver tudo" opens it and "ver menos" folds it; the text itself folds nothing and stays through events', async () => {
    const { r, scene, q1 } = await answered(LONG)
    const text = r.by(r.row(q1), '.is-an'), more = r.by(r.row(q1), '.is-vt')
    assert.equal(text.className, 'is-an is-cl')
    assert.equal(text.textContent, LONG, 'the whole text is in the page: it can be found and copied')
    text.fire('click')
    assert.equal(text.classList.contains('all'), false, 'a click on the text (a selection, a link) is not the button')
    more.fire('click')
    assert.deepEqual([text.classList.contains('all'), more.textContent, more.getAttribute('aria-expanded')], [true, 'ver menos', 'true'])
    scene.item({ ids: [q1], text: 'Qual planta vale?' })
    r.daemon.emit(scene.item({ ids: [q1], text: 'Qual planta vale agora?' }))
    assert.equal(r.by(r.row(q1), '.is-an').classList.contains('all'), true, 'the row redone is as she left it')
    r.by(r.row(q1), '.is-vt').fire('click')
    assert.equal(r.by(r.row(q1), '.is-an').classList.contains('all'), false)
  })

  test('three lines hold it: no button; the width changes and they do not: the button comes. Typing reads no size, and a row that leaves is let go', async () => {
    await withObserver(async ({ tell, watched, reads }) => {
      const { r, q1 } = await answered(LONG)
      const more = r.by(r.row(q1), '.is-vt')
      assert.equal(more.hidden, true, 'not said before it is known')
      tell(54, 54)
      assert.equal(more.hidden, true)
      tell(54, 90)
      assert.equal(more.hidden, false)
      tell(0, 0)
      assert.equal(more.hidden, false, 'out of sight says nothing')
      const before = reads()
      act(r.row('q3'), 'resolve').fire('click')
      r.push('q3', 'x')
      r.input('q3').fire('input')
      assert.equal(reads(), before)
      r.el.querySelector('.is-fl')!.fire('click')
      assert.equal([...watched].filter((e) => (e as FNode).classList.contains('is-cl')).length, 0)
    })
  })

  test('the same fold serves the answer that overtook her text', async () => {
    const scene = busyScene()
    const r = await setupActs(scene)
    const q1 = qid(scene)
    act(r.row(q1), 'resolve').fire('click')
    r.push(q1, 'a nova')
    r.daemon.emit(scene.act((d, st) => resolveQuestion(d, { item: q1, answer: LONG }, st)))
    r.by(r.row(q1), '.is-vt').fire('click')
    assert.equal(r.by(r.row(q1), '.is-an').classList.contains('all'), true)
    assert.equal(r.input(q1).value, 'a nova')
  })
})

describe('why and detail above the open field', () => {
  test('the row says them, the detail in its own line, over the field: the field does not repeat them', async () => {
    const scene = new Scene('a\nb')
    scene.act((d, s) => askQuestion(d, { question: 'Qual planta?', detail: 'a de 2024 ou a nova', options: ['a nova'] }, s))
    scene.items = { ...scene.items, questions: scene.items.questions.map((q) => ({ ...q, why: 'a planta nova muda os vãos' })) }
    const r = await setupActs(scene)
    assert.equal(r.pane.snapshot().light, true)
    const q = qid(scene, 0)
    assert.deepEqual(r.row(q).querySelectorAll('.is-p').map((p) => p.className), ['is-p', 'is-p is-dt'], 'the why, then the detail')
    assert.equal(r.row(q).querySelector('.is-dt')?.textContent, 'a de 2024 ou a nova')
    act(r.row(q), 'resolve').fire('click')
    assert.equal(r.row(q).textContent.split('a de 2024 ou a nova').length, 2, 'said once')
    assert.deepEqual(r.row(q).children.map((c) => c.className).filter((c) => /^is-(p|fd)/.test(c)), ['is-p', 'is-p is-dt', 'is-fd'])
  })
})

describe('the description reader failing', () => {
  test('says the cause in the description area and the next opening asks again', async () => {
    const scene = busyScene()
    scene.set({ description: 'um texto' } as never)
    const r = await setupActs(scene)
    r.markdown.fail = new Error('chunk não carregou')
    const sign = r.el.querySelector('.is-dsc')!
    assert.equal(sign.hidden, false)
    sign.fire('click')
    await tick()
    assert.equal(r.markdown.asked, 1)
    assert.match(r.el.querySelector('.is-desc')!.textContent, /Não consegui abrir o leitor.*chunk não carregou/)
    sign.fire('click')
    r.markdown.fail = undefined
    sign.fire('click')
    await tick()
    assert.equal(r.markdown.asked, 2, 'asked again')
    assert.doesNotMatch(r.el.querySelector('.is-desc')!.textContent, /Não consegui/)
  })
})

describe('the newborn screen: who runs it, under the line that offers to write the vision', () => {
  const born = (r: ActsRig): FNode | undefined => r.el.querySelectorAll('.is-bn')[0]
  const btn = (r: ActsRig, what: string): FNode => { const b = born(r)!.querySelectorAll('[data-fa]').find((x) => x.dataset.fa === what); assert.ok(b, `button ${what}`); return b }
  const lineOf = (r: ActsRig): string => r.el.querySelector('.is-empty')!.textContent
  const lonely = (): Scene => new Scene('', { owner: null })

  test('with no owner: the offer of the vision, then the line and "Escolher quem dirige…"; no field of its own', async () => {
    const r = await setupActs(lonely())
    assert.equal(lineOf(r), 'Acabou de nascer. Escolha quem vai dirigir.')
    assert.deepEqual([btn(r, 'choose').textContent, btn(r, 'choose').className], ['Escolher quem dirige…', 'is-ac pri'])
    assert.ok(!born(r)!.querySelector('.is-in'), 'no text field in the form')
    const [first, second, third] = r.el.querySelector('.is-secs')!.children
    assert.deepEqual([first!.dataset.sec, second!.className, third!.classList.contains('is-bn')], ['vision', 'is-empty with-form', true])
    assert.equal(first!.querySelector('.is-v0')!.textContent, 'O que você quer ver quando isto estiver pronto?Escrever a visão', 'nobody to ask a draft of')
    assert.equal(r.pane.hasDraft(), false)
  })

  test('choosing sends the owner alone; then the line says who runs it, and there is whom to ask a draft of', async () => {
    const scene = lonely()
    const r = await setupActs(scene)
    r.picked.push({ value: 'k2' })
    btn(r, 'choose').fire('click')
    await tick()
    assert.deepEqual(r.daemon.calls, [{ name: 'set', args: { issue: ISSUE_ID, owner: 'k2' } }])
    r.daemon.emit(scene.set({ owner: { id: 'k2', name: 'kai' } }))
    await tick()
    assert.ok(born(r) === undefined, 'no form')
    assert.equal(lineOf(r), 'kai dirige. Perguntas, plano e entregas aparecem aqui assim que chegarem.')
    assert.match(r.el.querySelector('.is-v0')!.textContent, /Pedir um rascunho a kai$/)
  })

  test('leaving the picker asks nothing', async () => {
    const r = await setupActs(lonely())
    btn(r, 'choose').fire('click')
    await tick()
    assert.equal(r.picks.length, 1)
    assert.equal(r.daemon.calls.length, 0)
  })

  test('a refusal shows its cause beside the form', async () => {
    const r = await setupActs(lonely())
    r.daemon.handler = () => { throw refusal('no-agent', 'Não achei o agente k2.') }
    r.picked.push({ value: 'k2' })
    btn(r, 'choose').fire('click')
    await tick()
    assert.match(born(r)!.querySelector('.is-ne')!.textContent, /Não achei o agente k2\./)
    assert.equal(btn(r, 'choose').disabled, false, 'free for another try')
  })

  test('a closed issue has no form', async () => {
    const scene = lonely()
    scene.close()
    const r = await setupActs(scene)
    assert.ok(born(r) === undefined, 'it is not there')
  })
})

describe('the channel menu of the properties', () => {
  const tied = (): Scene => { const s = new Scene('a\nb'); s.issue.channel = 'c_1'; return s }
  const room = (): never => ({ element: new FNode('div'), channelId: 'c_1', members: () => [], onDidChangeMembers: () => ({ dispose() {} }), focus() {}, work: { pending: () => [] }, quote: () => true, dispose() {} }) as never
  /** Opens the channel's menu from the properties bar. */
  const press = (r: ActsRig): void => {
    r.el.querySelector('.is-pb-x')!.fire('click')
    const b = r.el.querySelector('[data-pv-menu]')
    assert.ok(b, 'the channel menu button')
    b.fire('click')
  }
  const hints = (r: ActsRig): (string | undefined)[] => ['issues.channel-tie:c_1', 'issues.channel-tie:c_3'].map((id) => r.menuRow(id).hint)

  test('"Abrir ao lado" follows "Ir para o canal" and opens the channel at the right of this tab', async () => {
    const asked: [string, string][] = []
    const r = await setupActs(tied(), { host: { mountChannel: room, openChannelBeside: (c, from) => { asked.push([c, from]) } } })
    press(r)
    assert.deepEqual(r.menuIds().slice(0, 3), ['issues.channel-go', 'issues.channel-beside', '-'])
    const row = r.menuRow('issues.channel-beside')
    assert.deepEqual([row.label, row.icon], ['Abrir ao lado', 'chats-circle'])
    row.run()
    assert.deepEqual(asked, [['c_1', `issue:${ISSUE_ID}`]], 'the reference is this very tab, which stays')
  })

  test('with no door to a side panel, or with the channel closed, the row is not there', async () => {
    const none = await setupActs(tied(), { host: { mountChannel: room } })
    press(none)
    assert.ok(!none.menuIds().includes('issues.channel-beside'))
    const shut = new Scene('a\nb')
    shut.issue.channel = 'c_2'
    const closed = await setupActs(shut, { host: { mountChannel: room, openChannelBeside: () => {} } })
    press(closed)
    assert.ok(!closed.menuIds().includes('issues.channel-beside'), 'a closed channel has no side panel')
  })

  test('the pane\'s door sends the open channel and this tab\'s id, and nothing else', async () => {
    const calls: unknown[][] = []
    const r = await setupActs(tied(), { host: { mountChannel: room, openChannelBeside: (...a) => { calls.push(a) } } })
    press(r)
    r.menuRow('issues.channel-beside').run()
    r.menuRow('issues.channel-beside').run()
    assert.deepEqual(calls.map((c) => c.join('|')), [`c_1|issue:${ISSUE_ID}`, `c_1|issue:${ISSUE_ID}`], 'the host decides to go to an open panel, not to make a second one')
  })

  test('with no channel, each listed channel says how many issues it has: 0, 1 and several, one request per channel shown', async () => {
    for (const [total, word] of [[0, 'sem issue'], [1, '1 issue'], [3, '3 issues']] as const) {
      const r = await setupActs(new Scene('a'))
      r.chan.list.push({ id: 'c_3', name: 'outro' })
      r.daemon.handler = (name, args) => (name === 'list' ? { issues: [], total: args.channel === 'c_1' ? total : 2 } : { acted: true })
      press(r)
      await tick(); await tick()
      assert.deepEqual(r.daemon.named('list').map((c) => c.args), [{ channel: 'c_1', limit: 1 }, { channel: 'c_3', limit: 1 }], 'the closed channel is not asked')
      assert.deepEqual(hints(r), [word, '2 issues'])
    }
  })

  test('a request that fails leaves its channel without the word; the menu still opens', async () => {
    const r = await setupActs(new Scene('a'))
    r.chan.list.push({ id: 'c_3', name: 'outro' })
    r.daemon.handler = (name, args) => { if (name !== 'list') return { acted: true }; if (args.channel === 'c_1') throw refusal('boom', 'falhou'); return { issues: [], total: 1 } }
    press(r)
    await tick(); await tick()
    assert.deepEqual(hints(r), [undefined, '1 issue'])
  })

  test('a request that is slow is waited for 200 ms and no longer; its late answer changes nothing', async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const r = await setupActs(new Scene('a'))
      r.chan.list.push({ id: 'c_3', name: 'outro' })
      let late!: (v: unknown) => void
      r.daemon.handler = (name, args) => (name === 'list' ? (args.channel === 'c_1' ? new Promise((res) => { late = res }) : { issues: [], total: 2 }) : { acted: true })
      press(r)
      await tick(); await tick()
      assert.equal(r.menus.length, 0, 'still waiting')
      mock.timers.tick(200)
      await tick(); await tick()
      assert.equal(r.menus.length, 1)
      assert.deepEqual(hints(r), [undefined, '2 issues'])
      late({ issues: [], total: 9 })
      await tick()
      assert.deepEqual(hints(r), [undefined, '2 issues'], 'the opened menu is not touched')
      assert.equal(r.menus.length, 1)
    } finally { mock.timers.reset() }
  })

  test('the issue or its pane gone while the counts are awaited: the menu does not open', async () => {
    const r = await setupActs(new Scene('a'))
    let answer!: (v: unknown) => void
    r.daemon.handler = (name) => (name === 'list' ? new Promise((res) => { answer = res }) : { acted: true })
    press(r)
    await tick()
    r.pane.dispose()
    answer({ issues: [], total: 1 })
    await tick(); await tick()
    assert.equal(r.menus.length, 0)
  })

  test('the same words come to "onde conversar", through the same reading', async () => {
    const r = await setupActs(new Scene('a'))
    r.chan.list.push({ id: 'c_3', name: 'vazio' })
    r.daemon.handler = (name, args) => (name === 'list' ? { issues: [], total: args.channel === 'c_1' ? 1 : 0 } : { acted: true })
    await r.pane.discuss()
    assert.deepEqual([r.menuRow('issues.talk-in:c_1').hint, r.menuRow('issues.talk-in:c_3').hint], ['1 issue', 'sem issue'])
    assert.deepEqual(r.daemon.named('list').map((c) => c.args), [{ channel: 'c_1', limit: 1 }, { channel: 'c_3', limit: 1 }])
  })
})
