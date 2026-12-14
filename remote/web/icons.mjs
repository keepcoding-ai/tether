// The installed app's icons, derived from the brand (brand/src/light), the same source the desktop app's icon comes from
// (app/brand-icons.ts ICON_SOURCE_CHAIN): `icons/icon.svg` is the brand's home icon as it is, `icons/favicon.svg` its tab glyph,
// and the PNGs the stores of Android and iOS ask for are drawn here from the home icon's own shapes, with the PNG encoder of
// the app's icons (app/icon.mjs, node:zlib only) and no image library. The brand's drawing is rounded rectangles only (its
// desc says so: shapes only, one group), so each pixel is the coverage of those rectangles, antialiased over one pixel.
// Every PNG is opaque and full-bleed on the tile's colour (the system cuts them, and a transparent corner would become a white
// plate on iOS): the `any` and the maskable ones share one framing, the symbol whole inside the safe zone (the central circle
// of 80%), and so does the iOS one (one framing everywhere). The launch screens (iPhone, iPad) are the symbol centred on the manifest's
// background colour, drawn by the same rectangle painter.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeIco, encodePng } from '../../app/icon.mjs'
import { webDir } from './bundle.mjs'

const brandDir = join(webDir, '..', '..', 'brand', 'src', 'light')
/** The brand's home icon (the desktop app's source) and its tab glyph. */
export const BRAND_ICON = join(brandDir, 'icon.svg')
export const BRAND_FAVICON = join(brandDir, 'favicon.svg')
/** The brand's drawing is on a 100 grid (viewBox 0 0 100 100). */
const GRID = 100
/** How much of the grid the symbol takes in the `any` and the maskable icons: its corners inside the safe circle (radius 40). */
export const MASKABLE_SCALE = 0.8
/** The launch screen's ground, the manifest's `background_color`. */
export const SPLASH_GROUND = '#141418'
/** The symbol's square on a launch screen, as a fraction of the screen's short side. */
export const SPLASH_SYMBOL = 0.3

const num = (attrs, name, fallback) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)
  if (!m) return fallback
  const n = Number(m[1])
  if (!Number.isFinite(n)) throw new Error(`icons: ${name}="${m[1]}" não é número`)
  return n
}
const str = (attrs, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1]
const rgb = (hex) => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`icons: cor "${hex}" fora do formato #rrggbb`)
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
}

const IDENTITY = { a: 1, tx: 0, ty: 0 }
function transformOf(text) {
  let m = IDENTITY
  const ops = [...text.matchAll(/\s*(translate|scale)\(([^)]*)\)\s*/g)]
  if (ops.map(o => o[0]).join('') !== text) throw new Error(`icons: transform "${text}" fora de translate/scale`)
  for (const [, kind, argText] of ops) {
    const n = argText.split(/[\s,]+/).filter(Boolean).map(Number)
    if (n.length === 0 || n.length > 2 || n.some(v => !Number.isFinite(v))) throw new Error(`icons: transform "${text}" inválido`)
    let o
    if (kind === 'translate') o = { a: 1, tx: n[0], ty: n[1] ?? 0 }
    else {
      if (n.length === 2 && n[0] !== n[1]) throw new Error('icons: scale não uniforme no ícone da marca')
      o = { a: n[0], tx: 0, ty: 0 }
    }
    m = { a: m.a * o.a, tx: m.a * o.tx + m.tx, ty: m.a * o.ty + m.ty }
  }
  return m
}

/**
 * The rectangles of the brand's SVG, in drawing order: position, size, corner, fill or stroke, and whether it belongs to the
 * group `symbol`. Anything this reader cannot draw exactly (a transform, a shape that is not a rect) is refused, so a brand
 * edited in Inkscape never ships a wrong icon in silence. `o.transforms`: a group may carry translate/scale (the favicon's
 * symbol does), read as one uniform scale and a shift; rotation, skew and a scale that is not uniform are still refused.
 */
