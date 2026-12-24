// The board's tab, its pane rules and its card: what the core draws, what is saved, the words of the states, what a card says.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { ownerRow } from '../../extensions/boards/renderer/panel-view.ts'
import { buildWho, cardView, whenWord } from '../../extensions/boards/renderer/card.ts'
import type { AgentLinkDeps } from '../../extensions/issues/renderer/agent-link.ts'
import { boardIdOf, boardParams, boardPaneId, boardTitle, noticeOf } from '../../extensions/boards/renderer/pane-rules.ts'
import { boardTab, boardTabView } from '../../extensions/boards/renderer/tabs.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

describe('tab', () => {
  test('icon columns, the record\'s name first, the pane\'s title while it is not known, "Quadro" as the last word', () => {
    assert.deepEqual(boardTabView('Velho', 'Novo'), { icon: 'columns', title: 'Novo' })
    assert.equal(boardTabView('Velho', undefined).title, 'Velho')
    assert.equal(boardTabView(undefined, undefined).title, 'Quadro')
  })
  test('describe reads params then the id; the watch is by board; rename begins with the name and commits trimmed', () => {
    const calls: string[] = []
    const tab = boardTab({
      name: (b) => (b === 'b_a' ? 'A' : undefined),
      watch: (b, f) => { calls.push(`watch:${b}`); f(); return { dispose: () => { calls.push('off') } } },
      close: (id) => { calls.push(`close:${id}`) },
      rename: (b, n) => { calls.push(`rename:${b}:${n}`) },
    })
    assert.equal(tab.describe!({ id: 'board:b_a', title: undefined, params: {} }).title, 'A')
    assert.equal(tab.describe!({ id: 'x', title: 'T', params: { boardId: 'b_a' } }).title, 'A')
    tab.onDidChange!('board:b_a', () => {}).dispose()
    tab.close!.run('board:b_a')
    assert.deepEqual(tab.rename!.begin('board:b_a'), { value: 'A', aria: 'Nome do quadro', placeholder: 'Nome do quadro' })
    assert.equal(tab.rename!.begin('board:b_zz'), undefined)
    tab.rename!.commit('board:b_a', '  Outro ')
    assert.deepEqual(calls, ['watch:b_a', 'off', 'close:board:b_a', 'rename:b_a:Outro'])
  })
  test('the pane rules', () => {
    assert.equal(boardIdOf({ boardId: 'b_a' }, 'zzz'), 'b_a')
    assert.equal(boardIdOf(undefined, 'board:b_b'), 'b_b')
    assert.equal(boardIdOf(undefined, 'board:'), undefined)
    assert.equal(boardPaneId('b_a'), 'board:b_a')
    assert.equal(boardPaneId('b_a', 'pad1'), 'board:b_a@pad1', 'another place of the same board')
    assert.equal(boardIdOf(undefined, 'board:b_a@pad1'), 'b_a', 'its tab, rename and close still name the same board')
    assert.equal(boardIdOf(undefined, 'board:@pad1'), undefined)
    assert.deepEqual(boardParams('b_a'), { boardId: 'b_a' })
    assert.equal(boardTitle('  '), 'Quadro')
  })
  test('the states of the reading, in words with cause and next step', () => {
    assert.equal(noticeOf('b', { status: 'ready', offline: false, has: true }), undefined)
    assert.equal(noticeOf('b', { status: 'loading', offline: false, has: false })?.blocks, true)
    assert.equal(noticeOf('b', { status: 'loading', offline: false, has: true }), undefined)
    assert.equal(noticeOf('b', { status: 'gone', offline: false, has: true })?.retry, false)
    const off = noticeOf('b', { status: 'ready', offline: true, has: true })!
    assert.equal(off.blocks, false)
    assert.match(off.text, /pode estar velho/)
    assert.equal(noticeOf('b', { status: 'failed', error: 'arquivo quebrado', offline: false, has: false })?.text, 'arquivo quebrado')
  })
})

