// The change an agent made to the vision, on the issue's tab (renderer/vision-change-view.ts in vision-section.ts), over the fake DOM and
// the real client: the strip and its answers, the marks of before, what is not redone, and the keyboard. The look, the three lines of the
// reason and the held scroll are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, FNode, refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'
import { addDeliverables } from '../../extensions/issues/item-rules.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import type { IssueDocument, IssueEvent, VisionChange } from '../../extensions/issues/schema.ts'

const body = new FNode('body')
Object.assign(doc, { body })
const outside = new FNode('textarea')
const rooted = (e: FNode): boolean => { for (let x: FNode | undefined = e; x; x = x.parent) if (x.matches('.is-pane')) return true; return false }
Object.defineProperty(FNode.prototype, 'isConnected', { configurable: true, get(this: FNode) { return this === outside || rooted(this) } })

const BEFORE = '## Visão\n\nAnotar rápido.\n\n- v1: Abro de qualquer guia\n- v3: Acho pelo nome\n- v4: Escolho a cor\n'
const NOW = '## Visão\n\nAnotar sem perder o que eu fazia.\n\n- v1: Abro de qualquer guia\n- v3: Acho pelo que lembro\n- v5: Igual no celular\n'
const AT = '2026-12-12T11:12:00.000Z'
const NEXT = '2026-12-12T11:40:00.000Z'
const WHY = 'Você disse no canal que lembra do assunto e não do nome.'
const mark = (over: Partial<VisionChange> = {}): VisionChange => ({ by: 'k2', byName: 'kai', at: AT, why: WHY, before: BEFORE, ...over })

/** A scene whose reading brings the mark. */
class Marked extends Scene {
  change: VisionChange | undefined
  override document(): IssueDocument { return { ...super.document(), ...(this.change ? { visionChange: this.change } : {}) } }
}
const ready = (o: { text?: string; change?: VisionChange | undefined; small?: boolean; to?: { id: string; name: string } } = {}): Marked => {
  const s = new Marked('', o.to ? { to: o.to } : {})
  s.description = o.text ?? NOW
  s.change = 'change' in o ? o.change : mark()
  for (const why of o.small ? [] : ['v1', 'v1', 'v3', 'v5', undefined, undefined]) s.act((d, st) => addDeliverables(d, [{ text: 'Entrega', ...(why ? { why } : {}) }], st))
  return s
}
/** The daemon writes the mark and the text; the event says only that the body is another. */
const become = (r: ActsRig, text: string, change: VisionChange | undefined): void => {
  const s = r.scene as Marked
  const e: IssueEvent = s.set({ description: text } as never)
  s.description = text
  s.change = change
  r.daemon.emit(e)
}
const vision = (r: ActsRig): FNode => r.el.querySelectorAll('.is-sec').find((e) => e.dataset.sec === 'vision')!
const strip = (r: ActsRig): FNode => vision(r).querySelector('.is-vc')!
const head = (r: ActsRig): FNode => vision(r).querySelector('.is-sh')!
const btn = (r: ActsRig, act: string): FNode => strip(r).querySelectorAll('[data-vc]').find((b) => b.dataset.vc === act)!
/** The buttons in sight. */
const shown = (r: ActsRig): string[] => { const seen = (e: FNode): boolean => { for (let x: FNode | undefined = e; x && x !== vision(r); x = x.parent) if (x.hidden) return false; return true }; return strip(r).querySelectorAll('[data-vc]').filter(seen).map((b) => b.textContent) }
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick() }
/** A click as Chromium gives it: the button takes the keyboard, and loses it when it is disabled. */
const click = (b: FNode): void => { b.focus(); b.fire('click'); if (b.disabled) doc.activeElement = body }
const calls = (r: ActsRig): string[] => r.daemon.calls.map((c) => c.name)

