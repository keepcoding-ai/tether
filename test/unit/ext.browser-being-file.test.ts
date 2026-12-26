// A local file a being opens as a page (being-files.ts), on a real disk with paper sessions: how far a being of total reach and
// an isolated one go, each form of path refused, what the page may read, and a tab that comes back.
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { after, test } from 'node:test'
// The index first: the daemon halves import each other, and it is the entry the daemon loads them by.
import '../../extensions/index.daemon.ts'
import { FILE_REACH_REQUEST, openFileAct, type FileReach, type OpenFileDeps } from '../../extensions/browser/agent-acts.ts'
import { addressAsked, BeingFileRefused, isShown, openForBeing, type BeingReach, type FilePermit } from '../../extensions/browser/being-files.ts'
import { closedEntryOf } from '../../extensions/browser/closed-rules.ts'
import { fileReachOf } from '../../extensions/browser/daemon.ts'
import { FileSessions } from '../../extensions/browser/file-session.ts'
import { manifest, OPEN_FILE_COMMAND_ID as ID } from '../../extensions/browser/manifest.ts'
import { filePathOfUrl, savedOf, savedTabOf } from '../../extensions/browser/tab-rules.ts'
import { DIALOGS_PROVEN_ELECTRON_MAJOR, TabRegistry } from '../../extensions/browser/tabs.ts'
import { withInput } from '../../extensions/command-input.ts'
import { runCommandFunction } from '../../app/renderer/window-functions.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const WIN = process.platform === 'win32'
const BEING = 'being-guest'
const TOTAL: BeingReach = { total: true }

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'tether-being-file-')))
const put = (...names: string[]): string => {
  const path = join(base, ...names)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, names.at(-1)!)
  return path
}
const work = join(base, 'work')
const page = put('work', 'site', 'page.html')
const beside = put('work', 'site', 'style.css')
const above = put('work', 'top.html')
const secret = put('outside', 'secret.html')
const near = put('work-2', 'near.html')
const homePage = put('home', 'mine.html')
put('home', 'other.html')
const hidden = put('outside', '.draft.html')
symlinkSync(join(base, 'outside'), join(work, 'exit'), 'junction')
symlinkSync(work, join(base, 'way'), 'junction')
linkSync(secret, join(work, 'twin.html'))
after(() => {
  // The links go before the folder, so nothing is deleted through them.
  rmSync(join(work, 'exit')); rmSync(join(base, 'way'))
  rmSync(base, { recursive: true, force: true })
})

function setup() {
  const partitions: string[] = []
  const handlers = new Map<string, (r: Request) => Promise<Response>>()
  const deps = { homes: [join(base, 'home')] }
  const files = new FileSessions({
    log: () => {}, deps,
    fromPartition: partition => {
      partitions.push(partition)
      return {
        protocol: { handle: (scheme: string, h: (r: Request) => Promise<Response>) => { if (scheme === 'tether-file') handlers.set(partition, h) }, unhandle() {} },
        webRequest: { onBeforeRequest() {}, onErrorOccurred() {} },
        setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {},
        setSpellCheckerEnabled() {}, on() {}, async setProxy() {}, async closeAllConnections() {}, async clearStorageData() {},
      } as never
    },
  })
  const openPath = (path: string, permit: FilePermit) => openForBeing(files, BEING, path, permit, deps)
  /** As the app does: the path as it was written, then its address. */
  const open = async (path: string, reach: BeingReach) => {
    const url = addressAsked(path, reach)
    if (url === undefined) throw new BeingFileRefused()
    return openPath(filePathOfUrl(url)!, reach)
  }
  const refused = (path: string, reach: BeingReach, why?: string) => assert.rejects(open(path, reach), BeingFileRefused, why ?? path)
  const status = async (partition: string, address: string): Promise<number> => {
    const r = await handlers.get(partition)!(new Request(address))
    await r.arrayBuffer()
    return r.status
  }
  return { files, partitions, open, openPath, refused, status }
}

const mine: BeingReach = { folders: [work] }