export function brandShapes(svg, o = {}) {
  const shapes = []
  const stack = [IDENTITY]
  let depth = 0
  let symbolAt = -1
  for (const m of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs] = m
    if (tag === 'g') {
      if (close) { if (depth === symbolAt) symbolAt = -1; depth--; stack.pop(); continue }
      const t = str(attrs, 'transform')
      if (t !== undefined && !o.transforms) throw new Error('icons: <g transform> no ícone da marca; desenhe sem transform')
      const parent = stack[stack.length - 1]
      const local = t === undefined ? IDENTITY : transformOf(t)
      stack.push({ a: parent.a * local.a, tx: parent.a * local.tx + parent.tx, ty: parent.a * local.ty + parent.ty })
      depth++
      if (str(attrs, 'id') === 'symbol' && symbolAt < 0) symbolAt = depth
      continue
    }
    if (tag === 'rect') {
      if (close) continue
      if (/\btransform=/.test(attrs)) throw new Error('icons: <rect transform> no ícone da marca')
      const fill = str(attrs, 'fill') ?? '#000000'
      const stroke = str(attrs, 'stroke')
      const mx = stack[stack.length - 1]
      shapes.push({
        id: str(attrs, 'id') ?? '', x: num(attrs, 'x', 0) * mx.a + mx.tx, y: num(attrs, 'y', 0) * mx.a + mx.ty,
        w: num(attrs, 'width', 0) * mx.a, h: num(attrs, 'height', 0) * mx.a,
        r: num(attrs, 'rx', num(attrs, 'ry', 0)) * mx.a,
        fill: fill === 'none' ? undefined : rgb(fill),
        stroke: stroke && stroke !== 'none' ? rgb(stroke) : undefined, sw: num(attrs, 'stroke-width', 1) * mx.a,
        symbol: symbolAt >= 0,
      })
      continue
    }
    if (/^(path|circle|ellipse|line|polyline|polygon|text|image|use)$/.test(tag)) throw new Error(`icons: <${tag}> no ícone da marca; só retângulos são desenhados aqui`)
  }
  if (!shapes.some(s => s.symbol)) throw new Error('icons: o ícone da marca não tem o grupo "symbol"')
  return shapes
}

/** Coverage (0..1) of a pixel centre by a rounded rect, antialiased over one pixel of its edge (signed distance). */
function cover(px, py, x, y, w, h, r) {
  if (w <= 0 || h <= 0) return 0
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  const dx = Math.abs(px - (x + w / 2)) - (w / 2 - r)
  const dy = Math.abs(py - (y + h / 2)) - (h / 2 - r)
  const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r
  return Math.min(1, Math.max(0, 0.5 - d))
}

/** Coverage of a shape at a pixel (pixel space), its fill and its stroke (the stroke centred on the edge, as SVG draws it). */
function paintsOf(s, px, py) {
  const out = []
  if (s.fill) out.push([s.fill, cover(px, py, s.x, s.y, s.w, s.h, s.r)])
  if (s.stroke) {
    const half = s.sw / 2
    const outer = cover(px, py, s.x - half, s.y - half, s.w + s.sw, s.h + s.sw, s.r + half)
    const inner = cover(px, py, s.x + half, s.y + half, s.w - s.sw, s.h - s.sw, s.r - half)
    out.push([s.stroke, Math.max(0, outer - inner)])
  }
  return out
}

/**
 * The pixels (straight RGBA, `size` square) of the brand's drawing, from its SVG text. `any`: the whole drawing as the brand
 * has it (the tile's corners transparent). `full`: the tile's colour (or `o.ground`) to the edges and the symbol at `scale`
 * of its size about the centre. `o.transforms`: see `brandShapes`.
 */