describe('the strip', () => {
  test('over the reading: who, when, the whole reason and the two answers; it is announced, and calls nobody', async () => {
    const r = await setupActs(ready())
    assert.ok(vision(r).querySelector('.is-sb')!.children[0] === strip(r))
    assert.equal(strip(r).hidden, false)
    assert.equal(strip(r).getAttribute('role'), 'status')
    assert.match(strip(r).querySelector('.is-vc-s')!.textContent, /^kai mudou a visão hoje, \d\d:\d\d$/)
    assert.equal(strip(r).querySelector('.is-vrt')!.textContent, WHY)
    assert.deepEqual(shown(r), ['Ver o antes', 'Entendi', 'Voltar como estava'])
    assert.equal(head(r).textContent, 'Visão3 tópicos', 'no sign while it is open')
    assert.equal(r.el.querySelectorAll('.is-cnt').length, 0)
  })

  test('with no mark it is not there', async () => {
    const r = await setupActs(ready({ change: undefined }))
    assert.equal(strip(r).hidden, true)
    assert.equal(vision(r).querySelector('.is-sb')!.classList.contains('marked'), false)
  })

  test('the reason folds and opens by "mais"', async () => {
    const r = await setupActs(ready())
    const more = strip(r).querySelector('[data-more]')!
    assert.equal(more.textContent, 'mais')
    more.fire('click')
    assert.equal(more.textContent, 'menos')
    assert.equal(strip(r).querySelector('.is-cl')!.classList.contains('all'), true)
  })

  test('for an agent the person has the same strip; a closed issue has it with no answers', async () => {
    assert.deepEqual(shown(await setupActs(ready({ to: { id: 'a1', name: 'ana' } }))), ['Ver o antes', 'Entendi', 'Voltar como estava'])
    const s = ready()
    s.close()
    const r = await setupActs(s)
    assert.equal(strip(r).hidden, false)
    assert.deepEqual(shown(r), ['Ver o antes'])
  })

  test('folded: the head says "mudou", with the name for who hears it; open, the strip', async () => {
    const r = await setupActs(ready())
    head(r).fire('click')
    const sign = head(r).querySelector('.is-vnw')!
    assert.equal(sign.textContent, 'kai mudou')
    assert.equal(sign.querySelector('.is-vh')!.textContent, 'kai ')
    assert.equal(sign.title, 'kai mudou a visão')
    assert.equal(head(r).textContent, 'Visãokai mudou3 tópicos')
    become(r, NOW, undefined)
    await settle()
    assert.equal(head(r).querySelector('.is-vnw'), null, 'seen somewhere else')
    become(r, NOW, mark({ at: NEXT }))
    await settle()
    assert.ok(head(r).querySelector('.is-vnw'))
    head(r).fire('click')
    assert.equal(head(r).querySelector('.is-vnw'), null)
    assert.equal(strip(r).hidden, false)
  })
})

describe('the before', () => {
  test('born folded; open, each part says how it was, and closing takes it all out', async () => {
    const r = await setupActs(ready())
    const texts = (): string[] => vision(r).querySelector('.is-vts')!.children.map((li) => li.querySelector('.is-vx')!.textContent)
    assert.deepEqual(texts(), ['Abro de qualquer guia', 'Acho pelo que lembro', 'Igual no celular'])
    btn(r, 'see').fire('click')
    assert.deepEqual([btn(r, 'see').textContent, btn(r, 'see').getAttribute('aria-expanded')], ['Esconder o antes', 'true'])
    assert.deepEqual(texts(), ['Abro de qualquer guia', 'Acho pelo que lembroantes: Acho pelo nome', 'Igual no celular novo', 'Escolho a cor'])
    assert.equal(vision(r).querySelector('.is-vf')!.textContent, 'Anotar sem perder o que eu fazia.antes: Anotar rápido.')
    const gone = vision(r).querySelector('.is-vg')!
    assert.equal(gone.querySelector('s')!.textContent, 'Escolho a cor')
    assert.match(gone.textContent, /saiu$/)
    assert.equal(r.row('v3').querySelector('s')!.textContent, 'Acho pelo nome')
    btn(r, 'see').fire('click')
    assert.deepEqual(texts(), ['Abro de qualquer guia', 'Acho pelo que lembro', 'Igual no celular'])
    assert.equal(vision(r).querySelector('.is-vf')!.textContent, 'Anotar sem perder o que eu fazia.')
  })

  test('opening it paints no text again and keeps the rows; a change that comes with it open redoes its topic alone, marks in place', async () => {
    const painted: string[] = []
    const host: Partial<IssueHost> = { linkify: (t) => { painted.push(t); return doc.createTextNode(t) as never } }
    const r = await setupActs(ready(), { host })
    const rows = r.rows()
    const n = painted.length
    btn(r, 'see').fire('click')
    assert.equal(painted.length, n)
    const was = r.row('v3').querySelector('.is-vw')
    become(r, NOW.replace('Igual no celular', 'Igual no telefone'), mark({ at: NEXT }))
    await settle()
    assert.equal(painted.slice(n).filter((t) => t.startsWith('Acho') || t.startsWith('Abro')).length, 0)
    assert.ok(r.rows().every((e, i) => e === rows[i]), 'the same rows')
    assert.ok(r.row('v3').querySelector('.is-vw') === was, 'its mark was not redone')
    assert.match(r.row('v5').querySelector('.is-vx')!.textContent, /^Igual no telefone novo$/)
    const list = vision(r).querySelector('.is-vts')!.children
    assert.equal(list[list.length - 1]!.classList.contains('is-vg'), true, 'what left stays at the end')
  })

  test('the order and the rest of the text are told in a line', async () => {
    const r = await setupActs(ready({ text: '## Visão\n\nAnotar rápido.\n\n- v3: Acho pelo nome\n- v1: Abro de qualquer guia\n- v4: Escolho a cor\n\nMais.\n' }))
    assert.equal(strip(r).querySelector('.is-vc-t')!.hidden, true)
    btn(r, 'see').fire('click')
    assert.equal(strip(r).querySelector('.is-vc-t')!.textContent, 'A ordem dos tópicos mudou. O resto do texto é novo.')
  })
})

