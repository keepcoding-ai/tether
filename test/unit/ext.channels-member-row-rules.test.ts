// The folding rule of a member's row (extensions/channels/renderer/channels.css): in a short row the name wins, so the action
// bar gives up its pins (down to the "⋯") before the name is ellipsized. The layout engine applies it, so what is proven here
// is what the stylesheet asks of it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of the rules of exactly this selector, a later one over an earlier. */
function declared(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [, head, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!head!.split(',').some(s => s.trim() === selector)) continue
    for (const d of body!.split(';')) {
      const at = d.indexOf(':')
      if (at > 0) out[d.slice(0, at).trim()] = d.slice(at + 1).trim()
    }
  }
  return out
}

test('a member\'s row: the bar gives way before the name, down to the "⋯"', () => {
  const bar = declared('.ch-mbar')
  const name = declared('.ch-ident')
  const shrink = (d: Record<string, string>): number => Number(d.flex!.split(/\s+/)[1])
  assert.ok(shrink(bar) >= 10000 * shrink(name), 'the name loses nothing worth a pixel while the bar can still give')
  assert.equal(bar['min-width'], '26px', 'the "⋯" stays')
  assert.equal(bar['max-width'], undefined, 'no share of the row is kept for the pins')
  assert.equal(bar.width, 'var(--bar-w, 78px)', 'the place follows the pins, not what the bar shows')
  // With the bar folded whole, a very long name is still cut.
  assert.equal(name['min-width'], '0')
  assert.equal(declared('.ch-l1 .ch-oname')['text-overflow'], 'ellipsis')
})