export function rasterIcon(svg, size, o = { form: 'any' }) {
  const shapes = brandShapes(svg, { transforms: o.transforms })
  const k = size / GRID
  let drawn
  let ground
  if (o.form === 'any') drawn = shapes.map(s => ({ ...s, x: s.x * k, y: s.y * k, w: s.w * k, h: s.h * k, r: s.r * k, sw: s.sw * k }))
  else {
    const tile = shapes.find(s => s.id === 'tile') ?? shapes.find(s => !s.symbol && s.fill)
    if (!tile?.fill) throw new Error('icons: o ícone da marca não tem a placa ("tile") para o fundo')
    ground = o.ground ? rgb(o.ground) : tile.fill
    const sc = (o.scale ?? 1) * k
    const c = GRID / 2
    drawn = shapes.filter(s => s.symbol).map(s => ({ ...s, x: (s.x - c) * sc + size / 2, y: (s.y - c) * sc + size / 2, w: s.w * sc, h: s.h * sc, r: s.r * sc, sw: s.sw * sc }))
  }
  // A pixel outside a shape's box (grown by its stroke and the antialiasing pixel) is never touched by it.
  for (const s of drawn) {
    const pad = (s.stroke ? s.sw / 2 : 0) + 1
    s.x0 = s.x - pad; s.x1 = s.x + s.w + pad; s.y0 = s.y - pad; s.y1 = s.y + s.h + pad
  }
  const rgba = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = i + 0.5
      const y = j + 0.5
      // Premultiplied "over", shape after shape in the brand's order.
      let a = ground ? 1 : 0
      const acc = ground ? [...ground] : [0, 0, 0]
      for (const s of drawn) {
        if (x < s.x0 || x > s.x1 || y < s.y0 || y > s.y1) continue
        for (const [colour, cov] of paintsOf(s, x, y)) {
          if (cov <= 0) continue
          for (let c = 0; c < 3; c++) acc[c] = colour[c] * cov + acc[c] * (1 - cov)
          a = cov + a * (1 - cov)
        }
      }
      const o4 = (j * size + i) * 4
      for (let c = 0; c < 3; c++) rgba[o4 + c] = a > 0 ? Math.round(acc[c] / a) : 0
      rgba[o4 + 3] = Math.round(a * 255)
    }
  }
  return rgba
}

/** One icon as PNG bytes (see `rasterIcon`). */
export function renderIcon(svg, size, o = { form: 'any' }) {
  return encodePng(size, rasterIcon(svg, size, o))
}

/**
 * A launch screen as PNG bytes, `w` x `h` pixels: the manifest's ground to the edges and the brand's symbol centred, in a
 * square of `SPLASH_SYMBOL` of the short side. Only that square is painted shape by shape; the rest is a flat fill.
 */
export function renderSplash(svg, w, h, marks = new Map()) {
  const side = Math.round(Math.min(w, h) * SPLASH_SYMBOL)
  // The portrait and the landscape screen of a device share their square: `marks` keeps it by side.
  let mark = marks.get(side)
  if (!mark) marks.set(side, mark = rasterIcon(svg, side, { form: 'full', scale: 1, ground: SPLASH_GROUND }))
  const [r, g, b] = rgb(SPLASH_GROUND)
  const rgba = new Uint8Array(w * h * 4)
  new Uint32Array(rgba.buffer).fill((255 << 24 | b << 16 | g << 8 | r) >>> 0) // little-endian R,G,B,A
  const left = Math.floor((w - side) / 2)
  const top = Math.floor((h - side) / 2)
  for (let y = 0; y < side; y++) rgba.set(mark.subarray(y * side * 4, (y + 1) * side * 4), ((top + y) * w + left) * 4)
  return encodePng(w, rgba, h)
}

/**
 * The iPhones and iPads that ask for a launch screen (`apple-touch-startup-image`): the screen in CSS points and the pixel
 * ratio, which is how Safari tells them apart (device-width, device-height, -webkit-device-pixel-ratio). The picture is
 * `w * ratio` x `h * ratio`, in portrait; the landscape one is the same turned.
 */