test('isolated: a file inside a folder of its panes opens, in a session of its own, and its page reads that folder alone', async t => {
  const s = setup()
  t.after(() => s.files.dispose())
  const { folder, address } = await s.open(page, mine)
  assert.equal(folder.realPath, join(work, 'site'))
  assert.ok(s.partitions.every(p => /^tether-file-[0-9a-f]{24}$/.test(p)), 'in memory, never the partition of the web tabs')
  assert.equal(await s.status(folder.partition, address), 200)
  assert.equal(await s.status(folder.partition, address.replace('page.html', basename(beside))), 200)
  for (const names of ['../top.html', '%2e%2e/top.html', '..%5Ctop.html', 'C:/Windows/win.ini', '%5C%5Chost%5Cshare%5Cx.html', 'page.html/../../top.html']) {
    assert.equal(await s.status(folder.partition, address.replace('page.html', names)), 404, names)
  }
  const inTop = await s.open(above, mine)
  assert.equal(await s.status(inTop.folder.partition, inTop.address.replace('top.html', 'exit/secret.html')), 404, 'a junction out of the folder')
  assert.equal(await s.status(inTop.folder.partition, inTop.address.replace('top.html', 'twin.html')), 404, 'a second name of a file from outside')
})

test('isolated: outside, not there, and each form of path that is not a plain local one are refused alike, and hold nothing', async t => {
  const s = setup()
  t.after(() => s.files.dispose())
  const unc = `\\\\localhost\\${work[0]}$${work.slice(2)}\\top.html`
  for (const [path, why] of [
    [secret, 'outside'], [near, 'a folder whose name begins the same'], [join(work, 'none.html'), 'not there'], [join(base, 'outside', 'none.html'), 'outside and not there'],
    [join(work, 'site'), 'a folder'],
    [`${work}${sep}..${sep}outside${sep}secret.html`, '.. that leaves'], [`${work}${sep}site${sep}..${sep}top.html`, '.. that stays'], [`${work}/site/../top.html`, '.. with the other bar'], [`${work}${sep}.${sep}top.html`, '.'],
    [join(work, 'exit', 'secret.html'), 'a junction that leaves'], [join(work, 'twin.html'), 'a second name of a file from outside'],
    ['top.html', 'relative'],
    ...(WIN ? [
      [unc, 'UNC'], [unc.replaceAll('\\', '/'), 'UNC with the other bar'], [`\\\\?\\${above}`, 'long path'], [`\\\\?\\UNC\\localhost\\${work[0]}$${work.slice(2)}\\top.html`, 'long UNC'],
      [`\\\\.\\${above}`, 'device path'], [`\\??\\${above}`, 'NT path'], [join(work, 'con.html'), 'device name'], [`${above}::$DATA`, 'stream'], [`${above}.`, 'ends with a dot'], [`${above} `, 'ends with a space'],
      [above.slice(2), 'no drive'], [`${above.slice(0, 2)}top.html`, 'relative to a drive'],
    ] : [['/dev/null', 'device'], ['/proc/self/environ', 'proc']]),
  ] as [string, string][]) await s.refused(path, mine, why)
  assert.equal(s.files.size, 0)
  assert.deepEqual(s.partitions, [])
})

test('isolated: links are resolved on both sides, the case is the disk\'s, and no folder of its own reaches nothing', async t => {
  const s = setup()
  t.after(() => s.files.dispose())
  const way = join(base, 'way')
  assert.equal((await s.open(join(way, 'top.html'), { folders: [way] })).folder.realPath, work, 'a pane in a junction')
  assert.equal((await s.open(above, { folders: [way] })).folder.realPath, work, 'by the real path')
  if (WIN) assert.equal((await s.open(above.toUpperCase(), mine)).folder.realPath, work)
  await s.refused(join(way, 'top.html'), mine, 'asked by a way that is in no folder of its own')
  await s.refused(above, { folders: [] })
  await s.refused(above, { folders: [join(base, 'gone'), '\\\\host\\share', 'relative'] })
})

