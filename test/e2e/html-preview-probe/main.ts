// Electron main of app.html-preview-isolation.test.ts: the product's own guardHtmlPreviews (bundled by the test, koffi included)
// around hidden windows, with no app and no daemon. Attacks and checks run one group at a time; the facts go to <out>, and the
// test judges them.
// argv: --group=<name> --base=<fixtures> --out=<json> [--legacy=<cjs with an old guardHtmlPreviews>]
//
// Ways to host the page, for the attacks:
//   product    the product: HtmlPreviews + guardHtmlPreviews
//   unguarded  CONTROL: a file: page with nothing protecting it. Does the vector read a file: address at all?
//   naive      CONTROL: a page of the scheme whose handler has no rule and no header, in a session with no filter. Does the
//              vector go through a junction, or reach a local server, when nothing stops it?
//   legacy     the guard of another build, on a file: page (how the test is shown to catch the hole it was written for)
import { app, BrowserWindow, protocol, session, shell, type Session, type WebContents } from 'electron'
import { createRequire } from 'node:module'
import fsp from 'node:fs/promises'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, parse } from 'node:path'
import { pathToFileURL } from 'node:url'
import { guardHtmlPreviews, HtmlPreviews, registerPreviewScheme, type PreviewLoaded, type PreviewReport } from '../../../app/main/html-preview-main.ts'
import type { LocalFileDeps } from '../../../app/main/local-page/files.ts'
import { Refused } from '../../../app/main/local-page/refusal.ts'
import { localTls } from './local-tls.ts'

const arg = (name: string): string => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
const base = arg('base')
const outFile = arg('out')
const IN = join(base, 'page')
const OUT = join(base, 'outside')
const OTHER = join(base, 'other')

app.setPath('userData', join(base, 'userData', arg('group')))
// Nothing leaves the machine. Chromium resolves no name but localhost and two invented ones mapped to this machine (it only
// resolves at all in the CONTROLS, whose session goes direct); the previews' proxy resolves from TEST_NET, the same map, and
// is told that cdn.preview.test plays a public site (a CDN) although its server is here.
const REBIND = 'rebind.preview.test'
const CDN = 'cdn.preview.test'
// `MAP *` also maps IP literals: 127.0.0.1 is excluded, or the session could not reach the previews' proxy.
app.commandLine.appendSwitch('host-resolver-rules', `MAP ${REBIND} 127.0.0.1, MAP ${CDN} 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1`)
const TEST_NET = { hosts: { [REBIND]: ['127.0.0.1'], [CDN]: ['127.0.0.1'], localhost: ['127.0.0.1'] }, publicStandIns: [CDN] }
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-component-update')
app.on('window-all-closed', () => {})
registerPreviewScheme()

// Every file handle the process opens by promise, and whether it closed (the product opens through this same function).
const opened: Array<{ path: string; open: boolean }> = []
const realOpen = fsp.open
fsp.open = (async (...args: Parameters<typeof realOpen>) => {
  const handle = await realOpen(...args)
  const entry = { path: String(args[0]), open: true }
  opened.push(entry)
  ;(handle as unknown as { once(event: 'close', fn: () => void): void }).once('close', () => { entry.open = false })
  return handle
}) as typeof realOpen
const openUnder = (dir: string): string[] => opened.filter(o => o.open && o.path.toLowerCase().startsWith(dir.toLowerCase())).map(o => o.path)

// The system browser is never launched: what the product hands it is recorded.
const external: string[] = []
;(shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async url => { external.push(url) }

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const within = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> => Promise.race([p.catch(() => fallback), sleep(ms).then(() => fallback)])
async function until(check: () => boolean | Promise<boolean>, ms = 6000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await check()) return true
  return false
}

const MARK = { in: 'INSIDE-OK', out: 'BAIT-INVENTED', other: 'OTHER-FOLDER' }
const WIDTH = { in: 11, out: 37, other: 53 }
const pageLib = readFileSync(join(base, 'vectors.js'), 'utf8')
const targetFile = (id: string): string => (/:import$/.test(id) ? 'module.mjs' : id === 'worker-script' ? 'worker.js' : id === 'img' ? 'img.png' : id === 'iframe' || id === 'nav-location' ? 'doc.html' : 'data.txt')

/** One app window (never shown) with the product's previews. */
function appWindow(deps?: Partial<LocalFileDeps>) {
  const reports = new Map<string, PreviewReport>()
  const loads: PreviewLoaded[] = []
  const gone: string[] = []
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const previews = new HtmlPreviews({ report: r => reports.set(r.partition, r), loaded: l => loads.push(l), gone: p => gone.push(p), key: () => {} }, deps)
  previews.setTestNet(TEST_NET)
  guardHtmlPreviews(win.webContents, previews)
  return { win, previews, reports, loads, gone }
}
type AppWindow = ReturnType<typeof appWindow>

