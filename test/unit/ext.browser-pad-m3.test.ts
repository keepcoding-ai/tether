// The Guias pad, M3 of the management pads (modelo das pranchetas de gestão): what the agents' tabs ask of the person (logins,
// a page's confirmation, any help) as the strip's requests, the same site asked by several agents merged into one login, the
// one line an agent's group says, the row's lease words, and the person's hand on a lease (30 min more, or no deadline).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { groupRequests, requestOwners, requestStripText, rowLetter, sameRecord } from '../../app/renderer/resource-pad-rules.ts'
import { deadlineOf, leaseRowText, leaseShow, newLease, PERSON_EXTEND_MS, personLease } from '../../app/shared/resource-lease.ts'
import { askBadge, BROWSER_REQUEST_KINDS, browserRequests, groupSummaryText, tabIdOfRequest } from '../../extensions/browser/pad-requests.ts'
import type { PadTab } from '../../extensions/browser/pad-rules.ts'
import { openRecord } from '../../extensions/browser/resource-adapter.ts'
import { PERSON_OWNER } from '../../extensions/browser/tab-rules.ts'

const login = (tabId: string, owner: string, url: string) => ({ tabId, ownerSlotId: owner, title: 'Sign in', url, ask: { kind: 'login' as const, message: 'entrar para abrir o PR' } })

describe('requests of the tabs', () => {
  test('the same site asked by several agents is one row "Entrar uma vez"; the strip counts every ask', () => {
    const reqs = browserRequests([
      login('t1', 'a1', 'https://github.com/login'),
      login('t2', 'a2', 'https://github.com/session'),
      login('t3', 'a1', 'https://www.npmjs.com/login'),
      { tabId: 't4', ownerSlotId: 'a3', title: 'Fly', url: 'https://fly.io/apps', dialog: { message: 'Enviar o formulário?' } },
      { tabId: 't5', ownerSlotId: 'a3', title: 'Docs', url: 'https://docs.test/', ask: { kind: 'other', message: 'escolha a conta' } },
      { tabId: 't6', ownerSlotId: PERSON_OWNER, title: 'Minha', url: 'https://x.test/', dialog: { message: 'sair?' } },
    ])
    assert.equal(reqs.length, 5, 'her own tab asks nothing')
    const groups = groupRequests(reqs, BROWSER_REQUEST_KINDS)
    assert.equal(requestStripText(groups), '⚠ 5 pedidos · 3 logins · 1 confirmação · 1 pedido de ajuda')
    const logins = groups.find(g => g.kind.id === 'login')!
    assert.equal(logins.rows.length, 2)
    const gh = logins.rows.find(r => r.title === 'github.com')!
    assert.deepEqual(gh.owners, ['a1', 'a2'])
    assert.equal(gh.ids.length, 2)
    assert.equal(logins.kind.actMerged, 'Entrar uma vez')
    assert.equal(tabIdOfRequest(gh.ids[1]!), 't2')
    assert.deepEqual([...requestOwners(reqs)].sort(), ['a1', 'a2', 'a3'])
  })
  test('badges and the group line', () => {
    assert.equal(askBadge({ ask: { kind: 'login', message: '' } }), 'login')
    assert.equal(askBadge({ dialog: { message: '' } }), 'confirmar')
    assert.equal(askBadge({ ask: { kind: 'other', message: '' } }), 'pede ajuda')
    assert.equal(groupSummaryText({ login: 2, confirm: 0, help: 0 }, 'lendo x'), '⚠ 2 logins')
    assert.equal(groupSummaryText({ login: 0, confirm: 1, help: 0 }, undefined), '⚠ confirmar')
    assert.equal(groupSummaryText({ login: 0, confirm: 0, help: 1 }, undefined), 'esperando você')
    assert.equal(groupSummaryText({ login: 0, confirm: 0, help: 0 }, 'lendo electronjs.org'), 'lendo electronjs.org')
  })
})

describe('the row and its lease', () => {
  const t0 = new Date(2026, 11, 6, 15, 0).getTime()
  test('a fresh tab: 30 min after the last use; asked for: until, renewals counted; the person: +30 min, or none', () => {
    const l = newLease('tab', t0)
    assert.equal(leaseRowText(leaseShow(l)), 'até 15:30')
    assert.equal(leaseRowText(leaseShow(l), t0 + 10 * 60_000), 'até 15:40', 'a use the interface saw moves the window')
    const ext = personLease(l, 'extend', t0)
    assert.equal(deadlineOf(ext), t0 + 30 * 60_000 + PERSON_EXTEND_MS)
    assert.equal(leaseRowText(leaseShow(ext)), 'até 16:00 · prorrogada 1×')
    const none = personLease(ext, 'none', t0)
    assert.equal(deadlineOf(none), undefined)
    assert.equal(leaseRowText(leaseShow(none)), 'sem prazo')
  })
  test('openRecord: host and lease below, login badge, favicon and the current tab', () => {
    const tab: PadTab = { tabId: 'x', ownerSlotId: 'a1', title: 'Sign in to GitHub', url: 'https://github.com/login', control: 'user', asking: true, expired: false, ask: { kind: 'login', message: 'm' } }
    const r = openRecord(tab, { seenAt: 1, ownerName: 'knot', ended: false, now: t0, lease: 'até 15:40', icon: 'data:image/png;base64,AA', current: true })
    assert.equal(r.sub, 'github.com/login · até 15:40')
    assert.equal(r.badge, 'login')
    assert.equal(r.icon, 'data:image/png;base64,AA')
    assert.equal(r.current, true)
    assert.equal(sameRecord(r, { ...r, current: false }), false, 'the lit row redraws when it changes')
    assert.equal(rowLetter('github.com'), 'G')
    assert.equal(rowLetter('  ·'), '·')
  })
})
