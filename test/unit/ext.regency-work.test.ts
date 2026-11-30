// What the Regency's pane would lose if it went away, or by a repaint of its own: every field, what is in progress, the saving
// on blur, the channel in the centre and the saved layout. The real pane, and the real channel's view, run on a stand-in page
// (support/regency-dom.ts). Read as the core reads it (app/renderer/pane-work.ts).
//
// The stand-in page fires no blur of its own: whether Chromium fires one when a focused field is taken out is not proven, so
// the tests fire it by hand.
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { captureWork, readPending, restoreWork, suspendWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import { at, type } from './support/effort-dom.ts'
import { neverLost, noGap } from './support/gap-rig.ts'
import { House, loadRegency, page, REFUSED, settle, type Commit, type FakeElement, type Regency } from './support/regency-dom.ts'

const SECRET = 'segredo-do-texto'

let house: House
before(loadRegency)
beforeEach(() => {
  page.body.replaceChildren()
  page.activeElement = null
  house = new House()
})
afterEach(() => { house.end() })

/** The daemon, or the app, said something: the pane is painted. */
const change = async (pane: Regency, over: Partial<House> = {}): Promise<void> => {
  Object.assign(house, over)
  pane.paint()
  await settle()
}

/** Another channel in the centre, loaded. */
const select = async (pane: Regency, id: string | undefined): Promise<void> => { pane.select(id); await settle() }

// ---- the fields
const answer = (id: string): string => `[data-decision="${id}"] .rg-dec-in`
const send = (pane: Regency, id: string): void => { at(pane, `[data-decision="${id}"] [data-action="ef-answer"]`).click() }
const rename = (pane: Regency, commit: Commit = () => true, key = 'desk:m1'): FakeElement => {
  assert.equal(pane.startRename(key, commit, key.startsWith('desk') ? 'desk' : 'pane'), true)
  return at(pane, `[data-key="${key}"] .rg-rename`)
}
const row = (key: string): string => `.rg-sr[data-key="${key}"]`
const ANA = row('ronda:a1')
const BIA = row('ronda:a2')
const PROC = row('proc:servidor-nomeado')
const openRonda = (pane: Regency, who = ANA): void => { pane.openSystemColumn('ronda'); at(pane, `${who} [data-sys="ronda-${who === ANA ? 'on' : 'remount'}"]`).click() }
/** "Parar" is refused (others use it), and "Forçar…" asks why. */
const openReason = async (pane: Regency): Promise<void> => {
  pane.openSystemColumn('processes')
  at(pane, `${PROC} [data-sys="stop"]`).click()
  house.last('proc').resolve({ refusal: REFUSED.sentence, inUse: REFUSED })
  await settle()
  at(pane, `${PROC} [data-sys="inuse-force"]`).click()
}
const force = (pane: Regency): void => { at(pane, `${PROC} [data-sys="inuse-force-go"]`).click() }
const speech = '.ch-field'

/** What can still be read somewhere in the pane. */
const keeps = (pane: Regency, text = SECRET): boolean =>
  [...pane.element.querySelectorAll('textarea'), ...pane.element.querySelectorAll('input')].some(f => f.value.includes(text))

describe('regency work: what was lost', () => {
  test('a decision answered by someone else does not take what was written for it', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    await change(pane, { decisions: [] })
    assert.ok(keeps(pane))
  })

  test('"Esperam você" folded and opened again has the answer being written', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    at(pane, '[data-action="waiting-fold"]').click()
    assert.equal(pane.element.querySelectorAll(answer('d1')).length, 0)
    at(pane, '[data-action="waiting-fold"]').click()
    assert.equal(at(pane, answer('d1')).value, SECRET)
  })

  test('an answer that is refused when its card is already gone stays', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    send(pane, 'd1')
    await change(pane, { decisions: [] })
    house.last('answer').resolve(false)
    await settle()
    assert.ok(keeps(pane))
  })

  test('what is written while the answer is sent stays', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), 'sim')
    send(pane, 'd1')
    type(pane, answer('d1'), `sim ${SECRET}`)
    house.last('answer').resolve(true)
    await settle()
    await change(pane, { decisions: [] })
    assert.ok(keeps(pane))
  })

  test('another channel in the centre, and back: the speech is there', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    await select(pane, 'c_2')
    assert.equal(at(pane, speech).value, '')
    await select(pane, 'c_1')
    assert.equal(at(pane, speech).value, SECRET)
  })

  test('another channel in the centre while a speech is sent, and it fails: it is there when the channel is back', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    await settle()
    at(pane, '.ch-send').click()
    await select(pane, 'c_2')
    house.last('say').reject(new Error('não'))
    await settle()
    await select(pane, 'c_1')
    assert.equal(at(pane, speech).value, SECRET)
  })

  test('a name that is refused stays', async () => {
    const pane = await house.open()
    const input = rename(pane, () => Promise.resolve(false))
    input.value = SECRET
    input.fire('keydown', { key: 'Enter' })
    await settle()
    assert.deepEqual([house.refusedNames, keeps(pane)], [['desk'], true])
  })

  test('a blur after the pane is gone renames nothing', async () => {
    const pane = await house.open()
    const names: string[] = []
    const input = rename(pane, name => { names.push(name); return true })
    input.value = SECRET
    house.gone(pane)
    input.fire('blur')
    await settle()
    assert.deepEqual(names, [])
  })

  test('a name still being saved does not take the next one, being written', async () => {
    const pane = await house.open()
    let saved: (ok: boolean) => void = () => {}
    const first = rename(pane, () => new Promise(resolve => { saved = resolve }))
    first.value = 'Primeira'
    first.fire('keydown', { key: 'Enter' })
    rename(pane, () => true, 'desk:m2').value = SECRET
    saved(true)
    await settle()
    assert.equal(pane.element.querySelector('[data-key="desk:m2"] .rg-rename')?.value, SECRET)
  })

  test('another name opened over one being written does not take it', async () => {
    const pane = await house.open()
    rename(pane).value = SECRET
    rename(pane, () => true, 'desk:m2')
    assert.ok(keeps(pane))
  })

  test('another section of "Sistema", and back: the ronda\'s form is as it was', async () => {
    const pane = await house.open()
    openRonda(pane)
    type(pane, `${ANA} [data-field="nudge"]`, SECRET)
    pane.openSystemColumn('processes')
    pane.openSystemColumn('ronda')
    assert.equal(pane.element.querySelector(`${ANA} [data-field="nudge"]`)?.value, SECRET)
  })

  test('the agent goes away: its ronda\'s form stays written', async () => {
    const pane = await house.open()
    openRonda(pane)
    type(pane, `${ANA} [data-field="nudge"]`, SECRET)
    await change(pane, { agents: house.agents.slice(1) })
    assert.ok(keeps(pane))
  })

  test('"Remontar" again, or the ronda switched off, keeps the form being written', async () => {
    const pane = await house.open()
    openRonda(pane, BIA)
    type(pane, `${BIA} [data-field="criterion"]`, SECRET)
    at(pane, `${BIA} [data-sys="ronda-remount"]`).click()
    assert.ok(keeps(pane), 'again')
    at(pane, `${BIA} [data-sys="ronda-off"]`).click()
    house.last('offRonda').resolve({ ok: true, outcome: 'off' })
    await settle()
    assert.ok(keeps(pane), 'switched off')
  })

  test('the question before switching the ronda off keeps the form being written', async () => {
    const pane = await house.open()
    openRonda(pane, BIA)
    type(pane, `${BIA} [data-field="nudge"]`, SECRET)
    at(pane, `${BIA} [data-sys="ronda-off"]`).click()
    house.last('offRonda').resolve({ ok: false, code: 'ronda-criterion', message: '' })
    await settle()
    assert.ok(keeps(pane))
  })

  for (const [name, refusal] of Object.entries({ 'others still use it': { refusal: 'x', inUse: REFUSED }, 'for another cause': { refusal: 'Não deu.' } })) {
    test(`"Forçar agora" is refused (${name}): the reason stays`, async () => {
      const pane = await house.open()
      await openReason(pane)
      type(pane, `${PROC} [data-field="reason"]`, SECRET)
      force(pane)
      house.last('proc').resolve(refusal)
      await settle()
      assert.equal(pane.element.querySelector(`${PROC} [data-field="reason"]`)?.value, SECRET)
    })
  }

  test('a notice in the row does not take the reason', async () => {
    const pane = await house.open()
    await openReason(pane)
    type(pane, `${PROC} [data-field="reason"]`, SECRET)
    at(pane, `${PROC} [data-sys="log"]`).click()
    assert.ok(keeps(pane))
  })

  test('a channel picked after the pane is gone changes no layout', async () => {
    const pane = await house.open({})
    at(pane, '[data-action="choose"]').click()
    house.gone(pane)
    const { saves, params } = house
    const kept = params.length
    house.last('pickChannel').resolve('c_2')
    await settle()
    assert.deepEqual([house.saves, house.params.length, pane.state.channelId], [saves, kept, undefined])
  })

  test('an act of "Sistema" that ends after the pane is gone draws nothing', async () => {
    const pane = await house.open()
    pane.openSystemColumn('processes')
    at(pane, `${PROC} [data-sys="stop"]`).click()
    const drawn = at(pane, PROC)
    house.gone(pane)
    house.last('proc').resolve({ refusal: 'Não deu.' })
    await settle()
    assert.deepEqual([drawn.className.includes('busy'), drawn.querySelectorAll('.rg-sr-x').length], [true, 0])
  })
})

