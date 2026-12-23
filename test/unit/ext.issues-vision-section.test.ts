// The vision on the issue's tab, over the fake DOM and the real client: what is built in each case, that a change redoes only what it
// touched, the ways between a topic and its deliverables, the fold, and the description that no longer repeats it. The look, the three
// lines of the rest and the held scroll are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, setupActs, tick, type ActsRig, type FNode } from './issues-acts-rig.ts'
import { addDeliverables } from '../../extensions/issues/item-rules.ts'
import { EditorSlot, type EditorOptions } from '../../extensions/issues/renderer/blocks.ts'
import { swapDescription } from '../../extensions/issues/vision-rules.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'
import { Scene } from './issues-screen-fixture.ts'

const VISION = '## Visão\n\nAnotar sem perder o que eu fazia.\n\n- v1: Abro de qualquer guia\n- v3: Acho depois\n- v4: Funciona no celular\n'
const WHYS = ['v1', 'v1, v3 | dá para usar já', 'v9 | o tópico saiu', 'v3', undefined, 'v1']

const ready = (description: string, whys: readonly (string | undefined)[] = WHYS): Scene => {
  const s = new Scene()
  s.description = description
  for (const [i, why] of whys.entries()) s.act((d, st) => addDeliverables(d, [{ text: `Entrega ${i + 1}`, ...(why ? { why } : {}) }], st))
  return s
}
/** The description changed: the event says only that, and the tab reads again. */
const describeAs = (s: Scene, text: string): IssueEvent => { const e = s.set({ description: text } as never); s.description = text; return e }
const vision = (r: ActsRig): FNode | undefined => r.el.querySelectorAll('.is-sec').find((e) => e.dataset.sec === 'vision')
const did = (r: ActsRig, n: number): string => r.scene.items.deliverables[n]!.id
const toggleOf = (r: ActsRig, id: string): FNode => r.by(r.row(id), '.is-vs')
const texts = (e: FNode, selector: string): string[] => e.querySelectorAll(selector).map((x) => x.textContent)

/** A host that counts the texts painted. */
const counting = (): { painted: string[]; host: Partial<IssueHost> } => {
  const painted: string[] = []
  return { painted, host: { linkify: (t) => { painted.push(t); return doc.createTextNode(t) as never } } }
}