describe('the answers', () => {
  test('"Entendi" waits for the daemon with the buttons stopped; then the strip goes and the title has the keyboard', async () => {
    const s = ready()
    const r = await setupActs(s)
    let answer = (): void => {}
    r.daemon.handler = () => new Promise((ok) => { answer = () => { s.change = undefined; ok({ acted: true }) } })
    click(btn(r, 'seen'))
    assert.deepEqual([btn(r, 'seen').disabled, btn(r, 'restore').disabled, strip(r).hidden], [true, true, false])
    btn(r, 'restore').fire('click')
    assert.deepEqual(calls(r), ['vision-seen'], 'one at a time')
    answer()
    await settle()
    assert.equal(strip(r).hidden, true)
    assert.ok(doc.activeElement === head(r))
  })

  test('"Voltar como estava" puts the text back, with no mark of before left; the event may come before the answer', async () => {
    const r = await setupActs(ready())
    btn(r, 'see').fire('click')
    r.daemon.handler = () => { become(r, BEFORE, undefined); return { acted: true } }
    click(btn(r, 'restore'))
    await settle()
    assert.deepEqual(calls(r), ['vision-restore'])
    assert.equal(strip(r).hidden, true)
    assert.equal(vision(r).querySelector('.is-vf')!.textContent, 'Anotar rápido.')
    assert.deepEqual(vision(r).querySelectorAll('.is-it').map((e) => e.querySelector('.is-vx')!.textContent), ['Abro de qualquer guia', 'Acho pelo nome', 'Escolho a cor'])
    assert.equal(vision(r).querySelectorAll('.is-vg').length + vision(r).querySelectorAll('.is-vw').length, 0)
    assert.ok(doc.activeElement === head(r))
    become(r, NOW, mark({ at: NEXT }))
    await settle()
    assert.deepEqual(shown(r), ['Ver o antes', 'Entendi', 'Voltar como estava'], 'the next change is born folded, its buttons free')
    assert.equal(btn(r, 'seen').disabled, false)
  })

  test('each answer says which mark it is about', async () => {
    const r = await setupActs(ready())
    const asked: unknown[][] = []
    const client = r.client as unknown as Record<string, unknown>
    for (const name of ['seeVisionChange', 'restoreVision']) client[name] = (...a: unknown[]) => { asked.push([name, ...a.slice(1)]); return Promise.reject(new Error('não')) }
    btn(r, 'seen').fire('click'); await settle()
    btn(r, 'restore').fire('click'); await settle()
    assert.deepEqual(asked, [['seeVisionChange', AT], ['restoreVision', AT]])
  })

  test('it changed again meanwhile: the refusal in the strip, with the new mark, and the keyboard back on the button', async () => {
    const s = ready()
    const r = await setupActs(s)
    r.daemon.handler = () => { s.change = mark({ by: 'a1', byName: 'ana', at: NEXT, why: 'outro' }); throw refusal('vision-changed-again', 'A visão mudou de novo. Nada foi gravado.') }
    click(btn(r, 'restore'))
    await settle()
    assert.match(strip(r).querySelector('.is-vc-e')!.textContent, /A visão mudou de novo\. Nada foi gravado\.$/)
    assert.match(strip(r).querySelector('.is-vc-s')!.textContent, /^ana mudou a visão/)
    assert.equal(strip(r).querySelector('.is-vrt')!.textContent, 'outro')
    assert.equal(btn(r, 'restore').disabled, false)
    assert.ok(doc.activeElement === btn(r, 'restore'))
    r.daemon.handler = () => { s.change = undefined; return { acted: true } }
    btn(r, 'seen').fire('click')
    assert.equal(strip(r).querySelector('.is-vc-e')!.hidden, true, 'trying again clears it')
    await settle()
    assert.equal(strip(r).hidden, true)
  })

  test('refused because there is no mark any more: the refusal stays until she takes it away', async () => {
    const s = ready()
    const r = await setupActs(s)
    r.daemon.handler = () => { s.change = undefined; throw refusal('bad-state', 'Não há texto de antes para voltar.') }
    click(btn(r, 'restore'))
    await settle()
    assert.equal(strip(r).hidden, false)
    assert.deepEqual(shown(r), ['Entendi'])
    assert.ok(doc.activeElement === btn(r, 'seen'))
    btn(r, 'seen').fire('click')
    assert.equal(strip(r).hidden, true)
    assert.deepEqual(calls(r), ['vision-restore'], 'nothing is asked for that')
    assert.ok(doc.activeElement === head(r))
  })

  test('the keyboard taken elsewhere meanwhile is not pulled back', async () => {
    const s = ready()
    const r = await setupActs(s)
    r.daemon.handler = () => { s.change = undefined; return { acted: true } }
    click(btn(r, 'seen'))
    outside.focus()
    await settle()
    assert.equal(strip(r).hidden, true)
    assert.ok(doc.activeElement === outside)
  })
})