const pending = (pane: Regency): readonly PendingItem[] => {
  const p = readPending('content', pane)
  if (p === 'unknown') throw new Error('the pane did not answer')
  return p
}
const labels = (pane: Regency): string[] => pending(pane).map(i => i.label)
const ids = (pane: Regency): string[] => pending(pane).map(i => i.id)
const capture = (pane: Regency): unknown => captureWork(workOf('content', pane), pending(pane))?.value
const restore = (pane: Regency, draft: unknown): boolean => restoreWork(workOf('content', pane), draft)

/** The box of what could not go back to its place. */
const left = (pane: Regency): FakeElement[] => { const box = at(pane, '.rg-left-over'); return box.hidden ? [] : box.querySelectorAll('.rg-sr-x') }
const leftTexts = (pane: Regency): string[] => left(pane).map(r => r.querySelector('textarea')?.value ?? '')
const leftButton = (pane: Regency, text: string, n = 0): FakeElement => left(pane)[n]!.querySelectorAll('button').find(b => b.textContent === text)!

/** Each field: how to open it untouched, how to write in it, its words, what it says untouched, and how it is read. */
interface Field { name: string; label: string; open?(p: Regency): Promise<void> | void; write(p: Regency, text: string): void; read(p: Regency): string | undefined; back: string; boxed?: string }
const fieldAt = (selector: string) => ({
  write: (p: Regency, t: string): void => { type(p, selector, t) },
  read: (p: Regency): string | undefined => p.element.querySelector(selector)?.value,
})
const FIELDS: Field[] = [
  { name: 'answer', label: 'resposta não enviada', ...fieldAt(answer('d1')), back: '' },
  { name: 'answer with options', label: 'resposta não enviada', ...fieldAt(answer('d2')), back: '' },
  { name: 'desk name', label: 'nome da mesa não salvo', open: p => { rename(p) }, ...fieldAt('.rg-rename'), back: 'Obra', boxed: `Obra → ${SECRET}` },
  { name: 'pane name', label: 'nome da guia não salvo', open: p => { rename(p, () => true, 'pane:pane:m1-p') }, ...fieldAt('.rg-rename'), back: 'Guia de Obra', boxed: `Guia de Obra → ${SECRET}` },
  { name: 'nudge', label: 'ronda não salva', open: p => openRonda(p), ...fieldAt(`${ANA} [data-field="nudge"]`), back: '' },
  { name: 'criterion', label: 'ronda não salva', open: p => openRonda(p, BIA), ...fieldAt(`${BIA} [data-field="criterion"]`), back: 'até o fim' },
  {
    name: 'interval', label: 'ronda não salva', open: p => openRonda(p),
    write: (p, t) => { at(p, `${ANA} [data-field="interval"]`).value = t === SECRET ? '1h' : t },
    read: p => { const v = p.element.querySelector(`${ANA} [data-field="interval"]`)?.value; return v === '1h' ? SECRET : v }, back: '20m',
  },
  { name: 'reason', label: 'motivo não enviado', open: openReason, ...fieldAt(`${PROC} [data-field="reason"]`), back: '' },
  { name: 'channel', label: 'mensagem não enviada', ...fieldAt(speech), back: '' },
]
const opened = async (f: Field): Promise<Regency> => {
  const pane = await house.open()
  await f.open?.(pane)
  return pane
}
const writtenIn = async (f: Field): Promise<Regency> => { const pane = await opened(f); f.write(pane, SECRET); return pane }
/** What was typed, where it is (its place, or the box). */
const isBack = (f: Field, pane: Regency): void => {
  if (f.boxed === undefined) assert.deepEqual([f.read(pane), leftTexts(pane)], [SECRET, []])
  else assert.deepEqual(leftTexts(pane), [f.boxed])
}