describe('card', () => {
  const base: Summary = {
    id: 'i_aaaaaaa', number: 1, title: 'Lentidão', stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana', tags: ['a', 'b', 'c'],
    created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 12, 9, 5).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
  }
  const NOW = new Date(2026, 11, 12, 15).getTime()
  test('what waits for the person, the task under way, the owner, two tags and the day', () => {
    const v = cardView({ ...base, questions: 2, delivered: 1, now: 'medir a troca' }, NOW)
    assert.equal(v.waits, '2 perguntas, 1 entrega')
    assert.deepEqual(v.now, { kind: 'doing', text: 'medir a troca' })
    assert.deepEqual([v.owner, v.tags, v.moreTags, v.when], ['Ana', ['a', 'b'], 1, '09:05'])
    assert.equal(cardView({ ...base, ownerName: undefined }, NOW).owner, 'sem dono')
  })
  test('the owner is a link to the agent\'s tab; the click focuses once and does not open the card', () => {
    const focused: string[] = []
    const links: AgentLinkDeps = { get: (id) => (id === 's_a' ? { alive: true } : undefined), focus: (id) => { focused.push(id); return true } }
    const v = cardView(base, NOW, links)
    assert.deepEqual([v.ownerId, v.ownerLink], ['s_a', 'link'])
    const card = new FNode('article'); let opened = 0
    card.addEventListener('click', () => { opened++ })
    const who = buildWho(v, links) as unknown as FNode
    card.append(who)
    let stopped = 0
    who.fire('click', { stopPropagation: () => { stopped++ } })
    assert.deepEqual(focused, ['s_a'])
    assert.equal(stopped, 1)
    assert.equal(who.title, 'Ana\nClique: ir para a guia · Alt+clique ou botão direito: espiar')
    assert.equal(who.tag, 'button')
  })
  test('an owner that is gone is no link and says so; without the means, or without an owner, the name stays text', () => {
    const links: AgentLinkDeps = { get: () => undefined, focus: () => true }
    const gone = cardView(base, NOW, links)
    assert.equal(gone.ownerLink, 'gone')
    const who = buildWho(gone, links) as unknown as FNode
    assert.equal(who.title, 'não está mais aberto')
    assert.equal(who.getAttribute('tabindex'), null)
    assert.equal(cardView(base, NOW).ownerLink, undefined)
    const plain = buildWho(cardView(base, NOW), undefined) as unknown as FNode
    assert.equal(plain.getAttribute('tabindex'), null)
    assert.equal(cardView({ ...base, owner: undefined, ownerName: undefined }, NOW, links).ownerLink, undefined)
  })
  test('the panel\'s "Quem dirige": the name leads to the tab and stops the click; no owner or no means stays text', () => {
    const focused: string[] = []
    const links: AgentLinkDeps = { get: () => ({ alive: true }), focus: (id) => { focused.push(id); return true } }
    const row = ownerRow({ slot: 's_a', name: 'Ana', by: { doing: 2 } }, links) as unknown as FNode
    const who = row.querySelector('.bd-who')!
    let stopped = 0
    who.fire('click', { stopPropagation: () => { stopped++ } })
    assert.deepEqual([focused, stopped, who.tag, who.title.split('\n')[0]], [['s_a'], 1, 'button', 'Ana'])
    assert.equal((ownerRow({ slot: '', name: 'sem dono', by: {} }, links) as unknown as FNode).querySelector('.bd-who')!.getAttribute('tabindex'), null)
    assert.equal((ownerRow({ slot: 's_a', name: 'Ana', by: {} }) as unknown as FNode).querySelector('.bd-who')!.getAttribute('tabindex'), null)
  })
  test('"Quem dirige": each moment\'s word agrees with its number', () => {
    const said = (n: number): string => (ownerRow({ slot: '', name: 'sem dono', by: { impeded: n } }) as unknown as FNode).querySelector('.bd-dim')!.textContent
    assert.deepEqual([said(1), said(2)], ['1 impedida', '2 impedidas'])
  })
  test('without a task: blocked, or the agent checks a delivery for someone else; closed says no task', () => {
    assert.equal(cardView({ ...base, counts: { ...base.counts, blocked: 2 } }, NOW).now?.kind, 'blocked')
    const c = cardView({ ...base, to: 's_a', toName: 'Ana', delivered: 3 }, NOW)
    assert.deepEqual(c.now, { kind: 'check', text: 'Ana confere 3 entregas' })
    assert.equal(c.waits, undefined, 'an entrega to another is not waiting for the person')
    assert.equal(cardView({ ...base, stage: 'closed', now: 'x' }, NOW).now, undefined)
  })
  test('the day: the hour today, "ontem", then the date', () => {
    assert.equal(whenWord(new Date(2026, 11, 11, 23, 0).toISOString(), NOW).text, 'ontem')
    assert.equal(whenWord(new Date(2026, 10, 3, 8, 0).toISOString(), NOW).text, '3 nov')
    assert.equal(whenWord(new Date(2025, 10, 3, 8, 0).toISOString(), NOW).text, '3 nov 2025')
  })
})