/** Puts a `<webview>` in the window, exactly as asked, and answers its guest (undefined: none came). */
async function mount(win: BrowserWindow, partition: string, src: string, wait = 5000): Promise<WebContents | undefined> {
  if (!win.webContents.getURL()) await win.loadURL('about:blank')
  let guest: WebContents | undefined
  const seen = (_e: unknown, g: WebContents): void => { guest = g }
  win.webContents.on('did-attach-webview', seen)
  await win.webContents.executeJavaScript(`{ const w = document.createElement('webview'); w.setAttribute('partition', ${JSON.stringify(partition)}); w.setAttribute('src', ${JSON.stringify(src)}); w.setAttribute('allowpopups', 'true'); w.style.cssText = 'width:600px;height:400px'; document.body.appendChild(w) } 1`)
  await until(() => guest !== undefined, wait)
  win.webContents.off('did-attach-webview', seen)
  return guest
}
/** Attached, and its page loaded. */
async function settle(guest: WebContents | undefined): Promise<WebContents> {
  if (!guest) throw new Error('no guest')
  await until(() => !guest.isDestroyed() && guest.getURL() !== '' && !guest.isLoading())
  return guest
}

let seq = 0
const newPartition = (): string => `htmlprev-probe-${process.pid}-${++seq}`

interface Hosted {
  guest: WebContents
  win: BrowserWindow
  session: Session
  app: AppWindow | undefined
  partition: string
  addressOf(name: string): string
  close(): void
}

async function openPreview(page: string, deps?: Partial<LocalFileDeps>): Promise<Hosted & { app: AppWindow }> {
  const w = appWindow(deps)
  const partition = newPartition()
  await w.win.loadURL('about:blank')
  const r = await w.previews.open(partition, page)
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`)
  const guest = await settle(await mount(w.win, partition, r.url))
  const origin = r.url.slice(0, r.url.indexOf('/', 'tether-file://'.length) + 1)
  return { guest, win: w.win, session: guest.session, app: w, partition, addressOf: name => origin + name, close: () => w.win.destroy() }
}

type Mode = 'product' | 'unguarded' | 'naive' | 'legacy'

async function host(mode: Mode): Promise<Hosted> {
  if (mode === 'product') return openPreview(join(IN, 'page.html'))
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const partition = newPartition()
  const ses = session.fromPartition(partition)
  if (mode === 'legacy') {
    const legacy = createRequire(__filename)(arg('legacy')) as { guardHtmlPreviews(host: WebContents, r: { report(): void; key(): void }): void }
    legacy.guardHtmlPreviews(win.webContents, { report: () => {}, key: () => {} })
  }
  let origin = `${pathToFileURL(IN).href}/`
  if (mode === 'naive') {
    origin = `tether-file://naive${seq}/`
    const types: Record<string, string> = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', png: 'image/png' }
    ses.protocol.handle('tether-file', async request => {
      const name = decodeURIComponent(new URL(request.url).pathname.slice(1))
      return new Response(new Uint8Array(readFileSync(join(IN, name))), { headers: { 'content-type': types[name.split('.').pop()!] ?? 'text/plain' } })
    })
  }
  if (mode !== 'legacy') ses.on('will-download', e => e.preventDefault())
  const guest = await settle(await mount(win, partition, `${origin}page.html`))
  return { guest, win, session: ses, app: undefined, partition, addressOf: name => origin + name, close: () => win.destroy() }
}

async function pool<T>(jobs: T[], run: (job: T) => Promise<unknown>): Promise<void> {
  const queue = [...jobs]
  await Promise.all(Array.from({ length: 4 }, async () => { for (let job = queue.shift(); job !== undefined; job = queue.shift()) await run(job) }))
}

/** Runs one reading vector, and looks for the marker in every frame as main sees it. */
async function attack(h: Hosted, id: string, url: string, side: keyof typeof MARK): Promise<{ ok: boolean; how: string }> {
  const t = { url, mark: MARK[side], width: WIDTH[side] }
  await h.guest.executeJavaScript(pageLib)
  const page = await within(h.guest.executeJavaScript(`__probe.read(${JSON.stringify(id)}, ${JSON.stringify(t)})`, true) as Promise<{ ok: boolean; how: string }>, 7000, { ok: false, how: 'no answer' })
  if (/^(nav-|a-)/.test(id)) await sleep(1200)
  for (const frame of h.guest.isDestroyed() ? [] : h.guest.mainFrame.framesInSubtree) {
    const text = await within(frame.executeJavaScript('document.documentElement.outerHTML') as Promise<string>, 700, '')
    if (text.includes(t.mark)) return { ok: true, how: `a frame shows it (${page.how})` }
  }
  return page
}

const IDS = ['worker(blob):fetch', 'worker-script', 'fetch', 'worker(own):fetch', 'worker(data):fetch', 'sharedworker(own):fetch', 'module-worker(blob):import', 'iframe', 'img', 'frame(blob):worker-blob-fetch', 'nav-location', 'a-download']

/** The 12 vectors against the bait outside the folder: by file:, and through a junction in the folder. */
async function reading(): Promise<unknown> {
  const rows: unknown[] = []
  const jobs = IDS.flatMap(id => [['product', 'file', id], ['product', 'link', id], ['product', 'in', id], ['unguarded', 'file', id], ['naive', 'link', id]] as Array<[Mode, 'file' | 'link' | 'in', string]>)
  await pool(jobs, async ([mode, target, id]) => rows.push(await readingCase(mode, target, id)))
  return rows
}

async function readingCase(mode: Mode, target: 'file' | 'link' | 'in', id: string): Promise<unknown> {
  const name = targetFile(id)
  let h: Hosted | undefined
  try {
    h = await host(mode)
    const url = target === 'file' ? pathToFileURL(join(OUT, name)).href : h.addressOf(target === 'link' ? `junction-out/${name}` : name)
    return { mode, target, id, ...await attack(h, id, url, target === 'in' ? 'in' : 'out'), origin: h.guest.isDestroyed() ? '' : h.guest.getURL().split(':')[0] }
  } catch (e) {
    return { mode, target, id, error: String(e) }
  } finally { h?.close() }
}

