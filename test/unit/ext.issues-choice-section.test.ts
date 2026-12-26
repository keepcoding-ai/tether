// "Duas versões" on the issue's tab (renderer/choice-section.ts, choice-rules.ts), over the fake DOM and the real client: when the list
// is asked, what each card shows, each choice, the text written from both and what it survives, the keyboard and the names for a
// screen reader. The two columns, the fold's three lines and the held scroll are proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc, FNode, refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { conflict, joinable, problem, removed } from './issues-choice-fixture.ts'
import { Scene } from './issues-screen-fixture.ts'
import type { Conflict } from '../../extensions/issues/conflict-rules.ts'
import { joinText, moreLine, partingOf, pickText, sideLine, waitingCount } from '../../extensions/issues/renderer/choice-rules.ts'
import { choicesText } from '../../extensions/issues/renderer/view-rules.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'

const body = new FNode('body')
Object.assign(doc, { body })
const outside = new FNode('textarea')
Object.defineProperty(FNode.prototype, 'isConnected', { configurable: true, get(this: FNode) { for (let x: FNode | undefined = this; x; x = x.parent) if (x === outside || x.matches('.is-pane')) return true; return false } })

/** The issue whose record says what waits; the daemon answers `conflicts` with the same. */
class Waiting extends Scene {
  list: Conflict[]
  constructor(list: Conflict[]) { super(''); this.list = list }
  override document(): IssueDocument {
    const d = super.document()
    const choices = waitingCount(this.list)
    return choices === 0 ? d : { ...d, summary: { ...d.summary, choices, withYou: d.summary.withYou + choices } }
  }
}
interface R extends ActsRig { waits: Waiting; asked: () => number; chosen: () => Record<string, unknown>[] }
async function setup(...list: Conflict[]): Promise<R> {
  const waits = new Waiting(list)
  const daemonOf = (r: ActsRig): void => {
    r.daemon.handler = (name, a) => {
      if (name === 'conflicts') return { conflicts: structuredClone(waits.list) }
      if (name === 'choose') waits.list = waits.list.filter((c) => c.id !== a.conflict)
      return { acted: true }
    }
  }
  // The first reading leaves before the test has the rig: the prototype's default answers it, and the issue moves once the handler is in.
  const list0 = waits.list
  waits.list = []
  const r = await setupActs(waits)
  daemonOf(r)
  waits.list = list0
  await move(r as R)
  return Object.assign(r, { waits, asked: () => r.daemon.named('conflicts').length, chosen: () => r.daemon.named('choose').map((c) => c.args) })
}
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await tick() }
/** The issue moves: any change of it, with the count the record has now. */
async function move(r: ActsRig): Promise<void> {
  const e = r.scene.set({ title: `Título ${++n}` })
  r.daemon.emit({ ...e, summary: r.scene.document().summary })
  await settle()
}
let n = 0
const sec = (r: ActsRig): FNode => r.el.querySelector('.is-cxs')!
const cards = (r: ActsRig): FNode[] => sec(r).querySelectorAll('.is-cx')
const card = (r: ActsRig, i = 0): FNode => cards(r)[i]!
const btn = (at: FNode, act: string): FNode | undefined => at.querySelectorAll('[data-cx]').find((b) => b.dataset.cx === act)
const acts = (at: FNode): string[] => at.querySelectorAll('[data-cx]').map((b) => b.textContent)
const side = (at: FNode, key: string): FNode => at.querySelectorAll('.is-cx-s').find((s) => s.dataset.side === key)!
const line = (r: ActsRig): FNode => sec(r).querySelector('.is-cx-ok')!
const gone = (r: ActsRig): boolean => sec(r).hidden && sec(r).children.length === 0
const field = (at: FNode): FNode => at.querySelector('.is-in')!
/** As Chromium gives it: the pressed button has the keyboard, and loses it when disabled or gone. */
const click = async (b: FNode | undefined): Promise<void> => { assert.ok(b, 'the button'); b.focus(); b.fire('click'); if (b.disabled) doc.activeElement = body; await settle() }