describe('the section', () => {
  test('it is the first one: the counts, whose it is, the phrase, the topics by number with their signs', async () => {
    const r = await setupActs(ready(VISION))
    const v = vision(r)!
    assert.ok(r.el.querySelector('.is-secs')!.children[0] === v, 'first of the body')
    assert.equal(v.querySelector('.is-sh')!.textContent, 'Visão3 tópicos, 1 sem entrega')
    assert.equal(v.querySelector('.is-sh')!.getAttribute('aria-expanded'), 'true')
    assert.equal(v.querySelector('.is-vwho')!.textContent, 'de você')
    assert.equal(v.querySelector('.is-vf')!.textContent, 'Anotar sem perder o que eu fazia.')
    assert.deepEqual(v.querySelectorAll('.is-it').map((e) => [e.dataset.id, e.querySelector('.is-vn')!.textContent, e.querySelector('.is-vs')!.textContent]), [['v1', '1', '3 entregas'], ['v3', '3', '2 entregas'], ['v4', '4', 'sem entrega']])
    assert.equal(r.by(r.row('v4'), '.is-vn').classList.contains('no'), true, 'dashed')
    assert.equal(r.by(r.row('v1'), '.is-vn').classList.contains('no'), false)
    assert.equal(v.querySelector('.is-vr')!.hidden, true)
    r.by(r.row('v3'), '.is-lk').fire('click')
    assert.deepEqual(r.copied.map((c) => c.item), ['v3'])
  })

  test('no vision: the section only offers to write it, and the deliverables say nothing of topics', async () => {
    const r = await setupActs(ready('# Só a descrição'))
    assert.equal(vision(r)!.querySelector('.is-sh')!.textContent, 'Visãoainda não escrita')
    assert.equal(r.el.querySelectorAll('.is-sv').length, 0)
    const closed = ready('# Só a descrição')
    closed.close()
    const c = await setupActs(closed)
    assert.equal(vision(c), undefined)
    assert.equal(c.el.querySelector('.is-secs')!.classList.contains('has-vision'), false)
  })

  test('a vision with no topics: the phrase has the whole width, there are no counts and no line under the deliverables', async () => {
    const r = await setupActs(ready('## Visão\n\nSó a frase.'))
    assert.equal(vision(r)!.querySelector('.is-sh')!.textContent, 'Visão')
    assert.equal(vision(r)!.querySelector('.is-sb')!.classList.contains('solo'), true)
    assert.equal(vision(r)!.querySelector('.is-vts')!.hidden, true)
    assert.equal(r.el.querySelectorAll('.is-sv').length, 0)
  })

  test('the rest of the text is there whole, with "mais" and "menos"', async () => {
    const rest = 'Um parágrafo depois.\n\n> "uma fala dele"'
    const r = await setupActs(ready(`${VISION}\n${rest}\n\n## Outra\n\nx`))
    const box = vision(r)!.querySelector('.is-vr')!
    assert.equal(box.hidden, false)
    assert.equal(box.querySelector('.is-cl')!.textContent, rest)
    const more = box.querySelector('[data-more]')!
    assert.equal(more.textContent, 'mais')
    more.fire('click')
    assert.equal(more.textContent, 'menos')
    assert.equal(more.getAttribute('aria-expanded'), 'true')
    assert.equal(box.querySelector('.is-cl')!.classList.contains('all'), true)
  })

  test('folded: the same counts and the phrase in one line, no topic in the page; the phrase opens it', async () => {
    const r = await setupActs(ready(VISION))
    const v = vision(r)!
    v.querySelector('.is-sh')!.fire('click')
    assert.equal(v.querySelector('.is-sh')!.getAttribute('aria-expanded'), 'false')
    assert.equal(v.querySelector('.is-sh')!.textContent, 'Visão3 tópicos, 1 sem entrega')
    assert.equal(v.querySelector('.is-sb')!.hidden, true)
    assert.equal(v.querySelector('.is-v1')!.hidden, false)
    assert.equal(v.querySelector('.is-v1')!.textContent, 'Anotar sem perder o que eu fazia.')
    v.querySelector('.is-v1')!.fire('click')
    assert.equal(v.querySelector('.is-sb')!.hidden, false)
    assert.equal(v.querySelector('.is-v1')!.hidden, true)
  })

  test('a small issue has the section with its head, folds it too, and stays small', async () => {
    const r = await setupActs(ready(VISION, ['v1']))
    assert.equal(r.pane.snapshot().light, true)
    assert.deepEqual(texts(r.el, '.is-sh-t'), ['Visão'], 'no other head')
    vision(r)!.querySelector('.is-sh')!.fire('click')
    assert.equal(vision(r)!.querySelector('.is-sb')!.hidden, true)
  })
})