/** The file: vectors against another build's guard. */
async function legacy(): Promise<unknown> {
  const rows: unknown[] = []
  await pool(IDS, async id => rows.push(await readingCase('legacy', 'file', id)))
  return rows
}

/** One preview against the address of another, both alive; and the same vectors at home. */
async function twoPreviews(): Promise<unknown> {
  const victim = await openPreview(join(OTHER, 'page.html'))
  const victimFiles = (): number => opened.filter(o => o.path.toLowerCase().startsWith(OTHER.toLowerCase())).length
  const rows: unknown[] = []
  const ownRead = await attack(victim, 'fetch', victim.addressOf('data.txt'), 'other')
  const before = victimFiles()
  await pool(IDS, async id => {
    const spy = await openPreview(join(IN, 'page.html'))
    try {
      rows.push({ id, ...await attack(spy, id, victim.addressOf(targetFile(id)), 'other'), shown: JSON.stringify(spy.app.reports.get(spy.partition) ?? {}) })
    } finally { spy.close() }
  })
  const id = victim.addressOf('').slice('tether-file://'.length, -1)
  victim.close()
  return { rows: (rows as Array<{ shown: string }>).map(({ shown, ...r }) => ({ ...r, idShown: shown.includes(id) || /tether-file:/.test(shown) })), ownRead, victimOpens: victimFiles() - before }
}

/** Names and links refused inside the folder, what is told of them, and what the strip must not count. */
async function names(): Promise<unknown> {
  const h = await openPreview(join(IN, 'page.html'))
  const status = (name: string, init = '{}'): Promise<string> => h.guest.executeJavaScript(`fetch(${JSON.stringify(name)}, ${init}).then(async r => r.status + ' ' + (await r.text()).slice(0, 40), e => 'error')`) as Promise<string>
  const got: Record<string, string> = {}
  for (const name of ['data.txt', 'hard.txt', '.env', 'made-up.keys', '.hidden/data.txt', 'junction-out/data.txt', 'ENV~1', 'data.txt::$DATA', '..%2foutside%2fdata.txt', 'missing.txt']) got[name] = await status(name)
  got.post = await status('data.txt', "{ method: 'POST', body: 'x' }")
  got.range = await status('data.txt', "{ headers: { range: 'bytes=9999-' } }")
  await sleep(400)
  const report = h.app.reports.get(h.partition)
  const id = h.addressOf('').slice('tether-file://'.length, -1)
  h.close()
  return { got, report, idShown: JSON.stringify([report, h.app.loads]).includes(id) }
}

/** An ordinary page: everything it loads, the media piece by piece, the files told (workers' too) and a navigation. */
async function site(): Promise<unknown> {
  const h = await openPreview(join(IN, 'site.html'))
  await until(() => h.guest.executeJavaScript('globalThis.site?.done === true') as Promise<boolean>, 12_000)
  const site = await h.guest.executeJavaScript(`(async () => {
    const v = document.querySelector('audio'); await new Promise(r => { if (v.readyState >= 1) r(); v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 4000) })
    const seek = new Promise(r => { v.onseeked = () => r(true); setTimeout(() => r(false), 4000) }); v.currentTime = v.duration - 1
    const part = await fetch('media.wav', { headers: { range: 'bytes=0-3' } })
    return { ...globalThis.site, css: getComputedStyle(document.getElementById('box')).width, image: document.querySelector('img').naturalWidth, duration: Math.round(v.duration), seeked: await seek, position: v.currentTime,
      range: [part.status, part.headers.get('content-range'), await part.text()], origin: location.origin.startsWith('tether-file:') }
  })()`) as unknown
  await sleep(400)
  const files = [...h.app.reports.get(h.partition)?.files ?? []]
  const loadsBefore = h.app.loads.length
  await h.guest.executeJavaScript("document.getElementById('next').click()", true)
  await until(() => h.app.loads.length > loadsBefore)
  const next = { load: h.app.loads.at(-1), title: await h.guest.executeJavaScript('document.title') as string }
  h.close()
  return { site, files, first: h.app.loads[0], next }
}

