// An agent's page of a folder of this computer (design "tether-browser-file", M2b step 2a): the folder question (file-folder-rules,
// file-folder-grants, file-folder.ts), the registry's gate on an agent's file tab (tabs.ts: the real folder asked, "once",
// "always", "deny", a folder that never opens, a missing page, the connection going away), the gate's rule for `Page.navigate`
// (file-rules `agentNavigation`) and what the agent reads instead of the internal address (file-rules `rewriteAddresses`).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileFolderGate } from '../../extensions/browser/file-folder.ts'
import {
  choiceOf, FILE_FOLDER_DENIED, FILE_FOLDER_REFUSED, FILE_NEEDS_NEW_TAB, FILE_NOT_FOUND, fileFolderDialog, fileRefusalText, type FileFolderAsk,
} from '../../extensions/browser/file-folder-rules.ts'
import { FILE_FOLDERS_FILE, FOLDER_GRANTS_PER_PROFILE_MAX, folderGrantsOf, grantablePath, hasFolderGrant, withFolderGrant } from '../../extensions/browser/file-folder-grants.ts'
import { agentNavigation, rewriteAddresses, rewritesEvent } from '../../extensions/browser/file-rules.ts'
import { DIALOGS_PROVEN_ELECTRON_MAJOR, FileOpenRefused, TabRegistry } from '../../extensions/browser/tabs.ts'
import type { FileFolder, FileSessions } from '../../extensions/browser/file-session.ts'
import type { TabSession } from '../../extensions/browser/session.ts'
import { Refused } from '../../app/main/local-page/refusal.ts'

describe('browser: the folder question, rules', () => {
  test('the dialog: deny is the default and Esc, the folder is named, "always" says how far it reaches', () => {
    const d = fileFolderDialog({ id: '1', agent: 'Beta', profile: 'trabalho', folder: 'C:\\proj\\site' })
    assert.equal(d.defaultChoice, 'deny')
    assert.equal(d.escChoice, 'deny')
    assert.match(d.title, /Beta abra páginas da pasta site\?/)
    assert.equal(d.context?.name, 'C:\\proj\\site')
    assert.deepEqual(d.choices.map(c => c.id), ['once', 'always', 'deny'])
    assert.match(d.choices[1]!.consequence ?? '', /perfil trabalho/)
    assert.match(d.message ?? '', /sem internet/)
    assert.match(fileFolderDialog({ id: '2', agent: 'Beta', folder: '/home/x/site/' }).title, /pasta site\?/)
    assert.match(fileFolderDialog({ id: '2', agent: 'Beta', folder: '/srv/site' }).choices[1]!.consequence ?? '', /sem perfil/)
  })

  test('the dialog drops control and direction characters from the folder and the agent names', () => {
    const d = fileFolderDialog({ id: '3', agent: 'Be\nta\r\u202E\u2066x\u200F', profile: 'tra\u200Ebalho', folder: 'C:\\fotos\u202Elmth.exe' })
    assert.doesNotMatch(JSON.stringify([d.title, d.message, d.context, d.choices]), /[\u200E\u200F\u202A-\u202E\u2066-\u2069]|\n|\r/)
    assert.equal(d.title, 'Permitir que Betax abra páginas da pasta fotoslmth.exe?')
    assert.equal(d.context?.name, 'C:\\fotoslmth.exe')
  })

  test('the answer: anything but once and always refuses', () => {
    assert.equal(choiceOf('once'), 'once')
    assert.equal(choiceOf('always'), 'always')
    for (const v of ['deny', undefined, null, 'ONCE', 1, {}]) assert.equal(choiceOf(v), 'deny')
  })

  test('the refusal texts start with their code', () => {
    for (const code of [FILE_FOLDER_DENIED, FILE_FOLDER_REFUSED, FILE_NOT_FOUND, FILE_NEEDS_NEW_TAB]) assert.ok(fileRefusalText(code, 'x').startsWith(`${code}: `))
  })

  test('grants: only folders that could ever open are kept, per profile, compared as the system does, capped', () => {
    assert.ok(grantablePath('C:\\proj\\site', 'win32'))
    for (const p of ['C:\\', '\\\\server\\share\\x', 'relative\\x', 'C:\\x\\con', '', 3, 'C:\\a\\' + 'b'.repeat(1100)]) assert.ok(!grantablePath(p, 'win32'), String(p))
    assert.ok(grantablePath('/srv/site', 'linux') && !grantablePath('/', 'linux') && !grantablePath('/dev/x', 'linux'))
    assert.deepEqual(folderGrantsOf(null, 'win32'), { profiles: {} })
    assert.deepEqual(folderGrantsOf({ profiles: { a: ['C:\\p', 'c:\\P', 'C:\\', 7], b: 'no' } }, 'win32'), { profiles: { a: ['C:\\p'] } })
    const g = withFolderGrant({ profiles: {} }, 'p1', 'C:\\Proj', 'win32')
    assert.ok(hasFolderGrant(g, 'p1', 'c:\\proj', 'win32'), 'Windows compares without case')
    assert.ok(!hasFolderGrant(g, 'p2', 'C:\\Proj', 'win32'), 'another profile asks')
    assert.ok(!hasFolderGrant(g, '', 'C:\\Proj', 'win32'), 'no profile is its own key')
    assert.ok(!hasFolderGrant(g, 'p1', 'C:\\Proj\\sub', 'win32'), 'a folder inside is another folder')
    assert.ok(!hasFolderGrant(withFolderGrant({ profiles: {} }, 'p', '/srv/A', 'linux'), 'p', '/srv/a', 'linux'), 'Linux keeps the case')
    let many = { profiles: {} as Record<string, string[]> }
    for (let i = 0; i < FOLDER_GRANTS_PER_PROFILE_MAX + 3; i++) many = withFolderGrant(many, 'p', `C:\\f${i}`, 'win32')
    assert.equal(many.profiles.p!.length, FOLDER_GRANTS_PER_PROFILE_MAX)
    assert.ok(!hasFolderGrant(many, '__proto__', 'C:\\f1', 'win32'))
  })
})