describe('with the writing', () => {
  test('no strip while she writes; cancelling brings it back as it was', async () => {
    const r = await setupActs(ready())
    btn(r, 'see').fire('click')
    vision(r).querySelector('.is-ve-p')!.fire('click')
    assert.equal(strip(r).hidden, true)
    vision(r).querySelectorAll('[data-ve]').find((b) => b.dataset.ve === 'cancel')!.fire('click')
    assert.equal(strip(r).hidden, false)
    assert.match(r.row('v3').textContent, /antes: Acho pelo nome/)
  })

  test('saving takes the mark away, by the daemon', async () => {
    const r = await setupActs(ready())
    vision(r).querySelector('.is-ve-p')!.fire('click')
    r.daemon.handler = (name) => { if (name === 'set') become(r, '## Visão\n\nA minha.\n', undefined); return { acted: true } }
    const f = vision(r).querySelector('.is-ve-f')!
    f.value = 'A minha.'
    f.fire('input')
    vision(r).querySelectorAll('[data-ve]').find((b) => b.dataset.ve === 'save')!.fire('click')
    await settle()
    assert.equal(vision(r).querySelector('.is-ve'), null)
    assert.equal(strip(r).hidden, true)
  })
})

describe('a vision an agent took away', () => {
  for (const small of [false, true]) {
    test(`${small ? 'the small issue' : 'the big one'}: the section stays, with the strip, the before at hand and the offer under it`, async () => {
      const r = await setupActs(ready({ text: 'só o resto', small }))
      assert.equal(head(r).textContent, 'Visãotirada')
      assert.match(strip(r).querySelector('.is-vc-s')!.textContent, /^kai tirou a visão/)
      assert.deepEqual(shown(r), ['Ver o antes', 'Entendi', 'Voltar como estava'])
      const [offer, list, phrase] = ['.is-v0', '.is-vts', '.is-vf'].map((c) => vision(r).querySelector(c)!)
      assert.deepEqual([offer!.hidden, list!.hidden, phrase!.hidden], [false, true, true])
      btn(r, 'see').fire('click')
      assert.deepEqual([list!.hidden, phrase!.hidden, phrase!.textContent], [false, false, 'antes: Anotar rápido.'])
      assert.deepEqual(list!.querySelectorAll('s').map((x) => x.textContent), ['Abro de qualquer guia', 'Acho pelo nome', 'Escolho a cor'])
      r.daemon.handler = () => { become(r, BEFORE, undefined); return { acted: true } }
      click(btn(r, 'restore'))
      await settle()
      assert.equal(phrase!.textContent, 'Anotar rápido.')
      assert.equal(offer!.hidden, true)
      assert.equal(list!.querySelectorAll('.is-vg').length, 0)
    })
  }

  test('taken away while she reads: the old words leave; seen, only the offer stays, and it has the keyboard in the small issue', async () => {
    const r = await setupActs(ready({ text: BEFORE, change: undefined, small: true }))
    become(r, 'só o resto', mark())
    await settle()
    assert.equal(vision(r).querySelector('.is-vf')!.textContent, '')
    r.daemon.handler = () => { become(r, 'só o resto', undefined); return { acted: true } }
    click(btn(r, 'seen'))
    await settle()
    assert.equal(strip(r).hidden, true)
    assert.equal(vision(r).classList.contains('bare'), true)
    assert.ok(doc.activeElement === vision(r).querySelector('.is-v0')!.querySelector('[data-vision]'))
  })

  test('closed: the strip is there, with nothing offered', async () => {
    const s = ready({ text: 'só o resto' })
    s.close()
    const r = await setupActs(s)
    assert.deepEqual(shown(r), ['Ver o antes'])
    assert.equal(vision(r).querySelector('.is-v0')!.hidden, true)
  })
})

test('out of sight nothing is made of a change; on show, once', async () => {
  const r = await setupActs(ready({ change: undefined }))
  r.show(false)
  become(r, NOW, mark())
  await settle()
  assert.equal(strip(r).hidden, true)
  r.show(true)
  assert.equal(strip(r).hidden, false)
})