/** Everything a value holds, however deep (functions by their name only). */
const inside = (value: unknown, seen = new Set<unknown>()): string => {
  if (typeof value !== 'object' || value === null) return typeof value === 'function' ? '' : String(value)
  if (seen.has(value)) return ''
  seen.add(value)
  const entries: unknown[] = value instanceof Map ? [...value].flat() : Object.entries(value).flat()
  return entries.map(v => inside(v, seen)).join('\n')
}

describe('regency work: the fields', () => {
  for (const f of FIELDS) {
    test(`${f.name}: untouched is nothing; written is pending; as it was is nothing again`, async () => {
      const pane = await opened(f)
      assert.deepEqual(pending(pane), [])
      assert.equal(capture(pane), undefined)
      f.write(pane, SECRET)
      const first = pending(pane)
      assert.deepEqual(first.map(i => [i.label, i.movable]), [[f.label, true]])
      assert.deepEqual(pending(pane), first, 'the same while nothing changes')
      pane.paint()
      assert.deepEqual(pending(pane), first, 'and through a painting')
      assert.doesNotMatch(JSON.stringify(first), /segredo|Obra|Guia|servidor|ana|bia|Pergunta/)
      f.write(pane, f.name === 'interval' ? '2h' : `${SECRET}!`)
      assert.notEqual(ids(pane)[0], first[0]!.id)
      f.write(pane, f.back)
      assert.deepEqual(pending(pane), [])
    })

    test(`${f.name}: the pane that takes its place has it, once, and gives it again`, async () => {
      const pane = await writtenIn(f)
      const draft = capture(pane)
      house.gone(pane)
      const next = await house.open()
      assert.equal(restore(next, draft), true)
      await change(next)
      if (f.name.includes('ronda') || ['nudge', 'criterion', 'interval'].includes(f.name)) next.openSystemColumn('ronda')
      if (f.name === 'reason') next.openSystemColumn('processes')
      isBack(f, next)
      assert.deepEqual(labels(next), [f.label])
      assert.equal(restore(next, draft), true)
      assert.deepEqual(labels(next), [f.label], 'not twice')
      const again = capture(next)
      house.gone(next)
      const last = await house.open({}, false)
      assert.equal(restore(last, again), true)
      assert.equal(pending(last).length, 1)
    })

    test(`${f.name}: given back before the first painting, it is pending and captured at once, and goes on`, async () => {
      const pane = await writtenIn(f)
      let draft = capture(pane)
      house.gone(pane)
      for (let i = 0; i < 2; i++) {
        const waiting = await house.open({ channelId: 'c_1' }, false)
        assert.equal(restore(waiting, draft), true)
        assert.equal(pending(waiting).length, 1)
        assert.ok(pending(waiting)[0]!.movable)
        draft = capture(waiting)
        house.gone(waiting)
      }
      const next = await house.open({ channelId: 'c_1' }, false)
      assert.equal(restore(next, draft), true)
      next.paint()
      await settle()
      if (['nudge', 'criterion', 'interval'].includes(f.name)) next.openSystemColumn('ronda')
      if (f.name === 'reason') next.openSystemColumn('processes')
      isBack(f, next)
      if (f.boxed === undefined) {
        f.write(next, f.back)
        await change(next)
        assert.deepEqual([pending(next), restore(next, draft), f.read(next)], [[], true, f.back], 'it does not come back over what she did')
      }
    })

    test(`${f.name}: the saved layout never has it`, async () => {
      const pane = await writtenIn(f)
      capture(pane)
      pane.setView('agent')
      at(pane, '[data-action="waiting-fold"]').click()
      await select(pane, 'c_2')
      pane.openSystemColumn('settings')
      await change(pane, { decisions: [], agents: [], procs: [] })
      const draft = capture(pane)
      assert.notEqual(draft, undefined)
      const next = await house.open(house.params.at(-1))
      restore(next, draft)
      await change(next)
      next.setView('desk')
      assert.ok(house.params.length > 3)
      for (const kept of [...house.params, pane.state, next.state]) assert.doesNotMatch(inside(kept), /segredo|rascunho/)
    })
  }

  test('the search and the filter are nothing to lose', async () => {
    const pane = await house.open()
    type(pane, '.rg-search-in', SECRET)
    pane.setFilter('busy')
    assert.deepEqual([pending(pane), capture(pane)], [[], undefined])
  })

  test('spaces alone, the same name, and a desk with no name, are nothing', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), '  ')
    assert.deepEqual(pending(pane), [])
    const desk = rename(pane)
    for (const same of [' Obra ', '', '  ']) { desk.value = same; assert.deepEqual(labels(pane), []) }
    desk.fire('keydown', { key: 'Escape' })
    rename(pane, () => true, 'pane:pane:m1-p').value = ''
    assert.deepEqual(labels(pane), ['nome da guia não salvo'], 'a pane gets its own name back')
  })

  test('each decision of each effort is one item, with its ids and nothing else', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    type(pane, answer('d2'), SECRET)
    assert.deepEqual(ids(pane).map(id => JSON.parse(id) as string[]), [['regency', 'answer:e_1:d1:1'], ['regency', 'answer:e_1:d2:1']])
  })

  test('everything at once: one draft gives it all back', async () => {
    const pane = await house.open()
    openRonda(pane)
    const all = FIELDS.filter(f => ['answer', 'answer with options', 'nudge', 'channel', 'desk name'].includes(f.name))
    for (const f of all) { if (f.name === 'desk name') rename(pane); f.write(pane, SECRET) }
    await select(pane, 'c_2')
    type(pane, speech, 'no segundo')
    const draft = capture(pane)
    const said = labels(pane).length
    house.gone(pane)
    const next = await house.open({ channelId: 'c_2' })
    assert.equal(restore(next, draft), true)
    next.openSystemColumn('ronda')
    assert.deepEqual([pending(next).length, said], [6, 6])
    assert.deepEqual([at(next, answer('d1')).value, at(next, answer('d2')).value, at(next, `${ANA} [data-field="nudge"]`).value, at(next, speech).value], [SECRET, SECRET, SECRET, 'no segundo'])
    await select(next, 'c_1')
    assert.equal(at(next, speech).value, SECRET)
  })

  test('what is already written is never covered: the part stays in the draft, for another try', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    type(pane, speech, SECRET)
    const draft = capture(pane)
    house.gone(pane)
    const next = await house.open()
    type(next, speech, 'nova')
    assert.equal(restore(next, draft), false)
    assert.deepEqual([at(next, answer('d1')).value, at(next, speech).value], [SECRET, 'nova'])
    type(next, answer('d1'), '')
    type(next, speech, '')
    assert.equal(restore(next, draft), true)
    assert.deepEqual([at(next, answer('d1')).value, at(next, speech).value], ['', SECRET], 'what was given back is not given again')
    assert.equal(restore(next, {}), false)
    house.gone(next)
    assert.equal(restore(next, draft), false)
  })

  test('no value (nor name) of an environment variable is captured, and the two cards are the extension\'s', async () => {
    const pane = await house.open()
    await openReason(pane)
    type(pane, `${PROC} [data-field="reason"]`, SECRET)
    const all = inside(capture(pane))
    assert.match(all, /segredo/)
    assert.doesNotMatch(all, /valor-da-variavel|CHAVE/)
    for (const file of ['pane', 'system-view', 'regency-work']) {
      assert.doesNotMatch(readFileSync(new URL(`../../extensions/regency/renderer/${file}.ts`, import.meta.url), 'utf8'), /from '\.\/(new-process-view|create-view)\.ts'/)
    }
  })

  test('the type declares that its instances answer, and the instance is what the core holds', () => {
    const source = readFileSync(new URL('../../extensions/regency/renderer.ts', import.meta.url), 'utf8')
    assert.match(source, /REGENCY_LAYOUT, hasSlot: false[\s\S]*?const p = new RegencyPane\(host\)[^\n]*return p \},\s+work: 'content',/)
  })
})