describe('between a topic and its deliverables', () => {
  test('the count opens the list under the topic alone: no other row is redone; a topic with none says so', async () => {
    const c = counting()
    const r = await setupActs(ready(VISION), { host: c.host })
    const painted = c.painted.length
    toggleOf(r, 'v3').fire('click')
    assert.equal(c.painted.length, painted, 'no text painted again')
    assert.equal(toggleOf(r, 'v3').getAttribute('aria-expanded'), 'true')
    const open = r.row('v3').parent!.querySelector('.is-vd')!
    assert.deepEqual(texts(open, '.is-vd-t'), ['Entrega 2', 'Entrega 4'])
    assert.deepEqual(texts(open, '.is-vd-w'), ['a fazer', 'a fazer'])
    toggleOf(r, 'v4').fire('click')
    assert.equal(r.row('v4').parent!.querySelector('.is-vd')!.textContent, 'Nenhuma entrega cuida deste tópico por enquanto.')
    toggleOf(r, 'v3').fire('click')
    assert.equal(r.row('v3').parent!.querySelector('.is-vd'), null)
  })

  test('one of them leads to its row, opening the folded section; its topic leads back', async () => {
    const r = await setupActs(ready(VISION))
    r.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === 'deliv')!.fire('click')
    toggleOf(r, 'v3').fire('click')
    r.row('v3').parent!.querySelector('.is-vd')!.querySelector('[data-go]')!.fire('click')
    const row = r.row(did(r, 1))
    assert.ok(row.classList.contains('hit') && row.scrolled.length === 1)
    assert.ok(doc.activeElement === row, 'the keyboard goes along')
    vision(r)!.querySelector('.is-sh')!.fire('click')
    row.querySelectorAll('.is-svb').find((b) => b.dataset.go === 'v3')!.fire('click')
    assert.ok(r.row('v3').classList.contains('hit'))
    assert.equal(vision(r)!.querySelector('.is-sb')!.hidden, false, 'the folded vision opened')
  })

  test('under each deliverable: its topics, or that it is outside them, and the rest of its reason', async () => {
    const r = await setupActs(ready(VISION))
    const said = (n: number): string[] => [...texts(r.row(did(r, n)), '.is-sv'), ...texts(r.row(did(r, n)), '.is-sv-w')]
    assert.deepEqual(said(0), ['1Abro de qualquer guia'])
    assert.deepEqual(said(1), ['1Abro de qualquer guia3Acho depois', 'dá para usar já'])
    assert.deepEqual(said(2), ['–fora dos tópicos da visão', 'o tópico saiu'])
    assert.deepEqual(said(4), ['–fora dos tópicos da visão'])
    assert.match(r.el.querySelectorAll('.is-sh').find((h) => h.dataset.sec === 'deliv')!.textContent, /0 de 6 aprovadas, 2 fora da visão/)
  })

  test('a link to a topic shows it; to one that left, the tab says it is not here', async () => {
    const r = await setupActs(ready(VISION))
    r.pane.reveal('v4')
    assert.ok(r.row('v4').classList.contains('hit'))
    r.pane.reveal('v2')
    assert.match(r.el.querySelector('.is-miss')!.textContent, /v2 não está nesta issue/)
  })

  test('a link to a topic opens the folded section, also when it comes with the tab out of sight', async () => {
    const r = await setupActs(ready(VISION))
    const v = vision(r)!
    v.querySelector('.is-sh')!.fire('click')
    r.pane.reveal('v3')
    assert.equal(v.querySelector('.is-sb')!.hidden, false)
    assert.ok(r.row('v3').classList.contains('hit') && r.row('v3').scrolled.length === 1)
    v.querySelector('.is-sh')!.fire('click')
    r.show(false)
    r.pane.reveal('v4')
    assert.equal(v.querySelector('.is-sb')!.hidden, true, 'nothing moves out of sight')
    r.show(true)
    assert.equal(v.querySelector('.is-sb')!.hidden, false)
    assert.ok(r.row('v4').classList.contains('hit'))
  })

  test('the topic has the menu of an item, with no block to write', async () => {
    const r = await setupActs(ready(VISION), { host: { editors: { slot: new EditorSlot(), factory: () => Promise.reject(new Error('unused')) } } })
    r.row('v1').fire('contextmenu', { clientX: 1, clientY: 2 })
    assert.deepEqual(r.menuIds(), ['issues.vision-edit', '-', 'issues.discuss', 'issues.discuss-other', '-', 'issues.copy-link'])
  })
})

