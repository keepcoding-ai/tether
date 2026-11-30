// The polite-pause menu model (app/renderer/pause-rules.ts), pure.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PauseBatch, PauseEntry, PauseEntryState } from '../../src/daemon/pause.ts'
import { STILL_FINISHING_MS } from '../../src/daemon/pause.ts'
import { derivedLabel } from '../../src/daemon/pause.ts'
import * as rules from '../../app/renderer/pause-rules.ts'
import { pauseAction, buttonTitle, entryLabel, canResume, counter, counterText, entryText, entryTone, hasBatch, orderedEntries, summaryText, toneColor, tierOf, stateLabel, formatElapsed, formatClock, timeline, resolveSelection, followSummary, batchElapsedText, canRemoveEntry, agentPauseState, pausedCount } from '../../app/renderer/pause-rules.ts'

const T0 = '2026-01-01T00:00:00.000Z'
const t0 = Date.parse(T0)
const entry = (slotId: string, state: PauseEntryState, extra: Partial<PauseEntry> = {}): PauseEntry => ({ slotId, kind: 'claude', state, since: T0, history: [{ state, at: T0 }], ...extra })
const batch = (entries: PauseEntry[], state: PauseBatch['state'] = 'pausing'): PauseBatch => ({ v: 1, id: 'b', createdAt: T0, state, entries })

describe('tone and colour', () => {
  test('blue in progress, green stopped, grey queued; never orange', () => {
    assert.equal(entryTone(entry('a', 'preparing')), 'progress')
    assert.equal(entryTone(entry('a', 'stopped-silent')), 'stopped')
    assert.equal(entryTone(entry('a', 'queued')), 'queued')
    assert.equal(toneColor('progress'), 'var(--accent)')
    assert.equal(toneColor('stopped'), 'var(--ok)')
    assert.ok(!toneColor('queued').includes('warn'))
  })
})

describe('counter', () => {
  test('counts stopped over active, ignoring removed', () => {
    const b = batch([entry('a', 'stopped'), entry('b', 'preparing'), entry('c', 'removed'), entry('d', 'stopped-silent')])
    assert.deepEqual(counter(b), { stopped: 2, total: 3 })
    assert.equal(counterText(b), '2/3')
    assert.equal(counterText(null), '')
    assert.equal(counterText(batch([], 'closed')), '')
  })
  test('title and hasBatch', () => {
    assert.equal(hasBatch(null), false)
    assert.equal(hasBatch(batch([], 'closed')), false)
    assert.match(buttonTitle(null), /Pausar/)
    assert.match(buttonTitle(batch([entry('a', 'stopped')], 'paused')), /Pausa pronta/)
  })
})

describe('order', () => {
  test('in progress, then queued, then stopped; stable inside groups', () => {
    const b = batch([entry('s1', 'stopped'), entry('q', 'queued'), entry('p1', 'delivered'), entry('x', 'removed'), entry('p2', 'listening')])
    assert.deepEqual(orderedEntries(b).map(e => e.slotId), ['p1', 'p2', 'q', 's1'])
  })
})

describe('resume', () => {
  test('enabled only when every active agent stopped', () => {
    assert.equal(canResume(batch([entry('a', 'stopped'), entry('b', 'stopped-silent'), entry('c', 'removed')], 'paused')), true)
    assert.equal(canResume(batch([entry('a', 'stopped'), entry('b', 'preparing')])), false)
    assert.equal(canResume(batch([entry('a', 'stopped'), entry('b', 'queued')])), false)
    assert.equal(canResume(batch([])), false)
    assert.equal(canResume(batch([entry('a', 'stopped')], 'resuming')), false)
    assert.equal(canResume(null), false)
  })
})