describe('regency work: what goes away under what was written', () => {
  test('a decision not there waits in the box, and goes back by itself when it is there', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    const { decisions } = house
    await change(pane, { decisions: undefined })
    assert.deepEqual([leftTexts(pane), labels(pane)], [[SECRET], ['resposta não enviada']])
    const id = ids(pane)
    leftButton(pane, 'Pôr de volta').click()
    assert.deepEqual([left(pane)[0]!.querySelector('.rg-sr-err')!.hidden, ids(pane)], [false, id])
    await change(pane, { decisions })
    assert.deepEqual([leftTexts(pane), at(pane, answer('d1')).value, ids(pane)], [[], SECRET, id])
  })

  test('discarded by hand, it is gone', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    await change(pane, { decisions: [] })
    leftButton(pane, 'Descartar').click()
    assert.deepEqual([left(pane).length, pending(pane), capture(pane)], [0, [], undefined])
  })

  test('a question edited out of sight takes the answer only by hand, and never over another one', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    const draft = capture(pane)
    house.gone(pane)
    house.decisions = [house.decision('d1', { rev: 1 })]
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual([at(next, answer('d1')).value, leftTexts(next)], ['', [SECRET]])
    type(next, answer('d1'), 'nova')
    leftButton(next, 'Pôr de volta').click()
    assert.deepEqual([at(next, answer('d1')).value, leftTexts(next)], ['nova', [SECRET]])
    type(next, answer('d1'), '')
    await change(next)
    assert.equal(at(next, answer('d1')).value, '', 'never by itself')
    leftButton(next, 'Pôr de volta').click()
    assert.deepEqual([at(next, answer('d1')).value, leftTexts(next)], [SECRET, []])
  })

  test('folded, the answer is pending with no box; edited meanwhile, the box has it', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    const before = ids(pane)
    at(pane, '[data-action="waiting-fold"]').click()
    assert.deepEqual([ids(pane), left(pane).length], [before, 0])
    await change(pane, { decisions: [house.decision('d1', { rev: 1 })] })
    at(pane, '[data-action="waiting-fold"]').click()
    assert.deepEqual([at(pane, answer('d1')).value, leftTexts(pane)], ['', [SECRET]])
  })

  test('decisions that load after the draft came: each takes its own', async () => {
    const pane = await house.open()
    type(pane, answer('d2'), SECRET)
    const draft = capture(pane)
    house.gone(pane)
    const { decisions } = house
    house.decisions = []
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual(labels(next), ['resposta não enviada'])
    await change(next, { decisions })
    assert.deepEqual([at(next, answer('d2')).value, left(next).length, labels(next)], [SECRET, 0, ['resposta não enviada']])
  })

  test('a name goes back by hand, with the keyboard, when its row is there, and is saved by the same gesture', async () => {
    const pane = await house.open()
    const names: string[] = []
    rename(pane, name => { names.push(name); return true }).value = SECRET
    const draft = capture(pane)
    house.gone(pane)
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    await change(next, { desks: house.desks.slice(1) })
    leftButton(next, 'Pôr de volta').click()
    assert.deepEqual([next.element.querySelectorAll('.rg-rename').length, leftTexts(next).length], [0, 1], 'its desk is gone')
    await change(next, { desks: [{ id: 'm1', name: 'Obra' }, ...house.desks] })
    assert.equal(next.element.querySelectorAll('.rg-rename').length, 0, 'never by itself: the tree would wait for it')
    leftButton(next, 'Pôr de volta').click()
    const input = at(next, '[data-key="desk:m1"] .rg-rename')
    assert.deepEqual([input.value, page.activeElement === input, left(next).length], [SECRET, true, 0])
    input.fire('keydown', { key: 'Enter' })
    await settle()
    assert.deepEqual([names, pending(next)], [[SECRET], []])
  })

  test('a name in the box does not take the place of one being typed', async () => {
    const pane = await house.open()
    rename(pane).value = SECRET
    rename(pane, () => true, 'desk:m2').value = 'outra'
    assert.deepEqual([leftTexts(pane), labels(pane).length], [[`Obra → ${SECRET}`], 2])
    leftButton(pane, 'Pôr de volta').click()
    assert.deepEqual([at(pane, '.rg-rename').value, leftTexts(pane).length], ['outra', 1])
  })

  test('the tree waits for the name being typed: an event, a filter, a search and a view change nothing in it', async () => {
    const pane = await house.open()
    const input = rename(pane)
    input.value = SECRET
    await change(pane, { desks: [] })
    pane.setFilter('busy')
    pane.setQuery('nada')
    pane.setView('agent')
    assert.deepEqual([at(pane, '.rg-rename') === input, input.value, labels(pane)], [true, SECRET, ['nome da mesa não salvo']])
  })

  test('the agent or the process is gone, with "Sistema" on screen or not: the box has it, and it goes back with its row', async () => {
    for (const shown of [true, false]) {
      const pane = await house.open()
      openRonda(pane)
      type(pane, `${ANA} [data-field="nudge"]`, SECRET)
      if (!shown) pane.closeSystem()
      const { agents } = house
      await change(pane, { agents: [] })
      assert.deepEqual([leftTexts(pane), labels(pane)], [[`ana\nCutucão extra: ${SECRET}`], ['ronda não salva']])
      await change(pane, { agents })
      pane.openSystemColumn('ronda')
      assert.deepEqual([at(pane, `${ANA} [data-field="nudge"]`).value, left(pane).length, labels(pane)], [SECRET, 0, ['ronda não salva']])
      house.gone(pane)
    }
    const pane = await house.open()
    await openReason(pane)
    type(pane, `${PROC} [data-field="reason"]`, SECRET)
    await change(pane, { procs: [] })
    assert.deepEqual([leftTexts(pane), labels(pane)], [[`servidor-nomeado\n${SECRET}`], ['motivo não enviado']])
  })

  test('two processes: the number of each is its instance\'s, and two reasons are never one item', async () => {
    const [first] = house.procs
    const reasonOf = async (pane: Regency, name: string, text: string): Promise<void> => {
      at(pane, `${row(`proc:${name}`)} [data-sys="stop"]`).click()
      house.last('proc').resolve({ refusal: 'x', inUse: REFUSED })
      await settle()
      at(pane, `${row(`proc:${name}`)} [data-sys="inuse-force"]`).click()
      type(pane, `${row(`proc:${name}`)} [data-field="reason"]`, text)
    }
    house.procs = [first!, { ...first!, name: 'outro' }]
    const pane = await house.open()
    pane.openSystemColumn('processes')
    await reasonOf(pane, first!.name, SECRET)
    const draft = capture(pane)
    house.gone(pane)
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    next.openSystemColumn('processes')
    await reasonOf(next, 'outro', 'outro motivo')
    const now = ids(next)
    assert.deepEqual([new Set(now).size, ids(next)], [2, now])
  })

  test('a ronda that is another one now takes what was written only by hand', async () => {
    const pane = await house.open()
    openRonda(pane, BIA)
    type(pane, `${BIA} [data-field="criterion"]`, SECRET)
    pane.openSystemColumn('processes')
    assert.deepEqual([labels(pane), left(pane).length], [['ronda não salva'], 0], 'another section: its place is there')
    const [ana, bia] = house.agents
    await change(pane, { agents: [ana!, { ...bia!, ronda: { ...bia!.ronda!, criterion: 'outro' } }] })
    pane.openSystemColumn('ronda')
    assert.deepEqual([pane.element.querySelectorAll(`${BIA} .rg-sr-x`).length, leftTexts(pane)], [0, [`bia\nCritério de parada: ${SECRET}`]])
    pane.closeSystem()
    leftButton(pane, 'Pôr de volta').click()
    assert.deepEqual([pane.state.column, at(pane, `${BIA} [data-field="criterion"]`).value, left(pane).length], ['system', SECRET, 0])
  })

  test('"Cancelar" and Esc still drop a form, by her hand', async () => {
    const pane = await house.open()
    openRonda(pane)
    type(pane, `${ANA} [data-field="nudge"]`, SECRET)
    at(pane, `${ANA} [data-sys="panel-close"]`).click()
    assert.deepEqual([pending(pane), left(pane).length], [[], 0])
  })
})

