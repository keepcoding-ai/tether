// The service worker: the shell only (index.html, app.js, app.css, the manifest, the icons), so the installed app opens with no
// network and says "seu tether está offline" itself. The build writes three constants into this file: the list of files it
// produced, a version (the hash of their bytes) and the release key's public half (empty when the build is not signed). One
// cache per version; the file is never cached by name of a path the build did not list, and nothing of a session or of the
// house passes through here.
//
// Update: a new worker installs in the background and waits (no skipWaiting at install). It takes over when the page is next
// opened with no tab on the old one, or when the person taps "Há uma versão nova. Recarregar" (a message from a window of
// the scope, update-rules.ts). A screen in use is never swapped under the person.
// The one exception is the change of front door (a build with pair.html over a kept version without it): the new worker takes
// over by itself, so the very next load of `/` is the new page. What is on the screen stays as it is until that load.
//
// Notices (RR4 step 4.4): a push from the house arrives here already opened by the browser (it holds the subscription's
// keys; this file never sees one). What passes parsePushNotice is shown, and nothing is kept: no key of a session, no
// record of the house, no cache write. A tap opens (or brings forward) the app at the place the notice names, by its query.
import { cacheName, CACHE_PREFIX, shellKey } from './shell-cache.ts'
import { loadShell } from './release.ts'
import { OPEN_PLACE } from './afar/notice-place.ts'
import { isSkipWaiting, mayAskUpdate } from './update-rules.ts'
import { parsePushNotice, PUSH_TITLE } from '../../../src/remote/webpush.ts'

declare const __SHELL_FILES__: readonly string[]
declare const __SHELL_VERSION__: string
/** The release key's public half (base64url), or '' for a build with no release key, whose install verifies nothing. */
declare const __RELEASE_KEY__: string

/** The few members of the worker's scope this file uses (the page's DOM types are the ones the program has). */
interface Wait { waitUntil(p: Promise<unknown>): void }
interface FetchEv extends Wait { request: Request; respondWith(r: Promise<Response>): void }
interface PushEv extends Wait { data: { json(): unknown } | null }
interface MsgEv extends Wait { data: unknown; source: { url?: unknown; navigate?(url: string): Promise<unknown> } | null }
interface ShownNotice { data: unknown; close(): void }
interface ClickEv extends Wait { notification: ShownNotice }
interface WindowClient { url: string; focus(): Promise<unknown>; navigate(url: string): Promise<unknown>; postMessage(message: unknown): void }
interface Scope {
  registration: { scope: string; waiting: unknown; showNotification(title: string, o: { body: string; tag: string; icon: string; badge: string; data: { url: string; tag?: string }; renotify: boolean }): Promise<void> }
  clients: { matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>; openWindow(url: string): Promise<unknown> }
  addEventListener(type: 'install' | 'activate', fn: (e: Wait) => void): void
  addEventListener(type: 'fetch', fn: (e: FetchEv) => void): void
  skipWaiting(): Promise<void>
  addEventListener(type: 'message', fn: (e: MsgEv) => void): void
  addEventListener(type: 'push', fn: (e: PushEv) => void): void
  addEventListener(type: 'notificationclick', fn: (e: ClickEv) => void): void
}
const sw = self as unknown as Scope

const NAME = cacheName(__SHELL_VERSION__)
const at = (file: string): string => new URL(file, sw.registration.scope).href
/** The page that pairs, where the front door is the app's own screen (build.mjs `--afar`). */
const PAIR_PAGE = 'pair.html'
const WHOLE = __SHELL_FILES__.includes(PAIR_PAGE)

/** A version is kept here from when `/` was the page that pairs and lists. */
async function oldFrontDoor(): Promise<boolean> {
  for (const name of await caches.keys()) {
    if (name.startsWith(CACHE_PREFIX) && name !== NAME && !(await (await caches.open(name)).match(at(PAIR_PAGE)))) return true
  }
  return false
}

/** One published file as fetched for the install: its bytes (what the manifest proves) and the headers it came with. */
interface Got { bytes: Uint8Array<ArrayBuffer>; headers: Headers }

async function fetchFile(file: string): Promise<Got> {
  // `reload`: the copy is the one the server has now, not one the browser's HTTP cache kept from another version.
  const res = await fetch(new Request(at(file), { cache: 'reload' }))
  if (!res.ok) throw new Error(`${file}: ${res.status}`)
  // The origin's headers stay with the kept copy (the page's COOP and policies come with index.html); the body is already
  // decoded, so its encoding and length no longer describe it.
  const headers = new Headers(res.headers)
  headers.delete('content-encoding')
  headers.delete('content-length')
  return { bytes: new Uint8Array(await res.arrayBuffer()), headers }
}