describe('text', () => {
  test('phrase while in progress, note when stopped, else the label; still finishing after 5 min', () => {
    assert.equal(entryText(entry('a', 'preparing', { phrase: 'Terminando o teste' }), t0), 'Terminando o teste')
    assert.equal(entryText(entry('a', 'stopped', { note: 'Parei no passo 3' }), t0), 'Parei no passo 3')
    assert.equal(entryText(entry('a', 'queued'), t0), 'Na fila')
    assert.equal(entryText(entry('a', 'delivered'), t0 + STILL_FINISHING_MS), 'Ainda finalizando')
  })
  test('summary', () => {
    assert.match(summaryText(batch([entry('a', 'stopped'), entry('b', 'stopped')], 'paused'), t0), /Os 2 agentes pararam/)
    assert.match(summaryText(batch([entry('a', 'stopped'), entry('b', 'delivered')]), t0 + STILL_FINISHING_MS), /1 de 2 pararam.*1 ainda finalizando/)
  })
})

describe('resume-skipped is out of the pause', () => {
  const NOTE = 'linha 1\n' + 'x'.repeat(900) + '\nfim'
  const skipped = (id: string, extra: Partial<PauseEntry> = {}): PauseEntry => entry(id, 'resume-skipped', { note: NOTE, skipReason: 'Retome na própria guia', ...extra })

  test('the row says the reason, whatever it is, and that it is not in the pause', () => {
    assert.equal(entryText(skipped('a'), t0), 'Retome na própria guia. Não está mais na pausa.')
    assert.equal(entryText(skipped('a', { skipReason: 'o agente está ocupado com outro turno' }), t0), 'o agente está ocupado com outro turno. Não está mais na pausa.')
    assert.equal(entryText(skipped('a', { skipReason: 'Está dormindo. Acorde na própria guia.' }), t0), 'Está dormindo. Acorde na própria guia. Não está mais na pausa.')
    assert.equal(entryText(skipped('a', { skipReason: 'Aviso entregue. Não deu para confirmar se voltou: veja a guia.' }), t0), 'Aviso entregue. Não deu para confirmar se voltou: veja a guia. Não está mais na pausa.')
    assert.equal(entryText(skipped('a', { skipReason: 'Não deu para confirmar se o aviso foi entregue: veja a guia.' }), t0), 'Não deu para confirmar se o aviso foi entregue: veja a guia. Não está mais na pausa.')
    for (const odd of ['motivo.', 'motivo:', 'motivo. ', 'motivo ...', 'motivo: .']) assert.equal(entryText(skipped('a', { skipReason: odd }), t0), 'motivo. Não está mais na pausa.', odd)
    assert.equal(entryTone(skipped('a')), 'gone', 'never the tone of a stopped one')
  })

  test('without a note it says so after the reason, which stays', () => {
    const bare = entry('a', 'resume-skipped', { skipReason: 'Retome na própria guia' })
    assert.equal(rules.noteText(bare), 'Sem nota registrada. Veja a conversa na guia.')
    assert.equal(rules.noteText(skipped('a')), NOTE)
    assert.equal(entryText(bare, t0), 'Retome na própria guia. Não está mais na pausa. Sem nota registrada. Veja a conversa na guia.')
    assert.equal(entryText(entry('a', 'resume-skipped'), t0), 'Não retomado. Não está mais na pausa. Sem nota registrada. Veja a conversa na guia.')
  })

  test('each entry is in one block only, the same for the popup and the menu, and those that left show when alone', () => {
    const ids = (b: PauseBatch | null): string[][] => { const x = rules.pauseBlocks(b); return [x.inPause.map(e => e.slotId), x.left.map(e => e.slotId)] }
    assert.deepEqual(ids(batch([skipped('a'), entry('b', 'stopped'), entry('r', 'resumed'), entry('x', 'removed'), skipped('c')], 'paused')), [['b', 'r'], ['a', 'c']])
    assert.deepEqual(ids(batch([skipped('a'), entry('r', 'resumed'), entry('x', 'removed')], 'paused')), [[], ['a']])
    assert.deepEqual(ids(batch([entry('b', 'preparing')])), [['b'], []])
    assert.deepEqual(ids(batch([skipped('a')], 'closed')), [[], []])
    assert.deepEqual(ids(null), [[], []])
  })

  test('the button that closes the list does not speak of notes when there is none', () => {
    assert.deepEqual(rules.closeLeft(batch([skipped('a'), entry('b', 'resume-skipped')], 'paused')), { label: 'Fechar as notas', title: 'Tirar estas notas da tela: nenhuma sessão está na pausa' })
    assert.deepEqual(rules.closeLeft(batch([entry('b', 'resume-skipped'), entry('r', 'resumed', { note: 'n' })], 'paused')), { label: 'Fechar a lista', title: 'Tirar esta lista da tela: nenhuma sessão está na pausa' })
  })

  test('beside a stopped one: only the stopped one counts and can be resumed; the note stays whole', () => {
    const b = batch([skipped('a'), entry('b', 'stopped')], 'paused')
    assert.deepEqual(counter(b), { stopped: 1, total: 1 })
    assert.equal(counterText(b), '1/1')
    assert.equal(hasBatch(b), true)
    assert.equal(canResume(b), true)
    assert.equal(followSummary(b), '1 de 1 já parou')
    assert.match(summaryText(b, t0), /^O agente parou\. Pronto para retomar/)
    assert.deepEqual(orderedEntries(b).map(e => e.slotId), ['b', 'a'], 'still listed, last')
    assert.equal(orderedEntries(b)[1]!.note, NOTE)
  })

  test('alone: no pause on the icon, nothing to resume, and the summary fits every reason', () => {
    const one = batch([skipped('a'), entry('r', 'resumed'), entry('x', 'removed')], 'paused')
    assert.equal(hasBatch(one), false)
    assert.equal(counterText(one), '')
    assert.equal(canResume(one), false)
    assert.equal(summaryText(one, t0), '1 agente saiu da pausa: veja a guia.')
    assert.equal(followSummary(one), '1 agente saiu da pausa: veja a guia')
    const two = batch([skipped('a'), skipped('b')], 'paused')
    assert.deepEqual(counter(two), { stopped: 0, total: 0 })
    assert.equal(summaryText(two, t0), '2 agentes saíram da pausa: veja cada guia.')
    for (const t of [summaryText(one, t0), summaryText(two, t0)]) assert.doesNotMatch(t, /retom/i, 'it never says to resume one that may be back')
    assert.equal(orderedEntries(two)[0]!.note, NOTE)
    assert.equal(pauseAction([{ turn: 'busy' }], two).enabled, true, 'a new pause may start')
  })
})

