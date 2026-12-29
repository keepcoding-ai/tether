// A question of an issue says everything and its links are links: in the light form and in the full one, with the answer field
// open under them, and in the box of the pad's list. The rule of what is a link is the app's own (app/shared/linkify.ts); a path, which the app
// makes a link once the disk confirms it, is taken here as confirmed. A click on a link is the link's: nothing opens, folds or scrolls.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, FNode, setupActs, type ActsRig } from './issues-acts-rig.ts'
import { linkify } from '../../app/shared/linkify.ts'
import { askQuestion, resolveQuestion } from '../../extensions/issues/item-rules.ts'
import { bindRow, createRow, type BoxView, type RowEnv } from '../../extensions/issues/renderer/pad-rows.ts'
import { Scene } from './issues-screen-fixture.ts'

const LINKS = ['tether://issue/i_xsm3lf5', 'https://obra.dev/planta', 'file:///C:/obra/planta.md', 'C:/obra/casa.md']
const WORDS = `veja ${LINKS.join(' e ')} antes`

const drawn = (text: string): FNode => {
  const out = new FNode('span')
  for (const p of linkify(text, { os: 'windows' })) {
    if (p.kind === 'text') { out.append(p.text); continue }
    const a = new FNode('a')
    a.append(p.text)
    out.append(a)
  }
  return out
}
const linksIn = (n: FNode): string[] => n.querySelectorAll('a').map((a) => a.textContent)

async function asked(light: boolean): Promise<{ r: ActsRig; row: FNode; id: string }> {
  const scene = new Scene('a')
  scene.act((d, s) => askQuestion(d, { question: `Qual planta? ${WORDS}`, detail: `O detalhe: ${WORDS}`, suggestion: `A nova: ${WORDS}` }, s))
  if (!light) for (let i = 0; i < 6; i++) scene.item({ add: { section: 'yours', text: `tarefa ${i}` } })
  const r = await setupActs(scene, { host: { linkify: (t) => drawn(t) as never } })
  assert.equal(r.pane.snapshot().light, light)
  const id = scene.items.questions[0]!.id
  return { r, row: r.row(id), id }
}

for (const light of [true, false]) {
  describe(`a question in the ${light ? 'light' : 'full'} form`, () => {
    test('the title, the detail in a line of its own and then the suggestion, each with its four links', async () => {
      const { row } = await asked(light)
      const parts = row.children.slice(0, 3)
      assert.deepEqual(parts.map((p) => p.className), ['is-ih', 'is-p is-dt', 'is-p is-sg'])
      for (const p of parts) assert.deepEqual(linksIn(p), LINKS, p.className)
    })

    test('a click on a link opens no field, folds nothing, scrolls nothing and asks the daemon for nothing', async () => {
      const { r, row, id } = await asked(light)
      const shown = r.rows().length
      const open = r.head(id).getAttribute('aria-expanded')
      const page = Object.assign(r.el, { scrollTop: 40 })
      for (const a of row.querySelectorAll('a')) a.fire('click', { button: 0 })
      assert.ok(r.field(id) === undefined, 'no answer field')
      assert.equal(r.rows().length, shown)
      assert.equal(r.head(id).getAttribute('aria-expanded'), open)
      assert.equal(page.scrollTop, 40)
      assert.equal(row.scrolled.length, 0)
      assert.deepEqual(r.daemon.calls, [])
    })

    test('with the field open the words over it keep their links, and a click there leaves the field as it was', async () => {
      const { r, row, id } = await asked(light)
      row.querySelectorAll('[data-act]').find((b) => b.dataset.act === 'resolve')!.fire('click')
      const said = row.querySelectorAll('.is-p')
      assert.equal(said.length, 2)
      for (const p of said) assert.deepEqual(linksIn(p), LINKS)
      r.push(id, 'rascunho')
      said[0]!.querySelector('a')!.fire('click', { button: 0 })
      assert.equal(r.input(id).value, 'rascunho')
      assert.deepEqual(r.daemon.calls, [])
    })
  })
}

test('the folded line "a última: …": a click on its link folds nothing, a click beside it opens the group', async () => {
  const scene = new Scene('a')
  scene.act((d, s) => askQuestion(d, { question: 'Qual planta?' }, s))
  for (let i = 0; i < 6; i++) scene.item({ add: { section: 'yours', text: `tarefa ${i}` } })
  const id = scene.items.questions[0]!.id
  scene.act((d, s) => resolveQuestion(d, { item: id, answer: WORDS }, s))
  const r = await setupActs(scene, { host: { linkify: (t) => drawn(t) as never } })
  const line = r.el.querySelectorAll('.is-fl').find((l) => l.textContent.includes('a última'))
  assert.ok(line, 'the folded line is there')
  assert.deepEqual(linksIn(line), LINKS)
  for (const a of line.querySelectorAll('a')) a.fire('click', { button: 0 })
  assert.equal(line.getAttribute('aria-expanded'), 'false')
  line.querySelector('.is-fl-pk')!.fire('click', { button: 0 })
  assert.equal(line.getAttribute('aria-expanded'), 'true')
})

test('the box of the pad has the links, and typing in it does not draw them again', () => {
  const view: BoxView = { mode: 'q', lead: 'Pergunta:', text: WORDS, placeholder: '', ok: 'Responder', typed: false, draft: '', ver: 1, undo: false, busy: false, note: '' }
  let now = view
  const env = { box: () => now, linkify: (t: string) => drawn(t) as never } as unknown as RowEnv
  const row = createRow('box')
  const bind = (): void => { bindRow(row, { kind: 'box', key: 'k', id: 'i_1', done: false }, env) }
  bind()
  const el = row as unknown as FNode
  assert.deepEqual(linksIn(el), LINKS)
  const first = el.querySelector('a')
  now = { ...view, typed: true }
  bind()
  assert.ok(el.querySelector('a') === first, 'the same link')
  assert.ok(doc.activeElement !== first, 'binding takes no keyboard')
})