// With a release key (a signed build), every file is proven against the signed manifest before anything is kept (release.ts);
// one failure and the install rejects, so the browser drops this worker and the version in use keeps serving. Nothing is
// written to the cache until every file has passed.
sw.addEventListener('install', e => {
  e.waitUntil((async () => {
    let shell: [string, Got][]
    try {
      shell = await loadShell({ key: __RELEASE_KEY__, version: __SHELL_VERSION__, files: __SHELL_FILES__, get: fetchFile })
    } catch (err) {
      console.error(`tether: a versão ${__SHELL_VERSION__} do aplicativo foi recusada (${err instanceof Error ? err.message : String(err)}); a versão anterior segue servindo`)
      throw err
    }
    const cache = await caches.open(NAME)
    for (const [file, got] of shell) await cache.put(at(file), new Response(got.bytes, { headers: got.headers }))
    if (WHOLE && await oldFrontDoor()) await sw.skipWaiting()
  })())
})

sw.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== NAME) await caches.delete(name)
  })())
})

// The way a waiting version takes over: the person tapped "Recarregar" on a window of this scope and the page said so
// (update-rules.ts). Nothing else starts it, so a screen in use is never swapped by itself.
sw.addEventListener('message', e => {
  if (!isSkipWaiting(e.data) || !mayAskUpdate(e.source?.url, sw.registration.scope)) return
  const from = e.source
  // This version already took over by itself (oldFrontDoor): the page that asks waits for a change that has passed.
  if (WHOLE && !sw.registration.waiting && typeof from?.url === 'string') { e.waitUntil(from.navigate?.(from.url).catch(() => undefined) ?? Promise.resolve()); return }
  e.waitUntil(sw.skipWaiting())
})

sw.addEventListener('fetch', e => {
  const key = shellKey(e.request.method, e.request.url, sw.registration.scope, __SHELL_FILES__)
  if (key === undefined) return
  e.respondWith((async () => {
    const hit = await (await caches.open(NAME)).match(at(key))
    if (hit) return hit
    // Not kept (an install cut short): the network answers, and nothing is put in the cache from here.
    try { return await fetch(e.request) } catch { return Response.error() }
  })())
})

/** The address a notice opens: the app's own scope with the notice's query, never anything else. */
function placeOf(query: unknown): string {
  const scope = sw.registration.scope
  return typeof query === 'string' && /^\?(?:c=[A-Za-z0-9_.:-]{1,80}|tab=waiting)$/.test(query) ? `${scope}${query}` : scope
}

sw.addEventListener('push', e => {
  let raw: unknown
  try { raw = e.data?.json() } catch { raw = undefined }
  const n = parsePushNotice(raw)
  // A push must show something (userVisibleOnly): one that does not parse says only that the tether called. What parses
  // holds only the house's fixed words (no name, no text: the screen may be locked), so nothing here can name anyone.
  const title = n?.title ?? PUSH_TITLE
  const body = n?.body ?? 'Há algo para você no tether.'
  e.waitUntil(sw.registration.showNotification(title, {
    body, tag: n?.tag ?? 'tether', icon: at('icons/icon-192.png'), badge: at('icons/icon-192.png'), data: { url: placeOf(n?.url), ...(n ? { tag: n.tag } : {}) }, renotify: true,
  }))
})

sw.addEventListener('notificationclick', e => {
  e.notification.close()
  const d = e.notification.data as { url?: unknown; tag?: unknown } | null
  const said = placeOf(typeof d?.url === 'string' ? d.url.slice(sw.registration.scope.length) : undefined)
  // The app's own screen has no tab of who waits: it goes to the agent, which only the notice's opaque tag names.
  const url = WHOLE && typeof d?.tag === 'string' && /^a:[0-9a-f]{16}$/.test(d.tag) ? `${sw.registration.scope}?a=${d.tag.slice(2)}` : said
  e.waitUntil((async () => {
    const windows = (await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(c => c.url.startsWith(sw.registration.scope))
    const open = (WHOLE ? windows.find(c => !c.url.startsWith(at(PAIR_PAGE))) : undefined) ?? windows[0]
    if (!open) { await sw.clients.openWindow(url); return }
    await open.focus()
    // The app's own screen goes there by itself, with no reload: what was half written in it stays.
    if (WHOLE) { open.postMessage({ type: OPEN_PLACE, search: new URL(url).search }); return }
    if (open.url !== url) await open.navigate(url).catch(() => undefined)
  })())
})