describe('what a new pause would throw away', () => {
  const left = (id: string, note?: string, since = T0): PauseEntry => entry(id, 'resume-skipped', { since, skipReason: 'Retome na própria guia', ...(note ? { note } : {}) })
  /** A slot a pause without a list takes: an agent mid-turn with a process. */
  const busy = (slotId: string, extra: Partial<rules.PauseCandidate> = {}): rules.PauseCandidate => ({ slotId, kind: 'claude', status: 'running', turn: 'busy', pid: 7, ...extra })
  const idle = (slotId: string): rules.PauseCandidate => busy(slotId, { turn: undefined })
  const loss = (b: PauseBatch | null, ...slots: rules.PauseCandidate[]) => { const l = rules.pauseStartLoss(b, slots); return [l.notes, l.bare, l.upTo] }

  test('only those that left: the batch is replaced and all of them go, when the pause takes someone', () => {
    const b = batch([left('a', 'n'), left('b'), left('c', 'n'), entry('r', 'resumed', { note: 'n' })], 'paused')
    assert.deepEqual(loss(b, busy('z'), idle('a')), [2, 1, false])
    assert.deepEqual(loss(b, busy('a')), [2, 1, false])
    assert.deepEqual(loss(b, idle('z')), [0, 0, false], 'nobody to pause: refused, and nothing goes')
    assert.deepEqual(loss(b, busy('z', { kind: 'shell' }), busy('y', { want: 'asleep' }), busy('x', { want: 'suspended' }), busy('w', { status: 'exited', pid: undefined })), [0, 0, false])
  })

  test('beside others in the pause: only the ones it would take again', () => {
    const b = batch([left('a', 'n'), left('b'), left('c', 'n'), entry('p', 'stopped', { note: 'n' })], 'paused')
    assert.deepEqual(loss(b, busy('a'), busy('b'), idle('c'), busy('z')), [1, 1, false])
    assert.deepEqual(loss(b, busy('z'), busy('p'), idle('a')), [0, 0, false])
    assert.deepEqual(loss(b, busy('a', { want: 'asleep' }), busy('b', { kind: 'shell' })), [0, 0, false])
  })

  test('in doubt about the process it counts them, as "up to"', () => {
    const mixed = batch([left('a', 'n'), left('b', 'n'), entry('p', 'stopped')], 'paused')
    assert.deepEqual(loss(mixed, busy('a', { pid: undefined }), busy('b')), [2, 0, true])
    assert.deepEqual(loss(mixed, busy('a', { pid: undefined, status: 'starting' })), [1, 0, true])
    const only = batch([left('a', 'n'), left('b')], 'paused')
    assert.deepEqual(loss(only, busy('z', { pid: undefined })), [1, 1, true])
    assert.deepEqual(loss(only, busy('z', { pid: undefined }), busy('y')), [1, 1, false], 'another one is certain')
  })

  test('no pause, or nothing left of it: nothing goes', () => {
    for (const b of [null, batch([left('a', 'n')], 'closed'), batch([entry('p', 'stopped', { note: 'n' })], 'paused')]) assert.deepEqual(loss(b, busy('a'), busy('z')), [0, 0, false])
  })

  test('the text says what goes: notes, warnings without a note, or both, exact or up to', () => {
    const text = (notes: number, bare: number, upTo = false): string => rules.lossText({ notes, bare, upTo, keys: [] })
    assert.equal(text(0, 0), '')
    assert.equal(text(1, 0), 'Descarta 1 nota da lista de quem saiu da pausa.')
    assert.equal(text(3, 0), 'Descarta 3 notas da lista de quem saiu da pausa.')
    assert.equal(text(0, 1), 'Descarta 1 aviso sem nota da lista de quem saiu da pausa.')
    assert.equal(text(2, 2), 'Descarta 2 notas e 2 avisos sem nota da lista de quem saiu da pausa.')
    assert.equal(text(2, 1, true), 'Descarta até 2 notas e 1 aviso sem nota da lista de quem saiu da pausa.')
  })

  test('before asking: it starts only if nothing beyond what was said would go', () => {
    const b = batch([left('a', 'n'), left('b', 'n'), entry('p', 'stopped')], 'paused')
    const said = rules.pauseStartLoss(b, [busy('a')])
    assert.deepEqual(rules.pauseFirstStep('pause-first', said, said), { act: 'start' })
    assert.deepEqual(rules.pauseFirstStep('pause-first', said, rules.pauseStartLoss(b, [])), { act: 'start' }, 'less than was said')
    const more = rules.pauseFirstStep('pause-first', said, rules.pauseStartLoss(b, [busy('a'), busy('b')]))
    assert.deepEqual([more.act, more.slotId], ['show', 'b'])
    assert.match(more.notice!, /^A pausa não foi pedida/)
    assert.equal(rules.pauseFirstStep('pause-first', said, rules.pauseStartLoss(b, [busy('b')])).act, 'show', 'as many, but another one')
    assert.equal(rules.pauseFirstStep('pause-first', rules.pauseStartLoss(null, []), said).act, 'show', 'nothing had been said')
    const again = batch([left('a', 'other', new Date(t0 + 1000).toISOString()), entry('p', 'stopped')], 'paused')
    assert.equal(rules.pauseFirstStep('pause-first', said, rules.pauseStartLoss(again, [busy('a')])).act, 'show', 'another note of the same pane')
    assert.deepEqual(rules.pauseFirstStep('see-first', said, said), { act: 'show', slotId: 'a' }, 'to see first never starts it')
  })
})

