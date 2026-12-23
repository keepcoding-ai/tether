// The vision written on the issue's tab (renderer/vision-edit.ts in vision-section.ts), over the fake DOM and the real client: the
// fields and their gestures, the one request that saves them, what survives a change that comes meanwhile, and the line an issue with no
// vision has. The height of the fields, the held scroll and the look are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, setupActs, tick, type ActsRig, type FNode } from './issues-acts-rig.ts'
import { PERSON, Scene } from './issues-screen-fixture.ts'
import { cleanQuote, quotedBody, textWithDraft, type OutsideQuote } from '../../extensions/channels/renderer/speech-refs.ts'
import { addDeliverables } from '../../extensions/issues/item-rules.ts'
import { cleanDraft, takenLine, takerOf, topicNumbers, writeDraft } from '../../extensions/issues/renderer/vision-edit-rules.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'
import { changeBody } from '../../extensions/issues/vision-acts.ts'
import { readVision } from '../../extensions/issues/vision-rules.ts'
import { VisionEdit, type VisionEditPorts } from '../../extensions/issues/renderer/vision-edit.ts'

const VISION = '## Visão\n\nAnotar sem perder o que eu fazia.\n\n- v1: Abro de qualquer guia\n- v3: Acho depois\n'
const REST = `${VISION}\nUm parágrafo que fica.\n`

/** Six deliverables: the issue has heads. `small`: one, the light form. */
const ready = (description: string, small = false): Scene => {
  const s = new Scene()
  s.description = description
  for (const why of small ? ['v1'] : ['v1', 'v1', 'v3', 'v5', undefined, undefined]) s.act((d, st) => addDeliverables(d, [{ text: 'Entrega', ...(why ? { why } : {}) }], st))
  return s
}
const describeAs = (s: Scene, text: string): IssueEvent => { const e = s.set({ description: text } as never); s.description = text; return e }
const vision = (r: ActsRig): FNode => r.el.querySelectorAll('.is-sec').find((e) => e.dataset.sec === 'vision')!
const pencil = (r: ActsRig): FNode => vision(r).querySelector('.is-ve-p')!
const edit = (r: ActsRig): FNode | null => vision(r).querySelector('.is-ve')
const phrase = (r: ActsRig): FNode => edit(r)!.querySelector('.is-ve-f')!
const rows = (r: ActsRig): FNode[] => edit(r)!.querySelectorAll('.is-ve-t')
const field = (r: ActsRig, n: number): FNode => rows(r)[n]!.querySelector('.is-in')!
const values = (r: ActsRig): string[] => rows(r).map((x) => x.querySelector('.is-in')!.value)
const numbers = (r: ActsRig): string[] => rows(r).map((x) => x.querySelector('.is-vn')!.textContent)
const act = (root: FNode, name: string): FNode => { const b = root.querySelectorAll('[data-ve]').find((x) => x.dataset.ve === name); assert.ok(b, `the button ${name}`); return b }
const acts = (r: ActsRig): string[] => edit(r)!.querySelector('.is-ve-go')!.querySelectorAll('[data-ve]').map((b) => b.textContent)
const foot = (r: ActsRig): string => edit(r)!.querySelector('.is-ve-go')!.textContent
const offer = (r: ActsRig): FNode => vision(r).querySelector('.is-v0')!
const type = (f: FNode, text: string): void => { f.value = text; f.fire('input') }
const sent = (r: ActsRig): unknown[] => r.daemon.named('set').map((c) => c.args.vision)
const open = async (description: string): Promise<ActsRig> => { const r = await setupActs(ready(description)); pencil(r).fire('click'); return r }
const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick() }
/** The daemon does what `set` asks of the person; its event comes before the answer, or not at all. */
const saving = (r: ActsRig, event = true): void => {
  r.daemon.handler = (name, args) => {
    if (name === 'set') { const e = describeAs(r.scene, changeBody(r.scene.description, args as { vision: string }, [], true).description); if (event) r.daemon.emit(e) }
    return name === 'activity' ? [] : { acted: true }
  }
}

