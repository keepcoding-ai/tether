// The person's two gestures on the whole channel ("Calar", "Ensurdecer"): which ⋯ rows, their labels, the strip text and the
// request each state asks for, from the channel's summary (pure rules, renderer/flip-rules.ts) and the menu that carries the rows.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FLIP_TEXT, flipKey, flipRequest, flipRows, flipStrip, isDeaf } from '../../extensions/channels/renderer/flip-rules.ts'
import { CHANNEL_MENU_ROW_ID, channelMenu } from '../../extensions/channels/renderer/texts.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'

const base: ChannelSummary = { id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt: '2026-12-12T00:00:00Z' }
const quiet = { since: '2026-12-12T00:00:00Z', by: { kind: 'user' } } as unknown as ChannelSummary['quiet']
const reserve = (heard: string[]): ChannelSummary['reserved'] => ({ since: '2026-12-12T00:00:00Z', heard })

describe('flip rules', () => {
  test('rows: an open channel with members offers Calar and Ensurdecer', () => {
    assert.deepEqual(flipRows(base).map(r => [r.id, r.label]), [['quiet', FLIP_TEXT.quiet], ['deafen', FLIP_TEXT.deafen]])
  })

  test('rows: the labels turn into their undo while the state lasts', () => {
    assert.deepEqual(flipRows({ ...base, quiet }).map(r => [r.id, r.label, r.on]), [['quiet', 'Deixar o canal falar', true], ['deafen', 'Ensurdecer o canal', false]])
    assert.deepEqual(flipRows({ ...base, reserved: reserve([]) }).map(r => [r.id, r.label, r.on]), [['quiet', 'Calar o canal', false], ['deafen', 'Voltar a ouvir', true]])
  })

  test('rows: a reserve with agents who hear is not this gesture, so no deafen row; a closed channel has none', () => {
    assert.deepEqual(flipRows({ ...base, reserved: reserve(['a']) }).map(r => r.id), ['quiet'])
    assert.deepEqual(flipRows({ ...base, closed: { at: 'x' } as unknown as ChannelSummary['closed'] }), [])
  })

  test('rows: nobody in the channel, nobody to deafen', () => {
    assert.deepEqual(flipRows({ ...base, members: 0 }).map(r => r.id), ['quiet'])
  })

  test('strip: nothing by default; each state its text and its undo; both can show together', () => {
    assert.deepEqual(flipStrip(base), [])
    assert.deepEqual(flipStrip({ ...base, quiet }), [{ id: 'quiet', text: 'Canal calado: só você fala.', undo: 'Deixar falar' }])
    assert.deepEqual(flipStrip({ ...base, reserved: reserve([]) }), [{ id: 'deafen', text: 'Canal surdo: ninguém ouve.', undo: 'Voltar a ouvir' }])
    assert.deepEqual(flipStrip({ ...base, quiet, reserved: reserve([]) }).map(i => i.id), ['quiet', 'deafen'])
    assert.deepEqual(flipStrip({ ...base, reserved: reserve(['a']) }), [], 'a reserve that someone hears has its own band')
  })

  test('strip: closed hides it; the key tells what it draws', () => {
    assert.deepEqual(flipStrip({ ...base, quiet, closed: { at: 'x' } as unknown as ChannelSummary['closed'] }), [])
    assert.equal(flipKey(flipStrip(base)), '')
    assert.notEqual(flipKey(flipStrip({ ...base, quiet })), flipKey(flipStrip({ ...base, quiet, reserved: reserve([]) })))
  })

  test('deaf means a reserve with nobody heard', () => {
    assert.equal(isDeaf(base), false)
    assert.equal(isDeaf({ reserved: reserve([]) }), true)
    assert.equal(isDeaf({ reserved: reserve(['a']) }), false)
  })

  test('requests: quiet toggles on; deafen starts a reserve of nobody or ends it', () => {
    assert.deepEqual(flipRequest('quiet', false), { name: 'quiet', args: { on: true } })
    assert.deepEqual(flipRequest('quiet', true), { name: 'quiet', args: { on: false } })
    assert.deepEqual(flipRequest('deafen', false), { name: 'reserve', args: { heard: [] } })
    assert.deepEqual(flipRequest('deafen', true), { name: 'unreserve', args: {} })
  })
})

describe('flip rows in the channel menu', () => {
  const ids = (view: Parameters<typeof channelMenu>[2], c: ChannelSummary = base): string[] =>
    channelMenu(c, { channel: c, members: [], removed: [] }, view).flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id]))

  test('only where the view can flip; each row has its stable pinnable id', () => {
    assert.ok(!ids({}).includes('quiet'))
    const c = { ...base, members: 2 }
    const m = channelMenu(c, { channel: c, members: [{ id: 'a' }, { id: 'b' }] as never, removed: [] }, { flip: true })
    const rows = m.flatMap(e => (e === 'sep' || 'heading' in e ? [] : [e.id]))
    assert.ok(rows.includes('quiet') && rows.includes('deafen'))
    assert.equal(CHANNEL_MENU_ROW_ID.quiet, 'channels.quiet')
    assert.equal(CHANNEL_MENU_ROW_ID.deafen, 'channels.deafen-all')
  })

  test('a closed channel has neither row', () => {
    const closed = { ...base, closed: { at: 'x' } as unknown as ChannelSummary['closed'] }
    const got = ids({ flip: true }, closed)
    assert.ok(!got.includes('quiet') && !got.includes('deafen'))
  })
})
