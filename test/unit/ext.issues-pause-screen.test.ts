// The pauses on the issue's screen: the bar's words, the ⋯ rows and the form, the requests they send, the list's marks and
// the way the person is told of an agent's pause (it waits for her until she opens the issue). Counts and calls, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { askPause, dayOf, type PauseFlowHost } from '../../extensions/issues/renderer/pause-flow.ts'
import { hibernatedRow, HIBERNATED_ID, issueChooser, issueRow, RETURN_ID, type ChooserHost } from '../../extensions/issues/renderer/chooser.ts'
import { sealMessage, waitingOf } from '../../extensions/issues/renderer/seal.ts'
import { issueTabView } from '../../extensions/issues/renderer/tabs.ts'
import { ageWords, backParts, pauseNotice, pauseView, waitingPause } from '../../extensions/issues/renderer/view-rules.ts'
import { pauseWaits, seePause, withYouOf } from '../../extensions/issues/rules.ts'
import type { Pause, Summary } from '../../extensions/issues/schema.ts'
import { setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene, stampOf } from './issues-screen-fixture.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const pause = (over: Partial<Pause> & { canReturn?: boolean } = {}): NonNullable<Summary['pause']> =>
  ({ kind: 'suspended', reason: 'espera o contrato', by: 'a1', byName: 'ana', at: '2026-12-09T12:00:00.000Z', ...over })
const paused = (over: Partial<Pause> & { canReturn?: boolean } = {}): Scene => { const s = new Scene('a\nb'); s.issue.pause = pause(over); return s }
const barWords = (r: ActsRig): string[] => r.el.querySelectorAll('.is-pr').map((e) => e.textContent ?? '')
const open = (r: ActsRig): string[] => { r.el.querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 }); return r.menuIds() }

describe('the words', () => {
  test('age: today, 1 day, N days', () => {
    assert.deepEqual([ageWords('2026-12-12T08:00:00Z', NOW), ageWords('2026-12-11T08:00:00Z', NOW), ageWords('2026-12-09T12:00:00Z', NOW)], ['hoje', 'há 1 dia', 'há 3 dias'])
  })
  test('the bar text: word, reason, age; with no reason just the word and the age', () => {
    assert.equal(pauseView(pause(), NOW).text, 'suspensa · espera o contrato · há 3 dias')
    const bare = pauseView(pause({ kind: 'hibernated', reason: undefined }), NOW)
    assert.equal(bare.text, 'hibernada · há 3 dias')
    assert.equal(pauseView(pause({ canReturn: true }), NOW).canReturn, true)
    assert.equal(bare.canReturn, false)
  })
  test('the way back: issue, date and phrase, in the tooltip', () => {
    assert.deepEqual(backParts({ issue: 'i_x', date: '2026-12-20T09:00:00Z', phrase: 'quando o cliente responder' }), ['quando a issue ligada fechar', 'a partir de 2026-12-20', 'quando o cliente responder'])
    assert.match(pauseView(pause({ back: { date: '2026-12-20' } }), NOW).tip, /volta a partir de 2026-12-20/)
    assert.equal(pauseView(pause(), NOW).back, '')
  })
  test('an agent\'s pause waits for her, "<agente> suspendeu: <motivo>"; hers or a seen one does not', () => {
    assert.equal(pauseNotice(pause()), 'ana suspendeu: espera o contrato')
    assert.equal(pauseNotice(pause({ kind: 'hibernated', reason: undefined })), 'ana hibernou')
    assert.equal(waitingPause({ pause: pause() }), 'ana suspendeu: espera o contrato')
    assert.equal(waitingPause({ pause: pause({ by: 'user' }) }), undefined)
    assert.equal(waitingPause({ pause: pause({ seen: true }) }), undefined)
    assert.equal(waitingPause({}), undefined)
  })
})

describe('what waits for the person (the daemon\'s rule the screen reads)', () => {
  test('withYou: an unseen agent pause is one; seen, hers or closed is none', () => {
    const s = new Scene('a')
    assert.equal(withYouOf({ ...s.issue, pause: pause() }, s.items), 1)
    assert.equal(withYouOf({ ...s.issue, pause: pause({ seen: true }) }, s.items), 0)
    assert.equal(withYouOf({ ...s.issue, pause: pause({ by: 'user' }) }, s.items), 0)
    assert.equal(pauseWaits(undefined), false)
  })
  test('seePause marks it once and nothing else changes it', () => {
    const s = new Scene('a')
    const issue = { ...s.issue, pause: pause() }
    const r = seePause(issue, stampOf(5, { id: 'user', name: 'Guga' }))
    assert.equal(r.issue.pause?.seen, true)
    assert.equal(r.entries.length, 1)
    assert.equal(seePause(r.issue, stampOf(6)).entries.length, 0)
    assert.equal(seePause({ ...s.issue, pause: pause({ by: 'user' }) }, stampOf(6)).entries.length, 0)
  })
  test('the tab counts it, with its words as the tip; the seal says it on the owner', () => {
    const s = paused().document().summary
    assert.equal(s.withYou, 1)
    const tab = issueTabView('Planta', s)
    assert.deepEqual(tab.marks, [{ kind: 'count', count: 1, tip: 'ana suspendeu: espera o contrato' }])
    const w = waitingOf(s)!
    assert.equal(w.owner, 'a1')
    assert.equal(sealMessage(w), '#1 Levantar a planta: ana suspendeu: espera o contrato')
    assert.equal(waitingOf({ ...s, withYou: 0 }), undefined)
  })
})

