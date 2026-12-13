// The installed app's icons are the tether's own: drawn from the brand's home icon (brand/src/light/icon.svg, the source of
// the desktop app's icon), not from a mark of their own. Proven on the pixels of the PNGs and on the files the build ships.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { inflateSync } from 'node:zlib'
// @ts-expect-error a plain .mjs module of the build, with no types
import { BRAND_FAVICON, BRAND_ICON, MASKABLE_SCALE, brandShapes, iconFiles, renderIcon } from '../../remote/web/icons.mjs'
// @ts-expect-error a plain .mjs module of the build, with no types
import { webDir } from '../../remote/web/bundle.mjs'

type Png = { size: number; px: (x: number, y: number) => [number, number, number, number] }

/** Reads the PNGs of app/icon.mjs's encoder: 8-bit RGBA, one IDAT, filter none on every row. */
function decode(b: Buffer): Png {
  const size = b.readUInt32BE(16)
  const chunks: Buffer[] = []
  for (let at = 8; at < b.length;) {
    const len = b.readUInt32BE(at)
    if (b.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(b.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = inflateSync(Buffer.concat(chunks))
  const stride = size * 4 + 1
  return {
    size,
    px: (x, y) => { const o = y * stride + 1 + x * 4; return [raw[o]!, raw[o + 1]!, raw[o + 2]!, raw[o + 3]!] },
  }
}

const files = iconFiles() as Map<string, Buffer>
const png = (name: string): Png => decode(files.get(`icons/${name}`)!)
const svg = readFileSync(BRAND_ICON as string, 'utf8')
const hex = (c: readonly number[]): string => `#${c.slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('')}`
/** A pixel at a point of the brand's 100 grid. */
const at = (p: Png, gx: number, gy: number): string => hex(p.px(Math.floor(gx * p.size / 100), Math.floor(gy * p.size / 100)))

describe('the icons of the installed app', () => {
  test('are the brand\'s: the SVGs are the brand\'s files byte for byte', () => {
    assert.deepEqual(files.get('icons/icon.svg'), readFileSync(BRAND_ICON as string))
    assert.deepEqual(files.get('icons/favicon.svg'), readFileSync(BRAND_FAVICON as string))
    assert.match(String(BRAND_ICON).replaceAll('\\', '/'), /brand\/src\/light\/icon\.svg$/)
  })

  test('the PNGs show the brand\'s symbol: the two panes and the tether between them, on the dark tile', () => {
    for (const name of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
      const p = png(name)
      assert.equal(at(p, 50, 50), '#6aa6ff', `${name}: the tether in the middle`)
      assert.equal(at(p, 22, 35), '#e8e8ee', `${name}: the left pane`)
      assert.equal(at(p, 71, 50), '#1b1b1f', `${name}: the right pane is an outline (the tile shows inside)`)
      assert.equal(at(p, 50, 85), '#1b1b1f', `${name}: the tile`)
    }
    // The old made-up mark (three blue columns) is gone: where its left column stood, the left pane is.
    assert.notEqual(at(png('icon-512.png'), 33, 40), '#6aa6ff')
  })

  test('"any" keeps the tile\'s rounded corners transparent; the iOS and the maskable ones are full-bleed', () => {
    assert.equal(png('icon-512.png').px(0, 0)[3], 0)
    assert.equal(png('icon-192.png').px(191, 191)[3], 0)
    for (const name of ['apple-touch-icon.png', 'icon-maskable-512.png']) {
      const p = png(name)
      for (const [x, y] of [[0, 0], [p.size - 1, 0], [0, p.size - 1], [p.size - 1, p.size - 1]] as const) {
        assert.deepEqual(p.px(x, y), [0x1b, 0x1b, 0x1f, 255], `${name} (${x},${y})`)
      }
    }
  })

  test('the maskable icon keeps the whole symbol inside the safe zone (the central circle of 80%)', () => {
    const p = png('icon-maskable-512.png')
    const c = p.size / 2
    let symbol = 0
    for (let y = 0; y < p.size; y += 2) {
      for (let x = 0; x < p.size; x += 2) {
        if (hex(p.px(x, y)) === '#1b1b1f') continue
        symbol++
        assert.ok(Math.hypot(x + 0.5 - c, y + 0.5 - c) <= 0.4 * p.size, `(${x},${y}) is outside the safe zone`)
      }
    }
    assert.ok(symbol > 1000, 'the symbol is drawn')
    assert.ok(MASKABLE_SCALE < 1)
  })

  test('a brand the reader cannot draw exactly is refused, never shipped wrong', () => {
    assert.throws(() => brandShapes(svg.replace('<g id="symbol">', '<g id="symbol" transform="scale(2)">')), /transform/)
    assert.throws(() => brandShapes(svg.replace('</svg>', '<path d="M0 0"/></svg>')), /path/)
    assert.throws(() => renderIcon(svg.replace('id="symbol"', 'id="other"'), 16, { form: 'any' }), /symbol/)
  })

  test('the page and the manifest point at them', () => {
    const html = readFileSync(join(webDir as string, 'index.html'), 'utf8')
    assert.match(html, /<link rel="icon" href="icons\/favicon\.svg" type="image\/svg\+xml">/)
    assert.match(html, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/)
    const m = JSON.parse(readFileSync(join(webDir as string, 'manifest.webmanifest'), 'utf8')) as { icons: { src: string; sizes: string; purpose: string }[] }
    for (const i of m.icons) assert.ok(files.has(i.src), `${i.src} is drawn`)
    assert.ok(m.icons.some(i => i.src === 'icons/icon-maskable-512.png' && i.purpose === 'maskable' && i.sizes === '512x512'))
    assert.equal(png('apple-touch-icon.png').size, 180)
  })
})