describe('opening', () => {
  test('the pencil puts the fields where the reading was, the keyboard in the phrase; "editando", and who reads it', async () => {
    const r = await open(VISION)
    assert.equal(pencil(r).hidden, true)
    assert.equal(vision(r).querySelector('.is-sh')!.textContent, 'Visãoeditando')
    assert.equal(vision(r).querySelector('.is-vwho')!.hidden, true)
    assert.equal(vision(r).querySelector('.is-sb')!.classList.contains('ed'), true, 'the reading gives its place')
    assert.equal(phrase(r).value, 'Anotar sem perder o que eu fazia.')
    assert.deepEqual([values(r), numbers(r)], [['Abro de qualquer guia', 'Acho depois'], ['1', '3']])
    assert.deepEqual(acts(r), ['Salvar', 'Cancelar'])
    assert.match(foot(r), /ana lê a visão quando você salvar\.$/)
    assert.ok(doc.activeElement === phrase(r))
    assert.equal(r.pane.hasDraft(), false, 'open and untouched is no draft')
  })

  test('every field and button has a name; the ends of the list cannot go further', async () => {
    const r = await open(VISION)
    assert.equal(phrase(r).getAttribute('aria-label'), 'A frase da visão')
    assert.equal(field(r, 1).getAttribute('aria-label'), 'Tópico 3')
    assert.deepEqual(rows(r)[1]!.querySelectorAll('.is-ve-b').map((b) => b.getAttribute('aria-label')), ['Subir o tópico 3', 'Descer o tópico 3', 'Tirar o tópico 3'])
    assert.deepEqual([act(rows(r)[0]!, 'up').disabled, act(rows(r)[0]!, 'down').disabled, act(rows(r)[1]!, 'down').disabled], [true, false, true])
  })

  test('with no owner the line says nothing; folded, the section opens', async () => {
    const s = new Scene('', { owner: null })
    s.description = VISION
    const r = await setupActs(s)
    vision(r).querySelector('.is-sh')!.fire('click')
    pencil(r).fire('click')
    assert.equal(vision(r).querySelector('.is-sb')!.hidden, false)
    assert.equal(foot(r), 'SalvarCancelar')
  })

  test('the menu of a topic opens it at that topic; a link to a topic leads to its field', async () => {
    const r = await setupActs(ready(VISION))
    r.row('v3').fire('contextmenu', { clientX: 1, clientY: 2 })
    assert.equal(r.menuRow('issues.vision-edit').label, 'Editar a visão')
    r.menuRow('issues.vision-edit').run()
    assert.ok(doc.activeElement === field(r, 1))
    r.pane.reveal('v1')
    assert.ok(doc.activeElement === field(r, 0))
  })

  test('a closed issue has no pencil and no row in the menu', async () => {
    const s = ready(VISION)
    s.close()
    const r = await setupActs(s)
    assert.equal(pencil(r).hidden, true)
    r.row('v1').fire('contextmenu', { clientX: 1, clientY: 2 })
    assert.ok(!r.menuIds().includes('issues.vision-edit'))
  })
})

describe('the topics', () => {
  test('Enter makes the next one, Shift+Enter is the field\'s own; Backspace takes out an empty one only', async () => {
    const r = await open(VISION)
    r.press(field(r, 0), 'Enter', { shiftKey: true })
    r.press(field(r, 0), 'Enter', { isComposing: true })
    assert.equal(rows(r).length, 2)
    r.press(field(r, 0), 'Enter')
    assert.deepEqual([values(r), numbers(r)], [['Abro de qualquer guia', '', 'Acho depois'], ['1', '6', '3']], 'the number it will have: above every one the deliverables name')
    assert.ok(doc.activeElement === field(r, 1))
    r.press(field(r, 0), 'Backspace')
    assert.equal(rows(r).length, 3)
    r.press(field(r, 1), 'Backspace')
    assert.deepEqual(values(r), ['Abro de qualquer guia', 'Acho depois'])
    assert.ok(doc.activeElement === field(r, 0), 'the one before it')
  })

  test('"+ Tópico" adds at the end; with none left, the keyboard goes to it', async () => {
    const r = await open('## Visão\n\nSó a frase.')
    assert.deepEqual(values(r), [''])
    act(rows(r)[0]!, 'drop').fire('click')
    assert.ok(doc.activeElement === act(edit(r)!, 'add'))
    act(edit(r)!, 'add').fire('click')
    assert.ok(doc.activeElement === field(r, 0))
  })

  test('up and down move it, by the button and by Alt and the arrow, in the same elements', async () => {
    const r = await open(VISION)
    const [a, b] = rows(r)
    const up = act(b!, 'up')
    up.focus()
    up.fire('click')
    assert.ok(rows(r)[0] === b && rows(r)[1] === a)
    assert.ok(doc.activeElement === act(b!, 'down'), 'up can go no further: the keyboard goes to down')
    r.press(field(r, 0), 'ArrowDown', { altKey: true })
    assert.ok(rows(r)[0] === a)
  })

  test('one taken out says what its going does, and may come back as it was', async () => {
    const r = await open(VISION)
    type(field(r, 0), 'Abro já')
    act(rows(r)[0]!, 'drop').fire('click')
    assert.equal(edit(r)!.querySelector('.is-ve-ot')!.textContent, 'Abro já sai quando você salvar. As 2 entregas dele ficam sem este tópico.')
    assert.equal(r.pane.hasDraft(), true)
    act(edit(r)!, 'back').fire('click')
    assert.deepEqual([values(r), numbers(r)], [['Abro já', 'Acho depois'], ['1', '3']])
    assert.equal(edit(r)!.querySelector('.is-ve-outs')!.hidden, true)
  })
})

