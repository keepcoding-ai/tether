// Which pad and owner a `tether focus <file> --pad` link opens in (app/renderer/pad-link-rules.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PAD_OF_SCOPE, copyPaneId, padOwnerDesk, planPadLink, planPaneLink, signsQuietLink, type PadLinkWorld } from '../../app/renderer/pad-link-rules.ts'

const world: PadLinkWorld = {
  deskOf: id => ({ aaaa1111: 'desk-1', bbbb2222: 'desk-2' } as Record<string, string>)[id],
  activeDeskId: 'desk-1',
  focusablePanelId: 'bbbb2222',
}

describe('planPadLink', () => {
  test('the pad ids are the extension manifest\'s', () => {
    assert.deepEqual(PAD_OF_SCOPE, { panel: 'frame-pads.panel', desk: 'frame-pads.desk', global: 'frame-pads.global' })
  })

  test('global: no owner', () => {
    assert.deepEqual(planPadLink({ scope: 'global' }, world), { ok: true, padId: 'frame-pads.global' })
  })

  test('panel: the named pane, else the one in the Foco de Mesa', () => {
    assert.deepEqual(planPadLink({ scope: 'panel', slot: 'aaaa1111' }, world), { ok: true, padId: 'frame-pads.panel', panelId: 'aaaa1111' })
    assert.deepEqual(planPadLink({ scope: 'panel' }, world), { ok: true, padId: 'frame-pads.panel', panelId: 'bbbb2222' })
  })

  test('panel: refused for a pane outside the desks, or with nothing in focus', () => {
    assert.equal(planPadLink({ scope: 'panel', slot: 'cccc3333' }, world).ok, false)
    assert.equal(planPadLink({ scope: 'panel' }, { ...world, focusablePanelId: undefined }).ok, false)
  })

  test('desk: the desk of the named pane, else the active desk', () => {
    assert.deepEqual(planPadLink({ scope: 'desk', slot: 'bbbb2222' }, world), { ok: true, padId: 'frame-pads.desk', deskId: 'desk-2' })
    assert.deepEqual(planPadLink({ scope: 'desk', slot: 'cccc3333' }, world), { ok: true, padId: 'frame-pads.desk', deskId: 'desk-1' })
    assert.deepEqual(planPadLink({ scope: 'desk' }, world), { ok: true, padId: 'frame-pads.desk', deskId: 'desk-1' })
  })
  test('planPaneLink: how a registered pane (an issue) is placed, as a note is', () => {
    const base = { open: false, inWantedPad: false, pad: false, quiet: false, behindDesk: false }
    assert.equal(planPaneLink({ ...base, open: true, pad: true }), 'move-into-pad')
    assert.equal(planPaneLink({ ...base, open: true, pad: true, quiet: true }), 'move-into-pad')
    assert.equal(planPaneLink({ ...base, open: true, pad: true, inWantedPad: true }), 'reveal')
    assert.equal(planPaneLink({ ...base, open: true }), 'reveal')
    assert.equal(planPaneLink({ ...base, open: true, quiet: true }), 'only-sign')
    assert.equal(planPaneLink({ ...base, pad: true }), 'born-in-pad')
    assert.equal(planPaneLink({ ...base, behindDesk: true, quiet: true }), 'born-behind')
    assert.equal(planPaneLink(base), 'born-here')
  })

  test('planPaneLink with `many` (opt-in, the boards): a second pane is born in the pad, never a move; the one already there is only revealed', () => {
    const base = { open: false, inWantedPad: false, pad: false, quiet: false, behindDesk: false }
    assert.equal(planPaneLink({ ...base, open: true, pad: true, many: true }), 'born-copy-in-pad', 'many + pad + open elsewhere: a new pane')
    assert.equal(planPaneLink({ ...base, open: true, pad: true, many: true, quiet: true }), 'born-copy-in-pad')
    assert.equal(planPaneLink({ ...base, open: true, pad: true, many: true, inWantedPad: true }), 'reveal', 'many + pad + already in that pad: focus')
    assert.equal(planPaneLink({ ...base, open: true, many: true }), 'reveal', 'many without a pad: as today')
    assert.equal(planPaneLink({ ...base, open: true, many: true, quiet: true }), 'only-sign')
    assert.equal(planPaneLink({ ...base, pad: true, many: true }), 'born-in-pad', 'open nowhere: the plain pane, as today')
    assert.equal(planPaneLink({ ...base, open: true, pad: true }), 'move-into-pad', 'no many: the move as today')
    assert.equal(planPaneLink({ ...base, open: true, pad: true, many: false }), 'move-into-pad')
  })
  test('copyPaneId: one id per pad (and owner), so a repeated link finds the pane it made', () => {
    assert.equal(copyPaneId('board:b_a', { padId: 'frame-pads.global' }), 'board:b_a@frame-pads.global')
    assert.equal(copyPaneId('board:b_a', { padId: 'frame-pads.desk', deskId: 'd1' }), 'board:b_a@frame-pads.desk:d1')
    assert.equal(copyPaneId('board:b_a', { padId: 'frame-pads.panel', panelId: 'aaaa1111' }), 'board:b_a@frame-pads.panel:aaaa1111')
    assert.notEqual(copyPaneId('board:b_a', { padId: 'frame-pads.desk', deskId: 'd1' }), copyPaneId('board:b_a', { padId: 'frame-pads.desk', deskId: 'd2' }))
  })

  test('signsQuietLink: an agent\'s quiet link signs everything but what was born where the person is', () => {
    assert.equal(signsQuietLink('only-sign', true), true)
    assert.equal(signsQuietLink('born-behind', true), true)
    assert.equal(signsQuietLink('born-in-pad', true), true)
    assert.equal(signsQuietLink('born-here', true), false)
    assert.equal(signsQuietLink('reveal', false), false)
    assert.equal(signsQuietLink('born-behind', false), false)
  })
  test('the pad of an issue link plans as a note\'s does (same rule, same words)', () => {
    assert.deepEqual(planPadLink({ scope: 'desk', slot: 'bbbb2222' }, world), { ok: true, padId: PAD_OF_SCOPE.desk, deskId: 'desk-2' })
  })

})

describe('padOwnerDesk (what ui.panes.deskOf answers for a pane of a pad)', () => {
  test('a desk pad: its desk; a panel pad: the desk of its panel; the global pad: none', () => {
    assert.equal(padOwnerDesk({ deskId: 'desk-2' }, world.deskOf), 'desk-2')
    assert.equal(padOwnerDesk({ panelId: 'bbbb2222' }, world.deskOf), 'desk-2')
    assert.equal(padOwnerDesk({ panelId: 'zzzz9999' }, world.deskOf), undefined, 'a panel no desk holds')
    assert.equal(padOwnerDesk({}, world.deskOf), undefined)
  })
})