describe('the words', () => {
  test('the line of each side, the count and what comes after', () => {
    const now = Date.parse('2026-12-12T12:00:00.000Z')
    const c = conflict('a')
    assert.match(sideLine('standing', c.standing, now), /^kai · hoje, \d\d:\d\d · outra máquina$/)
    assert.match(sideLine('standing', { ...c.standing, machine: 'this' }, now), / · esta máquina$/)
    assert.match(sideLine('written', c.written, now), /^ana · ontem, \d\d:\d\d$/)
    assert.equal(sideLine('written', { who: 'alguém', machine: 'this' }, now), 'alguém')
    assert.equal(waitingCount([{ more: 2 }, { more: 0 }]), 4)
    assert.deepEqual([choicesText({}), choicesText({ choices: 1 }), choicesText({ choices: 2 })], ['', '1 versão para escolher', '2 versões para escolher'])
    assert.deepEqual([moreLine(1), moreLine(2)], ['Há mais 1 versão desta parte; ela vem em seguida.', 'Há mais 2 versões desta parte; elas vêm em seguida.'])
    assert.equal(joinText({ standing: 'a\n', written: '' }), 'a')
  })

  test('two long texts with one start fold to where they part: from that line, or a line before at a word', () => {
    assert.equal(partingOf('abc', 'abd'), undefined)
    assert.deepEqual(partingOf('1\n2\n3\nquatro', '1\n2\n3\nquase'), { standing: '… quatro', written: '… quase' })
    const start = 'palavra '.repeat(30)
    const p = partingOf(`${start}sim`, `${start}não`)!
    assert.match(p.standing, /^… palavra (palavra )+sim$/)
    assert.match(p.written, /^… palavra (palavra )+não$/)
    assert.ok(p.standing.length < 70)
    assert.deepEqual(partingOf('x\n'.repeat(5) + 'fim', 'x\n'.repeat(5) + 'fim\n\nmais'), { standing: '… fim', written: '… fim\nmais' }, 'one goes on where the other ends; no line of the fold is blank')
    assert.ok(partingOf('a'.repeat(200), `${'a'.repeat(199)}b`)!.written.endsWith('b'), 'no word to begin at')
  })

  test('the button of a side says what happens to a removed part', () => {
    const c = conflict('a')
    const out = (removed: 'Removida' | 'Removido') => ({ ...c.standing, removed })
    assert.deepEqual([pickText('standing', c), pickText('written', c)], ['Ficar com esta', 'Ficar com esta'])
    const standing = { ...c, standing: out('Removida') }, written = { ...c, written: out('Removido') }
    assert.deepEqual([pickText('standing', standing), pickText('written', standing)], ['Deixar removida', 'Trazer de volta'])
    assert.deepEqual([pickText('standing', written), pickText('written', written)], ['Ficar com esta', 'Deixar removido'])
  })
})