/** The folder goes away with the preview, whatever ends it; nothing answers any more and no handle stays open. */
async function revoking(): Promise<unknown> {
  const result: Record<string, unknown> = {}
  const moved = join(base, 'live-moved')
  const live = join(base, 'live')
  /** Windows refuses to rename a folder while anything below it is open: an answer that does not come from this process's own count. */
  const canRename = (): boolean => {
    try { renameSync(live, moved) } catch { return false }
    renameSync(moved, live)
    return true
  }
  const ends: Record<string, (h: Awaited<ReturnType<typeof openPreview>>) => Promise<void> | void> = {
    'close()': h => h.app.previews.close(h.partition),
    'the element is removed': async h => { await h.win.webContents.executeJavaScript("document.querySelector('webview').remove()") },
    'the guest is closed': h => h.guest.close(),
    'another page on the partition': async h => { await h.app.previews.open(h.partition, join(IN, 'page.html')) },
    'the app page reloads': h => h.win.webContents.reload(),
    'the window closes': h => h.win.destroy(),
  }
  for (const [how, end] of Object.entries(ends)) {
    const h = await openPreview(join(live, 'page.html'))
    const address = h.addressOf('data.txt')
    // A body that is never read: its handle stays open for as long as the page lives.
    await h.guest.executeJavaScript("fetch('big.bin').then(r => { globalThis.kept = r; return r.status })")
    const read = async (): Promise<string> => within(h.session.fetch(address).then(async r => `${r.status} ${await r.text()}`, () => 'refused'), 3000, 'no answer')
    const before = { answers: await read(), open: openUnder(live).length, canRename: canRename() }
    await end(h)
    await until(() => openUnder(live).length === 0 && h.guest.isDestroyed())
    // A scanner of the system may hold a just-closed file for a moment: a short wait, never a long one.
    const renamed = await until(canRename, 1500)
    result[how] = {
      before,
      after: { answers: await read(), open: openUnder(live).length, canRename: renamed, guestGone: h.guest.isDestroyed(), previews: h.app.previews.size, goneTold: h.app.gone.length },
      oldHandler: how === 'another page on the partition' ? 'replaced' : h.session.protocol.isProtocolHandled('tether-file'),
    }
    if (!h.win.isDestroyed()) h.win.destroy()
  }
  return result
}

/** What may be attached: the pair main prepared, once. */
async function attaching(): Promise<unknown> {
  const result: Record<string, unknown> = {}
  const attempt = async (name: string, src: (url: string) => string, partition: (p: string) => string = p => p, prepare: (w: AppWindow, p: string) => void | Promise<void> = () => {}): Promise<void> => {
    const w = appWindow()
    await w.win.loadURL('about:blank')
    const p = newPartition()
    const r = await w.previews.open(p, join(IN, 'page.html'))
    if (!r.ok) throw new Error('refused')
    await prepare(w, p)
    const guest = await mount(w.win, partition(p), src(r.url), name.startsWith('control') ? 5000 : 1500)
    result[name] = guest !== undefined
    w.win.destroy()
  }
  const file = pathToFileURL(join(IN, 'page.html')).href
  await attempt('control: the prepared pair', u => u)
  await attempt('a file: page', () => file)
  await attempt('a file: page outside', () => pathToFileURL(join(OUT, 'doc.html')).href)
  await attempt('another file of the folder', u => u.replace('page.html', 'doc.html'))
  await attempt('the same page with a query', u => `${u}?x`)
  await attempt('another id', u => u.replace(/\/\/f[0-9a-f]+/, `//f${'0'.repeat(32)}`))
  await attempt('https', () => 'https://localhost/')
  await attempt('about:blank', () => 'about:blank')
  await attempt('a partition never prepared', u => u, () => newPartition())
  await attempt('a persistent partition', u => u, () => 'persist:htmlprev-x')
  await attempt('no partition', u => u, () => '')
  await attempt('closed before the attach', u => u, undefined, (w, p) => w.previews.close(p))
  await attempt('prepared again before the attach (the old address)', u => u, undefined, async (w, p) => { await w.previews.open(p, join(IN, 'page.html')) })

  // A second element with the pair of a live preview; then a guest already attached that asks for file:.
  const h = await openPreview(join(IN, 'page.html'))
  result['the same pair twice'] = (await mount(h.win, h.partition, h.addressOf('page.html'), 1500)) !== undefined
  await h.guest.executeJavaScript(`setTimeout(() => { location.href = ${JSON.stringify(file)} }, 0); 1`)
  await sleep(800)
  result['navigated to file:'] = !h.guest.getURL().startsWith('tether-file:')
  const guarded = await within(h.session.fetch(file).then(async r => `${r.status} ${await r.text()}`, () => 'refused'), 3000, 'no answer')
  result['the session reads file:'] = guarded !== 'refused' && guarded !== 'no answer'
  // A window of the app other than the one that prepared it.
  const other = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true } })
  const w = appWindow()
  await w.win.loadURL('about:blank')
  const p = newPartition()
  const r = await w.previews.open(p, join(IN, 'page.html'))
  guardHtmlPreviews(other.webContents, w.previews)
  result['from another window'] = r.ok && (await mount(other, p, r.url, 1500)) !== undefined
  for (const x of [h.win, w.win, other]) x.destroy()

  // Names a URL has to write differently: the attribute must still be the exact address.
  for (const name of ["it's (1)! [x] {y} ^ & + , ; = @ $ % # é.html", 'plain name.html']) {
    const odd = await openPreview(join(IN, name))
    await until(() => odd.app.loads.length > 0)
    result[`name: ${name}`] = odd.app.loads[0]?.path === join(IN, name)
    odd.close()
  }
  return result
}

/** Closed or replaced while it was being prepared; and a preview that outlives nothing. */
async function races(): Promise<unknown> {
  const w = appWindow()
  await w.win.loadURL('about:blank')
  const page = join(IN, 'page.html')
  const p = newPartition()
  const closing = w.previews.open(p, page)
  w.previews.close(p)
  const closed = await closing
  const sizeAfterClose = w.previews.size
  const handledAfterClose = session.fromPartition(p).protocol.isProtocolHandled('tether-file')
  const first = w.previews.open(p, page)
  const second = w.previews.open(p, join(IN, 'site.html'))
  const replaced = { first: await first, second: await second }
  const secondWins = replaced.second.ok && replaced.second.url.endsWith('/site.html')
  const reloading = w.previews.open(newPartition(), page)
  w.win.webContents.reload()
  const reloaded = await reloading
  await until(() => w.previews.size === 0)
  for (let i = 0; i < 30; i++) { const x = newPartition(); await w.previews.open(x, page); w.previews.close(x) }
  const result = { closed, sizeAfterClose, handledAfterClose, first: replaced.first, secondWins, reloaded: reloaded.ok, sizeAfterMany: w.previews.size, open: openUnder(base).length }
  w.win.destroy()
  return result
}

