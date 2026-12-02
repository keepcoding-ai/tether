// Local pages (app/main/local-page): the internal address, the rules of names, folders and links, the opening judged on the
// open handle, and the handler's answers. Every bait is made up and lives in this file's own temp folders. Nothing here touches
// a network path: UNC and device spellings only reach functions, over a fake disk that counts every touch.
import { after, describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, lstatSync, mkdirSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, join, parse } from 'node:path'
import { addressOfPath, LOCAL_PAGE_PRIVILEGES, LOCAL_PAGE_SCHEME, newLocalPageId, parseAddress, pathOfAddress } from '../../app/main/local-page/address.ts'
import { openLocalFile, openLocalRoot, type LocalFs, type LocalRoot } from '../../app/main/local-page/files.ts'
import { createFinalPath, type FinalPath, type Koffi } from '../../app/main/local-page/final-path.ts'
import { createLocalPageHandler, MAX_OPEN_ANSWERS, MAX_WAITING_ANSWERS, type LocalPageHandlerOptions } from '../../app/main/local-page/handler.ts'
import { baseHeaders, contentSecurityPolicy, mimeOf, rangeOf } from '../../app/main/local-page/headers.ts'
import { linkTarget, nameRefusal, namesUnder, realNamesUnder, rootRefusal } from '../../app/main/local-page/path-rules.ts'
import { Refused, REFUSAL_TEXT, type Refusal } from '../../app/main/local-page/refusal.ts'
import { tempDirs } from './tmp.helpers.ts'

const win = process.platform === 'win32'
const onlyWin = { skip: win ? false : 'needs Windows' }
const SECRET = 'made-up bait'

const tmp = tempDirs('tether-localpage-')
const links: string[] = []

/** A folder link: a junction on Windows (no privilege needed), undone by itself before any folder is removed. */
function linkFolder(target: string, at: string): void {
  symlinkSync(target, at, win ? 'junction' : 'dir')
  links.push(at)
}

function unlinkFolder(at: string): void {
  if (!lstatSync(at).isSymbolicLink()) throw new Error(`not a link, left alone: ${at}`)
  if (win) rmdirSync(at)
  else unlinkSync(at)
  links.splice(links.indexOf(at), 1)
}

// A link that cannot be undone throws here, and then no folder is removed.
after(async () => {
  for (const at of [...links]) unlinkFolder(at)
  await tmp.cleanup()
})