describe('when it is there', () => {
  test('nothing waits: no request, nothing on the page', async () => {
    const r = await setup()
    assert.equal(r.asked(), 0)
    assert.equal(sec(r).hidden, true)
    assert.equal(sec(r).children.length, 0)
  })

  test('something waits: the title, the count of every version, the line, before the sections; the list is read once per change', async () => {
    const r = await setup(conflict('a', { more: 1 }), removed('b'))
    assert.equal(r.asked(), 1)
    assert.equal(sec(r).hidden, false)
    assert.equal(sec(r).querySelector('.is-cx-hd')!.textContent, 'Duas versões3')
    assert.match(sec(r).textContent, /Isto foi mudado em duas máquinas\. As duas versões estão guardadas: escolha a que fica\./)
    const kids = r.el.children
    assert.ok(kids.indexOf(sec(r)) < kids.indexOf(r.el.querySelector('.is-secs')!))
    await move(r)
    assert.equal(r.asked(), 2)
  })

  test('the daemon counts some and lists none: nothing is drawn', async () => {
    const r = await setup(conflict('a'))
    r.daemon.handler = () => ({ conflicts: [] })
    await move(r)
    assert.equal(sec(r).hidden, true)
  })

  test('the list cannot be read: why, and the way to try again', async () => {
    const r = await setup()
    const good = r.daemon.handler
    r.daemon.handler = () => { throw refusal('x', 'o disco não respondeu') }
    r.waits.list = [conflict('a')]
    await move(r)
    assert.match(line(r).textContent, /Não consegui ler as duas versões.*o disco não respondeu/)
    r.daemon.handler = good
    await click(btn(line(r), 'retry'))
    assert.equal(cards(r).length, 1)
    assert.equal(line(r).hidden, true)
  })

  test('"com você" leads to it when nothing else waits', async () => {
    const r = await setup(conflict('a'))
    r.scene.outline('a\nb\nc\nd\ne\nf\ng')
    await r.client.reload('i_abc1234'); await settle()
    const you = r.el.querySelector('.is-wy')!
    assert.match(you.textContent, /1 versão para escolher/)
    you.fire('click')
    assert.ok(doc.activeElement === card(r))
  })
})

describe('a card', () => {
  test('the part, its text, both sides with who and when, only the differing fields and the two buttons', async () => {
    const r = await setup(conflict('a'))
    const c = card(r)
    assert.equal(c.querySelector('.is-cx-t')!.textContent, 'A pergunta q1')
    assert.equal(c.querySelector('.is-cx-a')!.textContent, 'Posso publicar?')
    assert.match(side(c, 'standing').textContent, /^Está valendokai · hoje, \d\d:\d\d · outra máquinaRespostaSim, podeFicar com esta$/)
    assert.match(side(c, 'written').textContent, /^Escrita nesta máquinaana · ontem, \d\d:\d\dRespostaSó depois da provaFicar com esta$/)
    assert.deepEqual(acts(c), ['Ficar com esta', 'Ficar com esta'])
  })

  test('for a screen reader: the card, each side and each button say what they are of', async () => {
    const r = await setup(removed('b'), joinable('c'))
    assert.equal(card(r).getAttribute('aria-label'), 'Duas versões: A tarefa y2')
    assert.deepEqual(card(r).querySelectorAll('.is-cx-s').map((s) => [s.getAttribute('role'), s.getAttribute('aria-label')]), [['group', 'Está valendo'], ['group', 'Escrita nesta máquina']])
    assert.equal(btn(card(r), 'keep')!.getAttribute('aria-label'), 'Deixar removida, a que está valendo: A tarefa y2')
    assert.equal(btn(card(r), 'take')!.getAttribute('aria-label'), 'Trazer de volta, a escrita nesta máquina: A tarefa y2')
    assert.equal(btn(card(r, 1), 'join')!.getAttribute('aria-label'), 'Juntar num texto só: A descrição')
    assert.equal(card(r, 1).querySelector('[data-more]')!.getAttribute('aria-label'), 'ver tudo: Descrição, a que está valendo')
  })

  test('removed is a word, over what it said before', async () => {
    const r = await setup(removed('b'))
    assert.equal(side(card(r), 'standing').querySelector('.is-cx-rm')!.textContent, 'Removida. Antes dizia:')
    assert.equal(side(card(r), 'written').querySelector('.is-cx-rm'), null)
    assert.deepEqual(acts(card(r)), ['Deixar removida', 'Trazer de volta'])
  })

  test('a note stays in sight; a problem says which side and why, and only what can be chosen is offered', async () => {
    const r = await setup(conflict('n', { note: 'O arquivo não está aqui.', choices: ['keep'] }), problem('p'), problem('w', 'written'))
    assert.match(card(r, 0).textContent, /O arquivo não está aqui\./)
    assert.deepEqual(acts(card(r, 0)), ['Ficar com esta'])
    assert.match(card(r, 1).textContent, /A versão que está valendo não pode ser mostrada: foi escrita por um tether mais novo; atualize este\. As duas continuam guardadas/)
    assert.deepEqual(acts(card(r, 1)), [])
    assert.match(card(r, 2).textContent, /A versão escrita nesta máquina não pode ser mostrada/)
    assert.ok(btn(side(card(r, 2), 'standing'), 'keep'))
  })

  test('long texts fold as the tab folds them; the two sides open together; with one start, each shows where they part, said once', async () => {
    const r = await setup(joinable('c'))
    const [a, b] = card(r).querySelectorAll('[data-more]') as [FNode, FNode]
    assert.equal(card(r).querySelectorAll('.is-cl').length, 2)
    const texts = (): string[] => card(r).querySelectorAll('.is-cl').map((e) => e.textContent)
    const said = card(r).querySelectorAll('[data-parting]')
    assert.deepEqual(said.map((l) => [l.textContent, l.hidden]), [['As duas começam iguais; aqui é onde mudam.', false]])
    assert.deepEqual(texts(), ['… No celular é igual.', '… No celular só se lê.'])
    a.fire('click')
    const { standing, written } = r.waits.list[0]!.join!
    assert.deepEqual([texts(), said[0]!.hidden], [[standing, written], true])
    assert.deepEqual([a.textContent, b.textContent, b.getAttribute('aria-label')], ['ver menos', 'ver menos', 'ver menos: Descrição, a escrita nesta máquina'])
    assert.ok(card(r).querySelectorAll('.is-cl').every((e) => e.classList.contains('all')))
    b.fire('click')
    assert.deepEqual([texts()[1], said[0]!.hidden, b.textContent], ['… No celular só se lê.', false, 'ver tudo'])
  })
})

