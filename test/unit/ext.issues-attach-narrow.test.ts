// The attachment row at a narrow width (extensions/issues/renderer/issues.css). The fake DOM has no layout, so the order in which the row
// gives way is proved from the rules: the name keeps a readable part with "…", the mark shrinks then hides, then the time hides, and the
// avatar and the row's buttons never shrink. Keyed to the section's width (container `attach`), not the window's.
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
function hiddenBelow(selector: string): number {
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

  test('the mark goes first, then the time, both by the section width', () => {
    const mark = hiddenBelow('.is-at-m')
    const time = hiddenBelow('.is-at-t')
    assert.ok(time < mark, 'the time stays longer than the mark')
    assert.ok(time > 280, 'at 280 px the time is hidden')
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
})