/** `base/site` (the folder of the page) and `base/outside` (what it must never read). */
async function makeSite(): Promise<{ base: string; site: string; outside: string; root: LocalRoot }> {
  const made = tmp.make()
  const site = join(made, 'site')
  const outside = join(made, 'outside')
  mkdirSync(join(site, 'sub'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(site, 'index.html'), '<p>hello</p>')
  writeFileSync(join(site, 'sub', 'data.txt'), '0123456789')
  writeFileSync(join(outside, 'data.txt'), SECRET)
  const root = await openLocalRoot(site)
  return { base: dirname(root.path), site: root.path, outside: join(dirname(root.path), 'outside'), root }
}

const address = (root: { id: string }, path: string): string => `${LOCAL_PAGE_SCHEME}://${root.id}/${path}`
const refusedAs = (reason: Refusal) => (err: unknown): boolean => {
  assert.ok(err instanceof Refused, String(err))
  assert.equal(err.reason, reason)
  return true
}
const disk = (over: Partial<LocalFs> = {}): LocalFs => ({ lstat: p => fsp.lstat(p), readlink: p => fsp.readlink(p), open: (p, f) => fsp.open(p, f), ...over })

/** The real disk, keeping every handle it opens: a closed one has fd -1. */
function recordingDisk(): { fs: LocalFs; opened: FileHandle[] } {
  const opened: FileHandle[] = []
  return { opened, fs: disk({ open: async (p, f) => { const h = await fsp.open(p, f); opened.push(h); return h } }) }
}

/** Closing is asynchronous: waits for every handle to be closed. */
async function allClosed(opened: readonly FileHandle[]): Promise<void> {
  for (let i = 0; i < 200 && opened.some(h => h.fd !== -1); i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(opened.length > 0, 'something was opened')
  assert.deepEqual(opened.map(h => h.fd), opened.map(() => -1))
}

async function readAll(root: LocalRoot, path: string, deps?: Parameters<typeof openLocalFile>[2]): Promise<string> {
  const file = await openLocalFile(root, address(root, path), deps)
  try { return await file.handle.readFile('utf8') } finally { await file.handle.close() }
}

describe('the scheme and its addresses', () => {
  test('exactly the three privileges', () => {
    assert.equal(LOCAL_PAGE_SCHEME, 'tether-file')
    assert.deepEqual(LOCAL_PAGE_PRIVILEGES, { standard: true, supportFetchAPI: true, stream: true })
  })
  test('ids: 128 random bits after a letter', () => {
    const ids = new Set(Array.from({ length: 50 }, newLocalPageId))
    assert.equal(ids.size, 50)
    for (const id of ids) assert.match(id, /^f[0-9a-f]{32}$/)
  })
  test('paths and addresses convert both ways', () => {
    const w = { id: 'fabc', path: 'C:\\Pages\\demo', askedPath: 'D:\\alias' }
    assert.equal(addressOfPath(w, 'C:\\Pages\\demo\\a b\\ação#1%.html', 'win32'), 'tether-file://fabc/a%20b/a%C3%A7%C3%A3o%231%25.html')
    assert.equal(addressOfPath(w, 'c:\\pages\\DEMO\\X.html', 'win32'), 'tether-file://fabc/X.html', 'the folder compares without case')
    assert.equal(addressOfPath(w, 'D:\\alias\\x.html', 'win32'), 'tether-file://fabc/x.html', 'by the path it was opened by')
    assert.equal(pathOfAddress(w, 'tether-file://fabc/a%20b/a%C3%A7%C3%A3o%231%25.html?v=1#top', 'win32'), 'C:\\Pages\\demo\\a b\\ação#1%.html')
    const p = { id: 'fabc', path: '/pages/demo', askedPath: '/pages/demo' }
    assert.equal(addressOfPath(p, '/pages/demo/x y.html', 'linux'), 'tether-file://fabc/x%20y.html')
    assert.equal(pathOfAddress(p, 'tether-file://fabc/x%20y.html', 'linux'), '/pages/demo/x y.html')
    assert.equal(addressOfPath(p, '/pages/Demo/x.html', 'linux'), undefined, 'another folder where case counts')
    assert.equal(addressOfPath(p, '/pages/Demo/x.html', 'darwin'), 'tether-file://fabc/x.html')
  })
  test('outside, the folder itself and refused names have no address', () => {
    const w = { id: 'fabc', path: 'C:\\Pages\\demo', askedPath: 'C:\\Pages\\demo' }
    for (const path of ['C:\\Pages\\demo', 'C:\\Pages\\demo2\\x.html', 'C:\\Pages\\demo\\..\\x.html', 'D:\\Pages\\demo\\x.html', '\\\\srv\\share\\x.html', 'x.html', 'C:\\Pages\\demo\\.git\\config', 'C:\\Pages\\demo\\a.keys', 'C:\\Pages\\demo\\\ud800.html']) {
      assert.equal(addressOfPath(w, path, 'win32'), undefined, path)
    }
    for (const url of ['tether-file://other/x.html', 'tether-file://fabc/%2e%2e/x.html', 'file:///C:/Pages/demo/x.html']) assert.equal(pathOfAddress(w, url, 'win32'), undefined, url)
  })
  test('good addresses become names, decoded once', () => {
    assert.deepEqual(parseAddress('tether-file://fabc/a/b%20c.txt?x=/../#/..', 'fabc'), ['a', 'b c.txt'])
    assert.deepEqual(parseAddress('tether-file://fabc/%252e%252e/x', 'fabc'), ['%2e%2e', 'x'], 'never decoded twice')
  })
  const refusedAddresses: [string, Refusal][] = [
    ['tether-file://fabd/x', 'other-folder'], ['tether-file://FABC/x', 'other-folder'], ['tether-file://u@fabc/x', 'other-folder'], ['tether-file://fabc:1/x', 'other-folder'], ['tether-file:///x', 'other-folder'],
    ['file:///C:/x', 'address'], ['TETHER-FILE://fabc/x', 'address'], ['tether-file:/fabc/x', 'address'], ['', 'address'], ['tether-file://fabc/%zz', 'address'], ['tether-file://fabc/%ff', 'address'],
    [`tether-file://fabc/${'a'.repeat(5000)}`, 'address'], [`tether-file://fabc/${'a/'.repeat(70)}x`, 'address'],
    ['tether-file://fabc', 'bad-name'], ['tether-file://fabc/', 'bad-name'], ['tether-file://fabc/sub/', 'bad-name'], ['tether-file://fabc//x', 'bad-name'],
    ['tether-file://fabc/../x', 'bad-name'], ['tether-file://fabc/%2e%2e/x', 'bad-name'], ['tether-file://fabc/./x', 'bad-name'], ['tether-file://fabc/..%2fx', 'bad-name'],
    ['tether-file://fabc/a%2Fb', 'bad-name'], ['tether-file://fabc/a%5Cb', 'bad-name'], ['tether-file://fabc/a\\b', 'bad-name'], ['tether-file://fabc/a%00.txt', 'bad-name'],
    ['tether-file://fabc/C:/x', 'bad-name'], ['tether-file://fabc/x.txt::$DATA', 'bad-name'], ['tether-file://fabc/x.txt%3Astream', 'bad-name'],
    ['tether-file://fabc/%2e%65nv', 'secret'], ['tether-file://fabc/%2egit/config', 'hidden'], ['tether-file://fabc/nul', 'device'],
  ]
  for (const [url, reason] of refusedAddresses) {
    test(`refused as ${reason}: ${url.slice(0, 50)}`, () => { assert.throws(() => parseAddress(url, 'fabc'), refusedAs(reason)) })
  }
})

describe('names', () => {
  test('allowed', () => {
    for (const name of ['index.html', 'a b', 'ação.css', 'env', 'x.env', 'a.env.js', 'keys', 'a.keys.txt', 'console.js', 'com.txt', 'com10', 'nulo', 'a..b', 'x~', 'averylongname~1.txt', '%2e']) {
      assert.equal(nameRefusal(name), undefined, name)
    }
  })
  const cases: Partial<Record<Refusal, string[]>> = {
    'bad-name': ['', '.', '..', 'a/b', 'a\\b', 'a\0', 'a\n', 'a:b', 'C:', 'a*', 'a?', 'a|b', '"', '<', 'a.', 'a ', 'a. ', '.env ', 'x.keys.'],
    device: ['con', 'NUL', 'nul.txt', 'Aux.tar.gz', 'prn', 'COM1', 'com¹', 'LPT9.log', 'CONIN$', 'conout$', 'clock$', 'con .txt'],
    secret: ['.env', '.ENV', '.Env.local', '.environment', 'a.keys', 'A.KEYS', '.keys'],
    hidden: ['.git', '.well-known', '.x', '...a'],
    'short-name': ['ENV~1', 'invent~1.KEY', 'a~1.txt', 'AB~12', '~1'],
  }
  for (const [reason, names] of Object.entries(cases)) {
    test(`refused as ${reason}`, () => { for (const name of names) assert.equal(nameRefusal(name), reason, JSON.stringify(name)) })
  }
  test('every reason has a text for the person', () => {
    for (const text of Object.values(REFUSAL_TEXT)) assert.ok(text.length > 0)
  })
})

describe('where paths and links lead (text)', () => {
  test('the names under a folder', () => {
    assert.deepEqual(namesUnder('C:\\A', 'c:\\a\\B\\c.txt', 'win32'), ['B', 'c.txt'])
    assert.deepEqual(namesUnder('C:\\A', 'C:\\A\\', 'win32'), [])
    assert.deepEqual(namesUnder('C:\\A', 'C:\\A\\..x', 'win32'), ['..x'])
    for (const path of ['C:\\AB\\c', 'C:\\A\\..\\c', 'D:\\A\\c', '\\\\srv\\A\\c']) assert.equal(namesUnder('C:\\A', path, 'win32'), undefined, path)
    assert.deepEqual(namesUnder('/A', '/a/B', 'darwin'), ['B'])
    assert.equal(namesUnder('/A', '/a/B', 'linux'), undefined)
  })
  test('the real names compare letter by letter', () => {
    assert.deepEqual(realNamesUnder('C:\\work', 'C:\\work\\a\\b.txt', 'win32'), ['a', 'b.txt'])
    assert.deepEqual(realNamesUnder('/work', '/work/b', 'linux'), ['b'])
    for (const path of ['C:\\work', 'C:\\Work\\a', 'C:\\wor\u212a\\a', 'C:\\work2\\a', 'D:\\work\\a']) assert.equal(realNamesUnder('C:\\work', path, 'win32'), undefined, path)
  })
  test('link targets: local ones resolve, the others are refused', () => {
    const good: [string, string][] = [['C:\\x\\', 'C:\\x'], ['..\\y', 'C:\\y'], ['z', 'C:\\dir\\z'], ['\\\\?\\C:\\x', 'C:\\x'], ['\\??\\C:\\x', 'C:\\x'], ['C:/x/../y', 'C:\\y']]
    for (const [target, path] of good) assert.equal(linkTarget('C:\\dir', target, 'win32'), path, target)
    for (const target of ['\\\\srv\\share', '//srv/share', '\\\\?\\UNC\\srv\\share', '\\??\\UNC\\srv\\share', '\\\\?\\Volume{0}\\x', '\\\\.\\pipe\\x', '\\x', 'C:x']) {
      assert.equal(linkTarget('C:\\dir', target, 'win32'), undefined, target)
    }
    assert.equal(linkTarget('/dir', '../x', 'linux'), '/x')
    assert.equal(linkTarget('/dir', '/y', 'linux'), '/y')
  })
})

describe('which folders may be opened', () => {
  const HOMES = ['C:\\Users\\ana']
  test('allowed, hidden names included', () => {
    for (const root of ['C:\\Users\\ana\\site', 'C:\\w\\.tmp\\.claude\\wt', 'C:/w/x/', 'D:\\Users', 'C:\\Users\\anabela']) assert.equal(rootRefusal(root, HOMES, 'win32'), undefined, root)
    assert.equal(rootRefusal('/home/ana/.tmp/site', ['/home/ana'], 'linux'), undefined)
    assert.equal(rootRefusal('/home/Ana', ['/home/ana'], 'linux'), undefined)
  })
  const cases: [string, Refusal][] = [
    ['C:\\', 'drive-root'], ['c:/', 'drive-root'], ['C:\\w\\..', 'drive-root'],
    ['C:\\Users\\ana', 'home'], ['c:\\users\\ANA\\', 'home'], ['C:\\Users', 'home'], ['C:\\Users\\ana\\site\\..', 'home'],
    ['\\\\srv\\share\\x', 'network'], ['//srv/share/x', 'network'], ['\\\\?\\C:\\x', 'network'], ['\\\\.\\C:\\x', 'network'], ['\\??\\C:\\x', 'network'], ['\\x', 'network'],
    ['x', 'not-absolute'], ['C:x', 'not-absolute'], ['', 'not-absolute'],
    ['C:\\w\\nul', 'device'], ['C:\\w:stream', 'bad-name'], ['C:\\w\0', 'bad-name'], ['C:\\w.\\x', 'bad-name'],
  ]
  for (const [root, reason] of cases) {
    test(`refused as ${reason}: ${JSON.stringify(root)}`, () => { assert.equal(rootRefusal(root, HOMES, 'win32'), reason) })
  }
  test('a home whose own name breaks a rule is still protected', () => {
    assert.equal(rootRefusal('C:\\Users', ['C:\\Users\\aux.silva'], 'win32'), 'home')
  })
  test('posix', () => {
    const posixCases: [string, Refusal][] = [['/', 'drive-root'], ['/home', 'home'], ['/home/ana', 'home'], ['x', 'not-absolute'], ['/proc/self', 'device'], ['/dev', 'device'], ['/x/../sys/y', 'device']]
    for (const [root, reason] of posixCases) assert.equal(rootRefusal(root, ['/home/ana'], 'linux'), reason, root)
  })

  test('on disk: a folder opens by its real path, a file or nothing does not', async () => {
    const { base, site, root } = await makeSite()
    assert.equal(root.path, site)
    await assert.rejects(openLocalRoot(join(site, 'index.html')), refusedAs('not-folder'))
    await assert.rejects(openLocalRoot(join(base, 'nothing')), refusedAs('not-found'))
    await assert.rejects(openLocalRoot(parse(site).root), refusedAs('drive-root'))
    const hidden = join(base, '.tmp')
    mkdirSync(hidden)
    writeFileSync(join(hidden, 'a.txt'), 'a')
    assert.equal(await readAll(await openLocalRoot(hidden), 'a.txt'), 'a')
  })
  test('the rules hold for the real path too: a link to the home, above it, or a home that is itself a link', async () => {
    const { base, site, outside } = await makeSite()
    const alias = join(base, 'alias')
    linkFolder(outside, alias)
    const home = join(outside, 'ana')
    mkdirSync(home)
    await assert.rejects(openLocalRoot(alias, { homes: [home] }), refusedAs('home'), 'a link to the folder above the home')
    await assert.rejects(openLocalRoot(join(alias, 'ana'), { homes: [home] }), refusedAs('home'), 'through a link to the home')
    await assert.rejects(openLocalRoot(outside, { homes: [join(alias, 'ana')] }), refusedAs('home'), 'the home reached through a link')
    assert.equal((await openLocalRoot(alias, { homes: [join(base, 'other')] })).path, outside, 'a link elsewhere opens by its real path')
    assert.equal((await openLocalRoot(site, { homes: [home] })).path, site)
  })
  test('the real path from the handle is judged too', async () => {
    const { site, base } = await makeSite()
    await assert.rejects(openLocalRoot(site, { homes: [], finalPath: async () => parse(base).root }), refusedAs('drive-root'))
  })
  test('a root that cannot be verified is refused, and its handle closed', async () => {
    const { site } = await makeSite()
    const { fs, opened } = recordingDisk()
    const finalPath = createFinalPath({ platform: 'win32', koffi: () => { throw new Error('no koffi') } })
    await assert.rejects(openLocalRoot(site, { fs, finalPath }), refusedAs('unverified'))
    await allClosed(opened)
  })
})

describe('UNC and devices never touch the disk', () => {
  /** A disk where `linkAt` is a link to `target` and everything else is a folder. */
  function countingDisk(linkAt?: string, target = ''): { fs: LocalFs; touched: string[] } {
    const touched: string[] = []
    const touch = (path: string): void => { touched.push(path) }
    return {
      touched,
      fs: {
        lstat: async path => { touch(path); const link = path === linkAt; return { isSymbolicLink: () => link, isDirectory: () => !link, isFile: () => false } },
        readlink: async path => { touch(path); return target },
        open: async path => { touch(path); throw new Error('never opened here') },
      },
    }
  }
  test('as a folder: 0 touches', async () => {
    for (const dir of ['\\\\srv\\share', '//srv/share', '\\\\?\\UNC\\srv\\share', '\\\\.\\pipe\\x', '\\\\?\\GLOBALROOT\\x', '\\??\\UNC\\srv\\x', 'C:\\w\\nul', 'C:\\w\\com1\\x']) {
      const { fs, touched } = countingDisk()
      await assert.rejects(openLocalRoot(dir, { fs, platform: 'win32', homes: [] }), Refused, dir)
      assert.deepEqual(touched, [], dir)
    }
  })
  test('as an address: 0 touches', async () => {
    const { root } = await makeSite()
    const spellings = ['/srv/share/x', '//srv/share/x', '%2f%2fsrv/share', '%5c%5csrv%5cshare', '\\\\srv\\share', '%5c%5c%3f%5cUNC%5csrv', '%5c%5c.%5cpipe%5cx', 'nul', 'sub/con.txt', 'C:/x', 'C%3a/x', 'x.txt%3a%3a$DATA']
    for (const path of spellings) {
      const { fs, touched } = countingDisk()
      await assert.rejects(openLocalFile(root, address(root, path), { fs, platform: 'win32' }), Refused, path)
      assert.deepEqual(touched, [], path)
    }
  })
  test('the counter does count', async () => {
    const { fs, touched } = countingDisk()
    await assert.rejects(openLocalRoot('C:\\w', { fs, platform: 'win32', homes: [] }), refusedAs('not-found'))
    assert.deepEqual(touched, ['C:\\w', 'C:\\w'])
  })
  test('as the target of a link: only the link itself is read', async () => {
    for (const target of ['\\\\srv\\share', '\\\\?\\UNC\\srv\\share', '\\??\\UNC\\srv\\share', '\\\\.\\pipe\\x', '\\\\?\\Volume{0}\\', '//srv/share']) {
      const above = countingDisk('C:\\w', target)
      await assert.rejects(openLocalRoot('C:\\w\\x', { fs: above.fs, platform: 'win32', homes: [] }), refusedAs('network'), target)
      assert.deepEqual(above.touched, ['C:\\w', 'C:\\w'], target)
    }
    const { root } = await makeSite()
    const at = join(root.path, 'go')
    if (!win) return // the link's path must be a Windows one for the Windows rules
    for (const target of ['\\\\srv\\share', '\\??\\UNC\\srv\\share', '\\\\.\\pipe\\x', 'D:\\else']) {
      const below = countingDisk(at, target)
      await assert.rejects(openLocalFile(root, address(root, 'go/x'), { fs: below.fs }), refusedAs('link-outside'), target)
      assert.deepEqual(below.touched, [at, at], target)
    }
  })
})

describe('reading files', () => {
  test('a file inside is read; its real path is told', async () => {
    const { site, root } = await makeSite()
    const file = await openLocalFile(root, address(root, 'sub/data.txt'))
    assert.equal(file.path, join(site, 'sub', 'data.txt'))
    assert.equal(file.name, 'data.txt')
    assert.equal(file.size, 10)
    await file.handle.close()
  })
  test('another case still opens on Windows, by the real path', onlyWin, async () => {
    const { site } = await makeSite()
    const root = await openLocalRoot(site.toUpperCase())
    assert.equal(root.path, site)
    const file = await openLocalFile(root, address(root, 'SUB/DATA.TXT'))
    assert.equal(file.path, join(site, 'sub', 'data.txt'))
    await file.handle.close()
  })
  test('folders, missing files and a file used as a folder are refused', async () => {
    const { root } = await makeSite()
    await assert.rejects(openLocalFile(root, address(root, 'sub')), refusedAs('not-file'))
    await assert.rejects(openLocalFile(root, address(root, 'none.txt')), refusedAs('not-found'))
    await assert.rejects(openLocalFile(root, address(root, 'index.html/x')), refusedAs('not-found'))
  })
  test('a link inside is followed; one that leads out, to a hidden folder or to the folder itself is refused', async () => {
    const { site, outside, root } = await makeSite()
    mkdirSync(join(site, '.hidden'))
    writeFileSync(join(site, '.hidden', 'data.txt'), SECRET)
    linkFolder(join(site, 'sub'), join(site, 'in'))
    linkFolder(outside, join(site, 'out'))
    linkFolder(join(site, '.hidden'), join(site, 'shown'))
    linkFolder(site, join(site, 'self'))
    assert.equal(await readAll(root, 'in/data.txt'), '0123456789')
    assert.equal(await readAll(root, 'self/in/data.txt'), '0123456789')
    await assert.rejects(readAll(root, 'out/data.txt'), refusedAs('link-outside'))
    await assert.rejects(readAll(root, 'shown/data.txt'), refusedAs('hidden'))
    await assert.rejects(readAll(root, 'self'), refusedAs('not-file'))
  })
  test('links that go in circles are refused', async () => {
    const { site, root } = await makeSite()
    linkFolder(join(site, 'b'), join(site, 'a'))
    linkFolder(join(site, 'a'), join(site, 'b'))
    await assert.rejects(readAll(root, 'a/x'), refusedAs('too-many-links'))
  })
  test('hard links are refused, whichever side the other name is on, and the handle closed', async () => {
    const { site, outside, root } = await makeSite()
    linkSync(join(outside, 'data.txt'), join(site, 'hard.txt'))
    const { fs, opened } = recordingDisk()
    await assert.rejects(readAll(root, 'hard.txt', { fs }), refusedAs('hard-link'))
    await allClosed(opened)
    writeFileSync(join(site, '.env'), SECRET)
    linkSync(join(site, '.env'), join(site, 'env.txt'))
    await assert.rejects(readAll(root, 'env.txt'), refusedAs('hard-link'))
  })
  test('a file with no name left (deleted while open) is refused', async () => {
    const { root } = await makeSite()
    const fs = disk({ open: async (p, f) => {
      const handle = await fsp.open(p, f)
      const stat = handle.stat.bind(handle) as (opts: { bigint: true }) => ReturnType<typeof fsp.lstat>
      handle.stat = (async (opts: { bigint: true }) => Object.assign(await stat(opts), { nlink: 0n })) as unknown as typeof handle.stat
      return handle
    } })
    await assert.rejects(readAll(root, 'index.html', { fs }), refusedAs('hard-link'))
  })
  test('the real path must be inside, under the name rules', async () => {
    const { site, outside, root } = await makeSite()
    const cases: [string, Refusal][] = [
      [join(outside, 'data.txt'), 'outside'], [`${site}2`, 'outside'], [site, 'outside'],
      [join(site, '.env'), 'secret'], [join(site, 'a.keys'), 'secret'], [join(site, '.git', 'x'), 'hidden'],
    ]
    for (const [path, reason] of cases) {
      const { fs, opened } = recordingDisk()
      await assert.rejects(readAll(root, 'index.html', { fs, finalPath: async () => path }), refusedAs(reason), path)
      await allClosed(opened)
    }
  })
})

describe('a swap between the walk and the opening', () => {
  /** Right before `sub/data.txt` opens, `sub` becomes a link to the folder outside (and, when asked, goes back after). */
  function swappingDisk(site: string, outside: string, back: boolean): { fs: LocalFs; opened: FileHandle[]; swaps: () => number } {
    const opened: FileHandle[] = []
    const sub = join(site, 'sub')
    let swaps = 0
    return {
      opened,
      swaps: () => swaps,
      fs: disk({ open: async (path, flags) => {
        renameSync(sub, join(site, 'kept'))
        linkFolder(outside, sub)
        swaps++
        const handle = await fsp.open(path, flags)
        opened.push(handle)
        if (back) { unlinkFolder(sub); renameSync(join(site, 'kept'), sub) }
        return handle
      } }),
    }
  }
  for (const back of [false, true]) {
    const name = back ? 'swapped back right after it' : 'left swapped'
    test(`the handle's real path refuses it (${name})`, async () => {
      const { site, outside, root } = await makeSite()
      const { fs, opened, swaps } = swappingDisk(site, outside, back)
      await assert.rejects(readAll(root, 'sub/data.txt', { fs }), refusedAs('outside'))
      assert.equal(swaps(), 1)
      await allClosed(opened)
    })
    test(`with that check off, the same swap leaks: this is what it catches (${name})`, async () => {
      const { site, outside, root } = await makeSite()
      const { fs, swaps } = swappingDisk(site, outside, back)
      const trusting: FinalPath = async () => join(site, 'sub', 'data.txt')
      assert.equal(await readAll(root, 'sub/data.txt', { fs, finalPath: trusting }), SECRET)
      assert.equal(swaps(), 1)
    })
  }
})

describe('the real path of a handle', () => {
  const noLink = async (): Promise<string> => { throw new Error('no link') }
  /** A fake koffi whose second function answers `length` after writing `text`. */
  const fakeWindows = (text: string, length = text.length, handle = 5): (() => Koffi) => () => ({
    load: () => ({
      func: signature => signature.includes('uv_get_osfhandle')
        ? () => handle
        : (...args: unknown[]) => { (args[1] as Buffer).write(text, 'utf16le'); return length },
    }),
  })
  test('Windows: a local answer is taken, anything else is refused', async () => {
    const ask = (koffi: () => Koffi): Promise<string> => createFinalPath({ platform: 'win32', koffi, readlink: noLink })(3)
    assert.equal(await ask(fakeWindows('\\\\?\\C:\\a\\b.txt')), 'C:\\a\\b.txt')
    const bad: [string, () => Koffi][] = [
      ['koffi does not load', () => { throw new Error('no koffi') }],
      ['the function is missing', () => ({ load: () => ({ func: () => { throw new Error('missing') } }) })],
      ['the call fails', fakeWindows('', 0)],
      ['the path does not fit', fakeWindows('\\\\?\\C:\\a', 40000)],
      ['not a handle', fakeWindows('\\\\?\\C:\\a', undefined, -1)],
      ['a network path', fakeWindows('\\\\?\\UNC\\srv\\share\\a')],
      ['a volume id', fakeWindows('\\\\?\\Volume{0}\\a')],
      ['no prefix', fakeWindows('C:\\a')],
    ]
    for (const [why, koffi] of bad) await assert.rejects(ask(koffi), refusedAs('unverified'), why)
  })
  test('macOS: fcntl(F_GETPATH), or a refusal (over a fake: the real call needs a Mac)', async () => {
    const ask = (text: string, code = 0): Promise<string> => createFinalPath({
      platform: 'darwin', readlink: noLink,
      koffi: () => ({ load: () => ({ func: () => (...args: unknown[]) => {
        assert.deepEqual(args.slice(0, 3), [3, 50, 'void *'])
        ;(args[3] as Buffer).write(`${text}\0`)
        return code
      } }) }),
    })(3)
    assert.equal(await ask('/private/a'), '/private/a')
    await assert.rejects(ask('/private/a', -1), refusedAs('unverified'))
    await assert.rejects(ask(''), refusedAs('unverified'))
    await assert.rejects(ask('a'), refusedAs('unverified'))
  })
  test('Linux: /proc/self/fd, or a refusal', async () => {
    const asked: string[] = []
    assert.equal(await createFinalPath({ platform: 'linux', readlink: async p => { asked.push(p); return '/a' } })(7), '/a')
    assert.deepEqual(asked, ['/proc/self/fd/7'])
    await assert.rejects(createFinalPath({ platform: 'linux', readlink: noLink })(7), refusedAs('unverified'))
    await assert.rejects(createFinalPath({ platform: 'linux', readlink: async () => 'pipe:[1]' })(7), refusedAs('unverified'))
  })
  test('any other platform is refused', async () => {
    await assert.rejects(createFinalPath({ platform: 'freebsd' })(3), refusedAs('unverified'))
  })
  test('without it no file is served, and the handle is closed', async () => {
    const { root } = await makeSite()
    const { fs, opened } = recordingDisk()
    const finalPath = createFinalPath({ platform: 'win32', koffi: () => { throw new Error('no koffi') } })
    await assert.rejects(openLocalFile(root, address(root, 'index.html'), { fs, finalPath }), refusedAs('unverified'))
    await allClosed(opened)
  })
})

describe('headers, types and ranges', () => {
  const OFFLINE = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; img-src 'self' blob: data:; font-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' blob: data:; worker-src 'self' blob: data:; frame-src 'self' blob: data:; object-src 'none'; manifest-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
  test('offline is exactly the proven policy, with the allowlist', () => {
    assert.equal(contentSecurityPolicy('offline'), OFFLINE)
    assert.equal(baseHeaders('offline')['connection-allowlist'], '(response-origin)')
  })
  test('https opens only resources, never http:, ws: or wss:, and drops the allowlist', () => {
    const offline = OFFLINE.split('; ')
    const added = contentSecurityPolicy('https').split('; ').map((d, i) => [d.split(' ')[0], d.slice(offline[i]!.length).trim()])
    const opened = ['script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src', 'frame-src']
    for (const [name, sources] of added) assert.equal(sources, opened.includes(name!) ? 'https:' : '', name)
    assert.doesNotMatch(contentSecurityPolicy('https'), /wss?:/, 'a shared worker\'s WebSocket is not seen by webRequest')
    assert.equal('connection-allowlist' in baseHeaders('https'), false)
  })
  test('types', () => {
    const cases: [string, string][] = [['a.html', 'text/html'], ['A.HTM', 'text/html'], ['a.mjs', 'text/javascript; charset=utf-8'], ['a.css', 'text/css; charset=utf-8'], ['a.min.js', 'text/javascript; charset=utf-8'], ['a.svg', 'image/svg+xml'], ['a.wasm', 'application/wasm'], ['a.mp4', 'video/mp4'], ['a.constructor', 'application/octet-stream'], ['a', 'application/octet-stream']]
    for (const [name, type] of cases) assert.equal(mimeOf(name), type, name)
  })
  test('one range, over 10 bytes', () => {
    const cases: [string | null, ReturnType<typeof rangeOf>][] = [
      [null, undefined], ['', undefined], ['bytes=-', undefined], ['items=0-1', undefined], ['bytes=0-1,3-4', undefined], ['bytes=x-1', undefined],
      ['bytes=0-0', { start: 0, end: 0 }], ['bytes=2-5', { start: 2, end: 5 }], ['bytes=7-', { start: 7, end: 9 }], ['bytes=-3', { start: 7, end: 9 }], ['bytes=-30', { start: 0, end: 9 }], ['bytes=5-99', { start: 5, end: 9 }],
      ['bytes=10-', 'unsatisfiable'], ['bytes=-0', 'unsatisfiable'], ['bytes=5-2', 'unsatisfiable'], [`bytes=${'9'.repeat(400)}-`, 'unsatisfiable'],
    ]
    for (const [header, range] of cases) assert.deepEqual(rangeOf(header, 10), range, String(header))
    assert.equal(rangeOf('bytes=-3', 0), 'unsatisfiable')
    assert.equal(rangeOf('bytes=0-', 0), 'unsatisfiable')
  })
})

describe('the handler', () => {
  interface Setup { site: string; root: LocalRoot; served: string[]; refused: { url: string; reason: Refusal }[]; opened: FileHandle[]; get(path: string, init?: RequestInit): Promise<Response> }
  async function setup(t: TestContext, opts: Partial<LocalPageHandlerOptions> = {}): Promise<Setup> {
    const { site, root } = await makeSite()
    const served: string[] = []
    const refused: Setup['refused'] = []
    const { fs, opened } = recordingDisk()
    const handle = createLocalPageHandler(root, { network: 'offline', onServed: p => served.push(p), onRefused: r => refused.push(r), deps: { fs }, ...opts })
    t.after(() => root.revoke()) // nothing stays open whatever the test did
    return { site, root, served, refused, opened, get: (path, init) => handle(new Request(address(root, path), init)) }
  }
  const hasBase = (res: Response, network: 'offline' | 'https' = 'offline'): void => {
    for (const [name, value] of Object.entries(baseHeaders(network))) assert.equal(res.headers.get(name), value, `${res.status} ${name}`)
  }

  test('GET: the file, its type and size, every header, and the callback with the real path', async t => {
    const { site, get, served, refused, opened } = await setup(t)
    const res = await get('sub/data.txt?v=2')
    assert.equal(res.status, 200)
    hasBase(res)
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(res.headers.get('content-length'), '10')
    assert.equal(res.headers.get('accept-ranges'), 'bytes')
    assert.equal(await res.text(), '0123456789')
    assert.deepEqual(served, [join(site, 'sub', 'data.txt')])
    assert.deepEqual(refused, [])
    await allClosed(opened)
  })
  test('HEAD: the same headers, no body, a range ignored, the handle closed', async t => {
    const { get, opened } = await setup(t)
    const res = await get('sub/data.txt', { method: 'HEAD', headers: { range: 'bytes=2-5' } })
    assert.equal(res.status, 200)
    hasBase(res)
    assert.equal(res.headers.get('content-length'), '10')
    assert.equal(res.body, null)
    await allClosed(opened)
  })
  test('an empty file is served', async t => {
    const { site, get, opened } = await setup(t)
    writeFileSync(join(site, 'empty.css'), '')
    const res = await get('empty.css')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-length'), '0')
    assert.equal(await res.text(), '')
    await allClosed(opened)
  })
  test('Range: 206 with the piece, 416 out of it', async t => {
    const { get, opened, refused, served } = await setup(t)
    const part = await get('sub/data.txt', { headers: { range: 'bytes=2-5' } })
    assert.equal(part.status, 206)
    hasBase(part)
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10')
    assert.equal(part.headers.get('content-length'), '4')
    assert.equal(await part.text(), '2345')
    const out = await get('sub/data.txt', { headers: { range: 'bytes=10-' } })
    assert.equal(out.status, 416)
    hasBase(out)
    assert.equal(out.headers.get('content-range'), 'bytes */10')
    assert.equal(await out.text(), '')
    assert.deepEqual(refused.map(r => r.reason), ['range'])
    assert.equal(served.length, 1)
    await allClosed(opened)
  })
  test('other methods: 405, with every header', async t => {
    const { get, refused, opened } = await setup(t)
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const res = await get('index.html', { method })
      assert.equal(res.status, 405)
      assert.equal(res.headers.get('allow'), 'GET, HEAD')
      hasBase(res)
    }
    assert.deepEqual(new Set(refused.map(r => r.reason)), new Set(['method']))
    assert.equal(opened.length, 0)
  })
  test('every refused path gets the same empty 404, and only the callback knows why', async t => {
    const { site, root, refused, served, get } = await setup(t)
    writeFileSync(join(site, '.env'), SECRET)
    writeFileSync(join(site, 'a.keys'), SECRET)
    linkSync(join(site, 'a.keys'), join(site, 'hard.txt'))
    linkFolder(join(dirname(site), 'outside'), join(site, 'out'))
    const cases: [string, Refusal][] = [['none.txt', 'not-found'], ['.env', 'secret'], ['a.keys', 'secret'], ['.git/config', 'hidden'], ['out/data.txt', 'link-outside'], ['hard.txt', 'hard-link'], ['sub', 'not-file'], ['a%5cb', 'bad-name'], ['nul', 'device'], ['a~1.txt', 'short-name']]
    const answers: string[] = []
    const keep = async (res: Response): Promise<void> => {
      hasBase(res)
      answers.push(JSON.stringify([res.status, [...res.headers], await res.text()]))
    }
    for (const [path] of cases) await keep(await get(path))
    const other = createLocalPageHandler(root, { network: 'offline', onRefused: r => refused.push(r) })
    await keep(await other(new Request(address({ id: newLocalPageId() }, 'index.html'))))
    assert.deepEqual(refused.map(r => r.reason), [...cases.map(([, reason]) => reason), 'other-folder'])
    assert.equal(new Set(answers).size, 1)
    assert.match(answers[0]!, /^\[404,.*,""\]$/)
    assert.equal(refused[0]!.url, address(root, 'none.txt'))
    assert.ok(!JSON.stringify(refused).includes(SECRET))
    assert.deepEqual(served, [])
  })
  test(`answers never read: at most ${MAX_OPEN_ANSWERS} hold a handle, ${MAX_WAITING_ANSWERS} wait in line, the rest get 503 with every header`, async t => {
    const { site, get, refused, opened } = await setup(t)
    // Past what is read ahead: its handle stays open until the page reads on.
    const size = 200 * 1024
    writeFileSync(join(site, 'big.bin'), Buffer.alloc(size, 7))
    const openNow = (): number => opened.filter(h => h.fd !== -1).length
    const tick = (): Promise<void> => new Promise(r => setTimeout(r, 20))
    const held: Response[] = []
    for (let i = 0; i < MAX_OPEN_ANSWERS; i++) held.push(await get(`big.bin?${i}`))
    assert.ok(held.every(r => r.status === 200), 'up to the limit, every answer is served')
    // The next ones wait, holding nothing, in the order they came.
    const answered: number[] = []
    const aborts: AbortController[] = []
    const line = Array.from({ length: MAX_WAITING_ANSWERS }, (_, i) => {
      const abort = new AbortController()
      aborts.push(abort)
      return get(`big.bin?wait-${i}`, { signal: abort.signal }).then(r => { answered.push(i); return r })
    })
    await tick()
    assert.deepEqual(answered, [], 'nobody in line is answered while the places are taken')
    assert.equal(openNow(), MAX_OPEN_ANSWERS, 'and the line opened nothing')
    const over = await get('big.bin?over')
    assert.equal(over.status, 503, 'a full line: 503')
    hasBase(over)
    assert.equal(over.headers.get('retry-after'), '1')
    assert.equal(await over.text(), '')
    assert.equal(refused.at(-1)!.reason, 'busy')
    assert.equal(openNow(), MAX_OPEN_ANSWERS, 'the refused one opened nothing')
    // A request given up leaves the line: its place in line goes to the next request.
    aborts[1]!.abort()
    const gaveUp = await line[1]!
    assert.equal(gaveUp.status, 404)
    assert.equal(refused.at(-1)!.reason, 'aborted')
    let joinedAnswered = false
    const joined = get('big.bin?joined').then(r => { joinedAnswered = true; return r })
    await tick()
    assert.equal(joinedAnswered, false, 'the latecomer waits too, behind the others')
    // A body read to its end, then one given up: the first two in line are served, in order.
    assert.equal((await held.pop()!.arrayBuffer()).byteLength, size)
    const first = await line[0]!
    assert.equal(first.status, 200)
    await held.pop()!.body!.cancel()
    const third = await line[2]!
    assert.equal(third.status, 200)
    assert.deepEqual(answered.slice(0, 3), [1, 0, 2], 'served first come first served (1 had given up)')
    assert.equal((await third.arrayBuffer()).byteLength, size)
    // Refusals and HEAD answers never take a place in line or out of it.
    assert.equal((await get('none.txt', { method: 'POST' })).status, 405)
    // Everybody lets go: the whole line goes through, and every handle closes.
    for (const r of [...held, first]) await r.body!.cancel()
    const rest = await Promise.all([...line.slice(3), joined].map(p => p.then(async r => { await r.body!.cancel(); return r.status })))
    assert.ok(rest.every(s => s === 200), 'every one in line was served')
    await allClosed(opened)
    assert.equal((await get('big.bin', { method: 'HEAD' })).status, 200, 'and all the room is back')
  })
  test('the line empties when the folder is revoked: whoever waits gets the same 404, and opens nothing', async t => {
    const { site, root, get, refused, opened } = await setup(t)
    writeFileSync(join(site, 'big.bin'), Buffer.alloc(200 * 1024, 7))
    const held: Response[] = []
    for (let i = 0; i < MAX_OPEN_ANSWERS; i++) held.push(await get(`big.bin?${i}`))
    const waiting = Array.from({ length: 5 }, (_, i) => get(`big.bin?w${i}`))
    await new Promise(r => setTimeout(r, 20))
    const openedBefore = opened.length
    root.revoke()
    const answers = await Promise.all(waiting)
    assert.deepEqual(answers.map(r => r.status), [404, 404, 404, 404, 404])
    assert.deepEqual(refused.slice(-5).map(r => r.reason), ['revoked', 'revoked', 'revoked', 'revoked', 'revoked'])
    assert.equal(opened.length, openedBefore, 'nothing in line was opened')
    for (const r of held) await r.body!.cancel().catch(() => {})
    await allClosed(opened)
  })
  test('the reported address is cut short', async t => {
    const { get, refused } = await setup(t)
    await get('a'.repeat(2000))
    assert.equal(refused[0]!.url.length, 300)
  })
  test('https mode: its policy on answers and refusals, with no allowlist', async t => {
    const { get } = await setup(t, { network: 'https' })
    for (const path of ['sub/data.txt', 'none.txt']) {
      const res = await get(path)
      hasBase(res, 'https')
      assert.equal(res.headers.get('connection-allowlist'), null)
      await res.text()
    }
  })
  test('an unexpected failure, or a check that fails, is the same 404', async t => {
    const broken = await setup(t, { deps: { finalPath: async () => { throw new Error('boom') } } })
    assert.equal((await broken.get('index.html')).status, 404)
    assert.deepEqual(broken.refused.map(r => r.reason), ['error'])
    const unverified = await setup(t, { deps: { finalPath: createFinalPath({ platform: 'win32', koffi: () => { throw new Error('no koffi') } }) } })
    assert.equal((await unverified.get('index.html')).status, 404)
    assert.deepEqual(unverified.refused.map(r => r.reason), ['unverified'])
  })
  test('a listener that throws changes nothing', async t => {
    const boom = (): never => { throw new Error('boom') }
    const { get, opened } = await setup(t, { onServed: boom, onRefused: boom })
    assert.equal(await (await get('sub/data.txt')).text(), '0123456789')
    assert.equal((await get('none.txt')).status, 404)
    await allClosed(opened)
  })

  const BIG = 8 * 1024 * 1024
  let firstPiece = 0
  async function startBig(s: Setup, init?: RequestInit): Promise<ReadableStreamDefaultReader<Uint8Array>> {
    writeFileSync(join(s.site, 'big.bin'), Buffer.alloc(BIG, 7))
    const reader = (await s.get('big.bin', init)).body!.getReader()
    const first = await reader.read()
    firstPiece = first.value!.length
    assert.ok(firstPiece <= 64 * 1024, 'it comes in pieces')
    assert.notEqual(s.opened[0]!.fd, -1, 'still open in the middle')
    return reader
  }
  test('a big file comes whole, in pieces', async t => {
    const s = await setup(t)
    const reader = await startBig(s)
    let total = firstPiece
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      assert.ok(part.value.length <= 64 * 1024)
      total += part.value.length
    }
    assert.equal(total, BIG)
    await allClosed(s.opened)
  })
  test('cancelled in the middle: the handle closes', async t => {
    const s = await setup(t)
    await (await startBig(s)).cancel()
    await allClosed(s.opened)
  })
  test('the request is aborted, in the middle or before the body is taken: the handle closes', async t => {
    const s = await setup(t)
    const middle = new AbortController()
    const reader = await startBig(s, { signal: middle.signal })
    middle.abort()
    await assert.rejects(reader.read())
    const unread = new AbortController()
    await s.get('big.bin', { signal: unread.signal })
    unread.abort()
    const before = await s.get('big.bin', { signal: AbortSignal.abort() })
    assert.equal(before.status, 404)
    assert.deepEqual(s.refused.map(r => r.reason), ['aborted'])
    assert.equal(s.opened.length, 2, 'a request already given up opens nothing')
    await allClosed(s.opened)
  })
  test('revoked: nothing new, and the answer under way stops', async t => {
    const s = await setup(t)
    const reader = await startBig(s)
    s.root.revoke()
    await assert.rejects(reader.read())
    const res = await s.get('index.html')
    assert.equal(res.status, 404)
    hasBase(res)
    assert.equal(await res.text(), '')
    assert.equal((await s.get('index.html', { method: 'HEAD' })).status, 404)
    assert.deepEqual(s.refused.map(r => r.reason), ['revoked', 'revoked'])
    assert.equal(s.opened.length, 1, 'not even opened')
    await allClosed(s.opened)
  })
  test('revoked while the file opens: refused, and the handle closes', async t => {
    const { root } = await makeSite()
    t.after(() => root.revoke())
    const { fs, opened } = recordingDisk()
    const revoking = disk({ open: async (p, f) => { const h = await fs.open(p, f); root.revoke(); return h } })
    const res = await createLocalPageHandler(root, { network: 'offline', deps: { fs: revoking } })(new Request(address(root, 'index.html')))
    assert.equal(res.status, 404)
    assert.equal(await res.text(), '')
    await allClosed(opened)
  })
})
