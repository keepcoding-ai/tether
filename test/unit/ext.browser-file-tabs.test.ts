// The file tabs' pure rules (a page of a folder of this computer, opened by the person): the bar's text read as a path, the
// tab's `file:` address and what it shows, what layout.json and the closed history keep, the tab's kind, where its page may
// go, what its folder's session lets through, whose session a folder opens in, and the texts of a tab with no page.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addressText, filePathOfUrl, fileUrlOf, isFileUrl, isPagePath, isTabUrl, makeTab, PERSON_OWNER, savedOf, savedTabOf, storableUrl, tabKindOf, typedAddress,
} from '../../extensions/browser/tab-rules.ts'
import { closedEntryOf, parseClosed } from '../../extensions/browser/closed-rules.ts'
import { fileNavigation, filePopup, fileRequestAllowed, folderProblem, isOwnAddress, ownerKeyOf, pageProblem } from '../../extensions/browser/file-rules.ts'
import { FILE_LOOP_MS, FILE_LOOPS_MAX, guardFileNavigation } from '../../extensions/browser/tabs.ts'
import { shortAddress } from '../../extensions/browser/pad-rules.ts'

const ID = `f${'a'.repeat(32)}`
const OWN = `tether-file://${ID}`

describe('browser file tabs: the bar', () => {
  test('a Windows path, quoted or not, and a file: address open as a page; the rest as before', () => {
    assert.deepEqual(typedAddress('C:\\pages\\site\\index.html', 'win32'), { kind: 'file', path: 'C:\\pages\\site\\index.html' })
    assert.deepEqual(typedAddress('  "C:\\Minhas páginas\\a b.htm"  ', 'win32'), { kind: 'file', path: 'C:\\Minhas páginas\\a b.htm' })
    assert.deepEqual(typedAddress('c:/pages/x.SVG', 'win32'), { kind: 'file', path: 'c:\\pages\\x.SVG' })
    assert.deepEqual(typedAddress('file:///C:/pages/a%20b/x.xhtml?q=1#top', 'win32'), { kind: 'file', path: 'C:\\pages\\a b\\x.xhtml' })
    assert.deepEqual(typedAddress('"file:///C:/p/x.html"', 'win32'), { kind: 'file', path: 'C:\\p\\x.html' })
    assert.deepEqual(typedAddress('/home/ana/x.html', 'linux'), { kind: 'file', path: '/home/ana/x.html' })
    assert.deepEqual(typedAddress('example.com', 'win32'), { kind: 'web', url: 'https://example.com' })
    assert.deepEqual(typedAddress('http://localhost:5173/', 'win32'), { kind: 'web', url: 'http://localhost:5173/' })
  })

  test('a network path is read as a file (main refuses it with its own text)', () => {
    assert.deepEqual(typedAddress('\\\\server\\share\\x.html', 'win32'), { kind: 'file', path: '\\\\server\\share\\x.html' })
    assert.deepEqual(typedAddress('file://server/share/x.html', 'win32'), { kind: 'file', path: '\\\\server\\share\\x.html' })
  })

  test('only pages open from a path; nothing else becomes a file address', () => {
    for (const raw of ['C:\\x\\notes.txt', 'C:\\x\\run.exe', 'C:\\x\\', 'C:\\x\\.html', 'file:///C:/Windows/win.ini', 'C:x.html', 'C:', 'file:///C:/x%2F..%2Fy.html', 'C:\\a\u0000b.html']) {
      assert.equal(typedAddress(raw, 'win32'), undefined, raw)
    }
    assert.ok(isPagePath('a/b.HTM') && isPagePath('x.xht') && isPagePath('x.svg'))
    assert.equal(isPagePath('x.html.txt'), false)
  })
})

