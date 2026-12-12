// The registry of kinds an extension serves (app/renderer/link-kinds.ts): the handler's contract for an issue, and what the
// link element does with a kind nobody serves. No DOM.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { linkKindHandler, registerLinkKind, type LinkKindHandler } from '../../app/renderer/link-kinds.ts'
import { linkCopyText, linkMenuPlan } from '../../app/renderer/link-menu-rules.ts'
import { linkPreviewOf } from '../../app/renderer/link-preview-rules.ts'
import { linkKindOffSituation } from '../../app/renderer/situations.ts'
import { registeredKindOf, linkTargetOfUrl } from '../../app/shared/links.ts'

const facts = { plainClick: 'follow', mac: false, caseInsensitive: false, peekable: false } as unknown as Parameters<typeof linkMenuPlan>[1]
const live: Array<{ dispose(): void }> = []
afterEach(() => { while (live.length) live.pop()!.dispose() })

describe('link kinds', () => {
  test('nothing registered (the extension is off): no handler, the issue link still parses and has no preview', () => {
    assert.equal(linkKindHandler('issue'), undefined)
    const target = linkTargetOfUrl('tether://issue/i_ab12cd3?item=p3')
    assert.equal(target.kind, 'issue')
    assert.equal(linkPreviewOf(target, { paneLive: () => false, channels: false, tetherBrowser: false }), undefined)
    assert.deepEqual(linkMenuPlan(target, facts), [], 'with no handler the menu has no row')
  })

  test('the issue handler learns the item and offers the pane and the reveal; the core asks it for them', () => {
    const calls: unknown[] = []
    const handler: LinkKindHandler = {
      open: (id, _origin, item) => { calls.push(['open', id, item]) },
      pane: id => (id === 'i_ab12cd3' ? { type: 'issue', id: `issue-${id}`, title: 'Issue', params: { id } } : undefined),
      reveal: (paneId, item) => { calls.push(['reveal', paneId, item]) },
    }
    live.push(registerLinkKind('issue', handler))
    const registered = registeredKindOf(linkTargetOfUrl('tether://issue/i_ab12cd3?item=p3&pad=desk&slot=1a2b3c4d&front=1'))!
    assert.deepEqual(registered, { kind: 'issue', id: 'i_ab12cd3', item: 'p3' })
    const h = linkKindHandler(registered.kind)!
    assert.deepEqual(h.pane?.(registered.id), { type: 'issue', id: 'issue-i_ab12cd3', title: 'Issue', params: { id: 'i_ab12cd3' } })
    assert.equal(h.pane?.('i_zzzzzzz'), undefined)
    h.reveal?.('issue-i_ab12cd3', registered.item)
    h.open(registered.id, {}, registered.item)
    assert.deepEqual(calls, [['reveal', 'issue-i_ab12cd3', 'p3'], ['open', 'i_ab12cd3', 'p3']])
  })

  test('with a handler the issue link has its menu and copies its own address', () => {
    live.push(registerLinkKind('issue', { open: () => {} }))
    const target = linkTargetOfUrl('tether://issue/i_ab12cd3?item=p3')
    assert.equal(linkCopyText(target), 'tether://issue/i_ab12cd3?item=p3')
    assert.equal(linkCopyText({ kind: 'issue', id: 'i_ab12cd3' }), 'tether://issue/i_ab12cd3')
    const rows = linkMenuPlan(target, { ...facts, registered: true })
    assert.deepEqual(rows.filter(r => typeof r === 'object').map(r => ('action' in r ? r.action : '')), ['follow', 'copy'])
  })

  test('disposing withdraws the kind (extension turned off); the last registration wins; an effort is as before', () => {
    const a = registerLinkKind('issue', { open: () => {} })
    const b: LinkKindHandler = { open: () => {} }
    const d = registerLinkKind('issue', b)
    a.dispose()
    assert.equal(linkKindHandler('issue'), b, 'an older registration does not take the newer down')
    d.dispose()
    assert.equal(linkKindHandler('issue'), undefined)
    assert.deepEqual(registeredKindOf({ kind: 'effort', id: 'e_x' }), { kind: 'effort', id: 'e_x' })
    assert.equal(linkCopyText({ kind: 'effort', id: 'e_x' }), 'e_x')
    live.push(registerLinkKind('effort', { open: () => {} }))
    assert.deepEqual(linkMenuPlan({ kind: 'effort', id: 'e_x' }, { ...facts, registered: true }).filter(r => typeof r === 'object').map(r => ('action' in r ? r.action : '')), ['follow', 'copy'])
    assert.deepEqual(linkMenuPlan({ kind: 'effort', id: 'e_x' }, facts), [])
  })

  test('the dialog of an issue link with the extension off says the cause and how to turn it on', () => {
    const message = linkKindOffSituation('uma issue', 'Issues').message ?? ''
    assert.match(message, /uma issue/)
    assert.match(message, /Issues/)
    assert.match(message, /desligada/)
    assert.match(message, /Ligue-a em Extensões/)
    assert.match(message, /Nada foi aberto/)
  })
})