describe('label parity', () => {
  test('the renderer mirror matches derivedLabel for every state, before and after 5 minutes', () => {
    const states: PauseEntryState[] = ['queued', 'listening', 'delivered', 'preparing', 'stopped', 'stopped-silent', 'removed', 'resumed', 'resume-skipped']
    for (const s of states) for (const dt of [0, STILL_FINISHING_MS]) assert.equal(entryLabel(entry('a', s), t0 + dt), derivedLabel(entry('a', s), t0 + dt))
  })
})

describe('label parity, new labels', () => {
  test('the mirror follows derivedLabel precedence for the interrupt, with-user, background and more-time notes', () => {
    const more = { minutes: 5, at: T0 }
    const cases: PauseEntry[] = [
      entry('a', 'stopped-silent', { interruptedAt: T0 }),
      entry('a', 'stopped', { interruptedAt: T0 }),
      entry('a', 'preparing', { withUser: true }),
      entry('a', 'preparing', { withUser: true, background: 2, more }),
      entry('a', 'delivered', { background: 2, more }),
      entry('a', 'delivered', { background: 0, more }),
      entry('a', 'listening', { more }),
      entry('a', 'queued', { withUser: true, more }),
      entry('a', 'stopped', { withUser: true, background: 1, more }),
    ]
    for (const e of cases) for (const dt of [0, STILL_FINISHING_MS]) assert.equal(entryLabel(e, t0 + dt), derivedLabel(e, t0 + dt), `${e.state} ${JSON.stringify(e)}`)
    assert.equal(entryLabel(cases[0]!, t0), 'Interrompido no prazo')
    assert.equal(entryLabel(cases[2]!, t0), 'Com você')
    assert.equal(entryLabel(cases[4]!, t0), 'Fechando agentes de fundo')
    assert.equal(entryLabel(cases[6]!, t0), 'Pediu mais tempo')
  })
})