export const STARTUP_SCREENS = [
  { w: 440, h: 956, ratio: 3, of: 'iPhone 16 Pro Max' },
  { w: 402, h: 874, ratio: 3, of: 'iPhone 16 Pro' },
  { w: 430, h: 932, ratio: 3, of: 'iPhone 15 Pro Max, 15 Plus, 14 Pro Max' },
  { w: 393, h: 852, ratio: 3, of: 'iPhone 16, 15, 15 Pro, 14 Pro' },
  { w: 428, h: 926, ratio: 3, of: 'iPhone 14 Plus, 13 Pro Max, 12 Pro Max' },
  { w: 390, h: 844, ratio: 3, of: 'iPhone 14, 13, 13 Pro, 12, 12 Pro' },
  { w: 375, h: 812, ratio: 3, of: 'iPhone 13 mini, 12 mini, 11 Pro, XS, X' },
  { w: 414, h: 896, ratio: 3, of: 'iPhone 11 Pro Max, XS Max' },
  { w: 414, h: 896, ratio: 2, of: 'iPhone 11, XR' },
  { w: 414, h: 736, ratio: 3, of: 'iPhone 8 Plus, 7 Plus, 6s Plus' },
  { w: 375, h: 667, ratio: 2, of: 'iPhone SE 2 and 3, 8, 7, 6s' },
  { w: 320, h: 568, ratio: 2, of: 'iPhone SE 1, 5s' },
  { w: 1032, h: 1376, ratio: 2, of: 'iPad Pro 13 inch' },
  { w: 1024, h: 1366, ratio: 2, of: 'iPad Pro 12.9 inch' },
  { w: 834, h: 1210, ratio: 2, of: 'iPad Pro 11 inch (M4)' },
  { w: 834, h: 1194, ratio: 2, of: 'iPad Pro 11 inch' },
  { w: 834, h: 1112, ratio: 2, of: 'iPad Pro 10.5 inch, Air 3' },
  { w: 820, h: 1180, ratio: 2, of: 'iPad Air 4 and 5, iPad 10' },
  { w: 810, h: 1080, ratio: 2, of: 'iPad 7, 8 and 9' },
  { w: 744, h: 1133, ratio: 2, of: 'iPad mini 6' },
  { w: 768, h: 1024, ratio: 2, of: 'iPad mini 5, iPad 5 and 6, Air 2' },
]

/** Every launch screen: its published path, the picture's size and the media query that picks it, portrait then landscape. */
export function startupImages() {
  const out = []
  for (const s of STARTUP_SCREENS) {
    for (const orientation of ['portrait', 'landscape']) {
      const [w, h] = orientation === 'portrait' ? [s.w, s.h] : [s.h, s.w]
      out.push({
        path: `splash/${w * s.ratio}x${h * s.ratio}.png`, width: w * s.ratio, height: h * s.ratio,
        media: `(device-width: ${s.w}px) and (device-height: ${s.h}px) and (-webkit-device-pixel-ratio: ${s.ratio}) and (orientation: ${orientation})`,
      })
    }
  }
  const paths = out.map(i => i.path)
  if (new Set(paths).size !== paths.length) throw new Error('icons: duas telas de abertura com o mesmo arquivo')
  return out
}

/** The `<link>`s of the launch screens for index.html. */
export function startupLinks() {
  return startupImages().map(i => `<link rel="apple-touch-startup-image" href="${i.path}" media="${i.media}">`).join('\n')
}

/** The launch screens by published path (not in the shell the worker keeps: iOS asks for them at launch, they weigh much). */
export function startupFiles() {
  const svg = readFileSync(BRAND_ICON, 'utf8')
  const marks = new Map()
  return new Map(startupImages().map(i => [i.path, renderSplash(svg, i.width, i.height, marks)]))
}

/** The files of `icons/` in the published folder, and the three the browsers and iOS ask for at the root, by published path. */
export function iconFiles() {
  const icon = readFileSync(BRAND_ICON)
  const svg = icon.toString('utf8')
  const favicon = readFileSync(BRAND_FAVICON)
  const touch = renderIcon(svg, 180, { form: 'full', scale: MASKABLE_SCALE })
  const tab = favicon.toString('utf8')
  return new Map([
    ['icons/icon.svg', icon],
    ['icons/favicon.svg', favicon],
    ['icons/icon-192.png', renderIcon(svg, 192, { form: 'full', scale: MASKABLE_SCALE })],
    ['icons/icon-512.png', renderIcon(svg, 512, { form: 'full', scale: MASKABLE_SCALE })],
    ['icons/icon-maskable-192.png', renderIcon(svg, 192, { form: 'full', scale: MASKABLE_SCALE })],
    ['icons/icon-maskable-512.png', renderIcon(svg, 512, { form: 'full', scale: MASKABLE_SCALE })],
    ['icons/apple-touch-icon.png', touch],
    // Without these at the root iOS takes another picture and fills it with white.
    ['apple-touch-icon.png', touch],
    ['apple-touch-icon-precomposed.png', touch],
    // The tab's glyph in the ICO container of app/icon.mjs (16, 32 and 48).
    ['favicon.ico', encodeIco([16, 32, 48].map(size => ({ size, rgba: rasterIcon(tab, size, { form: 'any', transforms: true }) })))],
  ])
}