describe('regency work: the channel in the centre', () => {
  test('each channel keeps its own, there and back, with no box; nothing written, nothing kept', async () => {
    const pane = await house.open()
    type(pane, speech, 'um')
    await select(pane, 'c_2')
    type(pane, speech, 'dois')
    const seen = new Set<string>()
    for (const [id, text] of [['c_1', 'um'], ['c_2', 'dois'], ['c_3', ''], ['c_1', 'um']] as const) {
      await select(pane, id)
      assert.deepEqual([at(pane, speech).value, left(pane).length, pending(pane).length], [text, 0, 2])
      for (const i of ids(pane)) seen.add(i)
    }
    type(pane, speech, 'outro')
    assert.ok(!seen.has(ids(pane).find(i => i.includes('c_1'))!), 'no id of before says this')
    type(pane, speech, '')
    await select(pane, 'c_2')
    type(pane, speech, '')
    await select(pane, 'c_3')
    const kept = (pane as unknown as { seats: { ids(): string[] } }).seats.ids()
    assert.deepEqual([pending(pane), kept], [[], ['c_3']], 'only the channel in the centre')
  })

  test('no channel in the centre: what was written is still pending, and back with it', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    await select(pane, undefined)
    assert.deepEqual(labels(pane), ['rascunho do canal'])
    await select(pane, 'c_1')
    assert.equal(at(pane, speech).value, SECRET)
  })

  test('a channel that is not there any more shows its draft, with nothing of what it says; back, it is in its place', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    await select(pane, 'c_2')
    await change(pane, { channels: ['c_2'] })
    assert.deepEqual([left(pane).length, leftTexts(pane), labels(pane)], [1, [''], ['rascunho do canal']])
    await change(pane, { channels: ['c_1', 'c_2'] })
    assert.equal(left(pane).length, 0)
    await select(pane, 'c_1')
    assert.equal(at(pane, speech).value, SECRET)
    await select(pane, 'c_2')
    await change(pane, { channels: ['c_2'] })
    leftButton(pane, 'Descartar').click()
    assert.deepEqual([pending(pane), left(pane).length], [[], 0])
  })

  test('channels off, or still loading: the draft is kept, and goes on when there is a view', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    const draft = capture(pane)
    house.gone(pane)
    Object.assign(house, { channelsOn: false, loadingChannels: true, channels: [] })
    const next = await house.open()
    assert.equal(restore(next, draft), true)
    assert.deepEqual([labels(next), left(next).length], [['rascunho do canal'], 0], 'loading')
    await change(next, { loadingChannels: false })
    assert.deepEqual([labels(next), left(next).length], [['rascunho do canal'], 1], 'off')
    leftButton(next, 'Pôr de volta').click()
    assert.deepEqual(labels(next), ['rascunho do canal'])
    await change(next, { channelsOn: true, channels: ['c_1'] })
    assert.deepEqual([at(next, speech).value, left(next).length, labels(next)], [SECRET, 0, ['mensagem não enviada']])
  })

  test('a speech being sent when its channel leaves the centre: in progress until it ends, then nothing or its draft', async () => {
    for (const ok of [true, false]) {
      const pane = await house.open()
      type(pane, speech, SECRET)
      at(pane, '.ch-send').click()
      await select(pane, 'c_2')
      assert.deepEqual(pending(pane).map(i => [i.label, i.movable]), [['envio em andamento', false]])
      assert.deepEqual([capture(pane), pane.element.querySelectorAll(speech).length, pane.element.querySelectorAll('.ch-members').length], [undefined, 1, 1])
      if (ok) house.last('say').resolve({ line: { seq: 1 } })
      else house.last('say').reject(new Error('não'))
      await settle()
      await change(pane)
      assert.deepEqual(labels(pane), ok ? [] : ['rascunho do canal'])
      await select(pane, 'c_1')
      assert.equal(at(pane, speech).value, ok ? '' : SECRET)
      house.gone(pane)
    }
  })

  test('its channel is back while the speech is still being sent: the same view, with its members', async () => {
    const pane = await house.open()
    type(pane, speech, SECRET)
    const field = at(pane, speech)
    const members = at(pane, '.rg-members-host').firstElementChild
    at(pane, '.ch-send').click()
    await select(pane, 'c_2')
    await select(pane, 'c_1')
    assert.deepEqual([at(pane, speech) === field, at(pane, '.rg-members-host').firstElementChild === members, labels(pane)], [true, true, ['envio em andamento']])
    house.last('say').reject(new Error('não'))
    await settle()
    assert.deepEqual([field.value, labels(pane)], [SECRET, ['mensagem não enviada']])
  })
})