describe('agentPauseState and pausedCount', () => {
  const st = (e: PauseEntry | undefined, state: PauseBatch['state'] = 'pausing') => agentPauseState(e ? batch([e], state) : batch([], state), 'a', t0)
  test('none: no batch, closed batch, no entry, and entries out of the pause', () => {
    assert.deepEqual(agentPauseState(null, 'a', t0), { kind: 'none', label: '' })
    assert.deepEqual(agentPauseState(undefined, 'a', t0), { kind: 'none', label: '' })
    assert.deepEqual(st(entry('a', 'preparing'), 'closed'), { kind: 'none', label: '' })
    assert.deepEqual(st(undefined), { kind: 'none', label: '' })
    for (const s of ['removed', 'resumed', 'resume-skipped'] as const) assert.deepEqual(st(entry('a', s)), { kind: 'none', label: '' }, s)
  })
  test('waking wins over everything else', () => {
    const r = st(entry('a', 'stopped', { wakingAt: T0, releasedAt: T0, note: 'n' } as Partial<PauseEntry>))
    assert.equal(r.kind, 'waking')
    assert.equal(r.label, 'acordando…')
    assert.equal(r.note, 'n')
  })
  test('asleep: stopped or stopped-silent with releasedAt', () => {
    for (const s of ['stopped', 'stopped-silent'] as const) assert.deepEqual(st(entry('a', s, { releasedAt: T0 })), { kind: 'asleep', label: 'dormindo' })
  })
  test('stopped: without releasedAt, carrying the note', () => {
    assert.deepEqual(st(entry('a', 'stopped-silent')), { kind: 'stopped', label: 'parado' })
    assert.deepEqual(st(entry('a', 'stopped', { note: 'Parei no passo 3' })), { kind: 'stopped', label: 'parado', note: 'Parei no passo 3' })
  })
  test('asked-more: live with an unanswered extension', () => {
    const r = st(entry('a', 'preparing', { deadlineAt: T0, more: { minutes: 7, reason: 'testes', at: T0 } }))
    assert.deepEqual(r, { kind: 'asked-more', label: 'parando… pediu mais 7 min', deadlineAt: T0, moreMinutes: 7, moreReason: 'testes' })
  })
  test('stopping: live, plain or with an answered extension; queued counts as live', () => {
    assert.deepEqual(st(entry('a', 'queued')), { kind: 'stopping', label: 'parando…' })
    assert.deepEqual(st(entry('a', 'delivered', { deadlineAt: T0 })), { kind: 'stopping', label: 'parando…', deadlineAt: T0 })
    const answered = { minutes: 5, at: T0, answer: 'accepted' } as unknown as PauseEntry['more']
    assert.deepEqual(st(entry('a', 'listening', { more: answered })), { kind: 'stopping', label: 'parando…', moreMinutes: 5, moreAnswer: 'accepted' })
  })
  test('pausedCount counts entries whose kind is not none', () => {
    const b = batch([entry('a', 'preparing'), entry('b', 'stopped'), entry('c', 'removed'), entry('d', 'resumed'), entry('e', 'queued')])
    assert.equal(pausedCount(b), 3)
    assert.equal(pausedCount(batch([entry('a', 'stopped')], 'closed')), 0)
    assert.equal(pausedCount(null), 0)
  })
})

