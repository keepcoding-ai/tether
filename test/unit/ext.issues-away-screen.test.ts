// What stayed on another machine, on every screen that shows an issue: its tab and menus, the pad, a tab's own pad, the board and the
// phone. Each thing is said by its name and where it is not, and nothing offers to open, tell or clean it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode, setupActs, tick } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { propsOf, emptyOf } from '../../extensions/issues/renderer/view-rules.ts'
import { chipView } from '../../extensions/issues/renderer/flip-rules.ts'
import { issueQuote } from '../../extensions/issues/renderer/channel-rules.ts'
import { headingOf } from '../../extensions/issues/renderer/menu-groups.ts'
import { chipName, groupsOf, passes } from '../../extensions/issues/renderer/pad-rules.ts'
import { applies, doneWords, oneWords } from '../../extensions/issues/renderer/pad-batch-rules.ts'
import { bindRow, createRow, type RowEnv } from '../../extensions/issues/renderer/pad-rows.ts'
import { cardView } from '../../extensions/boards/renderer/card.ts'
import { groupsOf as boardGroups, panelOf } from '../../extensions/boards/view-rules.ts'
import { handSay, splitHand } from '../../extensions/boards/hand-rules.ts'
import { planClose, planOwner } from '../../extensions/boards/many-rules.ts'
import { resultBody, type ResultSource } from '../../src/remote/projection.ts'
import { issuePageOf } from '../../remote/web/src/items-rules.ts'

const NOW = Date.parse('2026-12-12T14:00:00Z')
const AWAY = { owner: true, to: true, channel: 'obra', desk: 'Site', used: 2 } as const
const sum = (o: Partial<Summary> = {}): Summary => ({
  id: 'i_aaaaaaa', number: 7, title: 'Viaja', stage: 'doing', owner: 'a1', ownerName: 'Ana', to: 'b1', toName: 'Bia', openedBy: 'a1', openedByName: 'Ana', tags: [],
  created: '2026-12-12T10:00:00.000Z', updated: '2026-12-12T13:00:00.000Z', withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const away = sum({ channel: 'c_obra', away: AWAY })

/** The scene of an issue whose things are all of another machine. */
class AwayScene extends Scene {
  override document() {
    const d = super.document()
    return { ...d, summary: { ...d.summary, channel: 'c_obra', away: { owner: true as const, channel: 'obra', desk: 'Site', used: 2 } } }
  }
}

describe('the issue\'s tab', () => {
  test('the properties: a name and where it is not', () => {
    const word = (k: string) => { const v = propsOf(away).find((p) => p.key === k)?.value; return v && 'word' in v ? v.word : undefined }
    assert.deepEqual(['channel', 'desk', 'used'].map(word), ['#obra, não existe nesta máquina', 'Site, não existe nesta máquina', '2 coisas em uso em outra máquina'])
    assert.equal(emptyOf(away).line, 'Quem dirige: Ana, não está nesta máquina.')
    assert.equal(headingOf(away), 'Dono: Ana, não está nesta máquina · para Bia, não está nesta máquina')
    assert.deepEqual([issueQuote(sum()).card?.to, issueQuote(away).card?.to], ['a1', undefined], 'a message is not addressed to a pane that is not here')
    assert.equal(chipView({ view: 'channel' }, away, []), 'issue')
  })

  test('drawn: the owner is words with nothing to click, the channel opens its menu and goes nowhere', async () => {
    const r = await setupActs(new AwayScene('a'))
    const owner = r.el.all().find((n: FNode) => n.classList.contains('is-away'))
    assert.ok(owner, 'the owner is drawn')
    assert.match(owner.textContent, /^Ana.*, não está nesta máquina$/i)
    assert.equal(owner.querySelectorAll('button').length, 0)
    const chan = r.el.all().find((n: FNode) => n.classList.contains('is-chan'))
    assert.ok(chan)
    assert.equal(chan.textContent, '#obra, não existe nesta máquina')
    assert.deepEqual([chan.dataset.pvChan, chan.dataset.pvMenu], [undefined, '1'])
  })

  test('the activity: an author of another machine says so, and is no link', async () => {
    const r = await setupActs(new Scene('a'), { host: { agentLinks: { get: () => undefined, focus: () => false } } })
    const line = { at: '2026-12-12T10:00:00.000Z', by: 'z1', byName: 'Zeca', act: 'set', text: 'mudou', n: 1 }
    r.daemon.handler = (name) => (name === 'activity' ? [{ ...line, away: true }, line] : { acted: true })
    r.el.querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 })
    r.menuRow('issues.activity').run()
    await tick(); await tick()
    assert.deepEqual(r.el.querySelectorAll('.is-al-b').map((b) => b.title), ['não está nesta máquina', 'não está mais aberto'])
  })

  test('the owner is changed here, also to the pane that has the same id by chance', async () => {
    const r = await setupActs(new AwayScene('a'))
    r.daemon.handler = () => ({ acted: true })
    r.el.querySelector('.is-more')!.fire('click', { clientX: 1, clientY: 1 })
    assert.ok(r.menuIds().includes('issues.desk-out'), 'the desk that is not here can be taken out')
    r.picked.push({ value: (await import('./issues-screen-fixture.ts')).ANA.id })
    r.menuRow('issues.owner').run()
    await tick(); await tick()
    const items = r.picks[0]!.items as { label: string; detail?: string }[]
    assert.ok(items.some((i) => i.detail === 'atual, não está nesta máquina'), JSON.stringify(items))
    assert.equal(r.daemon.named('set').length, 1)
  })
})