describe('saving', () => {
  test('one request, with the labels of the topics that had one; the new words are read before the fields go, and the pencil has the keyboard', async () => {
    for (const event of [true, false]) {
      const r = await open(REST)
      saving(r, event)
      type(phrase(r), 'Anotar\nna hora.')
      type(field(r, 1), 'Acho pelo que lembro')
      r.press(field(r, 1), 'Enter')
      type(field(r, 2), 'No celular')
      r.press(field(r, 2), 'Enter')
      act(edit(r)!, 'save').fire('click')
      assert.ok(act(edit(r)!, 'save').disabled && (phrase(r) as unknown as { readOnly: boolean }).readOnly)
      act(edit(r)!, 'save').fire('click')
      r.press(phrase(r), 'Escape')
      await settle()
      assert.deepEqual(sent(r), ['Anotar na hora.\n\n- v1: Abro de qualquer guia\n- v3: Acho pelo que lembro\n- No celular'], 'once')
      assert.equal(edit(r), null)
      assert.equal(vision(r).querySelector('.is-vf')!.textContent, 'Anotar na hora.')
      assert.equal(readVision(r.scene.description)!.rest, 'Um parágrafo que fica.')
      assert.ok(doc.activeElement === pencil(r))
      assert.equal(r.pane.hasDraft(), false)
    }
  })

  test('nothing changed: it closes and asks nothing; Ctrl+Enter saves from any field', async () => {
    const r = await open(VISION)
    r.press(field(r, 0), 'Enter')
    r.press(phrase(r), 'Enter', { ctrlKey: true })
    await settle()
    assert.equal(edit(r), null)
    assert.deepEqual(sent(r), [])
    assert.equal(vision(r).querySelector('.is-sh')!.textContent, 'Visão2 tópicos')
    assert.equal(r.rows().filter((x) => x.dataset.k === 'topic').length, 2, 'the topics are rows again')
  })

  test('a refusal is said there and the text stays; typing takes it away', async () => {
    const r = await open(VISION)
    r.daemon.handler = () => { throw Object.assign(new Error('a frase é longa demais.'), { code: 'bad-arg' }) }
    type(phrase(r), 'Outra')
    act(edit(r)!, 'save').fire('click')
    await settle()
    assert.match(foot(r), /a frase é longa demais\. O seu texto continua aqui\.$/)
    assert.deepEqual([phrase(r).value, act(edit(r)!, 'save').disabled], ['Outra', false])
    type(phrase(r), 'Outra ainda')
    assert.match(foot(r), /ana lê a visão/)
  })

  test('the phrase taken out goes out; a mark that would be read as something else is refused before it goes', async () => {
    const r = await open(VISION)
    type(phrase(r), '# título')
    act(edit(r)!, 'save').fire('click')
    assert.match(foot(r), /A frase tem uma marca/)
    type(phrase(r), '')
    r.press(field(r, 1), 'Enter')
    type(field(r, 2), 'v9: outro')
    act(edit(r)!, 'save').fire('click')
    assert.match(foot(r), /O tópico 6 tem uma marca/)
    assert.ok(doc.activeElement === field(r, 2))
    assert.deepEqual(sent(r), [])
    type(field(r, 2), '')
    saving(r)
    act(edit(r)!, 'save').fire('click')
    await settle()
    assert.deepEqual(sent(r), ['- v1: Abro de qualquer guia\n- v3: Acho depois'])
    assert.equal(vision(r).querySelector('.is-vf')!.hidden, true)
  })

  test('everything emptied takes the vision away; with other text in it, she is asked first', async () => {
    const empty = (r: ActsRig): void => {
      type(phrase(r), '')
      for (const row of rows(r)) type(row.querySelector('.is-in')!, ' ')
      act(edit(r)!, 'save').fire('click')
    }
    const plain = await open(VISION)
    saving(plain)
    empty(plain)
    await settle()
    assert.deepEqual(sent(plain), [''])
    assert.ok(doc.activeElement === offer(plain).querySelector('[data-vision]'), 'the line that offers is back')
    const r = await open(REST)
    assert.equal(edit(r)!.querySelector('.is-ve-rt')!.textContent, 'Um parágrafo que fica.')
    saving(r)
    empty(r)
    await settle()
    assert.deepEqual(sent(r), [])
    assert.deepEqual(acts(r), ['Tirar a visão', 'Voltar'])
    act(edit(r)!, 'keep').fire('click')
    assert.deepEqual(acts(r), ['Salvar', 'Cancelar'])
    act(edit(r)!, 'save').fire('click')
    act(edit(r)!, 'all').fire('click')
    await settle()
    assert.deepEqual(sent(r), [''])
  })
})