describe('a stop that is not confirmed', () => {
  const NO_NOTE = 'Sem nota registrada. Veja a conversa na guia.'
  const TURN_NOTE = 'Não deu para confirmar: a nota chegou, mas o fim do turno ainda não'
  const TURN_START = 'Não deu para confirmar: o agente voltou a trabalhar e o fim do turno ainda não chegou'
  const BACKGROUND = 'Não deu para confirmar: não dá para saber se ainda há agentes ou comandos de fundo'
  const INTERRUPTED = 'Não deu para confirmar: a interrupção foi enviada, mas a parada não foi confirmada'
  const EXIT = 'Não deu para confirmar: o tether não viu o processo desta guia terminar'
  const unsure = (id: string, reason: string, extra: Record<string, unknown> = {}): PauseEntry =>
    entry(id, extra.note === undefined ? 'stopped-silent' : 'stopped', { unconfirmed: reason, ...extra } as Partial<PauseEntry>)
  const cases: [PauseEntry, string][] = [
    [unsure('a', 'turn', { note: 'passo 3' }), TURN_NOTE],
    [unsure('a', 'turn'), TURN_START],
    [unsure('a', 'background'), BACKGROUND],
    [unsure('a', 'interrupted', { interruptedAt: T0 }), INTERRUPTED],
    [unsure('a', 'exit'), EXIT],
    [unsure('a', 'motivo-de-amanha'), 'Não deu para confirmar'],
    [unsure('a', 'toString', { interruptedAt: T0 }), 'Não deu para confirmar'],
  ]

  test('the label says why, the same on the screen, in the timeline and in the CLI; an unknown reason is never a stop', () => {
    for (const [e, text] of cases) {
      assert.equal(entryLabel(e, t0), text)
      assert.equal(derivedLabel(e, t0), text)
      assert.equal(timeline(e, t0).at(-1)!.label, text)
      assert.notEqual(timeline(e, t0).at(-1)!.tone, 'stopped')
      assert.notEqual(entryTone(e), 'stopped')
      assert.notEqual(entryTone(e), 'progress')
      assert.ok(!toneColor(entryTone(e)).includes('--ok'))
    }
    const moved = unsure('a', 'turn', { note: 'n', history: [{ state: 'listening', at: T0 }, { state: 'stopped-silent', at: T0 }, { state: 'stopped', at: T0 }] })
    assert.deepEqual(timeline(moved, t0).map(i => [i.label, i.tone === 'stopped']), [['Pedido enviado', false], ['Não deu para confirmar', false], [TURN_NOTE, false]])
  })

  test('the line shows the state and, apart from it, the note or that there is none', () => {
    for (const [e, text] of cases) assert.equal(entryText(e, t0), `${text}. ${e.note ?? NO_NOTE}`)
    assert.equal(entryText(entry('a', 'stopped-silent'), t0), `Parou. ${NO_NOTE}`)
    assert.equal(entryText(entry('a', 'stopped'), t0), `Parou. ${NO_NOTE}`)
    assert.equal(entryText(entry('a', 'stopped', { note: 'passo 3' }), t0), 'passo 3')
    assert.equal(entryText(entry('a', 'stopped-silent', { note: 'antiga' }), t0), 'Parou. antiga')
    assert.equal(entryLabel(entry('a', 'stopped-silent'), t0), 'Parou')
  })

  test('it is in the total but not among the stopped, never all or ready, and Retomar is still offered', () => {
    for (const [e] of cases) {
      const one = batch([e], 'paused')
      assert.deepEqual(counter(one), { stopped: 0, total: 1 })
      assert.equal(counterText(one), '0/1')
      assert.equal(canResume(one), true)
      assert.equal(summaryText(one, t0), 'Não deu para confirmar se o agente parou.')
      assert.equal(followSummary(one), '0 de 1 já parou · não deu para confirmar 1')
      assert.equal(buttonTitle(one), 'Pausa: não deu para confirmar se o agente parou')
      const three = batch([entry('b', 'stopped'), e, { ...e, slotId: 'c' }], 'paused')
      assert.deepEqual(counter(three), { stopped: 1, total: 3 })
      assert.equal(canResume(three), true)
      assert.equal(summaryText(three, t0), '1 de 3 pararam. Não deu para confirmar 2.')
      assert.equal(followSummary(three), '1 de 3 já pararam · não deu para confirmar 2')
      assert.equal(buttonTitle(three), 'Pausa: 1 de 3 pararam; não deu para confirmar 2')
      for (const t of [summaryText(three, t0), followSummary(three), buttonTitle(three)]) assert.doesNotMatch(t, /[Pp]ront|agentes pararam|agente parou\./)
      const going = batch([entry('b', 'stopped'), e, entry('c', 'delivered')])
      assert.equal(canResume(going), false)
      assert.equal(summaryText(going, t0), '1 de 3 pararam, não deu para confirmar 1, os outros estão terminando o passo')
      assert.equal(buttonTitle(going), 'Pausa em andamento: 1 de 3 pararam; não deu para confirmar 1')
    }
  })

  test('agentPauseState has its own kind for it, before asleep; waking still wins', () => {
    for (const [e, text] of cases) {
      const st = agentPauseState(batch([{ ...e, releasedAt: T0 }], 'paused'), 'a', t0)
      assert.deepEqual([st.kind, st.label, st.note], ['unconfirmed', text, e.note])
      assert.equal(agentPauseState(batch([{ ...e, wakingAt: T0 }]), 'a', t0).kind, 'waking')
      assert.equal(pausedCount(batch([e])), 1)
    }
  })
})