test('total: any file the account opens; one in a folder no page may read, or refused by its rules, opens alone', async t => {
  const s = setup()
  t.after(() => s.files.dispose())
  const whole = await s.open(secret, TOTAL)
  assert.equal(whole.folder.alone, true, 'a file with two names is served alone')
  assert.equal((await s.open(page, TOTAL)).folder.alone, undefined)
  assert.equal((await s.open(`${work}${sep}site${sep}..${sep}top.html`, TOTAL)).folder.realPath, work)
  for (const path of [homePage, hidden, join(work, 'twin.html'), ...(WIN ? [`\\\\?\\${homePage}`] : [])]) {
    const { folder, address } = await s.open(path, TOTAL)
    assert.equal(folder.alone, true, path)
    assert.equal(await s.status(folder.partition, address), 200)
    assert.equal(folder.pathOf(address), path.replace(/^\\\\\?\\/, ''))
    for (const other of ['other.html', 'mine.html', 'page.html/other.html', '../work/top.html']) assert.equal(await s.status(folder.partition, address.replace(/page\.html$/, other)), 404, other)
  }
  await s.refused(join(base, 'none.html'), TOTAL)
  await s.refused(work, TOTAL)
  if (WIN) for (const path of ['\\\\.\\PhysicalDrive0', '\\\\.\\C:\\x.html', join(base, 'con.html'), `${homePage}::$DATA`]) await s.refused(path, TOTAL)
})

test('a tab back: the folder it was born with or nothing, whatever its reach is now', async t => {
  const s = setup()
  t.after(() => s.files.dispose())
  const moved = put('moved', 'a', 'p.html')
  const root = dirname(moved)
  const born = await s.openPath(moved, { root })
  born.folder.release()
  renameSync(root, `${root}-old`)
  symlinkSync(join(base, 'outside'), root, 'junction')
  t.after(() => rmSync(root))
  await assert.rejects(s.openPath(join(root, 'secret.html'), { root }), BeingFileRefused, 'the folder became a way elsewhere')
  assert.equal((await s.openPath(homePage, { root: homePage, alone: true })).folder.alone, true)
  await assert.rejects(s.openPath(secret, { root: homePage, alone: true }), BeingFileRefused)
  const tab = { tabId: 't1', ownerSlotId: BEING, url: 'file:///C:/a/p.html', title: 'p', folder: { root: 'C:\\a' } }
  assert.deepEqual(savedTabOf(savedOf(tab))!.folder, { root: 'C:\\a' })
  assert.equal(closedEntryOf({ ...tab, closedAt: 1, by: 'user' }), undefined, 'no way back but the being\'s own act')
})

test('the registry: a being\'s tab is a file page with what allows it, never a web page nor one without', async t => {
  const versions = process.versions as Record<string, string | undefined>
  const real = versions.electron
  versions.electron = `${DIALOGS_PROVEN_ELECTRON_MAJOR}.0.0`
  t.after(() => { versions.electron = real })
  const s = setup()
  t.after(() => s.files.dispose())
  const partitions: unknown[] = []
  const surface = new Error('surface-stand-in')
  const main = { surfaces: { create: async (o: { webPreferences: { partition: string } }) => { partitions.push(o.webPreferences.partition); throw surface } }, log: () => {} }
  const registry = new TabRegistry(main as never, Promise.resolve({ onBlocked: () => ({ dispose() {} }), partition: 'web' } as never), { changed() {}, closed() {} },
    { gate: { cancelTab() {} } as never, agent: () => undefined }, s.files)
  const url = addressAsked(page, mine)!
  await assert.rejects(registry.create(BEING, 'https://a.test/', { permit: TOTAL, ticket: 'granted' }), /só abre um arquivo/)
  await assert.rejects(registry.create(BEING, 'about:blank', { permit: TOTAL }), /só abre um arquivo/)
  await assert.rejects(registry.create(BEING, url, { ticket: 'granted' }), /só abre um arquivo/)
  await assert.rejects(registry.restore({ tabId: 't', ownerSlotId: BEING, url, title: '' }), /só abre um arquivo/)
  await assert.rejects(registry.create(BEING, addressAsked(secret, TOTAL)!, { permit: mine }), BeingFileRefused)
  assert.deepEqual(partitions, [])
  await assert.rejects(registry.create(BEING, url, { permit: mine }), surface)
  assert.match(String(partitions[0]), /^tether-file-/)
  assert.equal(s.files.size, 0, 'a tab that was not made lets its folder go')
})