const until = async (cond: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 2000
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout de 2 s esperando: ${what}`)
    await new Promise(r => setTimeout(r, 5))
  }
}

describe('browser: the folder question, main side', () => {
  const agent = { name: 'Beta', profile: { id: 'p-1', name: 'trabalho' } }
  const tick = (): Promise<void> => new Promise(r => setTimeout(r, 10))

  test('once, always (kept in the file, per profile), deny, a shared open question, cancel and dispose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-ffg-'))
    const asks: FileFolderAsk[] = []
    const cancelled: string[] = []
    const opts = { dir, ask: (a: FileFolderAsk) => asks.push(a), cancelled: (id: string) => cancelled.push(id), log: () => {} }
    const gate = new FileFolderGate(opts)
    try {
      const once = gate.request({ key: 'k', folder: 'C:\\proj\\site', agent })
      await until(() => asks.length === 1, 'uma pergunta nova (1)')
      assert.equal(asks.length, 1)
      assert.deepEqual({ ...asks[0], id: undefined }, { id: undefined, agent: 'Beta', folder: 'C:\\proj\\site', profile: 'trabalho' })
      const shared = gate.request({ key: 'k', folder: 'C:\\proj\\site', agent })
      await tick()
      assert.equal(asks.length, 1, 'the same key and folder share the open question')
      gate.answer(asks[0]!.id, 'once')
      assert.equal(await once, true)
      assert.equal(await shared, true)
      const again = gate.request({ key: 'k', folder: 'C:\\proj\\site', agent })
      await until(() => asks.length === 2, 'uma pergunta nova (2)')
      assert.equal(asks.length, 2, '"once" asks again')
      gate.answer(asks[1]!.id, 'deny')
      assert.equal(await again, false)
      const always = gate.request({ key: 'k', folder: 'C:\\proj\\site', agent })
      await until(() => asks.length === 3, 'uma pergunta nova (3)')
      gate.answer(asks[2]!.id, 'always')
      assert.equal(await always, true)
      assert.equal(await gate.request({ key: 'k2', folder: 'C:\\proj\\site', agent }), true)
      assert.equal(asks.length, 3, '"always" is not asked again')
      await gate.saved()
      assert.deepEqual(JSON.parse(readFileSync(join(dir, FILE_FOLDERS_FILE), 'utf8')), { profiles: { 'p-1': ['C:\\proj\\site'] } })
      // Another run reads the file; another profile and no profile still ask.
      const next = new FileFolderGate(opts)
      assert.equal(await next.request({ key: 'k', folder: 'C:\\proj\\site', agent }), true)
      const other = next.request({ key: 'k', folder: 'C:\\proj\\site', agent: { name: 'Gama' } })
      await until(() => asks.length === 4, 'uma pergunta nova (4)')
      assert.equal(asks.length, 4)
      next.cancel('k')
      assert.equal(await other, false, 'the connection going away refuses')
      assert.deepEqual(cancelled, [asks[3]!.id])
      const pending = gate.request({ key: 'z', folder: 'C:\\other', agent })
      await until(() => asks.length === 5, 'uma pergunta nova (5)')
      gate.dispose()
      assert.equal(await pending, false)
      assert.equal(await gate.request({ key: 'z', folder: 'C:\\other', agent }), false, 'disposed: refused without asking')
      gate.answer('unknown', 'once')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('a broken grants file is an empty one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-ffg-'))
    writeFileSync(join(dir, FILE_FOLDERS_FILE), '{ not json')
    const asks: FileFolderAsk[] = []
    const gate = new FileFolderGate({ dir, ask: a => asks.push(a), cancelled: () => {}, log: () => {} })
    try {
      void gate.request({ key: 'k', folder: 'C:\\p', agent })
      await until(() => asks.length === 1, 'uma pergunta nova (1)')
      assert.equal(asks.length, 1)
    } finally { gate.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })
})

/** A folder hold as file-session.ts gives one, in memory: the real path, the page `page.html` present, the yes per pair. */
function fakeFiles(real: string, opts: { refuse?: Refused; missing?: boolean } = {}) {
  const state = { acquired: 0, released: 0, allowed: false }
  const files = {
    async acquire(_dir: string, _owner: string): Promise<FileFolder> {
      if (opts.refuse) throw opts.refuse
      state.acquired++
      let released = false
      return {
        id: 'f0123', partition: 'p', session: {} as never, revoked: false, realPath: real,
        get allowed() { return state.allowed },
        allow() { state.allowed = true },
        open: async () => {},
        addressOf: (path: string) => `tether-file://f0123/${path.split(/[\\/]/).pop()}`,
        pathOf: () => undefined,
        check: async () => (opts.missing ? 'not-found' : undefined),
        onRefused: () => () => {},
        showing: () => {},
        release() { if (!released) { released = true; state.released++ } },
      }
    },
    noFolderPartition: () => 'none',
  } as unknown as FileSessions
  return { files, state }
}