describe('browser file tabs: the address', () => {
  test('a path and its file: address go both ways; the tab shows the path', () => {
    for (const path of ['C:\\pages\\a b\\x#1%.html', 'C:\\Ação\\página.html', '/home/ana/x y.html']) {
      const url = fileUrlOf(path)!
      assert.ok(url.startsWith('file:///'), url)
      assert.equal(filePathOfUrl(url), path)
      assert.equal(addressText(url), path)
    }
    assert.equal(fileUrlOf('C:\\a b\\x.html'), 'file:///C:/a%20b/x.html')
    assert.equal(fileUrlOf('relative\\x.html'), undefined)
    assert.equal(addressText('https://a.test/'), 'https://a.test/')
  })

  test('a network path is kept as such (the tab says it is refused); an escaped separator, a bad escape or no name is no file address', () => {
    assert.equal(filePathOfUrl('file://server/share/x.html'), '\\\\server\\share\\x.html')
    assert.equal(fileUrlOf('\\\\server\\share\\a b.html'), 'file://server/share/a%20b.html')
    assert.equal(fileUrlOf('\\\\?\\C:\\x.html'), undefined, 'a device path is no address')
    for (const u of ['file://server/', 'file:///C:/a%5Cb.html', 'file:///C:/a%2Fb.html', 'file:///C:/a%00.html', 'file:///C:/%E0.html', 'file:///C:/', 'file:///C:', 'https://a.test/x.html', 'tether-file://fx/x.html', 42]) {
      assert.equal(filePathOfUrl(u), undefined, String(u))
      assert.equal(isFileUrl(u), false, String(u))
    }
  })

  test('the tab record, layout.json and the closed history keep a file page by its path', () => {
    const url = fileUrlOf('C:\\pages\\x.html')!
    assert.ok(isTabUrl(url))
    assert.equal(tabKindOf(url), 'file')
    assert.equal(tabKindOf('https://a.test/'), 'web')
    assert.equal(tabKindOf('about:blank'), 'web')
    assert.equal(makeTab({ tabId: 't', ownerSlotId: PERSON_OWNER, surfaceId: 's', url, createdAt: 1 })?.url, url)
    assert.ok(storableUrl(url))
    assert.equal(savedOf({ tabId: 't', ownerSlotId: PERSON_OWNER, url, title: 'X' }).url, url)
    assert.equal(savedTabOf({ tabId: 't', ownerSlotId: PERSON_OWNER, url, title: 'X' })?.url, url)
    const closed = closedEntryOf({ tabId: 't', ownerSlotId: PERSON_OWNER, title: 'X', url, closedAt: 5, by: 'user' })
    assert.equal(closed?.url, url)
    assert.equal(parseClosed({ v: 1, items: [closed] })[0]?.url, url)
    // The internal address is never kept.
    assert.equal(storableUrl(`${OWN}/x.html`), false)
    assert.equal(savedTabOf({ tabId: 't', ownerSlotId: PERSON_OWNER, url: `${OWN}/x.html`, title: 'X' })?.url, undefined)
  })

  test('the pad writes the path, cut at the front', () => {
    assert.equal(shortAddress(fileUrlOf('C:\\p\\x.html')!), 'C:\\p\\x.html')
    const long = shortAddress(fileUrlOf(`C:\\${'d'.repeat(80)}\\page.html`)!, 20)
    assert.equal(long.length, 20)
    assert.ok(long.startsWith('…') && long.endsWith('\\page.html'))
  })
})