describe('the pad', () => {
  const names = { desk: (d: string | undefined) => (d === 'd1' ? 'Obra' : '') }
  test('grouped and filtered by desk, one of another machine stands apart from "fora de mesa"', () => {
    const items = [away, sum({ id: 'i_b', desk: 'd1' }), sum({ id: 'i_c' })]
    const by = groupsOf('desk', items, NOW, names)
    assert.deepEqual(new Set(by.map((g) => g.title)), new Set(['Site, não existe nesta máquina', 'Obra', 'fora de mesa']))
    const key = by.find((g) => g.title.startsWith('Site'))!.key
    const env = { ...names, owner: (x: string) => x }
    assert.equal(chipName({ k: 'desk', v: key }, env), 'Site, não existe nesta máquina')
    assert.deepEqual(items.filter((s) => passes(s, [], [{ k: 'desk', v: '' }], names)).map((s) => s.id), ['i_c'])
    assert.equal(groupsOf('owner', [away], NOW, names)[0]!.title, 'Ana, não está nesta máquina')
  })

  test('a row says the owner in words and asks no identity for it', () => {
    let asked = 0
    const env: RowEnv = {
      summary: () => away, now: () => NOW, terms: () => [], loose: () => false, chip: () => { asked++; return { key: 'x', build: () => undefined } }, tabOpen: () => false,
      picked: () => false, groupPicked: () => false, box: () => undefined, linkify: (t) => document.createTextNode(t),
    }
    const row = createRow('issue')
    bindRow(row, { kind: 'issue', id: away.id, key: away.id } as never, env)
    assert.match((row as unknown as FNode).textContent, /Ana, não está nesta máquina/)
    assert.equal(asked, 0)
  })

  test('taken out of its desk and closed with the words of what stays there', () => {
    assert.equal(applies('desk', away, ''), true)
    assert.equal(applies('desk', sum(), ''), false)
    assert.equal(oneWords('close', 'Viaja', { usedAway: 2 }), '“Viaja” fechada; 2 coisas ficaram em uso em outra máquina')
    assert.equal(doneWords('close', 3, 1), '3 fechadas; 1 coisa ficou em uso em outra máquina')
  })
})

describe('the board', () => {
  test('the card, the groups and the panel: words, and no agent to open', () => {
    const v = cardView(away, NOW)
    assert.equal(v.owner, 'Ana, não está nesta máquina')
    assert.deepEqual(boardGroups([away], 'desk', NOW, () => 'x').map((g) => g.label), ['Site, não existe nesta máquina'])
    assert.deepEqual(boardGroups([away], 'agent', NOW, () => 'x').map((g) => g.label), ['Ana, não está nesta máquina'])
    const [o] = panelOf([away], ['planning', 'impeded', 'doing', 'presenting', 'closed'], NOW).owners
    assert.deepEqual([o!.name, o!.away], ['Ana, não está nesta máquina', true])
  })

  test('handed over: it is with another agent, and handing it to the pane with the same id is an act', () => {
    const split = splitHand([away], 'a1', false)
    assert.deepEqual([split.mine.length, split.stay.length], [0, 1])
    assert.equal(planOwner([away], 'a1', 'outra')!.steps.length, 1)
    assert.match(planClose([away])!.text, /fechada; 2 coisas ficaram em uso em outra máquina$/)
    assert.match(handSay(splitHand([sum({ away: AWAY, now: 'x', counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 } })], 'z9', false), 'Zeca', (x) => x), /Ana, não está nesta máquina/)
  })
})

test('the phone: the same words, and no id of what is not on the computer', () => {
  const body = JSON.parse(new TextDecoder().decode(resultBody('issues.list', { answer: { issues: [away], total: 1 }, home: 'C:\\Users\\pessoa' } as ResultSource<'issues.list'>))) as Record<string, unknown>
  const [r] = issuePageOf(body)!.rows
  assert.deepEqual([r!.ownerName, r!.toName, r!.channelAway, r!.deskAway, r!.usedAway],
    ['Ana, não está nesta máquina', 'Bia, não está nesta máquina', '#obra, não existe nesta máquina', 'Site, não existe nesta máquina', '2 coisas em uso em outra máquina'])
})