describe('browser: the registry asks before an agent\'s file tab', () => {
  const versions = process.versions as Record<string, string | undefined>
  const realElectron = versions.electron
  const surfaceRefused = new Error('surface-stand-in')
  const make = (files: FileSessions, dir: string) => {
    const asks: FileFolderAsk[] = []
    const folders = new FileFolderGate({ dir, ask: a => asks.push(a), cancelled: () => {}, log: () => {} })
    const session = Promise.resolve({ onBlocked: () => ({ dispose() {} }), partition: 'web' } as unknown as TabSession)
    // Past the question the tab would be made: the stand-in refuses the surface, which proves the question let it through.
    const main = { surfaces: { create: async () => { throw surfaceRefused } }, log: () => {} }
    const registry = new TabRegistry(main as never, session, { changed() {}, closed() {} }, {
      gate: { cancelTab() {} } as never, folders, agent: () => ({ name: 'Beta', profile: { id: 'p-1', name: 'trabalho' } }) as never,
    }, files)
    return { registry, asks, folders }
  }
  const URL = 'file:///C:/proj/site/page.html'
  const waitAsk = (asks: FileFolderAsk[], n: number): Promise<void> => until(() => asks.length === n, `uma pergunta nova (${n})`)

  test('once: the real folder is asked, the tab goes on; deny: FILE_FOLDER_DENIED and the folder let go; always: no more questions', async t => {
    versions.electron = `${DIALOGS_PROVEN_ELECTRON_MAJOR}.0.0`
    t.after(() => { versions.electron = realElectron })
    const dir = mkdtempSync(join(tmpdir(), 'tether-ffr-'))
    const { files, state } = fakeFiles('C:\\real\\site')
    const { registry, asks, folders } = make(files, dir)
    try {
      const once = registry.create('slot-b', URL, { ticket: true, questionKey: 'conn:a' })
      await waitAsk(asks, 1)
      assert.equal(asks.length, 1)
      assert.equal(asks[0]!.folder, 'C:\\real\\site', 'the real folder, not the one in the address')
      assert.equal(asks[0]!.profile, 'trabalho')
      folders.answer(asks[0]!.id, 'once')
      await assert.rejects(once, surfaceRefused, 'allowed: the tab is being made')
      assert.equal(state.allowed, true)
      assert.equal(state.released, 1, 'the surface failed: the folder is let go')

      // The pair's yes is in force while the folder is open: here the stand-in keeps it, so no new question.
      await assert.rejects(registry.create('slot-b', URL, { ticket: true, questionKey: 'conn:a' }), surfaceRefused)
      assert.equal(asks.length, 1)

      state.allowed = false // its tabs all closed: the folder opens anew
      const denied = registry.create('slot-b', URL, { ticket: true, questionKey: 'conn:a' })
      await waitAsk(asks, 2)
      folders.answer(asks[1]!.id, 'deny')
      await assert.rejects(denied, (e: unknown) => e instanceof FileOpenRefused && e.code === FILE_FOLDER_DENIED && /C:\\real\\site/.test(e.message))
      assert.equal(state.allowed, false)
      assert.equal(state.released, state.acquired, 'every hold let go')

      const always = registry.create('slot-b', URL, { ticket: true, questionKey: 'conn:a' })
      await waitAsk(asks, 3)
      folders.answer(asks[2]!.id, 'always')
      await assert.rejects(always, surfaceRefused)
      state.allowed = false
      await assert.rejects(registry.create('slot-b', URL, { ticket: true, questionKey: 'conn:b' }), surfaceRefused)
      assert.equal(asks.length, 3, '"always for this profile": not asked again')

      // The connection going away refuses its open question.
      const fresh = make(fakeFiles('C:\\real\\other').files, dir)
      const gone = fresh.registry.create('slot-b', 'file:///C:/proj/other/page.html', { ticket: true, questionKey: 'conn:c' })
      await waitAsk(fresh.asks, 1)
      fresh.registry.cancelQuestions('conn:c')
      await assert.rejects(gone, (e: unknown) => e instanceof FileOpenRefused && e.code === FILE_FOLDER_DENIED)
      fresh.folders.dispose()

      // The person's own act (a restored pane, "Reabrir") is her consent.
      const own = make(fakeFiles('C:\\real\\third').files, dir)
      await assert.rejects(own.registry.create('slot-b', 'file:///C:/proj/third/page.html', { ticket: 'granted' }), surfaceRefused)
      assert.equal(own.asks.length, 0)
      own.folders.dispose()
    } finally { folders.dispose(); rmSync(dir, { recursive: true, force: true }) }
  })

  test('a folder that never opens and a missing page: refused with their code, nobody asked', async t => {
    versions.electron = `${DIALOGS_PROVEN_ELECTRON_MAJOR}.0.0`
    t.after(() => { versions.electron = realElectron })
    const dir = mkdtempSync(join(tmpdir(), 'tether-ffr-'))
    try {
      for (const reason of ['home', 'drive-root', 'network', 'secret', 'short-name', 'device'] as const) {
        const { registry, asks, folders } = make(fakeFiles('C:\\x', { refuse: new Refused(reason) }).files, dir)
        await assert.rejects(registry.create('slot-b', URL, { ticket: true }), (e: unknown) => e instanceof FileOpenRefused && e.code === FILE_FOLDER_REFUSED && e.message.includes(reason))
        assert.equal(asks.length, 0, reason)
        folders.dispose()
      }
      const { files, state } = fakeFiles('C:\\x', { missing: true })
      const { registry, asks, folders } = make(files, dir)
      await assert.rejects(registry.create('slot-b', URL, { ticket: true }), (e: unknown) => e instanceof FileOpenRefused && e.code === FILE_NOT_FOUND)
      assert.equal(asks.length, 0)
      assert.equal(state.released, 1)
      // Not a page: refused before the disk.
      await assert.rejects(registry.create('slot-b', 'file:///C:/Windows/win.ini', { ticket: true }), (e: unknown) => e instanceof FileOpenRefused && e.code === 'FILE_NOT_A_PAGE')
      // A secret name in the address: refused before the disk.
      await assert.rejects(registry.create('slot-b', 'file:///C:/proj/site/.env.html', { ticket: true }), (e: unknown) => e instanceof FileOpenRefused)
      folders.dispose()
      // Without the folder question, an agent's file page is not offered at all.
      const bare = new TabRegistry({} as never, Promise.resolve({} as TabSession), { changed() {}, closed() {} }, { gate: {} as never, agent: () => undefined }, files)
      await assert.rejects(bare.create('slot-b', URL), /indisponíveis/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('browser: what the gate lets an agent do with file pages', () => {
  const addr = (u: string): string | undefined => (u.startsWith('file:///C:/proj/site/') ? `tether-file://f1/${u.slice(21)}` : undefined)

  test('Page.navigate: a web tab never turns into a file tab; a file tab goes on only inside its folder', () => {
    assert.deepEqual(agentNavigation('web', 'https://example.com/', addr), { go: 'web' })
    assert.equal(agentNavigation('web', 'file:///C:/proj/site/a.html', addr).go, 'refuse')
    assert.deepEqual(agentNavigation('file', 'file:///C:/proj/site/b.html', addr), { go: 'file', address: 'tether-file://f1/b.html' })
    for (const u of ['file:///C:/proj/other/b.html', 'https://example.com/', 'about:blank', 'tether-file://f1/b.html', 'data:text/html,x', 42]) {
      assert.equal(agentNavigation('file', u, addr).go, 'refuse', String(u))
    }
  })

  test('the agent reads the real file: address, never the internal one; a copy only where something changed', () => {
    const id = 'f0123abc'
    const toFile = (m: string): string | undefined => (m.startsWith(`tether-file://${id}/`) ? `file:///C:/proj/site/${m.slice(`tether-file://${id}/`.length)}` : undefined)
    const ev = {
      frame: { url: `tether-file://${id}/page.html#top`, securityOrigin: `tether-file://${id}` },
      request: { url: `tether-file://${id}/img/a.png?x=1`, headers: { Referer: `tether-file://${id}/page.html` } },
      initiator: { stack: { callFrames: [{ url: `tether-file://${id}/app.js` }] } },
      other: `tether-file://f9999/x.html`,
      plain: 'https://example.com/',
      list: [`see tether-file://${id}/b.html and tether-file://${id}/c.html.`],
    }
    const out = rewriteAddresses(ev, id, toFile, 'file:///C:/proj/site/page.html') as typeof ev
    assert.equal(out.frame.url, 'file:///C:/proj/site/page.html#top')
    assert.equal(out.frame.securityOrigin, 'file:///C:/proj/site/page.html', 'the bare origin names no path: the fallback')
    assert.equal(out.request.url, 'file:///C:/proj/site/img/a.png?x=1')
    assert.equal(out.request.headers.Referer, 'file:///C:/proj/site/page.html')
    assert.equal(out.initiator.stack.callFrames[0]!.url, 'file:///C:/proj/site/app.js')
    assert.equal(out.other, ev.other, 'another folder\'s id is not this tab\'s')
    assert.equal(out.list[0], 'see file:///C:/proj/site/b.html and file:///C:/proj/site/c.html.')
    assert.ok(!JSON.stringify(out).includes(`tether-file://${id}`))
    assert.equal(ev.frame.url, `tether-file://${id}/page.html#top`, 'the original is not touched')
    const same = { a: 'x', b: [1, 'y'] }
    assert.equal(rewriteAddresses(same, id, toFile, ''), same)
    assert.equal(rewriteAddresses(ev, '', toFile, ''), ev, 'no id: nothing to rewrite')
  })

  test('the known limit: Runtime, Log and DOM events are not rewritten; the rest are', () => {
    for (const m of ['Page.frameNavigated', 'Network.requestWillBeSent', 'Target.targetInfoChanged', 'Page.navigatedWithinDocument']) assert.ok(rewritesEvent(m), m)
    for (const m of ['Runtime.consoleAPICalled', 'Log.entryAdded', 'DOM.documentUpdated']) assert.ok(!rewritesEvent(m), m)
  })
})