describe('browser file tabs: where the page may go', () => {
  test('a file tab stays in its folder; everything else, the web included, nowhere', () => {
    assert.equal(fileNavigation(`${OWN}/sub/second.html?q=1#x`, ID), 'stay')
    for (const u of ['https://a.test/', 'http://localhost:3000/', 'http://127.0.0.1:9/x', `tether-file://${ID}b/x.html`, `tether-file://fbbbb/x.html`, 'file:///C:/x.html', 'about:blank', 'javascript:1', 'data:text/html,x', `blob:${OWN}/u`]) {
      assert.equal(fileNavigation(u, ID), 'refuse', u)
    }
    assert.equal(fileNavigation(`${OWN}/x.html`, ''), 'refuse', 'a tab with no folder goes nowhere')
  })

  // A WebContents stand-in: its listeners and a history (entries, the active one) that Chromium would keep.
  const fakePage = () => {
    const on = new Map<string, Set<(...a: any[]) => void>>()
    const emit = (ev: string, ...a: unknown[]): void => { for (const fn of [...(on.get(ev) ?? [])]) fn(...a) }
    const entries: string[] = []
    let active = -1
    const commit = (url: string): void => { entries.splice(active + 1); entries.push(url); active = entries.length - 1 }
    const page = {
      on: (ev: string, fn: (...a: any[]) => void) => { if (!on.has(ev)) on.set(ev, new Set()); on.get(ev)!.add(fn) },
      off: (ev: string, fn: (...a: any[]) => void) => { on.get(ev)?.delete(fn) },
      isDestroyed: () => false,
      loadURL: async (url: string) => { commit(url); emit('did-navigate', {}, url, 200) },
      navigationHistory: {
        getActiveIndex: () => active,
        length: () => entries.length,
        getEntryAtIndex: (i: number) => entries[i] === undefined ? undefined : { url: entries[i]! },
        goToIndex: (i: number) => { active = i; emit('did-navigate', {}, entries[i], 200) },
        removeEntryAtIndex: (i: number) => { if (i === active) return false; entries.splice(i, 1); if (i < active) active--; return true },
      },
    }
    const load = (url: string): void => { commit(url); emit('did-navigate', {}, url, 200) }
    // Chromium's -33: the error entry commits with the address the page chose, and the main frame's load fails.
    const escape = (url: string, replace = false): void => { if (replace) active--; commit(url); emit('did-fail-load', {}, -33, 'ERR_NETWORK_ACCESS_REVOKED', url, true) }
    const listeners = (): number => [...on.values()].reduce((n, x) => n + x.size, 0)
    return { page, on, emit, entries, load, escape, listeners, active: () => active }
  }
  const tick = (): Promise<void> => new Promise(r => setImmediate(r))

  test("an escape out of the folder (the agent's CDP click, location.href) ends back on the folder's page, its entry gone", async () => {
    const f = fakePage()
    const refused: string[] = []
    let t = 0
    const unguard = guardFileNavigation(f.page, ID, u => refused.push(u), () => assert.fail('not a loop'), () => (t += FILE_LOOP_MS))
    assert.equal(f.on.has('input-event'), false, 'no input counts as a press in a file tab: there is no exception to open')
    f.load(`${OWN}/page.html`)
    f.load(`${OWN}/exit.html`)
    for (const u of ['https://exfil.test/?d=secret', 'http://127.0.0.1:9/', 'tether-file://fbbbb/x.html', 'file:///C:/x.html']) {
      f.escape(u)
      await tick()
      assert.deepEqual(f.entries, [`${OWN}/page.html`, `${OWN}/exit.html`], `${u}: no trace in the history`)
      assert.equal(f.active(), 1, `${u}: back on the page`)
    }
    assert.equal(refused.length, 4)
    unguard()
    assert.equal(f.listeners(), 0, 'every listener let go')
  })

  test('an escape that replaced the page loads the last page of the folder; a frame, -3 and the folder itself are left alone', async () => {
    const f = fakePage()
    guardFileNavigation(f.page, ID, () => {})
    f.load(`${OWN}/page.html`)
    f.escape('https://exfil.test/', true)
    await tick()
    assert.deepEqual(f.entries, [`${OWN}/page.html`])
    f.emit('did-fail-load', {}, -33, 'x', 'https://frame.test/', false)
    f.emit('did-fail-load', {}, -3, 'x', 'https://a.test/', true)
    f.emit('did-fail-load', {}, -6, 'x', `${OWN}/missing.html`, true)
    await tick()
    assert.deepEqual(f.entries, [`${OWN}/page.html`])
  })

  test('a page that leaves right on every load is taken back a few times, then left where it is, offline; clicks apart always come back', async () => {
    const f = fakePage()
    let t = 1000
    let gaveUp = 0
    guardFileNavigation(f.page, ID, () => {}, () => { gaveUp++ }, () => t)
    f.load(`${OWN}/page.html`)
    for (let i = 0; i < FILE_LOOPS_MAX; i++) { f.escape('https://exfil.test/'); await tick(); t += 10 }
    assert.deepEqual(f.entries, [`${OWN}/page.html`])
    f.escape('https://exfil.test/')
    await tick()
    assert.equal(gaveUp, 1)
    assert.equal(f.entries.at(-1), 'https://exfil.test/', 'left on the error page')
    t += FILE_LOOP_MS
    f.escape('https://exfil.test/again')
    await tick()
    assert.deepEqual(f.entries, [`${OWN}/page.html`], 'apart from the last take-back: taken back again, the old error entry gone too')
    for (let i = 0; i < FILE_LOOPS_MAX + 3; i++) { t += FILE_LOOP_MS; f.escape(`https://click.test/${i}`); await tick() }
    assert.deepEqual(f.entries, [`${OWN}/page.html`])
    assert.equal(gaveUp, 1, 'clicks a second apart are never a loop')
  })

  test('the second guard: will-navigate and will-redirect out of the folder are refused; a tab with no folder goes nowhere', () => {
    const f = fakePage()
    const prevented = (ev: 'will-navigate' | 'will-redirect', url: string, isMainFrame = true): boolean => {
      let p = false
      f.emit(ev, { preventDefault: () => { p = true } }, url, false, isMainFrame)
      return p
    }
    const unguard = guardFileNavigation(f.page, ID, () => {})
    assert.equal(prevented('will-navigate', 'https://a.test/'), true)
    assert.equal(prevented('will-navigate', `${OWN}/b.html`), false)
    assert.equal(prevented('will-redirect', 'https://a.test/'), true)
    assert.equal(prevented('will-redirect', 'https://a.test/', false), false, 'a subframe is not the main frame')
    unguard()
    guardFileNavigation(f.page, undefined, () => {})
    assert.equal(prevented('will-navigate', `${OWN}/b.html`), true)
  })

  test('a popup of a file tab is a tab of the same folder, or nothing', () => {
    assert.equal(filePopup(`${OWN}/other.html`, ID), 'file-tab')
    for (const u of ['https://a.test/', `tether-file://fbbbb/x.html`, 'file:///C:/x.html', 'about:blank']) assert.equal(filePopup(u, ID), 'refuse', u)
  })

  test('the folder\'s session lets through its own addresses and nothing that leaves', () => {
    for (const u of [`${OWN}/x.html`, `${OWN}/a/b.js`, 'data:text/plain,x', `blob:${OWN}/1234`, 'blob:null/1234', 'about:blank', 'chrome-error://chromewebdata/']) {
      assert.ok(fileRequestAllowed(u, ID), u)
    }
    for (const u of ['https://a.test/', 'http://localhost/', 'wss://a.test/', 'ws://127.0.0.1/', 'file:///C:/x.txt', `tether-file://fbbbb/x.html`, `tether-file://${ID}b/x`,
      'blob:https://a.test/1', `blob:tether-file://fbbbb/1`, 'ftp://a.test/', 'chrome://gpu']) {
      assert.equal(fileRequestAllowed(u, ID), false, u)
    }
    assert.equal(isOwnAddress(`${OWN}`, ID), true)
    assert.equal(fileRequestAllowed('blob:null/1', ''), false)
  })

  test('the person\'s folders are hers; each agent profile has its own', () => {
    assert.equal(ownerKeyOf(PERSON_OWNER), 'person')
    assert.equal(ownerKeyOf('a1b2c3d4', 'p1'), 'profile:p1')
    assert.equal(ownerKeyOf('a1b2c3d4'), 'slot:a1b2c3d4')
    assert.notEqual(ownerKeyOf('a1b2c3d4', 'person'), ownerKeyOf(PERSON_OWNER))
  })
})

describe('browser file tabs: a tab with no page', () => {
  test('the texts say why, in plain words', () => {
    assert.deepEqual(folderProblem('not-found', 'C:\\x\\a.html'), { kind: 'missing', title: 'Arquivo não encontrado', text: 'C:\\x\\a.html' })
    assert.equal(pageProblem('not-found', 'C:\\x\\a.html').kind, 'missing')
    for (const r of ['drive-root', 'home', 'network', 'unverified', 'secret'] as const) {
      const p = folderProblem(r, 'C:\\a.html')
      assert.equal(p.kind, 'refused')
      assert.equal(p.title, 'Esta pasta não abre no navegador')
      assert.ok(p.text.length > 10, r)
    }
    assert.match(folderProblem('drive-root', 'C:\\a.html').text, /raiz do disco/)
    assert.match(folderProblem('home', 'C:\\Users\\a\\a.html').text, /pasta de usuário/)
    assert.match(folderProblem('network', '\\\\s\\a.html').text, /pasta de rede/)
    assert.match(pageProblem('secret', 'C:\\x\\.env.html').text, /segredos/)
    assert.equal(pageProblem('hidden', 'C:\\x\\.a.html').title, 'Esta página não abre no navegador')
  })
})
