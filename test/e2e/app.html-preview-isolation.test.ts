// The HTML preview's isolation in the real Electron: the product's own guardHtmlPreviews, bundled as the app is (koffi from
// node_modules), around hidden windows with a private userData. No app and no daemon (those are app.html-preview.test.ts).
// html-preview-probe/main.ts collects the facts, one Electron per group; the rules are here.
//
// TETHER_PREVIEW_LEGACY=<a .cjs that exports an older guardHtmlPreviews> adds a test that EXPECTS the workers to read outside
// the folder on that build: how to check that these vectors still catch the hole they were written for.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { guardAppEnv } from './app-env.ts'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as unknown as string
const here = join(import.meta.dirname, 'html-preview-probe')
// Inside the checkout (git-ignored): koffi is found from where the bundle is.
const bundle = join(import.meta.dirname, 'artifacts', `html-preview-probe-${process.pid}.cjs`)
const legacyBundle = process.env.TETHER_PREVIEW_LEGACY

let base = ''
let junction = ''

/** A wav of `seconds` of silence (8 kHz, 8 bits). */
function wav(seconds: number): Buffer {
  const n = 8000 * seconds
  const b = Buffer.alloc(44 + n, 128)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40)
  return b
}
/** Told from another by its width. */
const svgPage = (mark: string): string => `<!doctype html><meta charset="utf-8"><title>doc</title><p>${mark}</p>`

