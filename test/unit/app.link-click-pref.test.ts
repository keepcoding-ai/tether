// The plain click's starred row as a core setting (app/shared/link-settings.ts, app/renderer/link-click-pref.ts): the key is on
// the settings page, the reader falls back to the default, and what the star writes is what the next read returns.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createPlainClickPref } from '../../app/renderer/link-click-pref.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { PLAIN_CLICK_CHOICES, PLAIN_CLICK_DEFAULT, PLAIN_CLICK_KEY, normalizePlainClick } from '../../app/shared/link-settings.ts'

/** The part of window.tether the pref uses, over an in-memory settings.json. */
function fakeApi(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial))
  let listener: ((keys: string[]) => void) | undefined
  return {
    store,
    // The app lists every setting; one not in the file carries its default and is not `configured`.
    settingsList: async () => ({ entries: [...store].map(([key, value]) => ({ key, value, configured: true })) }),
    settingsSet: async (key: string, value: unknown) => { store.set(key, value); listener?.([key]); return { ok: true } },
    onSettingsChanged: (fn: (keys: string[]) => void) => { listener = fn; return () => { listener = undefined } },
    change: (key: string, value: unknown) => { store.set(key, value); listener?.([key]) },
  }
}

describe('the plain click setting', () => {
  test('one core setting on the settings page, with the choices and the default of the menu', () => {
    const p = CORE_SETTINGS.properties[PLAIN_CLICK_KEY]!
    assert.equal(p.type, 'string')
    assert.equal(p.default, PLAIN_CLICK_DEFAULT)
    assert.deepEqual(p.enum, [...PLAIN_CLICK_CHOICES])
    assert.equal(p.enumLabels?.length, PLAIN_CLICK_CHOICES.length)
  })
  test('the default reads as what an unstarred click does: the quick view', () => {
    const p = CORE_SETTINGS.properties[PLAIN_CLICK_KEY] as unknown as { default: string; enum: string[]; enumLabels: string[] }
    assert.equal(p.enumLabels[p.enum.indexOf(p.default)], 'Abrir na visão rápida')
    assert.equal(p.enumLabels[p.enum.indexOf('follow')], 'Abrir em guia, nesta mesa')
  })
  test('picking the quick view in the settings page is no star', async () => {
    const pref = createPlainClickPref(fakeApi({ [PLAIN_CLICK_KEY]: 'quick' }) as never)
    await pref.refresh()
    assert.equal(pref.chosen(), undefined)
    pref.dispose()
  })
  test('a value the menu does not offer is the default', () => {
    for (const v of [undefined, 'copy', 3, null]) assert.equal(normalizePlainClick(v), PLAIN_CLICK_DEFAULT)
    assert.equal(normalizePlainClick('peek'), 'peek')
  })
  test('round trip: a star is written to settings and read back, here and after the file changes', async () => {
    const api = fakeApi()
    const pref = createPlainClickPref(api as never)
    await pref.refresh()
    assert.equal(pref.get(), 'quick')
    pref.set('browser')
    assert.equal(pref.get(), 'browser', 'the cache moves at once')
    assert.equal(api.store.get(PLAIN_CLICK_KEY), 'browser', 'and the setting is written')
    const again = createPlainClickPref(api as never)
    await again.refresh()
    assert.equal(again.get(), 'browser', 'another window reads it back')
    api.change(PLAIN_CLICK_KEY, 'external')
    await pref.refresh()
    assert.equal(pref.get(), 'external', 'an edit of the file reaches the cache')
    pref.dispose(); again.dispose()
  })
  test('only a star she set is hers: the default alone is no choice', async () => {
    const untouched = createPlainClickPref({ ...fakeApi(), settingsList: async () => ({ entries: [{ key: PLAIN_CLICK_KEY, value: PLAIN_CLICK_DEFAULT, configured: false }] }) } as never)
    await untouched.refresh()
    assert.equal(untouched.get(), 'quick')
    assert.equal(untouched.chosen(), undefined)
    const starred = createPlainClickPref(fakeApi({ [PLAIN_CLICK_KEY]: 'follow' }) as never)
    await starred.refresh()
    assert.equal(starred.chosen(), 'follow')
    untouched.set('follow')
    assert.equal(untouched.chosen(), 'follow', 'starring the default makes it hers')
    untouched.dispose(); starred.dispose()
  })
  test('a setting already saved is read at start; junk is the default', async () => {
    const saved = createPlainClickPref(fakeApi({ [PLAIN_CLICK_KEY]: 'view' }) as never)
    await saved.refresh()
    assert.equal(saved.get(), 'view')
    const junk = createPlainClickPref(fakeApi({ [PLAIN_CLICK_KEY]: 'x' }) as never)
    await junk.refresh()
    assert.equal(junk.get(), 'quick')
  })
})