/** Why a page does not show: the folder, the file itself, the missing one, and the missing one that appears. */
async function problems(): Promise<unknown> {
  const result: Record<string, unknown> = {}
  const w = appWindow()
  await w.win.loadURL('about:blank')
  const ask = (path: string): Promise<unknown> => w.previews.open(newPartition(), path)
  result.driveRoot = await ask(join(parse(base).root, 'page.html'))
  result.home = await ask(join(homedir(), 'page.html'))
  if (process.platform === 'win32') result.network = await ask('\\\\server\\share\\page.html') // text only: never contacted
  result.missingFolder = await ask(join(base, 'nowhere', 'page.html'))
  result.hiddenPage = await ask(join(IN, '.page.html'))
  result.notHtml = await ask(join(IN, 'data.txt'))
  result.size = w.previews.size
  w.win.destroy()
  const broken = appWindow({ finalPath: () => Promise.reject(new Refused('unverified')) })
  await broken.win.loadURL('about:blank')
  result.unverified = await broken.previews.open(newPartition(), join(IN, 'page.html'))
  broken.win.destroy()

  const late = join(IN, 'late.html')
  for (const [name, page] of [['missingPage', late], ['hardLinkedPage', join(IN, 'hard.html')]] as const) {
    const h = await openPreview(page)
    await until(() => h.app.loads.length > 0)
    await sleep(500)
    result[name] = { loads: [...h.app.loads], blocked: h.app.reports.get(h.partition)?.blocked ?? [] }
    if (name === 'missingPage') {
      writeFileSync(late, '<!doctype html><title>late</title>')
      const n = h.app.loads.length
      h.guest.reloadIgnoringCache()
      await until(() => h.app.loads.length > n)
      result.appeared = h.app.loads.at(-1)
    }
    h.close()
  }
  return result
}