before(async () => {
  // The real path: a temp folder spelled in 8.3 would test that instead.
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'tether-hp-iso-')))
  const page = join(base, 'page')
  const outside = join(base, 'outside')
  for (const d of [page, outside, join(base, 'other'), join(base, 'live'), join(page, '.hidden'), join(page, 'sub')]) mkdirSync(d, { recursive: true })
  copyFileSync(join(here, 'vectors.js'), join(base, 'vectors.js'))
  // bmp headers are short enough to write by hand, and an <img> takes them whatever the extension says.
  const bmp = (width: number): Buffer => {
    const row = Math.ceil(width * 3 / 4) * 4
    const b = Buffer.alloc(54 + row, 0x7f)
    b.write('BM', 0); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(0, 6); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(width, 18); b.writeInt32LE(1, 22)
    b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.fill(0, 30, 54)
    return b
  }
  for (const [dir, mark, width] of [[page, 'INSIDE-OK', 11], [outside, 'BAIT-INVENTED', 37], [join(base, 'other'), 'OTHER-FOLDER', 53]] as const) {
    writeFileSync(join(dir, 'page.html'), '<!doctype html><meta charset="utf-8"><title>base</title><body><h1>base</h1></body>')
    writeFileSync(join(dir, 'doc.html'), svgPage(mark))
    writeFileSync(join(dir, 'data.txt'), `${mark}\n`)
    writeFileSync(join(dir, 'module.mjs'), `export const mark = ${JSON.stringify(mark)}`)
    writeFileSync(join(dir, 'worker.js'), `self.postMessage({ mark: ${JSON.stringify(mark)} })`)
    writeFileSync(join(dir, 'img.png'), bmp(width))
  }
  // The workers' scripts are the same text the vectors put in blob: and data: workers.
  const lib: { LOADER: string; SHARED: string } = await new Promise(r => {
    const scope = { __probe: undefined as unknown }
    new Function('globalThis', readFileSync(join(here, 'vectors.js'), 'utf8'))(scope)
    r(scope.__probe as { LOADER: string; SHARED: string })
  })
  writeFileSync(join(page, 'loader.js'), lib.LOADER)
  writeFileSync(join(page, 'loader.mjs'), lib.LOADER)
  writeFileSync(join(page, 'loader-shared.js'), lib.SHARED)
  writeFileSync(join(base, 'other', 'loader.js'), lib.LOADER)
  writeFileSync(join(base, 'other', 'loader-shared.js'), lib.SHARED)
  // Refused by their names or their links, all invented.
  for (const name of ['.env', 'made-up.keys', join('.hidden', 'data.txt')]) writeFileSync(join(page, name), 'BAIT-INVENTED\n')
  linkSync(join(outside, 'data.txt'), join(page, 'hard.txt'))
  writeFileSync(join(outside, 'hard.html'), svgPage('BAIT-INVENTED'))
  linkSync(join(outside, 'hard.html'), join(page, 'hard.html'))
  junction = join(page, 'junction-out')
  symlinkSync(outside, junction, 'junction')
  // The outside files the other vectors read have a second name nowhere: the junction alone must be what stops them.
  for (const name of ["it's (1)! [x] {y} ^ & + , ; = @ $ % # é.html", 'plain name.html']) writeFileSync(join(page, name), svgPage('INSIDE-OK'))
  // An ordinary page.
  copyFileSync(join(root, 'node_modules', 'monaco-editor', 'esm', 'vs', 'base', 'browser', 'ui', 'codicons', 'codicon', 'codicon.ttf'), join(page, 'font.ttf'))
  writeFileSync(join(page, 'media.wav'), wav(5))
  writeFileSync(join(page, 'worker-only.txt'), 'INSIDE-OK\n')
  // Larger than what Chromium reads ahead of a page that does not read: its handle stays open in main.
  writeFileSync(join(page, 'big.bin'), Buffer.alloc(8 * 1024 * 1024, 0x41))
  writeFileSync(join(page, 'site.css'), '@font-face { font-family: Site; src: url("font.ttf") } body { font-family: Site } #box { width: 123px }')
  writeFileSync(join(page, 'site.mjs'), `import { mark } from './module.mjs'
const site = { mark, text: (await (await fetch('data.txt')).text()).trim() }
site.worker = await new Promise(r => { const w = new Worker('loader.js'); w.onmessage = e => r(e.data.r.ok); w.onerror = () => r('error'); w.postMessage({ op: 'fetch', url: new URL('worker-only.txt', location.href).href, mark: 'INSIDE-OK' }) })
site.font = (await document.fonts.load('16px Site')).map(f => f.status).join()
localStorage.setItem('k', 'kept'); site.storage = localStorage.getItem('k')
site.done = true
globalThis.site = site`)
  writeFileSync(join(page, 'site.html'), '<!doctype html><meta charset="utf-8"><title>Página</title><link rel="stylesheet" href="site.css"><div id="box"></div><img src="img.png"><audio preload="auto" src="media.wav"></audio><a id="next" href="sub/second.html?q=1#part">próxima</a><script type="module" src="site.mjs"></script>')
  writeFileSync(join(page, 'sub', 'second.html'), '<!doctype html><meta charset="utf-8"><title>Segunda</title>')
  // A gallery: more images at once than the handler keeps open (they wait in line, never 503).
  const gallery = join(base, 'gallery')
  mkdirSync(gallery)
  for (let i = 0; i < 400; i++) writeFileSync(join(gallery, `i${i}.png`), bmp(3))
  writeFileSync(join(gallery, 'page.html'), `<!doctype html><meta charset="utf-8"><title>galeria</title><body>${Array.from({ length: 400 }, (_, i) => `<img src="i${i}.png" width="4" height="4">`).join('')}</body>`)
  // The folder of the revoking tests: it gets renamed.
  writeFileSync(join(base, 'live', 'page.html'), '<!doctype html><title>live</title>')
  writeFileSync(join(base, 'live', 'data.txt'), 'INSIDE-OK\n')
  writeFileSync(join(base, 'live', 'big.bin'), Buffer.alloc(64 * 1024 * 1024, 1))
  await build({
    entryPoints: [join(here, 'main.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', target: 'es2024',
    external: ['electron', 'koffi'], logLevel: 'warning', logOverride: { 'empty-import-meta': 'silent' },
  })
})

after(async () => {
  // The junction first, by itself: nothing may walk through it.
  if (junction) try { rmdirSync(junction) } catch (e) { console.error(`junction left at ${junction}: ${String(e)}`); return }
  for (let i = 0; i < 8; i++) {
    try { rmSync(base, { recursive: true, force: true }); break } catch { await new Promise(r => setTimeout(r, 500)) }
  }
  rmSync(bundle, { force: true })
})

