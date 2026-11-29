// The chat's text size is the core's `ui.chatTextScale` (percent): the channels' CSS multiplies its base size by --ch-text-scale.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { manifest } from '../../extensions/channels/manifest.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { CHAT_BASE_PX } from '../../app/shared/ui-settings.ts'

test('chat text scale: the core declares it in Aparência > Texto and the channels extension no longer declares a font size', () => {
  const p = CORE_SETTINGS.properties['ui.chatTextScale']
  assert.ok(p && p.type === 'integer')
  assert.equal(p.section, 'Texto')
  assert.equal(p.default, 100)
  assert.equal(p.min, 80)
  assert.equal(p.max, 200)
  assert.equal(manifest.contributes?.settings?.fontSize, undefined)
})

test('chat text scale: every use of --ch-text-scale in the CSS multiplies the base size and falls back to 1', () => {
  const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8')
  const uses = css.match(/calc\([^)]*var\(--ch-text-scale[^)]*\)\)/g) ?? []
  assert.ok(uses.length >= 2)
  for (const u of uses) assert.equal(u, `calc(${CHAT_BASE_PX}px * var(--ch-text-scale, 1))`)
  assert.ok(!css.includes('--channels-font-size'))
})
