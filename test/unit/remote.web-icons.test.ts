// The installed app's icons are the tether's own: drawn from the brand's home icon (brand/src/light/icon.svg, the source of
// the desktop app's icon), not from a mark of their own. Proven on the pixels of the PNGs and on the files the build ships.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { inflateSync } from 'node:zlib'
// @ts-expect-error a plain .mjs module of the build, with no types
import { BRAND_FAVICON, BRAND_ICON, MASKABLE_SCALE, SPLASH_GROUND, brandShapes, iconFiles, renderIcon, renderSplash, startupFiles, startupImages, startupLinks } from '../../remote/web/icons.mjs'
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
const at = (p: Png, gx: number, gy: number, scale = 1): string => hex(p.px(Math.floor((50 + (gx - 50) * scale) * p.size / 100), Math.floor((50 + (gy - 50) * scale) * p.size / 100)))

describe('the icons of the installed app', () => {
  test('are the brand\'s: the SVGs are the brand\'s files byte for byte', () => {
    assert.deepEqual(files.get('icons/icon.svg'), readFileSync(BRAND_ICON as string))
    assert.deepEqual(files.get('icons/favicon.svg'), readFileSync(BRAND_FAVICON as string))
    assert.match(String(BRAND_ICON).replaceAll('\\', '/'), /brand\/src\/light\/icon\.svg$/)
  })

  test('the PNGs show the brand\'s symbol: the two panes and the tether between them, on the dark tile', () => {
    // Every icon carries the symbol at MASKABLE_SCALE: one framing on iPhone and Android.
    for (const [name, scale] of [['icon-192.png', MASKABLE_SCALE], ['icon-512.png', MASKABLE_SCALE], ['icon-maskable-192.png', MASKABLE_SCALE], ['icon-maskable-512.png', MASKABLE_SCALE], ['apple-touch-icon.png', MASKABLE_SCALE]] as const) {
      const p = png(name)
      assert.equal(at(p, 50, 50, scale), '#6aa6ff', `${name}: the tether in the middle`)
      assert.equal(at(p, 22, 35, scale), '#e8e8ee', `${name}: the left pane`)
      assert.equal(at(p, 71, 50, scale), '#1b1b1f', `${name}: the right pane is an outline (the tile shows inside)`)
      assert.equal(at(p, 50, 85, scale), '#1b1b1f', `${name}: the tile`)
    }
    // The old made-up mark (three blue columns) is gone: where its left column stood, the left pane is.
    assert.notEqual(at(png('icon-512.png'), 33, 40, MASKABLE_SCALE), '#6aa6ff')
  })

  test('no PNG has a transparent pixel: the corners are the tile\'s colour all the way', () => {
    // The old rule kept the `any` icons' rounded corners transparent. iOS takes an `any` icon when no apple-touch-icon is at
    // the root, and fills the transparent corners with white (a white plate round a dark icon); Android's `any` is shown
    // as it is, so an opaque square is also what both want. One framing for both: the `any` icons are drawn like the
    // maskable ones (full-bleed, the symbol inside the safe zone), and the system rounds them.
    for (const name of ['icon-192.png', 'icon-512.png', 'icon-maskable-192.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
      const p = png(name)
      for (const [x, y] of [[0, 0], [p.size - 1, 0], [0, p.size - 1], [p.size - 1, p.size - 1]] as const) {
        assert.deepEqual(p.px(x, y), [0x1b, 0x1b, 0x1f, 255], `${name} (${x},${y})`)
      }
      for (let y = 0; y < p.size; y += 3) for (let x = 0; x < p.size; x += 3) assert.equal(p.px(x, y)[3], 255, `${name} (${x},${y})`)
    }
    assert.deepEqual(files.get('icons/icon-192.png'), files.get('icons/icon-maskable-192.png'), 'one framing: the same drawing')
  })

  test('the files the browsers and iOS ask for at the root are there: apple-touch-icon (180, opaque), its precomposed twin and favicon.ico', () => {
    for (const name of ['apple-touch-icon.png', 'apple-touch-icon-precomposed.png']) {
      assert.deepEqual(files.get(name), files.get('icons/apple-touch-icon.png'), name)
      assert.equal(decode(files.get(name)!).size, 180)
    }
    const ico = files.get('favicon.ico')!
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 3], 'an ICO of three images')
    assert.deepEqual([0, 1, 2].map(n => ico[6 + n * 16]), [16, 32, 48])
  })

  test('every device has its launch screen: the manifest\'s ground, the symbol in the middle, one media query each', () => {
    const list = startupImages() as { path: string; width: number; height: number; media: string }[]
    assert.equal(list.length, 42)
    assert.equal(new Set(list.map(i => i.path)).size, list.length)
    assert.equal(new Set(list.map(i => i.media)).size, list.length)
    for (const i of list) assert.match(i.media, /^\(device-width: \d+px\) and \(device-height: \d+px\) and \(-webkit-device-pixel-ratio: [23]\) and \(orientation: (portrait|landscape)\)$/)
    const links = String(startupLinks())
    assert.equal(links.split('\n').length, 42)
    assert.match(links, /<link rel="apple-touch-startup-image" href="splash\/1290x2796\.png" media="\(device-width: 430px\) and \(device-height: 932px\) and \(-webkit-device-pixel-ratio: 3\) and \(orientation: portrait\)">/)
    assert.match(links, /href="splash\/2796x1290\.png" media="\(device-width: 430px\) and \(device-height: 932px\) and \(-webkit-device-pixel-ratio: 3\) and \(orientation: landscape\)"/)
    const manifest = JSON.parse(readFileSync(join(webDir as string, 'manifest.webmanifest'), 'utf8')) as { background_color: string }
    assert.equal(manifest.background_color, SPLASH_GROUND)
    // One screen on the pixels (the whole set is drawn by the same function): the corners are the ground, the middle the symbol.
    const p = decode(renderSplash(svg, 750, 1334) as Buffer)
    assert.equal(p.size, 750)
    assert.equal(hex(p.px(0, 0)), SPLASH_GROUND)
    assert.equal(hex(p.px(749, 1333)), SPLASH_GROUND)
    assert.equal(hex(p.px(375, 667)), '#6aa6ff')
  })

  test('the launch screens are not part of the shell the worker keeps', () => {
    assert.ok(![...files.keys()].some(k => k.startsWith('splash/')))
    assert.equal((startupFiles() as Map<string, Buffer>).size, 42)
  })

  test('the maskable icon keeps the whole symbol inside the safe zone (the central circle of 80%)', () => {
    for (const name of ['icon-maskable-512.png', 'icon-maskable-192.png', 'icon-512.png', 'icon-192.png']) safeZone(png(name))
    assert.ok(MASKABLE_SCALE < 1)
  })

  function safeZone(p: Png): void {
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
  }

  test('a brand the reader cannot draw exactly is refused, never shipped wrong', () => {
    assert.throws(() => brandShapes(svg.replace('<g id="symbol">', '<g id="symbol" transform="scale(2)">')), /transform/)
    // The tab glyph's own translate/scale is read (for favicon.ico), but a rotation or a skewed scale never is.
    const tab = readFileSync(BRAND_FAVICON as string, 'utf8')
    assert.throws(() => brandShapes(tab), /transform/)
    assert.ok((brandShapes(tab, { transforms: true }) as { id: string; x: number }[]).some(s => s.id === 'pane-left' && s.x > 4))
    assert.throws(() => brandShapes(tab.replace('scale(0.84)', 'rotate(10)'), { transforms: true }), /translate\/scale/)
    assert.throws(() => brandShapes(tab.replace('scale(0.84)', 'scale(1, 2)'), { transforms: true }), /uniforme/)
    assert.throws(() => brandShapes(svg.replace('</svg>', '<path d="M0 0"/></svg>')), /path/)
    assert.throws(() => renderIcon(svg.replace('id="symbol"', 'id="other"'), 16, { form: 'any' }), /symbol/)
  })

  test('the page and the manifest point at them', () => {
    const html = readFileSync(join(webDir as string, 'index.html'), 'utf8')
    assert.match(html, /<link rel="icon" href="icons\/favicon\.svg" type="image\/svg\+xml">/)
    assert.match(html, /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/)
    const m = JSON.parse(readFileSync(join(webDir as string, 'manifest.webmanifest'), 'utf8')) as { icons: { src: string; sizes: string; purpose: string }[] }
    for (const i of m.icons) assert.ok(files.has(i.src), `${i.src} is drawn`)
    // Every `any` icon of the manifest is an opaque PNG: a transparent corner (the SVG's) can bring the white plate back.
    for (const i of m.icons.filter(x => x.purpose === 'any')) {
      assert.match(i.src, /\.png$/, `${i.src}: "any" is a PNG`)
      const p = decode(files.get(i.src)!)
      for (let y = 0; y < p.size; y += 3) for (let x = 0; x < p.size; x += 3) assert.equal(p.px(x, y)[3], 255, `${i.src} (${x},${y})`)
    }
    assert.ok(!m.icons.some(i => i.src.endsWith('.svg')), 'the SVG stays published, not listed')
    assert.ok(m.icons.some(i => i.src === 'icons/icon-maskable-512.png' && i.purpose === 'maskable' && i.sizes === '512x512'))
    assert.equal(png('apple-touch-icon.png').size, 180)
  })
})