test('what the browser shows, by the ending of the name', () => {
  for (const n of ['a.html', 'a.SVG', 'a.png', 'a.pdf', 'a.mp4', 'a.txt', 'a.json', 'C:\\x\\a.xhtml']) assert.ok(isShown(n), n)
  for (const n of ['a.exe', 'a.docx', '.env', 'a.keys', 'a', 'a.woff2', 'a.html.zip']) assert.ok(!isShown(n), n)
})

test('tetherd tells the reach: total, or the folders the being\'s own panes were created in; null for who is not a being', () => {
  const slots = [{ slotId: 'a', cwd: 'C:\\now', folder: 'C:\\born' }, { slotId: 'b', cwd: 'C:\\hers' }, { slotId: 'c', cwd: 'C:\\born' }]
  const api = (total: boolean) => ({ slots: { list: () => slots }, reach: { sees: (id: string, t: { kind: string; id: string }) => id === BEING && (t.kind === 'person' ? total : t.id !== 'b') } }) as never
  const by = { id: BEING, name: 'Guest', being: true as const }
  assert.deepEqual(fileReachOf(api(false), by), { id: BEING, name: 'Guest', reach: { folders: ['C:\\born'] } })
  assert.deepEqual(fileReachOf(api(true), by), { id: BEING, name: 'Guest', reach: TOTAL })
  assert.equal(fileReachOf(api(true), { id: 'a', name: 'pane' }), null)
  assert.equal(fileReachOf(api(true), undefined), null)
})

function act(who: FileReach | null, answer: Awaited<ReturnType<OpenFileDeps['open']>> = { tab: 't1', pane: 'web:t1' }) {
  const w = windowOf(manifest)
  const did: unknown[] = []
  w.commands.registerCommand(ID, withInput(openFileAct({
    hasDesk: id => id === 'd1',
    reachOf: async call => { did.push([FILE_REACH_REQUEST, call]); return who },
    open: async (by, path, desk) => { did.push([by.id, path, desk]); return answer },
  }), () => {}))
  return { ...w, did }
}

test('browser.open-file: signed by the call, on the desk named; one answer for refused and not there', async () => {
  const guest: FileReach = { id: BEING, name: 'Guest', reach: mine }
  const s = act(guest)
  assertDeclared(s.info(ID), { desk: 'desk' }, 'desk')
  assert.deepEqual(s.info(ID).input.required, ['path', 'desk'], 'never the desk on the screen')
  const r = await runCommandFunction(s.registry, { call: 'w1', proof: 'f1', id: `command.${ID}`, input: { path: page, desk: 'd1' } })
  assert.deepEqual(resultOf(r), { tab: 't1', pane: 'web:t1' })
  assert.deepEqual(s.did, [[FILE_REACH_REQUEST, 'f1'], [BEING, page, 'd1']])
  assert.match(failureOf(await s.agent(ID, { path: page, desk: 'd9' })), /no desk "d9"/)
  const why = failureOf(await act(guest, { why: 'no-file' }).agent(ID, { path: secret, desk: 'd1' }))
  assert.match(why, /no file at that path for you/)
  assert.doesNotMatch(why, /secret/)
  assert.match(failureOf(await act({ ...guest, reach: TOTAL }, { why: 'no-file' }).agent(ID, { path: secret, desk: 'd1' })), /Windows account/)
  for (const [w, says] of [['off', /is off/], ['full', /30 tabs/], ['not-shown', /kind of file/], ['no-desk', /no desk "d1"/], ['failed', /could not open/]] as const) {
    assert.match(failureOf(await act(guest, { why: w }).agent(ID, { path: page, desk: 'd1' })), says)
  }
})

test('browser.open-file: the agent of a pane is sent to its browser tools, which ask the person', async () => {
  const s = act(null)
  assert.match(failureOf(await s.agent(ID, { path: page, desk: 'd1' })), /WebNewTab/)
  assert.equal(s.did.length, 1, 'nothing opened')
})
