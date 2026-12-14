// What the window reads of the installed extensions: `tether-ext://<id>/<digest>/<file>`, Request in, Response out, as
// `protocol.handle` wants it but with no Electron here. Only a file the registry lists is served, of an extension that is on,
// under the digest installed now, whose real path is inside the extension's folder and whose content is the one installed.
// Anything else is the same empty 404.
import { readFile } from 'node:fs/promises'
import { EXTERNAL_EXT_SCHEME } from '../shared/external-ext.ts'
import { isContent, realFileIn, type InstalledExtension } from '../../src/core/installed-extensions.ts'
import { mimeOf } from './local-page/headers.ts'

/**
 * What the scheme may do:
 *   standard         a host and a path, so a module's relative `import` resolves
 *   secure           a page that asks for secure sources takes it
 *   supportFetchAPI  fetched as a module script is
 *   corsEnabled      a module of another origin (the page is file:) is a CORS request
 */
export const EXTERNAL_EXT_PRIVILEGES = Object.freeze({ standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } as const)

export interface ExternalExtHandlerDeps {
  extensions: readonly InstalledExtension[]
  isOn(id: string): boolean
}

// The page's origin is opaque (file:), which no value but `*` names for sure.
const BASE_HEADERS = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
const ADDRESS = new RegExp(`^${EXTERNAL_EXT_SCHEME}://([^/?#]+)/([^/?#]+)/([^?#]+)(?:[?#][\\s\\S]*)?$`)

export function createExternalExtHandler(deps: ExternalExtHandlerDeps): (request: Request) => Promise<Response> {
  const byId = new Map(deps.extensions.map(x => [x.manifest.id, x]))

  /** The real path an address may read, and the name it was asked by. */
  const resolve = async (url: string): Promise<{ path: string; file: string; sha256: string } | undefined> => {
    const m = ADDRESS.exec(url)
    if (!m) return undefined
    const ext = byId.get(m[1]!)
    if (!ext || ext.digest !== m[2] || !deps.isOn(ext.manifest.id)) return undefined
    const file = decodeURIComponent(m[3]!)
    if (!Object.hasOwn(ext.files, file)) return undefined
    const path = await realFileIn(ext.dir, file)
    return path === undefined ? undefined : { path, file, sha256: ext.files[file]! }
  }

  return async request => {
    const refuse = (status: number, headers: Record<string, string> = {}): Response => new Response(null, { status, headers: { ...BASE_HEADERS, ...headers } })
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, { allow: 'GET, HEAD' })
    try {
      const found = await resolve(request.url)
      if (!found) return refuse(404)
      const body = await readFile(found.path)
      if (!isContent(body, found.sha256)) return refuse(404)
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers: { ...BASE_HEADERS, 'content-type': mimeOf(found.file), 'content-length': String(body.length) } })
    } catch {
      return refuse(404) // a name that does not decode, a folder, a file gone meanwhile
    }
  }
}