describe('nothing she writes is lost', () => {
  test('Esc leaves only when nothing changed; "Cancelar" leaves as it was', async () => {
    const r = await open(VISION)
    type(phrase(r), 'Outra')
    r.press(phrase(r), 'Escape')
    assert.equal(phrase(r).value, 'Outra')
    act(edit(r)!, 'cancel').fire('click')
    assert.equal(edit(r), null)
    assert.ok(doc.activeElement === pencil(r))
    pencil(r).fire('click')
    assert.equal(phrase(r).value, 'Anotar sem perder o que eu fazia.')
    r.press(phrase(r), 'Escape')
    assert.equal(edit(r), null)
    assert.deepEqual(sent(r), [])
  })

  test('a change of the issue, the fold and the tab out of sight leave the fields, the text and the keyboard alone', async () => {
    const r = await open(VISION)
    const f = field(r, 1)
    f.focus()
    type(f, 'Acho já')
    r.daemon.emit(r.scene.ask('Qual?'))
    await tick()
    assert.ok(field(r, 1) === f && f.value === 'Acho já' && doc.activeElement === f)
    vision(r).querySelector('.is-sh')!.fire('click')
    assert.equal(vision(r).querySelector('.is-sh')!.textContent, 'Visãoedição aberta, ainda não salva')
    assert.equal(vision(r).querySelector('.is-sb')!.hidden, true)
    r.show(false)
    r.daemon.emit(describeAs(r.scene, `${VISION}\n## Pedido\n\nnovo`))
    await tick()
    r.show(true)
    await tick()
    vision(r).querySelector('.is-sh')!.fire('click')
    assert.ok(field(r, 1) === f && f.value === 'Acho já')
    assert.equal(r.pane.hasDraft(), true)
    assert.equal(edit(r)!.querySelector('.is-ve-n')!.hidden, true, 'the vision itself did not change')
  })

  const THEIRS = VISION.replace('Acho depois', 'Acho pelo que lembro')
  const clash = async (): Promise<ActsRig> => {
    const r = await open(VISION)
    r.daemon.handler = (name) => (name === 'activity' ? [{ n: 3, at: '', by: 'a1', byName: 'ana', act: 'describe', text: 'mudou a descrição' }, { n: 2, at: '', by: 'k2', byName: 'kai', act: 'describe', text: 'mudou a visão: ele disse' }] : { acted: true })
    phrase(r).focus()
    type(phrase(r), 'A minha')
    r.daemon.emit(describeAs(r.scene, THEIRS))
    await settle()
    return r
  }

  test('somebody changed the vision: it says who, the fields stay, and the new one may be read', async () => {
    const r = await clash()
    const note = edit(r)!.querySelector('.is-ve-n')!
    assert.equal(note.textContent, 'kai mudou a visão enquanto você escrevia. Se você salvar, vale a sua.')
    assert.deepEqual([phrase(r).value, values(r)], ['A minha', ['Abro de qualquer guia', 'Acho depois']])
    assert.ok(doc.activeElement === phrase(r))
    assert.equal(r.daemon.named('activity').length, 1)
    assert.deepEqual(acts(r), ['Salvar assim mesmo', 'Ver a visão nova', 'Descartar'])
    const see = act(edit(r)!, 'see')
    see.focus()
    see.fire('click')
    assert.match(note.textContent, /Anotar sem perder o que eu fazia\.1Abro de qualquer guia3Acho pelo que lembro$/)
    assert.ok(doc.activeElement === act(edit(r)!, 'see'))
    r.press(phrase(r), 'Escape')
    assert.equal(phrase(r).value, 'A minha')
  })

  test('she saves hers over it, or discards hers and reads the new one', async () => {
    const over = await clash()
    saving(over)
    act(edit(over)!, 'save').fire('click')
    await settle()
    assert.deepEqual(sent(over), ['A minha\n\n- v1: Abro de qualquer guia\n- v3: Acho depois'])
    assert.equal(edit(over), null)
    const out = await clash()
    act(edit(out)!, 'cancel').fire('click')
    assert.deepEqual(sent(out), [])
    assert.match(out.row('v3').textContent, /Acho pelo que lembro/)
  })

  test('a change that says what she wrote, or that went back, asks nothing', async () => {
    const r = await clash()
    r.daemon.emit(describeAs(r.scene, VISION))
    await settle()
    assert.deepEqual(acts(r), ['Salvar', 'Cancelar'])
    r.daemon.emit(describeAs(r.scene, VISION.replace('Anotar sem perder o que eu fazia.', 'A minha')))
    await settle()
    assert.deepEqual(acts(r), ['Salvar', 'Cancelar'])
    act(edit(r)!, 'save').fire('click')
    assert.equal(edit(r), null)
    assert.deepEqual(sent(r), [])
  })

  test('the issue closed meanwhile: an untouched writing leaves; what she wrote waits, with no way to save', async () => {
    const calm = await open(VISION)
    calm.daemon.emit(calm.scene.close())
    await tick()
    assert.equal(edit(calm), null)
    assert.equal(pencil(calm).hidden, true)
    const r = await open(VISION)
    type(phrase(r), 'A minha')
    r.daemon.emit(r.scene.close())
    await tick()
    assert.equal(phrase(r).value, 'A minha')
    assert.deepEqual(acts(r), ['Descartar'])
    r.press(phrase(r), 'Enter', { ctrlKey: true })
    assert.deepEqual(sent(r), [])
  })
})

