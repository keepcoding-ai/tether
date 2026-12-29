// The attachment row at a narrow width (extensions/issues/renderer/issues.css). The fake DOM has no layout, so the order in which the row
// gives way is proved from the rules: the name keeps a readable part, the mark shrinks; under 340px the name wraps and the mark goes to a
// line below it; then the time hides, and the avatar and the row's buttons never shrink. Keyed to the section's width (container `attach`), not the window's.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css)
  assert.ok(m, `rule ${selector} exists`)
  return m[1]!
}
const decl = (body: string, prop: string): string | undefined => new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim()
/** The threshold of a `@container attach (max-width: Npx)` block that holds `selector { display: none }`. */
export function hiddenBelow(selector: string): number {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`@container attach \\(max-width: (\\d+)px\\)\\s*\\{[^}]*${esc}\\s*\\{\\s*display:\\s*none`).exec(css)
  assert.ok(m, `${selector} is hidden by a container query`)
  return Number(m[1])
}

describe('attachment row on a narrow section', () => {
  test('the section is the container the row is keyed to', () => {
    assert.match(decl(rule('.is-fs'), 'container') ?? '', /^attach\s*\/\s*inline-size$/)
  })

  test('the name keeps a readable part and shrinks with an ellipsis', () => {
    const n = rule('.is-pane .is-at-n')
    assert.match(decl(n, 'min-width') ?? '', /^[1-9]\d*ch$/)
    assert.ok(parseInt(decl(n, 'min-width')!, 10) >= 8)
    assert.match(decl(n, 'flex') ?? '', /^0 1 auto$/)
    assert.equal(decl(n, 'text-overflow'), 'ellipsis')
    assert.equal(decl(n, 'overflow'), 'hidden')
    assert.equal(decl(n, 'white-space'), 'nowrap')
  })

  test('the mark shrinks before the name (higher shrink), with its own ellipsis', () => {
    const m = rule('.is-at-m')
    const [, nameShrink] = decl(rule('.is-pane .is-at-n'), 'flex')!.split(/\s+/).map(Number)
    const [, markShrink] = decl(m, 'flex')!.split(/\s+/).map(Number)
    assert.ok(markShrink! > nameShrink!)
    assert.equal(decl(m, 'min-width'), '0')
    assert.equal(decl(m, 'text-overflow'), 'ellipsis')
    assert.equal(decl(m, 'overflow'), 'hidden')
  })

  const wrapAt = /@container attach \(max-width: (\d+)px\) \{\r?\n  \.is-at \{([\s\S]*?)\r?\n\}/.exec(css)!

  test('under the first width the name wraps and the mark goes below it; the time goes only later', () => {
    const [, width, body] = wrapAt
    const time = hiddenBelow('.is-at-t')
    assert.ok(time < Number(width), 'the time stays when the mark goes down')
    assert.match(body!, /flex-wrap: wrap/)
    assert.match(body!, /\.is-pane \.is-at-n \{[^}]*white-space: normal; overflow-wrap: anywhere;/)
    assert.match(body!, /\.is-at-m \{ order: 1; flex: 0 0 100%;/)
    assert.doesNotMatch(body!, /display: none/)
    assert.ok(time > 280, 'at 280 px the time is hidden')
  })

  test('a row with a mark sends it to the line below from 459px down, the name whole; a row without one does not change there', () => {
    const block = /@container attach \(max-width: 459px\) \{\r?\n([\s\S]*?)\r?\n\}/.exec(css)
    assert.ok(block, 'the block at 459px')
    const body = block[1]!
    for (const line of body.split(/\r?\n/)) assert.match(line, /^\s*\.is-at\.has-m\b/, line)
    assert.match(body, /\.is-at\.has-m \{ flex-wrap: wrap;/)
    assert.match(body, /\.is-at\.has-m > \.is-at-n \{[^}]*white-space: normal; overflow-wrap: anywhere;/)
    assert.match(body, /\.is-at\.has-m > \.is-at-m \{ order: 1; flex: 0 0 100%;/)
    assert.doesNotMatch(body, /display: none/)
  })

  test('the name is in the text colour, underlined only on hover', () => {
    const n = rule('.is-pane .is-at-n')
    assert.equal(decl(n, 'color'), 'var(--fg)')
    assert.equal(decl(n, 'text-decoration'), undefined)
    assert.equal(decl(rule('.is-pane .is-at-n:hover'), 'text-decoration'), 'underline')
  })

  test('the avatar block and the row buttons never shrink', () => {
    assert.match(decl(rule('.is-at-by'), 'flex') ?? '', /^none$/)
    assert.match(decl(rule('.is-at > .is-ia'), 'flex') ?? '', /^none$/)
  })

  test('the fixed parts fit with the name minimum in the narrowest width, so nothing is left to overflow', () => {
    // icon 14 + name 8ch (~60) + avatar 22 + strip (<= 3 buttons of 22 = 66) + 4 gaps of 8 + padding 18, time hidden below its threshold
    const fixed = 14 + 60 + 22 + 66 + 4 * 8 + 18
    assert.ok(fixed <= 280, `fixed parts ${fixed}px fit in 280px`)
    // with the time (37) shown at its threshold, the same row still fits
    assert.ok(fixed + 37 + 8 <= hiddenBelow('.is-at-t') + 1)
  })

  test('no child of the row contradicts the order: only the name and the mark can shrink', () => {
    for (const sel of ['.is-at-t', '.is-at-by', '.is-at > .is-ia']) {
      const f = decl(rule(sel), 'flex')
      assert.ok(f === undefined || f === 'none', `${sel} does not shrink (flex ${f})`)
    }
  })

  test('in a very narrow section the strip goes, then the avatar; the icon and the name stay', () => {
    const strip = hiddenBelow('.is-at > .is-ia')
    const who = hiddenBelow('.is-at > .is-at-by')
    const time = hiddenBelow('.is-at-t')
    assert.ok(who < strip && strip < time, 'order: time, strip, avatar')
    // widths read from the rules: strip = block sign 22 + talk 22 + caret 14 + link 22
    assert.match(css, /\.is-pane \.is-ia > button \{[^}]*width: 22px/)
    assert.match(css, /\.is-pane \.is-ia > \.is-ot \{ width: 14px/)
    assert.match(css, /\.is-pane \.is-bs \{[^}]*width: 22px/)
    const stripW = 22 + 22 + 14 + 22
    const base = 14 + 8 + 58 + 18
    assert.ok(base + 8 + 22 + 8 + stripW <= strip + 1, 'the strip is shown only when icon, name, avatar and strip fit')
    assert.ok(base + 8 + 22 <= who + 1, 'the avatar is shown only when icon, name and avatar fit')
    assert.ok(base <= 140, 'icon and name fit in 140 px')
  })

  test('hover and focus only color the pins; nothing brings a hidden strip back', () => {
    for (const m of css.matchAll(/^[^\n{]*\.is-ia[^\n{]*\{([^}]*)\}/gm)) {
      if (!/hover|focus-within/.test(m[0].split('{')[0]!)) continue
      assert.doesNotMatch(m[1]!, /display\s*:|visibility\s*:|position\s*:/, m[0].slice(0, 80))
    }
  })
})

describe('item rows on a narrow section', () => {
  const secBelow = (selector: string): number => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = new RegExp(`@container sec \\(max-width: (\\d+)px\\)\\s*\\{(?:[^{}]*\\{[^}]*\\})*?[^{}]*${esc}\\s*\\{\\s*display:\\s*none`).exec(css)
    assert.ok(m, `${selector} is hidden by a container query on sec`)
    return Number(m[1])
  }

  test('the section (one column) is the container, not the pane', () => {
    assert.match(decl(rule('.is-sec'), 'container') ?? '', /^sec\s*\/\s*inline-size$/)
  })

  test('the plan text keeps 8ch and breaks by words', () => {
    assert.equal(decl(rule('.pa .pa-tx'), 'min-width'), '8ch')
    assert.match(css, /@container pane \(min-width: 260px\) \{ \.pa \.pa-hd \{[^}]*minmax\(8ch, 1fr\)/)
    assert.doesNotMatch(css, /^\.pa \.pa-hd \{/m, 'the 5-column override never beats the plan.css rule for a pane under 260px')
  })

  test('the pins go below the width where text (8ch ~58) plus the row paddings no longer fit', () => {
    const pins = secBelow('.is-sb .is-ia')
    // plan row: 62 left + 58 text + 76 right (section padding 12 + pins 58 + 6) = 196
    assert.ok(pins >= 62 + 58 + 76 - 1 + 1 && pins <= 260, `threshold ${pins + 1}`)
    // plain row: 26 + 58 + 64 + section padding 26 = 174
    assert.ok(pins + 1 >= 174)
  })

  test('below the threshold the right padding is released, including the block sign extra', () => {
    const m = new RegExp(`@container sec \\(max-width: ${secBelow('.is-sb .is-ia')}px\\)\\s*\\{([^@]*?)\\n\\}`).exec(css)
    assert.ok(m, 'the same block that takes the pins away')
    assert.match(m[1]!, /\.is-sb \{ --is-sw: 0px; \}/)
    // The line's padding is one number (`--sg`): the signs' width and 6, and the block sign's 22 more. Both fall to the 6.
    assert.equal(decl(rule('.is-it, .is-hq'), '--sg'), 'calc(var(--is-sw, 58px) + 6px)')
    assert.equal(decl(rule('.is-it.has-blk'), '--sg'), 'calc(var(--is-sw, 58px) + 28px)')
    assert.match(decl(rule('.is-pane .is-ih'), 'padding') ?? '', /^4px var\(--sg\) 4px 0$/)
    assert.match(m[1]!, /\.is-sb \.is-it\.has-blk \{ --sg: 6px; \}/)
  })

  test('the plan state words go before the pins', () => {
    assert.ok(secBelow('.pa-st') > secBelow('.is-sb .is-ia'))
  })

  test('the state mark on the left is never hidden by the container', () => {
    for (const m of css.matchAll(/@container sec[^{]*\{((?:[^{}]*\{[^}]*\})*[^}]*)\}/g)) {
      assert.doesNotMatch(m[1]!, /::before|\.pa-g|data-mk/)
    }
  })
})
