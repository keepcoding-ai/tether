// What every answer of a local page carries (refusals and worker scripts too), and how a file is described. Pure functions.

/**
 * Where the page may load from besides its own folder:
 *   offline  nowhere
 *   https    https: too. The policy cannot tell the local network apart: the session's webRequest refuses it. No WebSocket:
 *            one opened by a shared worker never passes through webRequest (Electron 45), and reached a server of this machine.
 */
export type LocalPageNetwork = 'offline' | 'https'

export function contentSecurityPolicy(network: LocalPageNetwork): string {
  const web = network === 'https' ? ' https:' : ''
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:${web}`,
    `style-src 'self' 'unsafe-inline' blob: data:${web}`,
    `img-src 'self' blob: data:${web}`,
    `font-src 'self' blob: data:${web}`,
    `media-src 'self' blob: data:${web}`,
    `connect-src 'self' blob: data:${web}`, // `https:` does not stand for `wss:`
    "worker-src 'self' blob: data:", // a worker of another origin does not exist
    `frame-src 'self' blob: data:${web}`,
    "object-src 'none'",
    "manifest-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ')
}

/** The headers of every answer. `Connection-Allowlist` closes what the CSP does not see (WebRTC, dns-prefetch). */
export function baseHeaders(network: LocalPageNetwork): Record<string, string> {
  return {
    'content-security-policy': contentSecurityPolicy(network),
    ...(network === 'offline' ? { 'connection-allowlist': '(response-origin)' } : {}),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-dns-prefetch-control': 'off',
    'cross-origin-resource-policy': 'same-origin',
  }
}

const JS = 'text/javascript; charset=utf-8'
const JSON_TYPE = 'application/json; charset=utf-8'
const TEXT = 'text/plain; charset=utf-8'

/** HTML, XML and SVG go without a charset: the document says its own. */
const MIME = new Map(Object.entries({
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', xht: 'application/xhtml+xml', xml: 'text/xml', xsl: 'text/xml', svg: 'image/svg+xml',
  css: 'text/css; charset=utf-8', js: JS, mjs: JS, cjs: JS, json: JSON_TYPE, map: JSON_TYPE,
  txt: TEXT, md: TEXT, csv: TEXT, vtt: 'text/vtt; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', pdf: 'application/pdf',
}))

export function mimeOf(name: string): string {
  return MIME.get((/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase()) ?? 'application/octet-stream'
}

export interface ByteRange { start: number; end: number }

/**
 * The range of `Range: bytes=a-b` over a file of `size` bytes. Undefined: none asked, or a form we do not serve (several
 * ranges, another unit), which gets the whole file, as the RFC allows. 'unsatisfiable': 416.
 */
export function rangeOf(header: string | null, size: number): ByteRange | 'unsatisfiable' | undefined {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '')
  if (!m || (m[1] === '' && m[2] === '')) return undefined
  if (m[1] === '') {
    const last = Number(m[2])
    return last === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - last), end: size - 1 }
  }
  const start = Number(m[1])
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  return start >= size || start > end ? 'unsatisfiable' : { start, end }
}