describe('regency work: in progress', () => {
  /** What starts each operation, its act, its words, how it is refused, and the field (if any) whose text is being sent. */
  const OPERATIONS: Array<{ name: string; act: string; label: string; no: unknown; yes: unknown; field?: string; start(p: Regency): void }> = [
    { name: 'answer', act: 'answer', label: 'resposta sendo enviada', no: false, yes: true, field: 'answer', start: p => send(p, 'd1') },
    { name: 'choice', act: 'answer', label: 'resposta sendo enviada', no: false, yes: true, start: p => at(p, '[data-decision="d2"] [data-action="ef-choice"]').click() },
    { name: 'accept', act: 'accept', label: 'frente sendo aceita', no: false, yes: true, start: p => at(p, '[data-action="ef-accept"]').click() },
    { name: 'star', act: 'star', label: 'favorito sendo salvo', no: undefined, yes: undefined, start: p => at(p, '[data-channel="c_1"] [data-action="star"]').click() },
    { name: 'stop', act: 'proc', label: 'mudança no processo em andamento', no: { refusal: 'Não.' }, yes: { ok: true }, start: p => { p.openSystemColumn('processes'); at(p, `${PROC} [data-sys="stop"]`).click() } },
    { name: 'hold', act: 'proc', label: 'mudança no processo em andamento', no: { refusal: 'Não.' }, yes: { ok: true }, start: p => { p.openSystemColumn('processes'); at(p, `${PROC} [data-sys="hold"]`).click() } },
    { name: 'force', act: 'proc', label: 'mudança no processo em andamento', no: { refusal: 'Não.' }, yes: { ok: true }, field: 'reason', start: p => force(p) },
    { name: 'ronda', act: 'setRonda', label: 'ronda sendo salva', no: { ok: false, code: 'x', message: 'Não.' }, yes: { ok: true }, field: 'nudge', start: p => at(p, `${ANA} [data-sys="ronda-go"]`).click() },
    { name: 'remount', act: 'setRonda', label: 'ronda sendo salva', no: { ok: false, code: 'x', message: 'Não.' }, yes: { ok: true }, field: 'criterion', start: p => at(p, `${BIA} [data-sys="ronda-go"]`).click() },
    { name: 'ronda off', act: 'offRonda', label: 'ronda sendo desligada', no: { ok: false, code: 'x', message: 'Não.' }, yes: { ok: true }, start: p => { p.openSystemColumn('ronda'); at(p, `${BIA} [data-sys="ronda-off"]`).click() } },
    { name: 'speech', act: 'say', label: 'envio em andamento', no: new Error('não'), yes: { line: { seq: 1 } }, field: 'channel', start: p => at(p, '.ch-send').click() },
  ]
  const started = async (o: (typeof OPERATIONS)[number]): Promise<Regency> => {
    const f = FIELDS.find(x => x.name === o.field)
    const pane = f ? await writtenIn(f) : await house.open()
    o.start(pane)
    return pane
  }
  const end = async (o: (typeof OPERATIONS)[number], how: unknown): Promise<void> => {
    const asked = house.last(o.act)
    if (how instanceof Error) asked.reject(how)
    else asked.resolve(how)
    await settle()
  }

  for (const o of OPERATIONS) {
    test(`${o.name}: one item that cannot be given back, with nothing to capture; refused, or with an error, it is as before`, async () => {
      for (const how of [o.no, new Error(SECRET)]) {
        const pane = await started(o)
        assert.deepEqual(pending(pane).map(i => [i.label, i.movable]), [[o.label, false]])
        assert.equal(capture(pane), undefined)
        const id = ids(pane)
        await change(pane)
        assert.deepEqual(ids(pane), id)
        const asks = house.asked.length
        if (o.name !== 'stop' && o.name !== 'hold' && o.name !== 'accept') o.start(pane)
        assert.equal(house.asked.length, asks, 'once')
        await end(o, how)
        const f = FIELDS.find(x => x.name === o.field)
        assert.deepEqual(labels(pane), f ? [f.label] : [])
        if (f) isBack(f, pane)
        house.gone(pane)
      }
    })

    test(`${o.name}: done, nothing is left`, async () => {
      const pane = await started(o)
      await end(o, o.yes)
      assert.deepEqual([labels(pane), left(pane).length], [[], 0])
    })

    test(`${o.name}: ends well or not after the pane is gone: nothing changes, in it or in the new one`, async () => {
      for (const how of [o.yes, o.no, new Error(SECRET)]) {
        const pane = await started(o)
        const asked = house.last(o.act)
        house.gone(pane)
        const next = await house.open()
        openRonda(next)
        const now = FIELDS.filter(f => ['answer', 'nudge', 'channel'].includes(f.name))
        for (const f of now) f.write(next, 'nova')
        const before = [pending(next), house.params.length, house.saves]
        const focused = page.activeElement
        const panels = pane.element.querySelectorAll('.rg-sr-x').length
        if (how instanceof Error) asked.reject(how)
        else asked.resolve(how)
        await settle()
        assert.deepEqual([pending(next), house.params.length, house.saves], before)
        assert.deepEqual(now.map(f => f.read(next)), now.map(() => 'nova'))
        assert.equal(page.activeElement === focused, true)
        assert.deepEqual([pane.element.querySelectorAll('.rg-sr-x').length, restore(pane, {})], [panels, false])
        house.gone(next)
      }
    })
  }

  // ---- what comes back, with no moment in between (support/gap-rig.ts)
  const reply = (o: (typeof OPERATIONS)[number], how: unknown): (() => void) => {
    const asked = house.last(o.act)
    return () => { if (how instanceof Error) asked.reject(how); else asked.resolve(how) }
  }
  for (const o of OPERATIONS.filter(x => x.field)) {
    for (const how of ['refused', 'error'] as const) {
      const no = how === 'refused' ? o.no : new Error(SECRET)
      test(`gap: ${o.name}, ${how}`, async () => {
        const pane = await started(o)
        await noGap(pane, reply(o, no))
        assert.deepEqual(labels(pane), [FIELDS.find(f => f.name === o.field)!.label], 'once')
      })
    }
    test(`gap: ${o.name}, the real PaneLeave never closes over what came back`, async () => {
      await neverLost(async () => {
        const pane = await started(o)
        return { pane, answer: reply(o, o.no) }
      }, p => { house.gone(p) })
    })
  }

  for (const goes of ['section', 'row'] as const) {
    for (const how of ['refused', 'error'] as const) {
      test(`gap: ronda whose ${goes} went, ${how}`, async () => {
        const o = OPERATIONS.find(x => x.name === 'ronda')!
        const pane = await started(o)
        if (goes === 'section') pane.openSystemColumn('processes')
        else await change(pane, { agents: [] })
        await noGap(pane, reply(o, how === 'refused' ? o.no : new Error(SECRET)))
        assert.deepEqual(labels(pane), ['ronda não salva'], 'once')
      })
    }
  }

  test('gap: force, in use again: the reason goes on in the new panel', async () => {
    const o = OPERATIONS.find(x => x.name === 'force')!
    const pane = await started(o)
    await noGap(pane, reply(o, { refusal: 'x', inUse: REFUSED }))
    assert.deepEqual([labels(pane), at(pane, `${PROC} [data-field="reason"]`).value], [['motivo não enviado'], SECRET])
  })

  test('gap: what is written while it is sent, and it works', async () => {
    for (const [name, write] of [
      ['answer', (p: Regency) => { type(p, answer('d1'), `${SECRET} e mais`) }],
      ['speech', (p: Regency) => { type(p, speech, `${SECRET} e mais`) }],
    ] as const) {
      const o = OPERATIONS.find(x => x.name === name)!
      const pane = await started(o)
      write(pane)
      await noGap(pane, reply(o, o.yes), name)
      house.gone(pane)
    }
    // Another answer, with its card folded meanwhile.
    const o = OPERATIONS.find(x => x.name === 'answer')!
    const pane = await started(o)
    type(pane, answer('d1'), `${SECRET} e mais`)
    at(pane, '[data-action="waiting-fold"]').click()
    await noGap(pane, reply(o, o.yes), 'folded')
  })

  test('gap: an answer refused with its card folded, or gone', async () => {
    const o = OPERATIONS.find(x => x.name === 'answer')!
    for (const gone of [false, true]) {
      const pane = await started(o)
      const { decisions } = house
      if (gone) await change(pane, { decisions: [] })
      else at(pane, '[data-action="waiting-fold"]').click()
      await noGap(pane, reply(o, false), gone ? 'gone' : 'folded')
      house.gone(pane)
      house.decisions = decisions
    }
  })

  test('a name: in progress, saved once, refused or with an error goes to the box; after the pane is gone nothing is drawn', async () => {
    for (const answer of ['no', 'error', 'gone'] as const) {
      const pane = await house.open()
      let calls = 0
      let finish = (): void => {}
      const input = rename(pane, () => new Promise((resolve, reject) => {
        calls++
        finish = () => { if (answer === 'error') reject(new Error(SECRET)); else resolve(false) }
      }))
      input.value = SECRET
      input.fire('keydown', { key: 'Enter' })
      input.fire('blur')
      await change(pane)
      assert.deepEqual([pending(pane).map(i => [i.label, i.movable]), capture(pane), calls], [[['nome sendo salvo', false]], undefined, 1])
      assert.equal((input as unknown as { readOnly: boolean }).readOnly, true)
      assert.equal(pane.startRename('desk:m1', () => true, 'desk'), false, 'not over the one being saved')
      if (answer === 'gone') house.gone(pane)
      const focused = page.activeElement
      finish()
      await settle()
      if (answer === 'gone') {
        assert.deepEqual([pane.element.querySelectorAll('.rg-rename').length, page.activeElement === focused, left(pane).length], [1, true, 0])
      } else {
        assert.deepEqual([pane.element.querySelectorAll('.rg-rename').length, leftTexts(pane), labels(pane)], [0, [`Obra → ${SECRET}`], ['nome da mesa não salvo']])
        house.gone(pane)
      }
    }
    assert.deepEqual(house.refusedNames, ['desk', 'desk', 'desk'], 'the house says it in any case')
  })

  test('the first name ends while another is typed: its row goes back to what it was, and the other goes on', async () => {
    const pane = await house.open()
    let refuse = (): void => {}
    const first = rename(pane, () => new Promise(resolve => { refuse = () => { resolve(false) } }))
    first.value = 'Primeira'
    first.fire('keydown', { key: 'Enter' })
    const second = rename(pane, () => true, 'desk:m2')
    second.value = SECRET
    refuse()
    await settle()
    assert.deepEqual(pane.element.querySelectorAll('.rg-rename').map(i => i === second), [true])
    assert.deepEqual([at(pane, '[data-key="desk:m1"] .rg-dn').hidden, leftTexts(pane)], [false, ['Obra → Primeira']])
    second.blur()
    await settle()
    assert.deepEqual([pane.element.querySelectorAll('.rg-rename').length, labels(pane)], [0, ['nome da mesa não salvo']])
  })

  test('an answer whose card goes before its end: sent, nothing is left; refused, the box has it; what came after stays', async () => {
    for (const [ok, text, rest] of [[true, 'sim', []], [false, 'sim', ['sim']], [true, 'sim e mais', [' e mais']], [false, 'sim e mais', ['sim e mais']]] as const) {
      const pane = await house.open()
      const { decisions } = house
      type(pane, answer('d1'), 'sim')
      send(pane, 'd1')
      type(pane, answer('d1'), text)
      await change(pane, { decisions: [] })
      assert.deepEqual([left(pane).length, labels(pane)[0]], [0, 'resposta sendo enviada'])
      house.last('answer').resolve(ok)
      await settle()
      assert.deepEqual(leftTexts(pane), rest)
      house.gone(pane)
      house.decisions = decisions
    }
  })

  test('an option: what is written beside it is not being sent, and stays when it is refused', async () => {
    const pane = await house.open()
    type(pane, answer('d2'), SECRET)
    at(pane, '[data-decision="d2"] [data-action="ef-choice"]').click()
    assert.deepEqual(pending(pane).map(i => [i.label, i.movable]), [['resposta sendo enviada', false], ['resposta não enviada', true]])
    house.last('answer').resolve(false)
    await settle()
    assert.equal(at(pane, answer('d2')).value, SECRET)
  })

  test('a form being sent neither changes nor closes by a gesture, nor gives its place', async () => {
    const pane = await house.open()
    openRonda(pane)
    const nudge = type(pane, `${ANA} [data-field="nudge"]`, SECRET)
    const go = at(pane, `${ANA} [data-sys="ronda-go"]`)
    go.click()
    go.click()
    at(pane, `${ANA} [data-sys="panel-close"]`).click()
    nudge.fire('keydown', { key: 'Escape' })
    assert.deepEqual([house.asked.filter(a => a.name === 'setRonda').length, (nudge as unknown as { readOnly: boolean }).readOnly, at(pane, `${ANA} .tsel`).disabled], [1, true, true])
    house.last('setRonda').resolve({ ok: false, code: 'x', message: 'Não deu.' })
    await settle()
    assert.deepEqual([nudge.value, (nudge as unknown as { readOnly: boolean }).readOnly, at(pane, `${ANA} .tsel`).disabled, at(pane, `${ANA} .rg-sr-err`).textContent], [SECRET, false, false, 'Não deu.'])
    nudge.fire('keydown', { key: 'Escape' })
    assert.deepEqual(pending(pane), [])
  })

  test('a form sent when its section, or its row, goes: refused, it is back in its place, or in the box; done, it is not', async () => {
    for (const ok of [true, false]) {
      for (const goes of ['section', 'row'] as const) {
        const pane = await house.open()
        const { agents } = house
        openRonda(pane)
        type(pane, `${ANA} [data-field="nudge"]`, SECRET)
        at(pane, `${ANA} [data-sys="ronda-go"]`).click()
        if (goes === 'section') pane.openSystemColumn('processes')
        else await change(pane, { agents: [] })
        assert.deepEqual([labels(pane), capture(pane)], [['ronda sendo salva'], undefined])
        house.last('setRonda').resolve(ok ? { ok: true } : { ok: false, code: 'x', message: 'Não.' })
        await settle()
        assert.deepEqual([labels(pane), left(pane).length], [ok ? [] : ['ronda não salva'], !ok && goes === 'row' ? 1 : 0])
        await change(pane, { agents })
        pane.openSystemColumn('ronda')
        assert.equal(pane.element.querySelector(`${ANA} [data-field="nudge"]`)?.value, ok ? undefined : SECRET)
        house.gone(pane)
      }
    }
  })

  test('back in the section while the form is still being sent: its buttons stay off', async () => {
    const pane = await house.open()
    openRonda(pane)
    type(pane, `${ANA} [data-field="nudge"]`, SECRET)
    at(pane, `${ANA} [data-sys="ronda-go"]`).click()
    pane.openSystemColumn('processes')
    pane.openSystemColumn('ronda')
    assert.deepEqual([at(pane, `${ANA} [data-sys="ronda-on"]`).disabled, labels(pane)], [true, ['ronda sendo salva']])
  })

  test('"Esperar" refused keeps the reason written meanwhile, with the new refusal', async () => {
    const pane = await house.open()
    await openReason(pane)
    type(pane, `${PROC} [data-field="reason"]`, SECRET)
    at(pane, `${PROC} [data-sys="inuse-wait"]`).click()
    assert.deepEqual(labels(pane), ['mudança no processo em andamento', 'motivo não enviado'])
    house.last('proc').resolve({ refusal: 'x', inUse: { ...REFUSED, sentence: 'Ainda em uso.' } })
    await settle()
    assert.deepEqual([at(pane, `${PROC} .rg-sr-msg`).textContent, at(pane, `${PROC} [data-field="reason"]`).value, labels(pane), left(pane).length], ['Ainda em uso.', SECRET, ['motivo não enviado'], 0])
  })
})

