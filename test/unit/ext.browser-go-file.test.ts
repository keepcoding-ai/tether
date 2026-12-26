// The Browser's `go` (the address bar's Enter, and the empty desk's box) with a page of this computer typed as a path.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DIALOGS_PROVEN_ELECTRON_MAJOR, TabRegistry } from '../../extensions/browser/tabs.ts'
import type { FileFolder, FileSessions } from '../../extensions/browser/file-session.ts'
import type { TabSession } from '../../extensions/browser/session.ts'
import { PERSON_OWNER } from '../../extensions/browser/tab-rules.ts'

function fakeSurfaces() {
  let n = 0
  const made: { id: string; loaded: string[]; destroyed: boolean }[] = []
  const create = async () => {
    const id = ++n
    const rec = { id: `s${id}`, loaded: [] as string[], destroyed: false }
    made.push(rec)
    const listeners: (() => void)[] = []
    const wc = Object.assign(new EventEmitter(), {
      id,
      isDestroyed: () => rec.destroyed,
      loadURL: async (u: string) => { rec.loaded.push(u) },
      getURL: () => rec.loaded.at(-1) ?? '',
      setWindowOpenHandler() {}, setWebRTCIPHandlingPolicy() {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false, getActiveIndex: () => 0 },
      session: {},
    })
    return {
      id: rec.id, webContents: wc, debugger: { send: async () => ({}) },
      destroy() { if (rec.destroyed) return; rec.destroyed = true; for (const l of listeners) l() },
      onDidDestroy(l: () => void) { listeners.push(l); return { dispose() {} } },
    }
  }
  return { create, made }
}

function fakeFiles(): FileSessions {
  return {
    async acquire(): Promise<FileFolder> {
      return {
        id: 'f0123', partition: 'p', session: {} as never, revoked: false, realPath: 'C:\\x', allowed: true, allow() {},
        open: async () => {},
        addressOf: (path: string) => `tether-file://f0123/${path.split(/[\\/]/).pop()}`,
        pathOf: () => undefined, check: async () => undefined, onRefused: () => () => {}, showing() {}, release() {},
      } as unknown as FileFolder
    },
    noFolderPartition: () => 'none',
  } as unknown as FileSessions
}

describe('browser: a typed path opens its page in the person\'s blank tab', () => {
  const versions = process.versions as Record<string, string | undefined>
  const realElectron = versions.electron
  for (const typed of [
    'C:/atrium/workspace/guga/tether-issue-concept/prancheta.html',
    'C:\\atrium\\workspace\\guga\\tether-issue-concept\\prancheta.html',
    '"C:\\atrium\\workspace\\guga\\tether-issue-concept\\prancheta.html"',
    '  "C:/atrium/workspace/guga/tether-issue-concept/prancheta.html"  ',
  ]) {
    test(`go ${typed}`, async t => {
      versions.electron = `${DIALOGS_PROVEN_ELECTRON_MAJOR}.0.0`
      t.after(() => { versions.electron = realElectron })
      const surfaces = fakeSurfaces()
      const session = Promise.resolve({
        partition: 'web', onBlocked: () => ({ dispose() {} }), prepare() {}, flush() {},
        net: { forget() {}, allowOnce: async () => true, isLocal: () => false },
      } as unknown as TabSession)
      const events: string[] = []
      const main = { surfaces, log: () => {} }
      const registry = new TabRegistry(main as never, session, { changed: i => events.push(`changed ${i.tabId} ${i.url}`), closed: id => events.push(`closed ${id}`) }, { gate: { cancelTab() {} } as never, agent: () => undefined }, fakeFiles())
      t.after(() => registry.dispose()) // the tabs' watchdog timers would keep the test process alive
      const blank = await registry.create(PERSON_OWNER, 'about:blank', { ticket: 'granted' })
      const outcome = await registry.go(blank.tabId, typed)
      assert.equal(outcome, 'ok')
      assert.equal(registry.get(blank.tabId)?.url, 'file:///C:/atrium/workspace/guga/tether-issue-concept/prancheta.html')
      assert.equal(registry.get(blank.tabId)?.kind, 'file')
      assert.equal(events.some(e => e.startsWith('closed')), false, events.join('\n'))
    })
  }
})