describe('an issue with no vision', () => {
  test('the big one has the section, "ainda não escrita"; the small one the same line with no head', async () => {
    const big = await setupActs(ready('# Pedido\n\nx'))
    assert.equal(vision(big).querySelector('.is-sh')!.textContent, 'Visãoainda não escrita')
    assert.equal(pencil(big).hidden, true)
    assert.equal(offer(big).textContent, 'O que você quer ver quando isto estiver pronto?Escrever a visãoPedir um rascunho a ana')
    const small = await setupActs(ready('# Pedido\n\nx', true))
    assert.equal(vision(small).querySelector('.is-shd'), null)
    assert.equal(offer(small).textContent, offer(big).textContent)
  })

  test('"Escrever a visão" opens the empty fields; leaving brings the line and the keyboard back', async () => {
    const r = await setupActs(ready('# Pedido\n\nx', true))
    const write = offer(r).querySelector('[data-vision]')!
    write.fire('click')
    assert.deepEqual([phrase(r).value, values(r), numbers(r)], ['', [''], ['2']], 'v1 is already named by a deliverable')
    assert.ok(vision(r).querySelector('.is-shd'))
    assert.equal(phrase(r).placeholder, 'O que você quer ver quando isto estiver pronto?')
    assert.equal(field(r, 0).placeholder, 'Uma coisa que você quer ver')
    act(edit(r)!, 'save').fire('click')
    assert.equal(edit(r), null)
    assert.deepEqual(sent(r), [])
    assert.ok(doc.activeElement === write)
  })

  test('who it is for: an agent is named; with no running owner there is nobody to ask', async () => {
    const s = new Scene('', { to: { id: 'k2', name: 'kai' } } as never)
    s.description = 'um\n\ndois'
    const r = await setupActs(s, { host: { agents: () => [{ id: 'a1', name: 'ana', kind: 'claude', alive: false }] } } as never)
    assert.equal(offer(r).textContent, 'O que kai quer ver quando isto estiver pronto?Escrever a visão')
  })

  test('a closed issue offers nothing; a newborn one offers it once, with no head', async () => {
    const closed = ready('# Pedido\n\nx')
    closed.close()
    assert.equal(vision(await setupActs(closed)), undefined)
    const newborn = await setupActs(new Scene())
    assert.equal(vision(newborn).querySelector('.is-shd'), null)
    assert.equal(offer(newborn).textContent, 'O que você quer ver quando isto estiver pronto?Escrever a visãoPedir um rascunho a ana')
    assert.equal(newborn.el.textContent.split('O que você quer').length, 2, 'one question')
  })

  test('"Pedir um rascunho" takes the request, written, to the channel of the issue; nothing is sent', async () => {
    const s = ready('# Pedido\n\nx')
    s.issue.channel = 'c_1'
    const r = await setupActs(s)
    offer(r).querySelectorAll('[data-vision]')[1]!.fire('click')
    await settle()
    const [q] = r.chan.quotes as unknown as { channel: string; quote: OutsideQuote }[]
    assert.equal(q!.channel, 'c_1')
    assert.match(q!.quote.draft!, /^Escreva um rascunho da visão desta issue.*o que eu quero ver/)
    assert.deepEqual(sent(r), [])
  })
})