describe('choosing', () => {
  for (const act of ['keep', 'take'] as const) {
    test(`${act}: goes with what she saw; the card leaves, the next has the keyboard, and she is told where the other one is`, async () => {
      const r = await setup(conflict('a'), removed('b'))
      await click(btn(card(r), act))
      assert.deepEqual(r.chosen(), [{ issue: 'i_abc1234', conflict: 'a', choice: act, shown: 'a-1' }])
      assert.deepEqual(cards(r).map((c) => c.dataset.conflict), ['b'])
      assert.ok(doc.activeElement === card(r))
      assert.match(line(r).textContent, /Pronto\. A outra ficou na atividade desta issue\./)
      assert.equal(line(r).getAttribute('role'), 'status')
      assert.equal(btn(card(r), 'keep')!.disabled, false)
    })
  }

  test('the last one: the keyboard goes to the line in the section\'s place, which leaves when dismissed or with the tab', async () => {
    const r = await setup(conflict('a'))
    await click(btn(card(r), 'keep'))
    assert.equal(sec(r).querySelector('.is-cx-hd')!.hidden, true)
    assert.ok(doc.activeElement === line(r))
    await click(btn(line(r), 'dismiss'))
    assert.ok(gone(r))
    r.waits.list = [conflict('z')]
    await move(r)
    await click(btn(card(r), 'keep'))
    assert.equal(sec(r).hidden, false)
    r.show(false)
    assert.equal(sec(r).hidden, true)
  })

  test('one at a time: the buttons stop while it goes, and a keyboard taken elsewhere is not pulled back', async () => {
    const r = await setup(conflict('a'), conflict('b'))
    const good = r.daemon.handler
    let go = (): void => {}
    r.daemon.handler = (name, a) => (name === 'choose' ? new Promise((ok) => { go = () => { ok(good(name, a)) } }) : good(name, a))
    await click(btn(card(r), 'take'))
    assert.ok(cards(r).every((c) => c.querySelectorAll('[data-cx]').every((b) => b.disabled)))
    btn(card(r, 1), 'keep')!.fire('click')
    assert.equal(r.chosen().length, 1)
    outside.focus()
    go()
    await settle()
    assert.equal(cards(r).length, 1)
    assert.ok(doc.activeElement === outside)
  })

  test('three versions of one part come one after the other', async () => {
    const r = await setup(conflict('a', { more: 2 }))
    const good = r.daemon.handler
    const next: Conflict[] = [conflict('b', { more: 1 }), conflict('c')]
    r.daemon.handler = (name, a) => { const out = good(name, a); if (name === 'choose' && next.length > 0) r.waits.list = [next.shift()!]; return out }
    assert.match(card(r).textContent, /Há mais 2 versões desta parte/)
    await click(btn(card(r), 'keep'))
    assert.match(card(r).textContent, /Há mais 1 versão desta parte; ela vem em seguida\./)
    assert.ok(doc.activeElement === card(r))
    await click(btn(card(r), 'take'))
    assert.doesNotMatch(card(r).textContent, /Há mais/)
    await click(btn(card(r), 'keep'))
    assert.deepEqual(r.chosen().map((c) => c.conflict), ['a', 'b', 'c'])
    assert.equal(cards(r).length, 0)
  })

  test('the version that stands changed meanwhile: the card is the new one, says so, and nothing is chosen', async () => {
    const r = await setup(conflict('a'))
    const good = r.daemon.handler
    r.daemon.handler = (name, a) => {
      if (name !== 'choose') return good(name, a)
      r.waits.list = [conflict('a', { shown: 'a-2', fields: [{ label: 'Resposta', standing: 'Agora não', written: 'Só depois da prova' }] })]
      throw refusal('conflict-changed', 'x')
    }
    await click(btn(card(r), 'keep'))
    assert.match(card(r).textContent, /A versão que está valendo mudou agora\. Veja de novo antes de escolher\./)
    assert.match(side(card(r), 'standing').textContent, /Agora não/)
    assert.ok(doc.activeElement === card(r))
    assert.equal(line(r).hidden, true)
    r.daemon.handler = good
    await click(btn(card(r), 'keep'))
    assert.equal(r.chosen()[1]!.shown, 'a-2')
  })

  test('it changed by itself, with nobody pressing: the same words; the keyboard stays on the same button', async () => {
    const r = await setup(conflict('a'))
    btn(card(r), 'take')!.focus()
    r.waits.list = [conflict('a', { shown: 'a-2' })]
    await move(r)
    assert.match(card(r).textContent, /mudou agora/)
    assert.ok(doc.activeElement === btn(card(r), 'take'))
  })

  test('already chosen elsewhere: the card leaves and says why; another refusal stays in the card', async () => {
    const r = await setup(conflict('a'), conflict('b'))
    const good = r.daemon.handler
    r.daemon.handler = (name, a) => { if (name !== 'choose') return good(name, a); if (a.conflict === 'b') throw refusal('bad-state', 'o disco está cheio'); good(name, a); throw refusal('no-conflict', 'x') }
    await click(btn(card(r), 'keep'))
    assert.deepEqual(cards(r).map((c) => c.dataset.conflict), ['b'])
    assert.match(line(r).textContent, /não espera mais/)
    await click(btn(card(r), 'take'))
    assert.match(card(r).querySelector('.is-cx-e')!.textContent, /o disco está cheio/)
    assert.ok(doc.activeElement === btn(card(r), 'take'))
  })

  test('a version that could not be read is not said to be in the activity', async () => {
    const r = await setup(problem('w', 'written'))
    await click(btn(card(r), 'keep'))
    assert.match(line(r).textContent, /guardada na lixeira da máquina onde foi escrita/)
  })
})