describe('the list marks', () => {
  const sum = (over: Partial<Summary>): Summary => ({ ...new Scene('a').document().summary, ...over })
  test('a suspended row says so (and "pode voltar"); an unseen agent pause says who and why', () => {
    const marked = issueRow(sum({ rest: 'suspended', pause: pause({ seen: true, canReturn: true }) }), '', NOW)
    assert.match(marked.hint!, /suspensa · espera o contrato · há 3 dias · pode voltar/)
    const waiting = issueRow(sum({ rest: 'suspended', pause: pause(), withYou: 1 }), '', NOW)
    assert.match(waiting.hint!, /ana suspendeu: espera o contrato/)
    assert.equal(waiting.badge, '1')
  })
  test('"hibernadas (N)" and "pode voltar" rows appear only when there is something; opening shows the issues', async () => {
    const hib = sum({ id: 'i_h', title: 'Velha', rest: 'hibernated', pause: pause({ kind: 'hibernated', seen: true }) })
    const back = sum({ id: 'i_b', title: 'Esperou', rest: 'suspended', pause: pause({ seen: true, canReturn: true }) })
    const lists: unknown[] = []
    const picks: { title: string; rows: unknown[] }[] = []
    const host: ChooserHost = {
      list: async (a) => { lists.push(a); const rows = a.pause === 'hibernated' ? [hib] : a.canReturn ? [back] : [back]; return { issues: rows, total: rows.length, counts: { planning: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0, hibernated: a.pause || a.canReturn ? 0 : 2 } },
      create: async () => { throw new Error('no') }, agentOf: () => undefined, groupOf: () => [], ask: async () => undefined, reveal: () => false,
      pickIssue: async (title, rows) => { picks.push({ title, rows: [...rows] }); return 'i_h' }, now: () => NOW,
    }
    const source = issueChooser(host, () => undefined)
    const rows = [...(await source.items(''))]
    assert.deepEqual(rows.map((r) => r.id).filter((id) => id === HIBERNATED_ID || id === RETURN_ID), [RETURN_ID, HIBERNATED_ID])
    assert.equal(rows.find((r) => r.id === HIBERNATED_ID)!.name, hibernatedRow(2, '').name)
    const r = await source.open!(HIBERNATED_ID, { cwd: '' } as never)
    assert.deepEqual(lists.at(-1), { pause: 'hibernated', limit: 50 })
    assert.equal(picks[0]!.title, 'Issues hibernadas')
    assert.match((picks[0]!.rows[0] as { label: string }).label, /^#\d+ Velha$/)
    assert.match((r as { options: { id: string } }).options.id, /i_h/)
  })
})

describe('the form', () => {
  const host = (answers: unknown[]): PauseFlowHost & { titles: string[] } => {
    const titles: string[] = []
    return { titles, pick: async (spec) => { titles.push(spec.title); return answers.shift() as never }, issues: async () => [{ id: 'i_2', label: '#2 Outra' }] }
  }
  test('reason and way back, all optional: "Sem motivo" and "Pronto" ask for nothing', async () => {
    const none = (askPause as (h: PauseFlowHost, k: 'suspended', t: string) => Promise<unknown>)
    let symbol: unknown
    const h = host([])
    h.pick = async (spec) => { if (spec.title.startsWith('Suspender a issue')) { symbol = (spec.items as unknown as { value: unknown }[])[0]!.value; return symbol as never } return 'done' as never }
    assert.deepEqual(await none(h, 'suspended', 'T'), {})
  })
  test('a typed reason, an issue, a date and a phrase', async () => {
    const h = host(['espera o contrato', 'issue', 'i_2', 'date', '2026-12-20', 'phrase', 'quando o cliente responder', 'done'])
    assert.deepEqual(await askPause(h, 'hibernated', 'T'), { reason: 'espera o contrato', back: { issue: 'i_2', date: '2026-12-20', phrase: 'quando o cliente responder' } })
  })
  test('leaving a step cancels; leaving a condition goes back to the menu', async () => {
    assert.equal(await askPause(host([undefined]), 'suspended', 'T'), undefined)
    assert.equal(await askPause(host(['x', undefined]), 'suspended', 'T'), undefined)
    assert.deepEqual(await askPause(host(['x', 'date', undefined, 'done']), 'suspended', 'T'), { reason: 'x' })
  })
  test('a day is a day', () => { assert.deepEqual([dayOf('2026-12-20'), dayOf('amanhã'), dayOf('2026-13-40')], ['2026-12-20', undefined, undefined]) })
})

describe('the tab', () => {
  test('the bar shows the pause and "pode voltar"; the strip its reason, age and Retomar; the way back is a line', async () => {
    const r = await setupActs(paused({ seen: true, canReturn: true, back: { phrase: 'quando o cliente responder' } }))
    assert.ok(barWords(r).includes('suspensa'))
    assert.ok(barWords(r).includes('pode voltar'))
    const strip = r.el.querySelector('.is-strip')!
    assert.equal(strip.hidden, false)
    assert.equal(strip.querySelector('.is-strip-t')!.textContent, 'Suspensa. O dono parou onde estava. espera o contrato · há 3 dias')
    strip.querySelector('[data-resume]')!.fire('click')
    await tick()
    assert.deepEqual(r.daemon.named('resume').map((c) => c.args), [{ issue: ISSUE_ID }])
    const note = r.el.querySelector('.is-pnote')!
    assert.equal(note.hidden, false)
    assert.match(note.textContent ?? '', /volta quando o cliente responder/)
  })
  test('not paused: no pause word, no line', async () => {
    const r = await setupActs(new Scene('a'))
    assert.ok(!barWords(r).some((w) => /suspensa|hibernada|pode voltar/.test(w)))
    assert.equal(r.el.querySelector('.is-strip')!.hidden, true)
    assert.equal(r.el.querySelector('.is-pnote')!.hidden, true)
  })
  test('the rows: not paused offers both and no resume; suspended offers hibernate and resume; closed offers none', async () => {
    const a = open(await setupActs(new Scene('a')))
    assert.ok(a.includes('issues.suspend') && a.includes('issues.hibernate') && !a.includes('issues.resume'))
    const b = open(await setupActs(paused({ seen: true })))
    assert.ok(!b.includes('issues.suspend') && b.includes('issues.hibernate') && b.includes('issues.resume'))
    const c = open(await setupActs(paused({ kind: 'hibernated', seen: true })))
    assert.ok(c.includes('issues.suspend') && !c.includes('issues.hibernate') && c.includes('issues.resume'))
    const closed = new Scene('a'); closed.issue.closedAt = '2026-12-11T10:00:00.000Z'
    const d = open(await setupActs(closed))
    assert.ok(!d.some((id) => /suspend|hibernate|resume/.test(id)))
  })
  test('suspending sends the reason and the way back; leaving the form sends nothing', async () => {
    const r = await setupActs(new Scene('a'))
    r.daemon.handler = (name) => (name === 'list' ? { issues: [] } : { acted: true })
    open(r)
    for (const v of ['preciso do contrato', 'phrase', 'depois do carnaval', 'done']) r.picked.push({ value: v })
    r.menuRow('issues.suspend').run()
    await tick()
    assert.deepEqual(r.daemon.named('suspend').map((c) => c.args), [{ issue: ISSUE_ID, reason: 'preciso do contrato', back: { phrase: 'depois do carnaval' } }])
    const q = await setupActs(new Scene('a'))
    open(q)
    q.menuRow('issues.hibernate').run()
    await tick()
    assert.deepEqual(q.daemon.named('hibernate'), [])
  })
  test('resuming sends resume', async () => {
    const r = await setupActs(paused({ seen: true }))
    open(r)
    r.menuRow('issues.resume').run()
    await tick()
    assert.deepEqual(r.daemon.named('resume').map((c) => c.args), [{ issue: ISSUE_ID }])
  })
  test('opening an issue an agent paused tells the daemon it was seen, once; out of sight it waits for the tab to show', async () => {
    const r = await setupActs(paused(), { visible: false })
    assert.equal(r.daemon.named('seen').length, 0, 'a hidden tab does not ask')
    r.show(true)
    await tick()
    assert.deepEqual(r.daemon.named('seen').map((c) => c.args), [{ issue: ISSUE_ID }])
    r.show(false)
    r.show(true)
    await tick()
    assert.equal(r.daemon.named('seen').length, 1, 'once for this pause')
    const seen = await setupActs(paused({ seen: true }))
    const hers = await setupActs(paused({ by: 'user' }))
    assert.equal(seen.daemon.named('seen').length + hers.daemon.named('seen').length, 0)
  })
})

describe('the issue a pause waits for', () => {
  test('the tab hears its closing only while the pause waits for one and cannot return yet; then it reads again, once', async () => {
    const waits = await setupActs(paused({ seen: true, back: { issue: 'i_needed' } }))
    assert.deepEqual(waits.closing.map((c) => c.issue), ['i_needed'])
    waits.closing[0]!.listener()
    await tick()
    const none = await setupActs(paused({ seen: true, back: { phrase: 'depois' } }))
    assert.deepEqual(none.closing, [], 'a phrase or a date asks nothing of the closings')
    const ready = await setupActs(paused({ seen: true, canReturn: true, back: { issue: 'i_needed' } }))
    assert.deepEqual(ready.closing, [], 'already able to return: nothing to wait for')
    const free = await setupActs(new Scene('a'))
    assert.deepEqual(free.closing, [])
  })
})