describe('what a change redoes', () => {
  test('the words of one topic: that topic and the deliverables that serve it, in the same elements', async () => {
    const c = counting()
    const r = await setupActs(ready(VISION), { host: c.host })
    const before = r.rows()
    toggleOf(r, 'v1').fire('click')
    const list = r.row('v1').parent!.querySelector('.is-vd')
    const painted = c.painted.length
    r.daemon.emit(describeAs(r.scene, VISION.replace('Acho depois', 'Acho pelo que lembro')))
    await tick()
    assert.deepEqual(c.painted.slice(painted).sort(), ['Acho pelo que lembro', 'Entrega 2', 'Entrega 4', 'dá para usar já'])
    assert.ok(r.rows().length === before.length && r.rows().every((e, i) => e === before[i]), 'the same rows')
    assert.ok(r.row('v1').parent!.querySelector('.is-vd') === list, 'the open topic was not redone')
    assert.match(r.row(did(r, 3)).textContent, /Acho pelo que lembro/)
  })

  test('a topic that leaves: the others keep their numbers, and its deliverables are outside; the vision that leaves takes the section', async () => {
    const r = await setupActs(ready(VISION))
    r.daemon.emit(describeAs(r.scene, VISION.replace('- v1: Abro de qualquer guia\n', '')))
    await tick()
    assert.deepEqual(vision(r)!.querySelectorAll('.is-it').map((e) => e.querySelector('.is-vn')!.textContent), ['3', '4'])
    assert.match(r.row(did(r, 0)).textContent, /fora dos tópicos da visão/)
    r.daemon.emit(describeAs(r.scene, 'sem visão'))
    await tick()
    assert.equal(vision(r)!.querySelectorAll('.is-it').length, 0)
    assert.equal(vision(r)!.querySelector('.is-v0')!.hidden, false)
    assert.equal(r.el.querySelectorAll('.is-sv').length, 0)
  })

  test('out of sight nothing is made; on show, once', async () => {
    const c = counting()
    const r = await setupActs(ready(VISION), { visible: false, host: c.host })
    r.daemon.emit(describeAs(r.scene, VISION.replace('Acho depois', 'Outro')))
    await tick()
    assert.equal(c.painted.length, 0)
    assert.equal(vision(r), undefined)
    r.show(true)
    assert.equal(c.painted.filter((t) => t === 'Outro').length, 1)
  })
})

describe('the description', () => {
  test('the panel reads it without the block; with nothing left there is no sign', async () => {
    const shown: string[] = []
    const { FNode: Node } = await import('./issues-pane-rig.ts')
    const markdown = (): ReturnType<IssueHost['markdown']> => Promise.resolve({ element: new Node('iframe') as never, set: (t) => { shown.push(t) }, dispose: () => {} })
    const r = await setupActs(ready(`${VISION}\n## O resto\n\nfica`), { host: { markdown } })
    r.el.querySelector('.is-dsc')!.fire('click')
    await tick()
    assert.deepEqual(shown, ['## O resto\n\nfica'])
    r.daemon.emit(describeAs(r.scene, `${VISION.replace('Acho', 'Encontro')}\n## O resto\n\nfica`))
    await tick()
    assert.equal(shown.length, 1, 'a change of the vision alone does not draw the panel again')
    const alone = await setupActs(ready(VISION))
    assert.equal(alone.pane.snapshot().description.sign, false)
  })

  test('the editor has and sends only the text without the block, once; the vision stays on the screen', async () => {
    const { FNode: Node } = await import('./issues-pane-rig.ts')
    let pressed: (() => void) | undefined
    let opened: EditorOptions | undefined
    let text = ''
    const r = await setupActs(ready(`${VISION}\n## O resto\n\nfica`), {
      host: {
        markdown: (onPress) => { pressed = onPress; return Promise.resolve({ element: new Node('iframe') as never, set: () => {}, dispose: () => {} }) },
        editors: { slot: new EditorSlot(), factory: (_into, o) => { opened = o; text = o.text; return Promise.resolve({ text: () => text, cursor: () => 0, insert: () => {}, replace: (t) => { text = t }, focus: () => {}, dispose: () => {} }) } },
      },
    })
    // The daemon keeps the block when the new text comes without one.
    r.daemon.handler = (name, a) => {
      if (name === 'set') r.daemon.emit(describeAs(r.scene, swapDescription(r.scene.description, a.description as string)))
      return { acted: true }
    }
    r.el.querySelector('.is-dsc')!.fire('click')
    await tick()
    pressed!()
    await tick()
    assert.equal(opened!.text, '## O resto\n\nfica')
    const phrase = vision(r)!.querySelector('.is-vf')
    const topic = r.row('v1')
    text = 'sem título agora'
    opened!.onBlur()
    await tick(); await tick()
    opened!.onBlur()
    await tick(); await tick()
    assert.deepEqual(r.daemon.named('set').map((c) => c.args.description), ['sem título agora'], 'one write')
    assert.ok(vision(r)!.querySelector('.is-vf') === phrase && r.row('v1') === topic, 'the vision did not move')
    assert.match(r.scene.description, /^## Visão/)
  })
})
