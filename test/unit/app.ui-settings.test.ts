import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clampTextScale, DEFAULT_UI, normalizeUi, scaleFromLegacyPx, stepTextScale } from '../../app/shared/ui-settings.ts'

test('ui settings: malformed reads as the defaults; word wrap is no longer a core preference (the note extension owns it)', () => {
  assert.equal(normalizeUi(null).deskLine, true)
  assert.ok(!('wordWrap' in normalizeUi({ wordWrap: false })), 'ui.wordWrap is dropped (migrated to extensions.note.wordWrap)')
})

test('ui settings: the signal modes default to line on, folder border off, dim off', () => {
  assert.deepEqual(DEFAULT_UI, { deskLine: true, tabBorder: false, dimUnfocused: false, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: 100, chatTextScale: 100, menus: { version: 1, menus: {} } })
  for (const raw of [undefined, null, {}, 'x', { tabBorder: 1, dimUnfocused: 'on' }]) {
    const ui = normalizeUi(raw)
    assert.equal(ui.deskLine, true)
    assert.equal(ui.tabBorder, false)
    assert.equal(ui.dimUnfocused, false)
  }
})

test('ui settings: every flag is read independently and round-trips', () => {
  assert.deepEqual(normalizeUi({ deskLine: false }), { deskLine: false, tabBorder: false, dimUnfocused: false, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: 100, chatTextScale: 100, menus: { version: 1, menus: {} } })
  assert.deepEqual(normalizeUi({ tabBorder: true }), { deskLine: true, tabBorder: true, dimUnfocused: false, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: 100, chatTextScale: 100, menus: { version: 1, menus: {} } })
  assert.deepEqual(normalizeUi({ dimUnfocused: true, dimLevel: 'medium' }), { deskLine: true, tabBorder: false, dimUnfocused: true, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: 100, chatTextScale: 100, menus: { version: 1, menus: {} } })
  const all = { deskLine: false, tabBorder: true, dimUnfocused: true, dimLevel: 'strong', fixedDeskLabel: 'icon', tabClose: true, padsFollowFocus: true, zoom: 130, chatTextScale: 80, menus: { version: 1, menus: { tab: { hidden: ['tab.close'] } } } }
  assert.deepEqual(normalizeUi(JSON.parse(JSON.stringify(all))), all)
})

test('ui settings: tabClose defaults to true, reads false, and a malformed value falls back to the default', () => {
  assert.equal(DEFAULT_UI.tabClose, true)
  assert.deepEqual(normalizeUi({ tabClose: false }), { ...DEFAULT_UI, tabClose: false })
  for (const bad of ['no', 0, null, {}]) assert.equal(normalizeUi({ tabClose: bad }).tabClose, true)
})

test('ui settings: the dim level defaults to medium, migrates an old "on" to medium, and rejects unknown values', () => {
  assert.equal(DEFAULT_UI.dimLevel, 'medium')
  assert.deepEqual(normalizeUi({ dimUnfocused: true }), { deskLine: true, tabBorder: false, dimUnfocused: true, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: 100, chatTextScale: 100, menus: { version: 1, menus: {} } })
  for (const l of ['weak', 'medium', 'strong'] as const) assert.equal(normalizeUi({ dimUnfocused: true, dimLevel: l }).dimLevel, l)
  for (const bad of ['fraco', 3, null, {}, 'STRONG']) assert.equal(normalizeUi({ dimLevel: bad }).dimLevel, 'medium')
})

test('ui settings: padsFollowFocus defaults to false (side bars keep today\'s behaviour), reads true, and a malformed value falls back', () => {
  assert.equal(DEFAULT_UI.padsFollowFocus, false)
  assert.equal(normalizeUi({ padsFollowFocus: true, zoom: 130, chatTextScale: 80 }).padsFollowFocus, true)
  for (const bad of ['yes', 1, null]) assert.equal(normalizeUi({ padsFollowFocus: bad }).padsFollowFocus, false)
})

test('text scales: rounded to the step of 10 and held in 80..200; junk reads as the default', () => {
  assert.equal(clampTextScale(100), 100)
  assert.equal(clampTextScale(94), 90)
  assert.equal(clampTextScale(95), 100)
  assert.equal(clampTextScale(10), 80)
  assert.equal(clampTextScale(999), 200)
  for (const bad of ['120', null, NaN, Infinity, {}, undefined]) assert.equal(clampTextScale(bad), 100)
  assert.equal(normalizeUi({ zoom: 125 }).zoom, 130)
  assert.equal(normalizeUi({ zoom: 50 }).zoom, 80)
  assert.equal(normalizeUi({ chatTextScale: 300 }).chatTextScale, 200)
})

test('text scales: a step walks by 10 and stops at the ends', () => {
  assert.equal(stepTextScale(100, 1), 110)
  assert.equal(stepTextScale(100, -1), 90)
  assert.equal(stepTextScale(200, 1), 200)
  assert.equal(stepTextScale(80, -1), 80)
  assert.equal(stepTextScale(97, 1), 110, 'an off-step value is first put on the step')
})

test('chat text scale: the old px size (extensions.channels.fontSize) reads as a percent of 13px, only while the scale was never set', () => {
  assert.equal(scaleFromLegacyPx(13), 100)
  assert.equal(scaleFromLegacyPx(16), 120)
  assert.equal(scaleFromLegacyPx(10), 80)
  assert.equal(scaleFromLegacyPx(28), 200)
  assert.equal(scaleFromLegacyPx('x'), undefined)
  assert.equal(normalizeUi({}, 16).chatTextScale, 120)
  assert.equal(normalizeUi(undefined, 18).chatTextScale, 140)
  assert.equal(normalizeUi({ chatTextScale: 90 }, 16).chatTextScale, 90, 'a scale of its own wins')
  assert.equal(normalizeUi({}, 'x').chatTextScale, 100)
  assert.equal(normalizeUi({}, 16).zoom, 100, 'the legacy size never touches the window zoom')
})

test('ui settings: menus keeps a valid document as written and reads anything else as empty', () => {
  const doc = { version: 1, menus: { tab: { pins: [{ id: 'tab.close' }] } } }
  assert.deepEqual(normalizeUi({ menus: doc }).menus, doc)
  for (const bad of [null, 'x', 3, { version: 2, menus: {} }, { version: 1, menus: { tab: { hidden: 'a' } } }]) assert.deepEqual(normalizeUi({ menus: bad }).menus, { version: 1, menus: {} })
})
