// The Regency's place in the remote web client's address: channel, phone tab, "Por mesa / Por agente" and filter. Pure
// (remote/web/src/url-state.ts): string <-> state, whatever the address holds read as hostile, nothing sensitive in it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_FILTER, TREE_FILTERS } from '../../extensions/regency/model.ts'
import { readLayout, setFilter } from '../../extensions/regency/renderer/layout-rules.ts'
import { channelOnOpen, formatUrlState, paramsOfUrlState, parseUrlState, urlStateOf, writeUrlState, type UrlState } from '../../remote/web/src/url-state.ts'

describe('the Regency\'s state in the address', () => {
  test('goes and comes back: parse(format(state)) is the state', () => {
    const states: UrlState[] = [
      {},
      { channelId: 'c_k3j9x2a' },
      { channelId: 'c_k3j9x2a', narrowTab: 'conversation' },
      { narrowTab: 'tether', view: 'agent', filter: 'busy' },
      { channelId: 'desk:7', narrowTab: 'tether', view: 'agent', filter: 'asleep' },
    ]
    for (const s of states) assert.deepEqual(parseUrlState(formatUrlState(s)), s)
  })

  test('the defaults stay out of the address, and the keys come in a fixed order', () => {
    assert.equal(formatUrlState({ narrowTab: 'waiting', view: 'desk', filter: DEFAULT_FILTER }), '')
    assert.equal(formatUrlState({ filter: 'all' }), '?filter=all', '"Todos" is a pick: it is written')
    assert.equal(formatUrlState({ filter: 'idle', channelId: 'c_a', view: 'agent', narrowTab: 'tether' }), '?c=c_a&tab=tether&view=agent&filter=idle')
  })

  test('a layout goes to the address and its parameters come back as the same layout', () => {
    const l = readLayout({ channelId: 'c_abc', narrowTab: 'tether', view: 'agent', filter: 'waiting', collapsed: ['d1'], membersOpen: true })
    const back = readLayout(paramsOfUrlState(parseUrlState(formatUrlState(urlStateOf(l)))))
    assert.deepEqual([back.channelId, back.narrowTab, back.view, back.filter], ['c_abc', 'tether', 'agent', 'waiting'])
    // What the address does not keep falls to the default (it is the pane's, not the address's).
    assert.deepEqual([back.collapsed, back.membersOpen], [[], false])
  })

  test('an address without a filter opens on "Acordadas"; "Todos" in the address stays "Todos"', () => {
    assert.equal(readLayout(paramsOfUrlState(parseUrlState(''))).filter, DEFAULT_FILTER)
    assert.equal(DEFAULT_FILTER, 'awake')
    assert.equal(readLayout(paramsOfUrlState(parseUrlState('?filter=all'))).filter, 'all')
    assert.equal(readLayout(paramsOfUrlState(parseUrlState('?filter=awake'))).filter, 'awake')
    assert.equal(TREE_FILTERS[0], 'awake', 'the first chip')
    const picked = setFilter(readLayout({}), 'all')
    assert.equal(formatUrlState(urlStateOf(picked)), '?filter=all')
  })

  test('hostile values are dropped one by one, and what is valid still stands', () => {
    const hostile = [
      '?c=<script>alert(1)</script>', '?c=' + 'a'.repeat(81), '?c=a b', '?c=../../etc', '?c=a%00b', '?c=%E0%A4%A', '?c=javascript:1', '?c=',
      '?tab=__proto__', '?tab=constructor', '?view=toString', '?filter=all%20or%201=1', '?filter=ALL', '?tab=waiting&tab=tether&c=a&c=b',
      '?__proto__[channelId]=x', '?pair=abc', '?code=123456789012', '??&&==', '#pair=abc',
    ]
    for (const q of hostile) {
      const s = parseUrlState(q)
      for (const k of Object.keys(s)) assert.ok(['channelId', 'narrowTab', 'view', 'filter'].includes(k), `${q}: key ${k}`)
      assert.ok(s.channelId === undefined || /^[A-Za-z0-9_.:-]{1,80}$/.test(s.channelId), `${q}: ${s.channelId}`)
      assert.ok(s.narrowTab === undefined || ['waiting', 'conversation', 'tether'].includes(s.narrowTab), q)
      assert.ok(s.view === undefined || ['desk', 'agent'].includes(s.view), q)
      assert.ok(s.filter === undefined || TREE_FILTERS.includes(s.filter), q)
    }
    assert.deepEqual(parseUrlState('?c=<b>&tab=conversation&view=nope&filter=busy'), { narrowTab: 'conversation', filter: 'busy' })
    assert.deepEqual(parseUrlState('?tab=waiting&tab=tether'), { narrowTab: 'waiting' })
    // What is not the Regency's is not read: a pairing code or a key in the query is ignored, never carried over.
    assert.deepEqual(parseUrlState('?code=123456789012&key=abc&text=hello'), {})
  })

  test('format refuses to write a value that is not valid', () => {
    assert.equal(formatUrlState({ channelId: '<x>' }), '')
    assert.equal(formatUrlState({ channelId: 'secret text with spaces' }), '')
    assert.equal(formatUrlState({ narrowTab: 'nope' as never, view: 'x' as never, filter: 'y' as never }), '')
  })

  test('the channel of the address stands while the house has it; else the default, never an empty centre', () => {
    const channels = [{ id: 'obra' }, { id: 'extra' }, { id: 'velho', closed: { at: '', by: '' } }]
    const none = (): number => 0
    const extraCalls = (id: string): number => (id === 'extra' ? 1 : 0)
    assert.equal(channelOnOpen('obra', channels, extraCalls), 'obra', 'the address wins over who calls')
    assert.equal(channelOnOpen('velho', channels, none), 'velho', 'a closed channel still reads')
    assert.equal(channelOnOpen('sumiu', channels, extraCalls), 'extra', 'gone: the one that calls the person')
    assert.equal(channelOnOpen('sumiu', channels, none), 'obra', 'gone: else the first open one')
    assert.equal(channelOnOpen(undefined, channels, none), 'obra')
    // No scope for channels (the house shows none), or no channel open: nothing, and the address loses its `c`.
    assert.equal(channelOnOpen('obra', [], none), undefined)
    assert.equal(channelOnOpen('sumiu', [{ id: 'velho', closed: true }], none), undefined)
    assert.equal(formatUrlState(urlStateOf(readLayout({ channelId: channelOnOpen('obra', [], none) }))), '')
  })

  test('writing the address keeps the path and the fragment, and writes only what changed', () => {
    const calls: string[] = []
    const hist = { replaceState: (_d: unknown, _u: string, url: string) => { calls.push(url) } }
    writeUrlState({ pathname: '/app/', search: '', hash: '' }, hist, { channelId: 'c_a', view: 'agent' })
    writeUrlState({ pathname: '/app/', search: '?c=c_a&view=agent', hash: '' }, hist, { channelId: 'c_a', view: 'agent' })
    writeUrlState({ pathname: '/app/', search: '?c=c_a', hash: '#x' }, hist, {})
    assert.deepEqual(calls, ['/app/?c=c_a&view=agent', '/app/#x'])
  })
})
