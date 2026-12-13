// The mode switch ("Gerir" / "Imersão") sits over the pane's top right corner (regency.css `.rg > .rg-mode`, position: absolute).
// On the desktop tier that corner is the tree's column, whose heading ends in "Por mesa · Por agente": nothing may sit under the
// switch. Reserving width on the heading (`padding-right`) depended on the heading's own width and let "Por agente" slide under
// the switch; the column reserves the corner's height instead, in a bar that stays while the tree scrolls. There is no layout
// here: this reads the stylesheet's rules, and that the bar looks right is only proven on the screen.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'

const css = readFileSync(join(import.meta.dirname, '..', '..', 'extensions', 'regency', 'renderer', 'regency.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of the first rule whose selector list is exactly `selector`. */
function declarations(selector: string): Record<string, string> | undefined {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.split(',').map(s => s.trim()).includes(selector)) {
      return Object.fromEntries(m[2]!.split(';').map(d => d.split(/:(.*)/s)).filter(p => p.length > 1).map(p => [p[0]!.trim(), p[1]!.trim()]))
    }
  }
  return undefined
}
const px = (v: string | undefined): number => Number.parseFloat(v ?? 'NaN')

describe('the mode switch in the pane corner', () => {
  const sw = declarations('.rg > .rg-mode')
  const bar = declarations('.rg[data-tier="desktop"] > .rg-right::before')

  test('the switch is absolute in the top right corner, with a size', () => {
    assert.equal(sw?.position, 'absolute')
    assert.ok(px(sw?.top) >= 0 && px(sw?.width) > 0 && px(sw?.height) > 0)
  })

  test('on the desktop the tree column reserves the corner in a bar that stays put and is opaque', () => {
    assert.ok(bar, 'rule for the column bar')
    assert.equal(bar.content, '""')
    assert.equal(bar.position, 'sticky')
    assert.equal(px(bar.top), 0)
    assert.equal(bar.flex, 'none')
    assert.ok(px(bar.height) >= px(sw?.top) + px(sw?.height), `bar ${bar.height} must reach the switch's bottom edge (${px(sw?.top) + px(sw?.height)}px)`)
    assert.match(bar.background ?? '', /var\(--bg-2\)/, 'what scrolls under it is hidden')
    assert.ok(Number(bar['z-index']) >= 1)
  })

  test('the width the heading used to give up is gone', () => {
    assert.equal(/\.rg-members-tg\s*\{\s*margin-right:\s*38px/.test(css), false)
    assert.equal(/\.rg-members\[hidden\]\s*\+\s*\.rg-hd\s*\{\s*padding-right:\s*38px/.test(css), false)
  })
})