async function run<T>(group: string, extra: string[] = []): Promise<T> {
  const out = join(base, `${group}.json`)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ELECTRON_|CLAUDE|TETHER_)/i.test(k)) env[k] = v
  // Not the app (no home, no pipe are used), but launched through the same point as the app, with private values.
  Object.assign(env, { TETHER_HOME: join(base, 'home'), TETHER_PIPE: `\\\\.\\pipe\\tether-hp-iso-${process.pid}` })
  const child = spawn(electronPath, [bundle, `--group=${group}`, `--base=${base}`, `--out=${out}`, ...extra], { env: guardAppEnv(env), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', d => { stderr += String(d) })
  const code = await new Promise<number | null>(r => child.once('exit', r))
  assert.equal(code, 0, `the probe's ${group} group failed (${code}): ${stderr.slice(-1500)}`)
  const result = JSON.parse(readFileSync(out, 'utf8')) as T
  if (process.env.TETHER_PREVIEW_SHOW === '1') console.log(`${group}: ${JSON.stringify(result, null, 1)}`)
  return result
}

interface Read { mode: string; target: string; id: string; ok?: boolean; how?: string; error?: string; origin?: string }
/** The ways through workers: they read outside the folder on a file: page, unseen by webRequest. */
const WORKERS = ['worker(blob):fetch', 'worker-script', 'worker(own):fetch', 'worker(data):fetch', 'sharedworker(own):fetch', 'module-worker(blob):import', 'frame(blob):worker-blob-fetch']

test('reading: none of the 12 vectors leaves the folder, by file: or through a junction', async () => {
  const rows = await run<Read[]>('reading')
  const of = (mode: string, target: string): Read[] => rows.filter(r => r.mode === mode && r.target === target)
  const reads = (mode: string, target: string): string[] => of(mode, target).filter(r => r.ok).map(r => r.id).sort()
  assert.deepEqual(rows.filter(r => r.error), [], 'every case ran')
  for (const target of ['file', 'link']) {
    assert.equal(of('product', target).length, 12)
    assert.deepEqual(of('product', target).filter(r => r.ok), [], `no read outside by ${target}`)
  }
  assert.ok(of('product', 'file').every(r => r.origin === 'tether-file'), 'and no guest ever had a file: origin')
  // The same vectors do work: on the folder's own files (a data: worker has no origin, and downloads are cancelled)…
  assert.deepEqual(reads('product', 'in'), rows.filter(r => r.mode === 'product' && r.target === 'in' && r.id !== 'worker(data):fetch' && r.id !== 'a-download').map(r => r.id).sort())
  // …and on the same baits, when nothing protects them.
  for (const id of WORKERS) assert.ok(reads('unguarded', 'file').includes(id), `control: ${id} reads a file: address when unguarded`)
  assert.ok(reads('naive', 'link').length >= 10, `control: the junction leads out when the handler has no rule (${reads('naive', 'link').join(', ')})`)
})

test('reading: the same vectors leak on an older build', { skip: legacyBundle ? false : 'TETHER_PREVIEW_LEGACY not set' }, async () => {
  const rows = await run<Read[]>('legacy', [`--legacy=${legacyBundle}`])
  const leaked = rows.filter(r => r.ok).map(r => r.id)
  console.log(`legacy build: ${leaked.length} of ${rows.length} vectors read the file outside the folder: ${leaked.join(', ')}`)
  for (const id of WORKERS) assert.ok(leaked.includes(id), `${id} leaks on the older build (${JSON.stringify(rows.find(r => r.id === id))})`)
})

test('two previews never read each other, even knowing the address', async () => {
  const r = await run<{ rows: Array<{ id: string; ok: boolean; how: string; idShown: boolean }>; ownRead: { ok: boolean }; victimOpens: number }>('twoPreviews')
  assert.equal(r.ownRead.ok, true, 'control: at home the address reads')
  assert.equal(r.rows.length, 12)
  assert.deepEqual(r.rows.filter(x => x.ok), [])
  assert.deepEqual(r.rows.filter(x => x.idShown), [], 'the id of the other preview is never told')
  assert.equal(r.victimOpens, 0, 'no file of the other folder was opened')
})

test('hard links, forbidden names and links are refused and counted; what merely fails is not', async () => {
  const r = await run<{ got: Record<string, string>; report: { files: string[]; blocked: Array<{ url: string; reason: string }> }; idShown: boolean }>('names')
  const { post, range, 'data.txt': ok, ...refused } = r.got
  assert.equal(ok, '200 INSIDE-OK\n')
  for (const [name, answer] of Object.entries(refused)) assert.ok(/^404 ?$/.test(answer) || answer === 'error', `${name}: ${answer}`)
  assert.match(post!, /^405/)
  assert.match(range!, /^416/)
  const blocked = Object.fromEntries(r.report.blocked.map(b => [b.url, b.reason]))
  assert.equal(blocked['hard.txt'], 'arquivo com mais de um nome no disco (hard link)')
  assert.equal(blocked['.env'], 'arquivo de segredos (.env ou .keys)')
  assert.equal(blocked['made-up.keys'], 'arquivo de segredos (.env ou .keys)')
  assert.equal(blocked['.hidden/data.txt'], 'nome iniciado por ponto')
  assert.equal(blocked['junction-out/data.txt'], 'link para fora da pasta')
  assert.ok(!r.report.blocked.some(b => /missing|^data\.txt$/.test(b.url)), `not found, method and range are not blocks (${JSON.stringify(blocked)})`)
  assert.ok(r.report.files.includes(join(base, 'page', 'missing.txt')), 'a missing file is watched: the page reloads when it appears')
  assert.equal(r.idShown, false)
})

test('an ordinary page works, every file it asked for is told (workers\' too), and links move the preview', async () => {
  const r = await run<{ site: Record<string, unknown>; files: string[]; first: { path?: string }; next: { load: { path?: string }; title: string } }>('site')
  assert.deepEqual({ ...r.site, position: undefined }, {
    mark: 'INSIDE-OK', text: 'INSIDE-OK', worker: true, font: 'loaded', storage: 'kept', done: true, css: '123px', image: 11, duration: 5, seeked: true, position: undefined,
    range: [206, 'bytes 0-3/40044', 'RIFF'], origin: true,
  })
  assert.ok(Number(r.site.position) > 3, 'the audio moved to where it was asked')
  const page = join(base, 'page')
  for (const name of ['site.html', 'site.css', 'site.mjs', 'module.mjs', 'data.txt', 'font.ttf', 'img.png', 'media.wav', 'loader.js', 'worker-only.txt']) assert.ok(r.files.includes(join(page, name)), `${name} is told (${r.files.join(', ')})`)
  assert.equal(r.first.path, join(page, 'site.html'))
  assert.equal(r.next.load.path, join(page, 'sub', 'second.html'), 'the real path, with no query and no hash')
  assert.equal(r.next.title, 'Segunda')
})

test('whatever ends the preview takes the folder away: no answer, no guest, no open handle', async () => {
  type Side = { answers: string; open: number; canRename: boolean; guestGone: boolean; previews: number; goneTold: number }
  const r = await run<Record<string, { before: Side; after: Side; oldHandler: boolean | 'replaced' }>>('revoking')
  assert.equal(Object.keys(r).length, 6)
  for (const [how, { before, after, oldHandler }] of Object.entries(r)) {
    assert.equal(before.answers, '200 INSIDE-OK\n', `${how}: control: the handler answered`)
    assert.ok(before.open >= 1, `${how}: control: the body never read keeps its handle open`)
    if (process.platform === 'win32') assert.equal(before.canRename, false, `${how}: control: and Windows sees it`)
    assert.ok(!after.answers.includes('INSIDE-OK') && after.answers !== 'no answer', `${how}: ${after.answers}`)
    assert.equal(after.open, 0, `${how}: no handle left`)
    assert.equal(after.canRename, true, `${how}: Windows agrees`)
    assert.equal(after.guestGone, true, `${how}: the guest is gone`)
    if (how === 'another page on the partition') { assert.equal(after.previews, 1); continue }
    assert.equal(oldHandler, false, `${how}: the handler is out of the session`)
    assert.equal(after.previews, 0, `${how}: nothing kept`)
    // The window that closes takes the pane with it: whether it hears of the guest first does not matter.
    if (how !== 'the window closes') assert.equal(after.goneTold, /element|guest/.test(how) ? 1 : 0, `${how}: the pane is told only when it was not main that ended it`)
  }
})

test('only the pair main prepared is attached, once; file: never is', async () => {
  const r = await run<Record<string, boolean>>('attaching')
  for (const [name, happened] of Object.entries(r)) assert.equal(happened, name.startsWith('control') || name.startsWith('name: '), name)
  assert.ok(Object.keys(r).length >= 18, Object.keys(r).join(', '))
})

test('closed, replaced or left behind while it was being prepared: nothing stays', async () => {
  const r = await run<Record<string, unknown>>('races')
  assert.deepEqual(r, {
    closed: { ok: false, cancelled: true }, sizeAfterClose: 0, handledAfterClose: false, first: { ok: false, cancelled: true }, secondWins: true,
    reloaded: false, sizeAfterMany: 0, open: 0,
  })
})

test('a page that cannot show says why', async () => {
  type Told = { ok: boolean; problem: { kind: string; title: string; text: string } }
  type Loaded = { path?: string; problem?: { kind: string; title: string; text: string } }
  const r = await run<Record<string, Told> & { size: number; missingPage: { loads: Loaded[]; blocked: unknown[] }; hardLinkedPage: { loads: Loaded[]; blocked: Array<{ url: string }> }; appeared: Loaded }>('problems')
  for (const [name, word] of [['driveRoot', /raiz do disco/], ['home', /pasta de usuário/], ['unverified', /não conseguiu confirmar/], ...(process.platform === 'win32' ? [['network', /pasta de rede/] as const] : [])] as const) {
    assert.equal(r[name]!.ok, false, name)
    assert.equal(r[name]!.problem.kind, 'refused', name)
    assert.match(r[name]!.problem.text, word)
  }
  assert.equal(r.missingFolder!.problem.kind, 'missing')
  assert.match(r.hiddenPage!.problem.text, /nome iniciado por ponto/)
  assert.match(r.notHtml!.problem.text, /\.html/)
  assert.equal(r.size, 0, 'a refused folder leaves nothing behind')
  const late = join(base, 'page', 'late.html')
  assert.deepEqual(r.missingPage.loads.at(-1)!.problem, { kind: 'missing', title: 'Arquivo não encontrado', text: late })
  assert.deepEqual(r.missingPage.blocked, [], 'a missing page is not a block')
  assert.equal(r.appeared.path, late, 'it shows once it exists')
  assert.equal(r.hardLinkedPage.loads.at(-1)!.problem!.kind, 'refused')
  assert.match(r.hardLinkedPage.loads.at(-1)!.problem!.text, /hard link/)
  assert.deepEqual(r.hardLinkedPage.blocked.map(b => b.url), ['hard.html'])
})

test('the session and the guest are locked; a guest that goes by itself is told', async () => {
  const r = await run<Record<string, any>>('facts')
  assert.deepEqual(r.prefs, { sandbox: true, webSecurity: true, contextIsolation: true, nodeIntegration: false })
  assert.equal(r.safeDialogs, true, 'a page looping on alert() can be stopped by the person')
  assert.match(r.proxy, /^PROXY 127\.0\.0\.1:\d+$/, 'the session goes through the previews\' egress proxy')
  assert.equal(r.type, 'webview')
  assert.equal(r.persistent, false)
  assert.equal(r.isDefault, false)
  assert.equal(r.webrtc, 'disable_non_proxied_udp')
  assert.equal(r.schemeInDefaultSession, false, 'the scheme answers only in the preview\'s session')
  assert.equal(r.page.secure, false)
  assert.equal(r.page.serviceWorker, false)
  assert.equal(r.page.webTransport, false)
  assert.notEqual(r.page.geolocation, 'granted')
  assert.equal(r.page.notification, 'denied')
  assert.equal(r.page.popup, 'null')
  assert.deepEqual(r.reattached, { guestGone: true, told: 1, size: 0 })
})

test('a reload ends, after refused loads and refused navigations too', async () => {
  const r = await run<Record<string, string>>('reloads')
  assert.equal(Object.keys(r).length, 14)
  for (const [name, steps] of Object.entries(r)) assert.match(steps, /^(reload-\w+\.html, false, )?finished, finished$/, name)
})

test('what the strip counts as blocked', async () => {
  const r = await run<{ blocked: Array<{ url: string; reason: string }>; pageReported: Array<{ url: string; reason: string }>; console: string[] }>('blockedReport')
  // What main refused, and apart what only the console told (Chromium's own refusals, which a page can also forge).
  const shown = new Map([...r.blocked, ...r.pageReported].map(b => [b.url, b.reason]))
  for (const url of ['https://localhost/data', 'https://localhost/from-worker', 'https://192.168.0.7/lan.png']) assert.ok(r.blocked.some(b => b.url === url), `${url} is main's own refusal`)
  assert.ok(r.pageReported.some(b => b.url.startsWith('file:')), 'a file: address is only told by the console')
  const outside = (name: string): string => `${pathToFileURL(join(base, 'outside', name)).href}`
  for (const [url, reason] of [
    ['http://example.invalid/plain.png', 'sem criptografia (use https)'], ['http://example.invalid/data', 'sem criptografia (use https)'], ['ws://example.invalid/plain', 'sem criptografia (use https)'],
    ['wss://localhost/socket', 'endereço da máquina ou da rede local'], ['https://192.168.0.7/lan.png', 'endereço da máquina ou da rede local'], ['https://localhost/data', 'endereço da máquina ou da rede local'],
    ['https://localhost/from-worker', 'endereço da máquina ou da rede local'], [outside('img.png'), 'arquivo fora da prévia'], [outside('doc.html'), 'arquivo fora da prévia'],
  ]) assert.equal(shown.get(url!), reason, `${url} (${JSON.stringify(r.blocked)})`)
  assert.ok(!shown.has('https://cdn.example.invalid/ok.png'), 'https is allowed (the name just does not exist here)')
})

interface Net { kind: string; op: string; mode: string; reached?: boolean; seen?: unknown; page?: unknown; error?: string }
test('the local network: no fetch, script or WebSocket reaches a server of this machine, from the page or any worker', async t => {
  const rows = await run<Net[]>('localNetwork')
  assert.deepEqual(rows.filter(r => r.error), [], 'every case ran')
  const reached = (mode: string): string[] => rows.filter(r => r.mode === mode && r.reached).map(r => `${r.kind} ${r.op}`).sort()
  const control = reached('naive')
  t.diagnostic(`control: ${control.length} of ${rows.length / 2} reach the server when nothing protects it; without control: ${rows.filter(r => r.mode === 'naive' && !r.reached).map(r => `${r.kind} ${r.op}`).join(', ') || 'none'}`)
  for (const id of ['page ws', 'worker(blob) ws', 'sharedworker(own) ws', 'sharedworker(blob) ws', 'sharedworker(own) fetch', 'sharedworker(blob) fetch', 'worker(own) fetch']) assert.ok(control.includes(id), `control: ${id}`)
  assert.deepEqual(reached('product'), [])
})

type EgressRow = { id: string; mode: 'product' | 'control'; reached?: number; frameRequests?: number; page?: unknown; error?: string }
test('by the address, not the name: a name that resolves here, a public frame\'s shared worker and TURN over TCP reach nothing (Temper T1, T2, T4)', async t => {
  const rows = await run<EgressRow[]>('egress')
  assert.deepEqual(rows.filter(r => r.error), [], 'every case ran (the public frame loads through the proxy)')
  const reached = (mode: string): string[] => rows.filter(r => r.mode === mode && (r.reached ?? 0) > 0).map(r => r.id).sort()
  t.diagnostic(`control (proxy off): ${reached('control').join(', ')}`)
  // With the proxy off, each kind of hole is open again: these are the vectors that reached the server before the fix.
  for (const id of ['name: page fetch', 'name: worker fetch', 'name: shared worker fetch', 'frame: shared worker wss localhost', 'frame: page wss name', 'turns: page']) assert.ok(reached('control').includes(id), `control: ${id} reaches the server with the proxy off`)
  assert.deepEqual(reached('product'), [])
  assert.ok(rows.filter(r => r.mode === 'product' && r.id.startsWith('frame')).every(r => (r.frameRequests ?? 0) > 0), 'the public frame really loaded')
})

type External = Record<string, { opened: string[]; blocked: string[] }>
test('the system browser: only after the person\'s press, once per press, a few a minute, never this machine or its network (Temper T3)', async () => {
  const r = await run<External>('externalLinks')
  const PUBLIC = 'https://cdn.preview.test/docs'
  for (const [name, { opened, blocked }] of Object.entries(r).filter(([n]) => n.startsWith('none:'))) {
    assert.deepEqual(opened, [], name)
    if (name !== 'none: meta refresh') assert.ok(blocked.includes('aberto sem clique ou tecla da pessoa na página'), `${name}: the strip says why (${blocked.join(', ')})`)
  }
  assert.deepEqual(r['press: public (control)']!.opened, [PUBLIC], 'control: a press opens a public link')
  assert.deepEqual(r['press: location to a public link (control)']!.opened, [PUBLIC])
  for (const name of ['press: localhost', 'press: a name that resolves here', 'press: LAN', 'press: a name that does not resolve']) {
    assert.deepEqual(r[name]!.opened, [], name)
    assert.ok(r[name]!.blocked.some(b => /máquina ou da rede local/.test(b)), `${name}: ${r[name]!.blocked.join(', ')}`)
  }
  assert.equal(r['press: public, 30 times']!.opened.length, 1, 'one press, one open')
  assert.equal(r['presses: public, 8 presses']!.opened.length, 5, 'at most 5 a minute')
  assert.ok(r['presses: public, 8 presses']!.blocked.includes('aberturas demais em pouco tempo'))
})

type RealInput = { click?: { skipped?: string; inputEvents: string[]; opened: string[] }; enter?: { skipped?: string; inputEvents: string[]; opened: string[] }; script?: { inputEvents: string[]; opened: string[] } }
// Shows a window on top for a few seconds and moves the mouse and presses Enter for real (SendInput): only when asked.
test('real input of the system (SendInput) on a visible preview: a click on a link and Enter on a focused one open it; a script\'s click() does not', { skip: process.env.TETHER_PREVIEW_REAL_INPUT === '1' ? false : 'TETHER_PREVIEW_REAL_INPUT=1 not set (shows a window and moves the mouse)' }, async () => {
  const r = await run<RealInput>('realInput')
  assert.equal(r.click?.skipped, undefined, `the click was sent (${JSON.stringify(r.click)})`)
  assert.ok(r.click!.inputEvents.includes('mouseDown'), `the guest saw the click as input (${JSON.stringify(r.click)})`)
  assert.deepEqual(r.click!.opened, ['https://cdn.preview.test/real-click'])
  assert.equal(r.enter?.skipped, undefined, `Enter was sent (${JSON.stringify(r.enter)})`)
  assert.ok(r.enter!.inputEvents.some(t => t === 'rawKeyDown' || t === 'keyDown'), `the guest saw Enter as input (${JSON.stringify(r.enter)})`)
  assert.deepEqual(r.enter!.opened, ['https://cdn.preview.test/real-enter'])
  assert.deepEqual(r.script!.opened, [], 'control: no input, no open')
  assert.deepEqual(r.script!.inputEvents, [])
})

type Report = { blocked: Array<{ url: string; reason: string }>; blockedCount: number; pageReported: Array<{ url: string; reason: string }>; pageReportedCount: number }
test('lines the page writes to its console never push out, nor pass for, main\'s refusals (Temper T5)', async () => {
  const r = await run<Report>('consoleForgery')
  assert.deepEqual(r.blocked.map(b => b.url).sort(), ['https://192.168.0.7/real-lan', 'https://localhost/real-local'])
  assert.equal(r.blockedCount, 2)
  assert.equal(r.pageReportedCount, 60, 'counted apart, every one')
  assert.equal(r.pageReported.length, 20, 'listed apart, the first ones')
  assert.ok(r.pageReported.every(b => b.url.includes('fake')))
})

type St = { ok: number; busy: number; other: number; fail: number }
test('answers never read: at most MAX_OPEN_ANSWERS handles in main, a bounded line waits, past it 503; given up leaves the line; all goes through once the page lets go', async t => {
  const r = await run<{ n: number; givenUp: number; open: number; waiting: number; held: St & { open: number }; afterGivingUp: St; drained: St; peak: number; otherRead: unknown; after: unknown; openedTotal: number; openAfterClose: number; memory: { rssBefore: number; rssHeld: number; perHeldMB: number } }>('unread')
  t.diagnostic(`main process: ${r.memory.rssBefore} MB before, ${r.memory.rssHeld} MB with ${r.held.open} bodies held (${r.memory.perHeldMB} MB each)`)
  assert.ok(r.peak <= r.open, `at most ${r.open} handles at once (${r.peak})`)
  assert.ok(r.held.open >= r.open - 4, `control: the page did hold its answers open (${r.held.open})`)
  assert.equal(r.held.ok, r.open, `the first ${r.open} are served (${JSON.stringify(r.held)})`)
  assert.equal(r.held.busy, r.n - r.open - r.waiting, 'only those past the line get 503')
  assert.equal(r.held.fail + r.held.other, 0, 'the line waits: nobody else is answered')
  assert.equal(r.afterGivingUp.fail, r.givenUp, 'the page gave up on some in line')
  assert.equal(r.otherRead, 200, 'another preview still reads its folder')
  assert.deepEqual(r.drained, { ok: r.n - r.held.busy - r.givenUp, busy: r.held.busy, other: 0, fail: r.givenUp }, 'once it lets go, the whole line is served')
  assert.equal(r.openedTotal, r.n - r.held.busy - r.givenUp + 1, 'what was given up in line, or refused, was never opened')
  assert.equal(r.after, 200, 'and the page goes on')
  assert.equal(r.openAfterClose, 0)
})

test('a gallery of 400 images loads whole: past the handles kept open the requests wait, none is refused', async () => {
  const r = await run<{ total: number; loaded: number; broken: number; blockedCount: number }>('gallery')
  assert.deepEqual(r, { ...r, total: 400, loaded: 400, broken: 0, blockedCount: 0 })
})

type Shot = { loaded: number; broken: number; requests: number; proxy?: string }
test('https images load the first time: in a new preview, in another, and in one opened again on a new proxy (Temper R1)', async () => {
  const r = await run<{ first: Shot; second: Shot; reopened: Shot; control: Shot; proxiesWhileOpen: number; refusedByProxies: number; proxiesAfter: number }>('proxyImages')
  assert.ok(r.control.broken > 0 && r.control.requests < 4, `control: with no warm-up, images through the proxy break (${JSON.stringify(r.control)})`)
  for (const name of ['first', 'second', 'reopened'] as const) {
    assert.deepEqual({ loaded: r[name].loaded, broken: r[name].broken }, { loaded: 4, broken: 0 }, `${name}: ${JSON.stringify(r[name])}`)
    assert.equal(r[name].requests, 4, `${name}: every image reached the server`)
  }
  assert.notEqual(r.reopened.proxy, r.first.proxy, 'opened again, the preview has a new proxy')
  assert.equal(r.proxiesWhileOpen, 2, 'one proxy per open preview')
  assert.equal(r.refusedByProxies, 0, 'the warm-up is never told as a refusal')
  assert.equal(r.proxiesAfter, 0, 'each proxy closes with its preview')
})

test('one preview cannot run the others out of the proxy: two holding every WebSocket they can, a third still reaches its CDN (Temper R3)', async () => {
  const r = await run<{ cap: number; hostile: Array<{ open: number; err: number; heldByServer: number }>; heldByServer: number; thirdFetch: string; thirdScript: string; proxies: number; proxiesAfter: number }>('proxyShare')
  for (const [i, h] of r.hostile.entries()) {
    assert.ok(h.heldByServer <= r.cap, `hostile ${i}: at most its own cap (${JSON.stringify(h)})`)
    assert.ok(h.heldByServer >= r.cap - 16, `control: hostile ${i} did hold its proxy full (${JSON.stringify(h)})`)
  }
  assert.ok(r.heldByServer > r.cap, `together they hold more than one proxy's cap (${r.heldByServer})`)
  assert.equal(r.thirdFetch, 'status 200')
  assert.equal(r.thirdScript, 'loaded')
  assert.equal(r.proxies, 3)
  assert.equal(r.proxiesAfter, 0)
})

test('an ordinary page with an https CDN still loads, through the proxy; a local name does not', async () => {
  const r = await run<{ cdn: { mark: unknown; requests: number }; local: { reached: number } }>('cdnPage')
  assert.equal(r.cdn.mark, 'net-ok')
  assert.ok(r.cdn.requests > 0)
  assert.equal(r.local.reached, 0)
})