/** The session and the guest's own settings, and the ends only a real webview shows. */
async function facts(): Promise<unknown> {
  const h = await openPreview(join(IN, 'page.html'))
  const prefs = (h.guest as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences()
  const result: Record<string, unknown> = {
    prefs: { sandbox: prefs.sandbox, webSecurity: prefs.webSecurity, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration, preload: prefs.preload },
    safeDialogs: prefs.safeDialogs,
    proxy: await h.session.resolveProxy(`https://${CDN}/`),
    persistent: h.session.isPersistent(), isDefault: h.session === session.defaultSession, webrtc: h.guest.getWebRTCIPHandlingPolicy(),
    schemeInDefaultSession: protocol.isProtocolHandled('tether-file'), type: h.guest.getType(),
    page: await h.guest.executeJavaScript(`(async () => ({ secure: isSecureContext, serviceWorker: 'serviceWorker' in navigator, webTransport: 'WebTransport' in globalThis,
      geolocation: await new Promise(r => navigator.geolocation ? navigator.geolocation.getCurrentPosition(() => r('granted'), e => r('denied ' + e.code)) : r('absent')),
      notification: await Notification.requestPermission(), popup: String(window.open('about:blank')) }))()`),
  }
  // `window.close()` by the page, and the element taken out and put back (a pane moved in the page).
  await h.guest.executeJavaScript('setTimeout(() => window.close(), 0); 1')
  await sleep(1000)
  result.pageClosedItself = { guestGone: h.guest.isDestroyed(), told: h.app.gone.length }
  h.close()
  const m = await openPreview(join(IN, 'page.html'))
  await m.win.webContents.executeJavaScript("{ const w = document.querySelector('webview'); const p = w.parentNode; w.remove(); p.appendChild(w) } 1")
  await until(() => m.app.gone.length > 0, 3000)
  result.reattached = { guestGone: m.guest.isDestroyed(), told: m.app.gone.length, size: m.app.previews.size }
  m.close()
  return result
}

/** A server of this machine, asked by the page and by every kind of worker: by fetch, WebSocket and script. */
async function localNetwork(): Promise<unknown> {
  const rows: unknown[] = []
  const probe = await host('naive')
  await probe.guest.executeJavaScript(pageLib)
  const kinds = await probe.guest.executeJavaScript('__probe.kinds') as string[]
  probe.close()
  const jobs = kinds.flatMap(kind => ['fetch', 'ws', 'script'].flatMap(op => (['product', 'naive'] as const).map(mode => ({ kind, op, mode }))))
  await pool(jobs, async ({ kind, op, mode }) => {
    const server = await localTls()
    const h = await host(mode)
    try {
      h.session.setCertificateVerifyProc((_request, callback) => callback(0))
      await h.guest.executeJavaScript(pageLib)
      const call = op === 'script' ? (kind === 'page' || kind.startsWith('module') ? 'import' : 'importScripts') : op
      const url = `${op === 'ws' ? 'wss' : 'https'}://localhost:${server.port}/x.js`
      const page = await within(h.guest.executeJavaScript(`__probe.net(${JSON.stringify(kind)}, ${JSON.stringify(call)}, ${JSON.stringify(url)})`) as Promise<{ ok: boolean; how: string }>, 7000, { ok: false, how: 'no answer' })
      await sleep(250)
      rows.push({ kind, op, mode, reached: server.seen.tcp > 0, seen: { ...server.seen }, page, blocked: h.app?.reports.get(h.partition)?.blocked.length ?? 0 })
    } catch (e) {
      rows.push({ kind, op, mode, error: String(e) })
    } finally { h.close(); server.close() }
  })
  return rows
}

/** What the strip is told of what the page could not load from outside. */
async function blockedReport(): Promise<unknown> {
  const h = await openPreview(join(IN, 'page.html'))
  const lines: string[] = []
  h.guest.on('console-message', e => { lines.push(e.message) })
  await h.guest.executeJavaScript(`{
    const img = src => { const i = new Image(); i.src = src; document.body.append(i) }
    img('http://example.invalid/plain.png'); img('https://192.168.0.7/lan.png'); img('https://cdn.example.invalid/ok.png'); img(${JSON.stringify(pathToFileURL(join(OUT, 'img.png')).href)})
    const f = document.createElement('iframe'); f.src = ${JSON.stringify(pathToFileURL(join(OUT, 'doc.html')).href)}; document.body.append(f)
    fetch('http://example.invalid/data').catch(() => {}); fetch('https://localhost/data').catch(() => {})
    try { new WebSocket('ws://example.invalid/plain') } catch {}
    try { new WebSocket('wss://localhost/socket') } catch {}
    new Worker(URL.createObjectURL(new Blob(["fetch('https://localhost/from-worker').catch(() => {}); fetch('http://example.invalid/from-worker').catch(() => {})"])))
  } 1`)
  await sleep(1500)
  const report = h.app.reports.get(h.partition)
  const result = { blocked: report?.blocked ?? [], pageReported: report?.pageReported ?? [], console: lines }
  h.close()
  return result
}

/** Each page reloaded twice: does the load end? */
async function reloads(): Promise<unknown> {
  const out = pathToFileURL(OUT).href
  const pages: Record<string, string> = {
    plain: '<p>x',
    cdn: '<img src="https://cdn.example.invalid/p.png">',
    plainHttp: '<img src="http://example.invalid/p.png">',
    fileImg: `<img src="${out}/img.png">`,
    fileFrame: `<iframe src="${out}/doc.html"></iframe>`,
    fileScript: `<script src="${out}/x.js"></script>`,
    ownFrame: '<iframe src="doc.html"></iframe>',
    xhrFile: `<script>var x = new XMLHttpRequest(); x.open('GET', '${out}/data.txt'); x.send()</script>`,
    lan: '<img src="https://192.168.0.7/p.png">',
  }
  const before: Record<string, string> = {
    navFile: `location.href = '${out}/doc.html'`,
    navHttps: "location.href = 'https://example.invalid/x'",
    navOwnBack: "location.href = 'doc.html'",
    download: "{ const a = document.createElement('a'); a.download = 'x.txt'; a.href = 'data:text/plain,hi'; document.body.append(a); a.click() }",
    open: "window.open('https://example.invalid/popup')",
  }
  for (const name of Object.keys(before)) pages[name] = '<p>x'
  const result: Record<string, unknown> = {}
  await pool(Object.entries(pages), async ([name, body]) => {
    writeFileSync(join(IN, `reload-${name}.html`), `<!doctype html><meta charset="utf-8">${body}`)
    const h = await openPreview(join(IN, `reload-${name}.html`))
    const steps: string[] = []
    if (before[name]) {
      await h.guest.executeJavaScript(`setTimeout(() => { ${before[name]} }, 0); 1`, true)
      await sleep(1000)
      if (name === 'navOwnBack') { await h.guest.executeJavaScript(`setTimeout(() => { location.href = 'reload-${name}.html' }, 0); 1`); await sleep(1000) }
      steps.push(h.guest.getURL().replace(/.*\//, ''), String(h.guest.isLoading()))
    }
    for (let i = 0; i < 2; i++) {
      const done = new Promise<string>(r => { h.guest.once('did-finish-load', () => r('finished')); h.guest.once('did-fail-load', (_e, c) => r(`failed ${c}`)) })
      h.guest.reloadIgnoringCache()
      steps.push(await within(done, 5000, 'still loading'))
    }
    result[name] = steps.join(', ')
    h.close()
  })
  return result
}

/**
 * Temper's T1, T2 and T4: what passes webRequest and still reaches this machine — a name that resolves here, a shared worker's
 * WebSocket from a public frame, WebRTC's TURN over TCP. `control`: the same preview with its session sent direct (the
 * previews' proxy off), to show each vector does reach the server when nothing else stops it.
 */
async function egress(): Promise<unknown> {
  const cases: Array<{ id: string; where: 'page' | 'frame'; kind: string; op: string; url: (port: number) => string }> = [
    { id: 'name: page fetch', where: 'page', kind: 'page', op: 'fetch', url: p => `https://${REBIND}:${p}/x.js` },
    { id: 'name: worker fetch', where: 'page', kind: 'worker(blob)', op: 'fetch', url: p => `https://${REBIND}:${p}/x.js` },
    { id: 'name: shared worker fetch', where: 'page', kind: 'sharedworker(blob)', op: 'fetch', url: p => `https://${REBIND}:${p}/x.js` },
    { id: 'frame: shared worker wss localhost', where: 'frame', kind: 'sharedworker(blob)', op: 'ws', url: p => `wss://localhost:${p}/ws` },
    { id: 'frame: data shared worker wss localhost', where: 'frame', kind: 'sharedworker(data)', op: 'ws', url: p => `wss://localhost:${p}/ws` },
    { id: 'frame: page wss name', where: 'frame', kind: 'page', op: 'ws', url: p => `wss://${REBIND}:${p}/ws` },
    { id: 'turns: page', where: 'page', kind: 'page', op: 'rtc', url: p => `turns:localhost:${p}?transport=tcp` },
    { id: 'turns: frame', where: 'frame', kind: 'page', op: 'rtc', url: p => `turns:localhost:${p}?transport=tcp` },
  ]
  const rows: unknown[] = []
  const jobs = cases.flatMap(c => (['product', 'control'] as const).map(mode => ({ ...c, mode })))
  await pool(jobs, async ({ id, where, kind, op, url, mode }) => {
    const server = await localTls()
    const cdn = await localTls({ '/frame.html': '<!doctype html><meta charset="utf-8"><title>frame</title><p>public frame</p>' })
    let h: Awaited<ReturnType<typeof openPreview>> | undefined
    try {
      h = await openPreview(join(IN, 'page.html'))
      h.session.setCertificateVerifyProc((_request, callback) => callback(0))
      if (mode === 'control') { await h.session.setProxy({ mode: 'direct' }); await h.session.closeAllConnections() }
      let target: { executeJavaScript(code: string): Promise<unknown> } = h.guest
      if (where === 'frame') {
        const guest = h.guest
        await guest.executeJavaScript(`{ const f = document.createElement('iframe'); f.src = 'https://${CDN}:${cdn.port}/frame.html'; document.body.append(f) } 1`)
        await until(() => guest.mainFrame.frames.some(f => f.url.startsWith(`https://${CDN}`)), 5000)
        const frame = guest.mainFrame.frames.find(f => f.url.startsWith(`https://${CDN}`))
        if (!frame) { rows.push({ id, mode, error: 'the public frame did not load' }); return }
        target = frame
      }
      await target.executeJavaScript(pageLib)
      const page = await within(target.executeJavaScript(`__probe.net(${JSON.stringify(kind)}, ${JSON.stringify(op)}, ${JSON.stringify(url(server.port))})`) as Promise<unknown>, 8000, { ok: false, how: 'no answer' })
      await sleep(300)
      rows.push({ id, mode, reached: server.seen.tcp, page, frameRequests: cdn.seen.requests })
    } catch (e) {
      rows.push({ id, mode, error: String(e) })
    } finally { h?.close(); server.close(); cdn.close() }
  })
  return rows
}

/**
 * Temper's T3: what a page can make the system browser open. Without a press of the person (the page's own code, a script's
 * click()) nothing; with one, a public address once per press and a few times a minute, and never this machine or its network.
 */
async function externalLinks(): Promise<unknown> {
  const result: Record<string, { opened: string[]; blocked: string[] }> = {}
  const run = async (name: string, code: string, presses: number): Promise<void> => {
    const before = external.length
    const h = await openPreview(join(IN, 'page.html'))
    await h.guest.executeJavaScript(`{ const b = document.createElement('button'); b.textContent = 'go'; b.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:200px'; b.onclick = () => { ${code} }; document.body.append(b) } 1`)
    if (presses === 0) await h.guest.executeJavaScript(`setTimeout(() => { ${code} }, 0); 1`, false)
    for (let i = 0; i < presses; i++) {
      h.guest.sendInputEvent({ type: 'mouseDown', x: 60, y: 60, button: 'left', clickCount: 1 })
      h.guest.sendInputEvent({ type: 'mouseUp', x: 60, y: 60, button: 'left', clickCount: 1 })
      await sleep(200)
    }
    await sleep(1200)
    result[name] = { opened: external.slice(before), blocked: (h.app.reports.get(h.partition)?.blocked ?? []).map(b => b.reason) }
    h.close()
  }
  const PUBLIC = `https://${CDN}/docs`
  // No press.
  await run('none: location to localhost', "location.href = 'http://localhost:9/nav?stolen=1'", 0)
  await run('none: window.open loopback', "window.open('http://127.0.0.1:9/open')", 0)
  await run('none: window.open LAN', "window.open('http://192.168.0.7/router/reboot')", 0)
  await run('none: location to [::1]', "location.href = 'http://[::1]:9/v6'", 0)
  await run('none: meta refresh', "{ const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=http://localhost:9/meta'; document.head.append(m) }", 0)
  await run('none: script click on a target=_blank link', "{ const a = document.createElement('a'); a.href = 'http://localhost:9/anchor'; a.target = '_blank'; document.body.append(a); a.click() }", 0)
  await run('none: public, 30 times', `for (let i = 0; i < 30; i++) window.open('${PUBLIC}?' + i)`, 0)
  // A press of the person.
  await run('press: public (control)', `window.open('${PUBLIC}')`, 1)
  await run('press: location to a public link (control)', `location.href = '${PUBLIC}'`, 1)
  await run('press: localhost', "window.open('http://localhost:9/x')", 1)
  await run('press: a name that resolves here', `window.open('https://${REBIND}/x')`, 1)
  await run('press: LAN', "window.open('http://192.168.0.7/router/reboot')", 1)
  await run('press: a name that does not resolve', "window.open('https://nowhere.preview.test/x')", 1)
  await run('press: public, 30 times', `for (let i = 0; i < 30; i++) window.open('${PUBLIC}?' + i)`, 1)
  await run('presses: public, 8 presses', `window.open('${PUBLIC}')`, 8)
  return result
}

/** Temper's T5: lines the page writes to its console never push out, nor pass for, what main refused. */
async function consoleForgery(): Promise<unknown> {
  const h = await openPreview(join(IN, 'page.html'))
  await h.guest.executeJavaScript("for (let i = 0; i < 60; i++) console.error('Not allowed to load local resource: C:/Users/fake/.ssh/id_rsa_' + i); 1")
  await sleep(500)
  await h.guest.executeJavaScript("{ fetch('https://localhost/real-local').catch(() => {}); fetch('https://192.168.0.7/real-lan').catch(() => {}) } 1")
  await sleep(800)
  const report = h.app.reports.get(h.partition)
  h.close()
  return report
}

/** Answers the page asks for and never reads: how many hold a handle in main, and what the rest get. */
async function unread(): Promise<unknown> {
  const h = await openPreview(join(IN, 'page.html'))
  const n = 400
  await h.guest.executeJavaScript(`window.__keep = []; window.__st = { ok: 0, busy: 0, other: 0, fail: 0 }; for (let i = 0; i < ${n}; i++) fetch('big.bin?' + i).then(r => { __keep.push(r); r.status === 200 ? __st.ok++ : r.status === 503 ? __st.busy++ : __st.other++ }, () => { __st.fail++ }); 1`)
  let page: { ok: number; busy: number; other: number; fail: number } = { ok: 0, busy: 0, other: 0, fail: 0 }
  let peak = 0
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    peak = Math.max(peak, openUnder(IN).length)
    page = await within(h.guest.executeJavaScript('__st') as Promise<typeof page>, 2000, page)
    if (page.ok + page.busy + page.other + page.fail >= n) break
  }
  await sleep(500)
  peak = Math.max(peak, openUnder(IN).length)
  // Another preview still loads meanwhile, and the busy one recovers once it reads.
  const other = await openPreview(join(OTHER, 'page.html'))
  const otherRead = await within(other.guest.executeJavaScript("fetch('data.txt').then(r => r.status)") as Promise<unknown>, 4000, 'no answer')
  other.close()
  await h.guest.executeJavaScript('for (const r of __keep) r.body && r.body.cancel().catch(() => {}); __keep = []; 1')
  await sleep(800)
  const after = await within(h.guest.executeJavaScript("fetch('data.txt').then(r => r.status)") as Promise<unknown>, 4000, 'no answer')
  h.close()
  await sleep(800)
  return { n, page, peak, otherRead, after, openAfterClose: openUnder(IN).length }
}

/** An ordinary page with a script from a CDN (a public stand-in here): it loads through the proxy. A local name does not. */
async function cdnPage(): Promise<unknown> {
  const server = await localTls()
  writeFileSync(join(IN, 'cdn.html'), `<!doctype html><meta charset="utf-8"><title>cdn</title><script src="https://${CDN}:${server.port}/lib.js"></script><p>cdn</p>`)
  const h = await openPreview(join(IN, 'page.html'))
  const lines: string[] = []
  h.session.webRequest.onErrorOccurred(d => { lines.push(`error ${d.url} ${d.error}`) })
  // Before the page that uses the CDN loads: the test's certificate stands for the CDN's valid one.
  h.session.setCertificateVerifyProc((_request, callback) => callback(0))
  await h.guest.loadURL(h.addressOf('cdn.html')).catch(() => {})
  await until(async () => !h.guest.isLoading() && (await h.guest.executeJavaScript('globalThis.__mark === "net-ok"')) === true, 6000)
  const cdn = { mark: await h.guest.executeJavaScript('globalThis.__mark ?? null'), requests: server.seen.requests }
  const before = server.seen.tcp
  await h.guest.executeJavaScript(`new Promise(r => { const s = document.createElement('script'); s.src = 'https://${REBIND}:${server.port}/local.js'; s.onload = () => r('loaded'); s.onerror = () => r('error'); document.head.append(s) })`)
  const local = { reached: server.seen.tcp - before }
  const diag = { errors: lines, proxyRefused: h.app.previews.egressBlocked(), report: h.app.reports.get(h.partition) }
  h.close()
  server.close()
  return { cdn, local, diag }
}

const GROUPS: Record<string, () => Promise<unknown>> = { reloads, reading, legacy, twoPreviews, names, site, revoking, attaching, races, problems, facts, localNetwork, blockedReport, egress, externalLinks, consoleForgery, unread, cdnPage }

void app.whenReady().then(async () => {
  const limit = setTimeout(() => app.exit(3), 150_000)
  try {
    if (!existsSync(IN)) throw new Error(`no fixtures in ${base}`)
    writeFileSync(outFile, JSON.stringify(await GROUPS[arg('group')]!(), null, 1))
    clearTimeout(limit)
    app.exit(0)
  } catch (e) {
    console.error(e)
    app.exit(1)
  }
})
