// The tab of a web pane (extensions/browser/renderer/web-tab.ts): what it says of a pane, not how the core draws it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ownerLabelOf, ownerMark, webTab, type WebTabHost, type WebTabPage, webTabView } from '../../extensions/browser/renderer/web-tab.ts'
import { PERSON_OWNER } from '../../extensions/browser/tab-rules.ts'

const agents: Record<string, { name: string; alive: boolean }> = { s1: { name: 'Sonda', alive: true }, s2: { name: 'Velho', alive: false }, [PERSON_OWNER]: { name: 'Você', alive: true } }
const host = (page?: WebTabPage, over: Partial<WebTabHost> = {}): WebTabHost => ({
  pageOf: () => page, agentOf: id => agents[id], engineOf: () => 'claude', shotAt: () => undefined, closeTab: () => {}, closePane: () => {}, ...over,
})
const pane = (params: Record<string, unknown> = {}, title?: string) => ({ id: 'web:t1', title, params })

describe('web tab', () => {
  test('before the pane exists: "Guia", the globe, and the owner the layout keeps', () => {
    assert.deepEqual(webTabView(pane({ ownerSlotId: 's1' }), host()), {
      icon: 'globe-simple', title: 'Guia', tooltip: 'Guia\nAgente: Sonda',
      marks: [{ kind: 'owner', agent: 's1', name: 'Sonda', engine: 'claude', tip: 'Agente: Sonda' }],
    })
    assert.deepEqual(webTabView(pane(), host()).marks, [], 'no owner, no mark')
  })

  test('a live page: favicon, title, address, and its owner over the layout\'s', () => {
    const v = webTabView(pane({ ownerSlotId: 's1' }, 'Salvo'), host({ tabId: 't1', ownerSlotId: PERSON_OWNER, title: 'Real', url: 'https://a.b/', favicon: 'data:x', activity: 'idle' }))
    assert.equal(v.image, 'data:x')
    assert.equal(v.title, 'Salvo')
    assert.equal(v.tooltip, 'Real\nhttps://a.b/\nSua guia')
    assert.deepEqual(v.marks, [{ kind: 'person', name: 'Você', tip: 'Sua guia' }])
    assert.equal(v.status, undefined)
  })

  test('owner: ended, unknown, and a long name whole in the tooltip', () => {
    assert.deepEqual(ownerMark('s2', agents.s2, ''), { kind: 'owner', agent: 's2', name: 'Velho', engine: '', tip: 'Velho encerrado', ended: true })
    assert.deepEqual(ownerMark('s9', undefined, ''), { kind: 'owner', agent: 's9', name: 'Agente', engine: '', tip: 'Agente' })
    const name = 'Nome muito comprido '.repeat(5).trim()
    const long = ownerMark('s1', { name, alive: true }, '')
    assert.equal('tip' in long && long.tip, `Agente: ${name}`)
    assert.equal(webTabView(pane({ ownerSlotId: 's9' }), host()).tooltip, 'Guia\nAgente: agente')
  })

  test('the label read back from the mark', () => {
    assert.equal(ownerLabelOf('Agente: Sonda', false), 'Sonda')
    assert.equal(ownerLabelOf('Sonda encerrado', false), 'Sonda encerrado')
    assert.equal(ownerLabelOf('Agente', false), 'Agente')
    assert.equal(ownerLabelOf('', false), '')
    assert.equal(ownerLabelOf('Sua guia', true), 'Você')
  })

  test('activity and the photo from afar, also before the pane exists', () => {
    assert.deepEqual(webTabView(pane(), host({ activity: 'loading' })).status, { kind: 'loading', tip: 'Carregando…' })
    assert.deepEqual(webTabView(pane(), host({ activity: 'agent' })).status, { kind: 'acting', tip: 'O agente está agindo' })
    assert.deepEqual(webTabView(pane(), host(undefined, { shotAt: id => (id === 't1' ? 42 : undefined) })).marks, [{ kind: 'afar', afar: { shotAt: 42 } }])
  })

  test('the ×: the tab\'s own close, or the pane\'s when it has no tab', () => {
    const calls: string[] = []
    const over = { closeTab: (id: string) => { calls.push(`tab ${id}`) }, closePane: (id: string) => { calls.push(`pane ${id}`) } }
    const close = webTab(host({ tabId: 't1', activity: 'idle' }, over)).close!
    assert.equal(close.label, 'Fechar guia')
    close.run('web:t1')
    webTab(host({ activity: 'idle' }, over)).close!.run('web:t1')
    webTab(host(undefined, over)).close!.run('web:t1')
    assert.deepEqual(calls, ['tab t1', 'pane web:t1', 'pane web:t1'])
  })
})
