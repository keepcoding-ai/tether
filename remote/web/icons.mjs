// The installed app's icons, derived from the brand (brand/src/light), the same source the desktop app's icon comes from
// (app/brand-icons.ts ICON_SOURCE_CHAIN): `icons/icon.svg` is the brand's home icon as it is, `icons/favicon.svg` its tab glyph,
// and the PNGs the stores of Android and iOS ask for are drawn here from the home icon's own shapes, with the PNG encoder of
// the app's icons (app/icon.mjs, node:zlib only) and no image library. The brand's drawing is rounded rectangles only (its
// desc says so: shapes only, one group), so each pixel is the coverage of those rectangles, antialiased over one pixel.
// `any` icons keep the tile's rounded corners (transparent); the iOS one and the maskable one are full-bleed on the tile's
// colour (the system cuts them), the symbol whole inside the safe zone (the central circle of 80%) for the maskable one.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodePng } from '../../app/icon.mjs'
import { webDir } from './bundle.mjs'

const brandDir = join(webDir, '..', '..', 'brand', 'src', 'light')
/** The brand's home icon (the desktop app's source) and its tab glyph. */
export const BRAND_ICON = join(brandDir, 'icon.svg')
export const BRAND_FAVICON = join(brandDir, 'favicon.svg')
/** The brand's drawing is on a 100 grid (viewBox 0 0 100 100). */
const GRID = 100
/** How much of the grid the symbol takes in the maskable icon: its corners inside the safe circle (radius 40). */
export const MASKABLE_SCALE = 0.8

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

/**
 * The rectangles of the brand's SVG, in drawing order: position, size, corner, fill or stroke, and whether it belongs to the
 * group `symbol`. Anything this reader cannot draw exactly (a transform, a shape that is not a rect) is refused, so a brand
 * edited in Inkscape never ships a wrong icon in silence.
 */
export function brandShapes(svg) {
  const shapes = []
  let depth = 0
  let symbolAt = -1
  for (const m of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs] = m
    if (tag === 'g') {
      if (close) { if (depth === symbolAt) symbolAt = -1; depth--; continue }
      if (/\btransform=/.test(attrs)) throw new Error('icons: <g transform> no ícone da marca; desenhe sem transform')
      depth++
      if (str(attrs, 'id') === 'symbol' && symbolAt < 0) symbolAt = depth
      continue
    }
    if (tag === 'rect') {
      if (close) continue
      if (/\btransform=/.test(attrs)) throw new Error('icons: <rect transform> no ícone da marca')
      const fill = str(attrs, 'fill') ?? '#000000'
      const stroke = str(attrs, 'stroke')
      shapes.push({
        id: str(attrs, 'id') ?? '', x: num(attrs, 'x', 0), y: num(attrs, 'y', 0), w: num(attrs, 'width', 0), h: num(attrs, 'height', 0),
        r: num(attrs, 'rx', num(attrs, 'ry', 0)),
        fill: fill === 'none' ? undefined : rgb(fill),
        stroke: stroke && stroke !== 'none' ? rgb(stroke) : undefined, sw: num(attrs, 'stroke-width', 1),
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
 * One icon as PNG bytes, `size` px square, from the brand's SVG text. `any`: the whole drawing as the brand has it (the
 * tile's corners transparent). `full`: the tile's colour to the edges and the symbol at `scale` of its size about the centre.
 */
export function renderIcon(svg, size, o = { form: 'any' }) {
  const shapes = brandShapes(svg)
  const k = size / GRID
  let drawn
  let ground
  if (o.form === 'any') drawn = shapes.map(s => ({ ...s, x: s.x * k, y: s.y * k, w: s.w * k, h: s.h * k, r: s.r * k, sw: s.sw * k }))
  else {
    const tile = shapes.find(s => s.id === 'tile') ?? shapes.find(s => !s.symbol && s.fill)
    if (!tile?.fill) throw new Error('icons: o ícone da marca não tem a placa ("tile") para o fundo')
    ground = tile.fill
    const sc = (o.scale ?? 1) * k
    const c = GRID / 2
    drawn = shapes.filter(s => s.symbol).map(s => ({ ...s, x: (s.x - c) * sc + size / 2, y: (s.y - c) * sc + size / 2, w: s.w * sc, h: s.h * sc, r: s.r * sc, sw: s.sw * sc }))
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
  return encodePng(size, rgba)
}

/** The files of `icons/` in the published folder, by published path. */
export function iconFiles() {
  const icon = readFileSync(BRAND_ICON)
  const svg = icon.toString('utf8')
  return new Map([
    ['icons/icon.svg', icon],
    ['icons/favicon.svg', readFileSync(BRAND_FAVICON)],
    ['icons/icon-192.png', renderIcon(svg, 192, { form: 'any' })],
    ['icons/icon-512.png', renderIcon(svg, 512, { form: 'any' })],
    ['icons/icon-maskable-512.png', renderIcon(svg, 512, { form: 'full', scale: MASKABLE_SCALE })],
    ['icons/apple-touch-icon.png', renderIcon(svg, 180, { form: 'full', scale: 1 })],
  ])
}