describe('the rules', () => {
  test('the words a quote brings go after what she was writing, once, and the quote kept has no copy', () => {
    const q: OutsideQuote = { label: 'a', link: 'tether://issue/i', text: 't', draft: 'Escreva.' }
    assert.equal(textWithDraft('', q), 'Escreva.')
    assert.equal(textWithDraft('oi\n', q), 'oi\n\nEscreva.')
    assert.equal(textWithDraft('oi\n\nEscreva.', q), 'oi\n\nEscreva.')
    assert.equal(cleanQuote(q)?.draft, undefined)
    assert.match(quotedBody('Escreva.', q), /Escreva\.$/)
  })

  test('what is written reads back the same: lists inside a topic stay, a label typed by hand is refused', () => {
    const d = cleanDraft({ phrase: ' a \n b ', topics: [{ id: 'v2', text: 'um\n- dentro' }, { text: '  ' }, { text: 'novo' }] })
    assert.deepEqual(writeDraft(d), { text: 'a b\n\n- v2: um\n  - dentro\n- novo' })
    assert.deepEqual(writeDraft(cleanDraft({ phrase: '', topics: [{ text: 'ok' }, { text: 'v9: outro' }] })), { wrong: 1 })
    assert.deepEqual(writeDraft(cleanDraft({ phrase: '- lista', topics: [] })), { wrong: 'phrase' })
  })

  test('the number of a new topic is the one the daemon gives', () => {
    const before = '## Visão\n\nf\n\n- v1: a\n- v2: b\n'
    const why = [{ id: 'd1', why: 'v7' }]
    assert.deepEqual(topicNumbers([{ id: 'v2' }, {}, {}], [{ id: 'v1' }, { id: 'v2' }], why), ['2', '8', '9'])
    assert.deepEqual(readVision(changeBody(before, { vision: 'f\n\n- v2: b\n- c\n- d' }, why, true).description)!.topics.map((t) => t.id), ['v2', 'v8', 'v9'])
  })

  test('who changed it, in the words of an answered question', () => {
    const [none, some] = [cleanDraft({ phrase: '', topics: [] }), cleanDraft({ phrase: 'a', topics: [] })]
    assert.equal(takenLine(some, some, undefined), 'A visão foi mudada enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(takenLine(some, some, 'nobody'), 'Alguém mudou a visão enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(takenLine(some, none, { by: 'a1', byName: 'ana' }), 'ana tirou a visão enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(takenLine(none, some, { by: PERSON.id, byName: 'Guga' }), 'Você escreveu a visão noutra guia. Se salvar aqui, vale esta.')
    assert.equal(takerOf([{ by: 'a1', byName: 'ana', act: 'set', text: 'mudou o título para visão' }]), undefined)
  })
})

describe('as a field of another screen (no save, no end, no changedBy)', () => {
  const NOW = { vision: readVision(VISION), deliverables: [], owner: 'ana', closed: false }
  const bare = (more: Partial<VisionEditPorts> = {}): { ve: VisionEdit; focused: unknown[] } => {
    const focused: unknown[] = []
    const ve = new VisionEdit({ want: 'O que?', hint: 'Um tópico', steady: (draw) => { draw() }, focus: (el) => { focused.push(el) }, ...more }, NOW)
    return { ve, focused }
  }
  const keyed = (init: Record<string, unknown>): { e: KeyboardEvent; prevented: () => boolean } => {
    let prevented = false
    return { e: { isComposing: false, target: undefined, preventDefault: () => { prevented = true }, ...init } as unknown as KeyboardEvent, prevented: () => prevented }
  }
  const footOf = (ve: VisionEdit): FNode => (ve.element as unknown as FNode).querySelector('.is-ve-go')!

  test('without save: no buttons, no "lê a visão" line, the foot hidden; Ctrl+Enter is not taken', () => {
    const { ve } = bare()
    assert.equal(footOf(ve).hidden, true)
    assert.equal(footOf(ve).textContent, '')
    const k = keyed({ key: 'Enter', ctrlKey: true })
    assert.equal(ve.key(k.e), undefined)
    assert.equal(k.prevented(), false)
  })

  test('without save, Ctrl+Enter and Cmd+Enter in a topic are not taken either: no topic is inserted', () => {
    const { ve } = bare()
    const topic = (ve.element as unknown as FNode).querySelector('.is-ve-t')!.querySelector('.is-in')!
    const before = (ve.element as unknown as FNode).querySelectorAll('.is-ve-t').length
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      const k = keyed({ key: 'Enter', target: topic, ...mod })
      assert.equal(ve.key(k.e), undefined)
      assert.equal(k.prevented(), false)
    }
    assert.equal((ve.element as unknown as FNode).querySelectorAll('.is-ve-t').length, before)
  })

  test('without end: Esc is not taken; with it, it is', () => {
    const { ve } = bare()
    const k = keyed({ key: 'Escape' })
    assert.equal(ve.key(k.e), undefined)
    assert.equal(k.prevented(), false)
    const on = bare({ end: () => {} })
    const k2 = keyed({ key: 'Escape' })
    assert.equal(typeof on.ve.key(k2.e), 'function')
    assert.equal(k2.prevented(), true)
  })

  test('without changedBy, a sync with a change meanwhile asks nobody and breaks nothing', () => {
    const { ve } = bare()
    const changed = '## Visão\n\nOutra frase.\n'
    assert.doesNotThrow(() => ve.sync({ ...NOW, vision: readVision(changed) }))
  })

  test('written(): the text for the verb; blank is ""', () => {
    const { ve } = bare()
    assert.deepEqual(ve.written(), { text: (writeDraft(cleanDraft({ phrase: 'Anotar sem perder o que eu fazia.', topics: [{ id: 'v1', text: 'Abro de qualquer guia' }, { id: 'v3', text: 'Acho depois' }] })) as { text: string }).text })
    const blank = new VisionEdit({ want: 'O que?', hint: 'Um tópico', steady: (d) => { d() }, focus: () => {} }, { vision: undefined, deliverables: [], closed: false })
    assert.deepEqual(blank.written(), { text: '' })
  })

  test('written(): a mark the vision would read as another thing shows the error alone, puts the focus there, and goes when she types', () => {
    const { ve, focused } = bare()
    const el = ve.element as unknown as FNode
    const phrase = el.querySelector('.is-ve-f')!
    phrase.value = '- lista'
    assert.deepEqual(ve.written(), { wrong: true })
    assert.ok(focused.at(-1) === (phrase as unknown))
    assert.equal(footOf(ve).hidden, false)
    assert.ok(footOf(ve).textContent.length > 0)
    assert.equal(footOf(ve).querySelectorAll('[data-ve]').length, 0, 'only the phrase')
    ve.input()
    assert.equal(footOf(ve).hidden, true)

    const fresh = bare()
    const empty = new VisionEdit({ want: 'O que?', hint: 'Um tópico', steady: (d) => { d() }, focus: (e) => { fresh.focused.push(e) } }, { vision: undefined, deliverables: [], closed: false })
    const first = (empty.element as unknown as FNode).querySelector('.is-ve-t')!.querySelector('.is-in')!
    first.value = 'v9: outro'
    assert.deepEqual(empty.written(), { wrong: true })
    assert.ok(fresh.focused.at(-1) === (first as unknown))
  })
})