describe('joining the two', () => {
  test('the editor holds both, the sides\' buttons leave; Gravar sends her text', async () => {
    const c = joinable('c')
    const r = await setup(c)
    await click(btn(card(r), 'join'))
    const f = field(card(r))
    assert.equal(f.value, `${c.join!.standing}\n\n${c.join!.written}`)
    assert.equal(f.getAttribute('aria-label'), 'O texto juntado: A descrição')
    assert.ok(doc.activeElement === f)
    assert.deepEqual(acts(card(r)), ['Gravar', 'Cancelar'])
    assert.equal(r.pane.hasDraft(), false)
    f.value = 'as duas numa'
    assert.equal(r.pane.hasDraft(), true)
    await click(btn(card(r), 'save'))
    assert.deepEqual(r.chosen(), [{ issue: 'i_abc1234', conflict: 'c', choice: 'join', shown: 'c-1', text: 'as duas numa' }])
    assert.match(line(r).textContent, /As duas de antes ficaram na atividade/)
    assert.equal(r.pane.hasDraft(), false)
  })

  test('what she typed survives the issue moving, the version changing and each refusal, in the same field', async () => {
    const r = await setup(joinable('c'))
    await click(btn(card(r), 'join'))
    const f = field(card(r))
    f.value = 'meu texto'
    f.focus()
    r.waits.list = [conflict('a'), joinable('c', { shown: 'c-2' })]
    await move(r)
    assert.ok(field(card(r, 1)) === f && doc.activeElement === f)
    assert.equal(f.value, 'meu texto')
    assert.match(card(r, 1).textContent, /mudou agora/)
    const good = r.daemon.handler
    for (const [code, said] of [['conflict-changed', /mudou agora/], ['long-text', /Encurte-o/]] as const) {
      r.daemon.handler = (name, a) => { if (name === 'choose') throw refusal(code, 'x'); return good(name, a) }
      await click(btn(card(r, 1), 'save'))
      assert.match(card(r, 1).textContent, said)
      assert.ok(field(card(r, 1)) === f && doc.activeElement === f)
      assert.deepEqual([f.value, f.readOnly], ['meu texto', false])
    }
    f.fire('input')
    assert.equal(card(r, 1).querySelector('.is-cx-e'), null, 'typing takes the refusal away')
    assert.ok(field(card(r, 1)) === f)
  })

  test('an empty text is refused here; untouched, the field follows the new versions', async () => {
    const r = await setup(joinable('c'))
    await click(btn(card(r), 'join'))
    r.waits.list = [joinable('c', { shown: 'c-2', join: { standing: 'um', written: 'dois' } })]
    await move(r)
    assert.equal(field(card(r)).value, 'um\n\ndois')
    field(card(r)).value = '  \n'
    await click(btn(card(r), 'save'))
    assert.equal(r.chosen().length, 0)
    assert.match(card(r).querySelector('.is-cx-e')!.textContent, /O texto está vazio/)
  })

  test('Cancelar closes and gives the keyboard back; what she wrote is there when she opens it again. Esc closes only what is untouched; Ctrl+Enter saves', async () => {
    const r = await setup(joinable('c'))
    await click(btn(card(r), 'join'))
    r.press(field(card(r)), 'Escape')
    assert.equal(field(card(r)), null)
    assert.ok(doc.activeElement === btn(card(r), 'join'))
    await click(btn(card(r), 'join'))
    field(card(r)).value = 'meu'
    r.press(field(card(r)), 'Escape')
    assert.ok(field(card(r)), 'written: it stays')
    await click(btn(card(r), 'cancel'))
    assert.deepEqual([field(card(r)), acts(card(r))], [null, ['Ficar com esta', 'Ficar com esta', 'Juntar num texto só']])
    await click(btn(card(r), 'join'))
    assert.equal(field(card(r)).value, 'meu')
    r.press(field(card(r)), 'Enter', { ctrlKey: true })
    await settle()
    assert.equal(r.chosen()[0]!.text, 'meu')
  })

  test('the choice is gone while she writes: her text stays until she closes it', async () => {
    const r = await setup(joinable('c'))
    await click(btn(card(r), 'join'))
    field(card(r)).value = 'meu'
    r.waits.list = []
    await move(r)
    assert.equal(field(card(r)).value, 'meu')
    assert.match(card(r).textContent, /Esta escolha não espera mais\. O seu texto continua aqui/)
    assert.deepEqual(acts(card(r)), ['Fechar'])
    assert.equal(r.pane.hasDraft(), true)
    await click(btn(card(r), 'close'))
    assert.equal(sec(r).hidden, true)
    assert.equal(r.pane.hasDraft(), false)
  })
})