describe('regency work: the saving on blur', () => {
  const typing = async (): Promise<{ pane: Regency; input: FakeElement; names: string[] }> => {
    const pane = await house.open()
    const names: string[] = []
    const input = rename(pane, name => { names.push(name); return true })
    input.value = SECRET
    return { pane, input, names }
  }

  test('a blur saves, as always', async () => {
    const { pane, input, names } = await typing()
    input.blur()
    await settle()
    assert.deepEqual([names, pending(pane)], [[SECRET], []])
  })

  test('suspended, a blur saves and draws nothing; undone, the name goes on with the keyboard, and saves by its gesture', async () => {
    const { pane, input, names } = await typing()
    const before = ids(pane)
    const undo = suspendWork(workOf('content', pane))
    input.blur()
    await settle()
    assert.deepEqual([names, at(pane, '.rg-rename') === input, ids(pane), page.activeElement], [[], true, before, null])
    undo()
    undo()
    assert.deepEqual([page.activeElement === input, input.value], [true, SECRET])
    input.fire('keydown', { key: 'Enter' })
    await settle()
    assert.deepEqual(names, [SECRET])
  })

  test('undone, it takes the keyboard from nothing else', async () => {
    const { pane, input } = await typing()
    const undo = suspendWork(workOf('content', pane))
    input.blur()
    at(pane, '.rg-search-in').focus()
    undo()
    assert.equal(page.activeElement === at(pane, '.rg-search-in'), true)
  })

  test('a blur in the middle of the dispose, or after it, renames, draws and tells nothing', async () => {
    const { pane, input, names } = await typing()
    const paints = (pane as unknown as { paints: number }).paints
    // What a browser may do when the pane is taken out: the blur, in the middle of it.
    const { remove } = pane.element
    pane.element.remove = () => { input.fire('blur'); remove.call(pane.element) }
    suspendWork(workOf('content', pane))
    house.gone(pane)
    input.fire('blur')
    input.fire('keydown', { key: 'Enter' })
    await settle()
    assert.deepEqual([names, house.refusedNames, (pane as unknown as { paints: number }).paints, at(pane, '.rg-rename') === input], [[], [], paints, true])
  })
})

describe('regency work: what a repaint keeps', () => {
  test('a card asked again, a filter, a search, a view, and other cards: the answer stays, and so does what is written after', async () => {
    const pane = await house.open()
    type(pane, answer('d1'), SECRET)
    const steps: Array<() => Promise<void> | void> = [
      () => change(pane, { decisions: [house.decision('d1', { rev: 1, question: 'Outra pergunta' }), house.decision('d3')] }),
      () => { pane.setFilter('busy') },
      () => { pane.setQuery('nada assim') },
      () => { pane.setView('agent') },
      () => change(pane, { desks: [] }),
    ]
    let text = SECRET
    for (const step of steps) {
      await step()
      assert.equal(at(pane, answer('d1')).value, text)
      text += '.'
      type(pane, answer('d1'), text)
    }
    assert.equal(page.activeElement === at(pane, answer('d1')), true)
  })
})
