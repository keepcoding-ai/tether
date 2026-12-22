// The internal address of local pages: `tether-file://<id>/path`, one random id per opened folder. Pure functions (no Electron,
// no disk). The address is split by hand, so no URL parser normalises it first, and each name is decoded exactly once.
import { randomBytes } from 'node:crypto'
import { namesRefusal, namesUnder, pathsOf, type Platform } from './path-rules.ts'
import { Refused } from './refusal.ts'

export const LOCAL_PAGE_SCHEME = 'tether-file'

/**
 * What the scheme may do, and nothing else:
 *   standard         an origin per id, relative addresses, storage, module scripts
 *   supportFetchAPI  fetch() and XHR of the folder's own files
 *   stream           audio and video read in pieces
 * Without `secure` a page has no WebTransport and no service worker. `bypassCSP` would turn the policy of headers.ts off.
 */
export const LOCAL_PAGE_PRIVILEGES = Object.freeze({ standard: true, supportFetchAPI: true, stream: true } as const)

const MAX_ADDRESS = 4096
const MAX_NAMES = 64

/** What an address is converted against: the folder's id, its real path and the path it was opened by. */
export interface AddressRoot {
  readonly id: string
  readonly path: string
  readonly askedPath: string
}

/** A new folder's id: 128 random bits. The letter in front keeps the host from ever reading as a number. */
export function newLocalPageId(): string {
  return `f${randomBytes(16).toString('hex')}`
}

/** The checked names of an address of the folder `id`. Throws Refused. */
export function parseAddress(url: string, id: string): string[] {
  if (url.length > MAX_ADDRESS) throw new Refused('address')
  const m = /^tether-file:\/\/([^/?#]*)(\/[^?#]*)?(?:[?#][\s\S]*)?$/.exec(url)
  if (!m) throw new Refused('address')
  if (m[1] !== id) throw new Refused('other-folder')
  const names = (m[2] ?? '/').slice(1).split('/').map(decodeName)
  if (names.length > MAX_NAMES) throw new Refused('address')
  const why = namesRefusal(names)
  if (why) throw new Refused(why)
  return names
}

function decodeName(name: string): string {
  try { return decodeURIComponent(name) } catch { throw new Refused('address') }
}

/** The address of a local file, or undefined when it is outside the folder or its name is refused. Text only. */
export function addressOfPath(root: AddressRoot, file: string, platform: Platform = process.platform): string | undefined {
  if (!pathsOf(platform).isAbsolute(file)) return undefined
  const names = namesUnder(root.path, file, platform) ?? namesUnder(root.askedPath, file, platform)
  if (!names || names.length === 0 || namesRefusal(names)) return undefined
  try {
    return `${LOCAL_PAGE_SCHEME}://${root.id}/${names.map(encodeURIComponent).join('/')}`
  } catch {
    return undefined // half of a surrogate pair: a name no address can carry
  }
}

const MAX_FRAGMENT = 1024

/**
 * The address with the page's fragment. Everything a URL parser could rewrite is encoded here, so the address the webview
 * is given stays, byte for byte, the one that was answered.
 */
export function withFragment(address: string, fragment: unknown): string {
  if (typeof fragment !== 'string' || fragment === '' || fragment.length > MAX_FRAGMENT) return address
  return `${address}#${fragment.toWellFormed().replace(/[^A-Za-z0-9\-._~!$&()*+,;=:@/?%]+/g, run => encodeURIComponent(run).replace(/'/g, '%27'))}`
}

/** The local path an address names, or undefined when it is refused. Text only: reading it is up to openLocalFile. */
export function pathOfAddress(root: AddressRoot, url: string, platform: Platform = process.platform): string | undefined {
  try {
    return pathsOf(platform).join(root.path, ...parseAddress(url, root.id))
  } catch {
    return undefined
  }
}