describe('management popup rules', () => {
  test('tierOf: 767 phone, 768 narrow, 1279 narrow, 1280 desktop, 2559 desktop, 2560 wide', () => {
    assert.deepEqual([320, 767, 768, 1279, 1280, 2559, 2560, 3840].map(tierOf), ['phone', 'phone', 'narrow', 'narrow', 'desktop', 'desktop', 'wide', 'wide'])
  })
  test('formatElapsed: seconds, minutes, hours, days; negative and NaN read as zero', () => {
    assert.equal(formatElapsed(0), '0 s')
    assert.equal(formatElapsed(999), '0 s')
    assert.equal(formatElapsed(12_000), '12 s')
    assert.equal(formatElapsed(59_999), '59 s')
    assert.equal(formatElapsed(60_000), '1 min 00 s')
    assert.equal(formatElapsed(185_000), '3 min 05 s')
    assert.equal(formatElapsed(3_600_000), '1 h 00 min')
    assert.equal(formatElapsed(3_900_000), '1 h 05 min')
    assert.equal(formatElapsed(86_400_000 + 3 * 3_600_000), '1 d 03 h')
    assert.equal(formatElapsed(-5000), '0 s')
    assert.equal(formatElapsed(Number.NaN), '0 s')
  })
  test('formatClock is the local wall clock, empty when invalid', () => {
    assert.equal(formatClock(new Date(2026, 0, 1, 9, 5, 7).toISOString()), '09:05:07')
    assert.equal(formatClock('nope'), '')
  })
  test('stateLabel matches the label of a fresh entry in each state', () => {
    for (const s of ['queued', 'listening', 'delivered', 'preparing', 'stopped', 'stopped-silent', 'removed', 'resumed', 'resume-skipped'] as const) {
      assert.equal(stateLabel(s), entryLabel(entry('a', s), t0), s)
    }
  })
  test('timeline: durations to the next state, the last one runs to now, spans read in Portuguese', () => {
    const at = (s: number): string => new Date(t0 + s * 1000).toISOString()
    const e = entry('a', 'preparing', {
      since: at(70),
      history: [{ state: 'listening', at: at(0) }, { state: 'delivered', at: at(0.4) }, { state: 'preparing', at: at(70) }],
    })
    const tl = timeline(e, t0 + 135_000)
    assert.deepEqual(tl.map(i => i.state), ['listening', 'delivered', 'preparing'])
    assert.deepEqual(tl.map(i => i.current), [false, false, true])
    assert.equal(tl[0]!.spanText, 'durou menos de 1 s')
    assert.equal(tl[1]!.spanText, 'durou 1 min 09 s')
    assert.equal(tl[2]!.spanText, 'há 1 min 05 s')
    assert.deepEqual(tl.map(i => i.tone), ['progress', 'progress', 'progress'])
    assert.equal(tl[0]!.label, 'Pedido enviado')
  })
  test('timeline: the current label follows the clock ("Ainda finalizando"), and an empty history is rebuilt', () => {
    const e = entry('a', 'preparing', { history: [] })
    const tl = timeline(e, t0 + STILL_FINISHING_MS + 1000)
    assert.equal(tl.length, 1)
    assert.equal(tl[0]!.label, 'Ainda finalizando')
    assert.equal(tl[0]!.state, 'preparing')
  })
  test('timeline: a stopped entry is green and its last span counts since it stopped', () => {
    const e = entry('a', 'stopped', { history: [{ state: 'preparing', at: T0 }, { state: 'stopped', at: new Date(t0 + 30_000).toISOString() }], since: new Date(t0 + 30_000).toISOString() })
    const tl = timeline(e, t0 + 90_000)
    assert.equal(tl[1]!.tone, 'stopped')
    assert.equal(tl[1]!.spanText, 'há 1 min 00 s')
  })
  test('resolveSelection keeps the chosen entry while it is in the pause, else the first row', () => {
    const b = batch([entry('a', 'stopped'), entry('b', 'preparing'), entry('c', 'removed')])
    assert.equal(resolveSelection(b, 'a'), 'a')
    assert.equal(resolveSelection(b, 'c'), 'b') // removed: falls to the first row (in progress first)
    assert.equal(resolveSelection(b, undefined), 'b')
    assert.equal(resolveSelection(null, 'a'), undefined)
    assert.equal(resolveSelection(batch([]), 'a'), undefined)
  })
  test('followSummary and batchElapsedText', () => {
    assert.equal(followSummary(batch([entry('a', 'stopped'), entry('b', 'preparing'), entry('c', 'queued')])), '1 de 3 já pararam')
    assert.equal(followSummary(batch([entry('a', 'stopped')])), '1 de 1 já parou')
    assert.equal(followSummary(batch([entry('a', 'stopped')], 'resuming')), 'Retomando os agentes, um passo de cada vez')
    assert.equal(followSummary(batch([])), 'Ninguém na pausa')
    assert.equal(followSummary(null), 'Nenhuma pausa em andamento')
    assert.equal(batchElapsedText(batch([]), t0 + 252_000), 'Pausa há 4 min 12 s')
  })
  test('canRemoveEntry: not while resuming, not once resumed', () => {
    assert.equal(canRemoveEntry(batch([]), entry('a', 'preparing')), true)
    assert.equal(canRemoveEntry(batch([], 'resuming'), entry('a', 'stopped')), false)
    assert.equal(canRemoveEntry(batch([]), entry('a', 'resumed')), false)
  })
})

describe('pauseAction', () => {
  test('counts busy slots; none disables the button', () => {
    assert.deepEqual(pauseAction([{ turn: 'busy' }, { turn: 'idle' }, {}, { turn: 'busy' }], null), { label: 'Pedir pausa aos 2 em andamento', n: 2, enabled: true })
    assert.deepEqual(pauseAction([{ turn: 'idle' }], null), { label: 'Ninguém em andamento agora', n: 0, enabled: false })
  })
  test('with a batch it is not offered', () => {
    assert.equal(pauseAction([{ turn: 'busy' }], batch([entry('a', 'preparing')])).enabled, false)
  })
})
