// A screen afar writes nothing to the house on its own (app/renderer/afar.ts): not the desks, not the layout, not a terminal's
// size, no answer in the app's place. Each test also runs the PC's side, which goes on doing it. What main.ts gates (it needs the
// whole page to load) is held by the line each write goes through; the real run is the bench's.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'esbuild'
import xterm from '@xterm/xterm'
import { FakeElement, loadView, page } from './support/channel-dom.ts'
import { answerNothing } from '../../app/renderer/terminal-watch.ts'
import { desksAreThePcs } from '../../app/renderer/afar.ts'
import { DoorHost, type DoorPort } from '../../app/renderer/door/host.ts'
import { emptyLayout } from '../../app/renderer/layout.ts'
import { sleepBridge } from '../../extensions/for-agents/renderer/sleep.ts'
import { remoteActs, remoteShots } from '../../extensions/regency/renderer/remote-acts.ts'
import { PcActs } from '../../app/renderer/afar-acts.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'
import type { AppAct } from '../../src/remote/app-acts.ts'
import { opByCode, RES_STATUS } from '../../src/remote/index.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'

const afar = (on: boolean): void => { Object.assign(globalThis.window, { tether: { ...globalThis.window.tether, afar: on ? {} : undefined } }) }
afterEach(() => afar(false))

// ---------- the terminal ----------

const { Terminal } = xterm

const stubs: Plugin = {
  name: 'xterm',
  setup(b) {
    b.onResolve({ filter: /^@xterm\// }, a => ({ path: a.path, namespace: 'xterm' }))
    b.onLoad({ filter: /.*/, namespace: 'xterm' }, () => ({ contents: `
      const none = () => ({ dispose() {} })
      export class Terminal {
        options = {}; cols = 80; rows = 24; unicode = {}; parser = { registerOscHandler: none, registerCsiHandler: none, registerDcsHandler: none }
        loadAddon() {} registerLinkProvider = none; onData(f) { globalThis.xtermData = f; return none() } attachCustomKeyEventHandler() {} write(d, f) { f?.() } writeln() {} refresh() {}
        resize(cols, rows) { this.cols = cols; this.rows = rows }
        open(host) { this.element = document.createElement('div'); this.element.className = 'xterm'; host.append(this.element) }
        focus() { globalThis.xtermFocus = (globalThis.xtermFocus ?? 0) + 1 } dispose() { this.element?.remove() }
      }
      export class Unicode11Addon {}
      export class WebglAddon {}
      export class LigaturesAddon {}` }))
    b.onResolve({ filter: /^\.\/action-bar\.ts$/ }, () => ({ path: 'bar', namespace: 'bar' }))
    b.onLoad({ filter: /.*/, namespace: 'bar' }, () => ({ contents: `
      export const createActionBar = () => ({ element: document.createElement('div'), refresh() {}, dispose() {} })` }))
    b.onResolve({ filter: /^\.\/terminal-theme\.ts$/ }, () => ({ path: 'theme', namespace: 'theme' }))
    b.onLoad({ filter: /.*/, namespace: 'theme' }, () => ({ contents: `
      export class TerminalAddons { setVisible() {} start() {} update() {} dispose() {} }
      export const applyAppearance = () => {}, loadTerminalFonts = async () => {}, terminalFontsLoaded = () => true` }))
  },
}
const shown: ((entries: unknown[]) => void)[] = []
class Intersection {
  constructor(fn: (entries: unknown[]) => void) { shown.push(fn) }
  observe(): void {}
  disconnect(): void {}
}
Object.assign(globalThis, { location: { search: '' }, IntersectionObserver: Intersection })
interface Panel { readonly element: FakeElement; term?: { cols: number; rows: number }; init(p: unknown): void; dispose(): void; ptyResized(cols: number, rows: number): void; measure(): unknown }
const { TerminalPanel } = await loadView<{ TerminalPanel: new (host: unknown) => Panel }>('app/renderer/panel.ts', [stubs])
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** A terminal pane of a running slot on screen, its box fitting 100×30, its pty at 132×43: what it asked tetherd until it went. */
async function terminal(observes: boolean, front = true, face?: { id: string; mount(host: FakeElement, id: string): unknown }): Promise<{ asked: Record<string, unknown>[]; grids: string[]; focused: boolean; typed: string[] }> {
  const g = globalThis as { xtermFocus?: number; xtermData?: (data: string) => void }
  g.xtermFocus = 0
  const typed: string[] = []
  const asked: Record<string, unknown>[] = []
  const grids: string[] = []
  Object.assign(globalThis.window, { tether: {
    request: async (body: Record<string, unknown>) => { asked.push(body); return body.t === 'attach' ? { t: 'ok', cols: 132, rows: 43, scrollback: 'olá' } : { t: 'ok' } },
    notice: (n: { t: string; data: string }) => { if (n.t === 'input') typed.push(n.data) }, panelVisible() {},
  } })
  const p = new TerminalPanel({
    ...(observes ? { observes } : {}),
    getSlot: () => ({ slotId: 's1', kind: 'shell', cwd: 'C:/x', status: 'running' }), getStartError: () => undefined, isStartPending: () => false, isDaemonReady: () => true,
    getScheme: () => 'dark', getAppearance: () => ({ font: 'x', scrollback: 10 }), queuePosition: () => undefined, isAsleep: () => false, isSuspended: () => false,
    fontsReady: async () => {}, daemonReady: async () => {}, tabEntries: () => [], onKey: () => false, renameHoldsKeyboard: () => false, faceOf: (id: string) => (id === face?.id ? face : undefined), ...(face ? { faceFor: () => face.id } : {}), footOf: () => undefined, isCurrentPane: () => front, onGone() {},
  })
  p.measure = () => ({ cols: 100, rows: 30 })
  const grid = (): void => { grids.push(`${p.term?.cols}x${p.term?.rows}`) }
  // The stand-in page's styles know only assignment.
  for (const el of [p.element, ...p.element.querySelectorAll('*')]) Object.assign(el.style, { removeProperty() {}, setProperty() {} })
  page.body.append(p.element)
  p.init({ api: { id: 's1', isActive: true, onDidParametersChange: () => ({ dispose() {} }), onDidActiveChange: () => ({ dispose() {} }) }, params: { slotId: 's1' } })
  await wait(20)
  for (const el of p.element.querySelectorAll('div')) Object.assign(el, { clientHeight: 600 })
  for (const fn of shown) fn([{ isIntersecting: true, boundingClientRect: { width: 9, height: 9 } }])
  await wait(600)
  grid()
  p.ptyResized(90, 20)
  grid()
  for (const data of ['\x1b[I', 'ls\r', '\x1b[O']) g.xtermData?.(data)
  p.dispose()
  p.element.remove()
  return { asked, grids, focused: g.xtermFocus > 0, typed }
}

describe('a terminal pane', () => {
  test('afar it observes: attached with no size, drawn at the pty\'s own, and no size is ever sent', async () => {
    const { asked, grids } = await terminal(true)
    assert.deepEqual(asked, [{ t: 'attach', slotId: 's1', observe: true }, { t: 'detach', slotId: 's1' }])
    assert.deepEqual(grids, ['132x43', '90x20'], 'the pty\'s size, and its next one')
  })

  test('afar, with a face for every terminal, the face is what shows and the terminal is never made nor attached', async () => {
    const mounted: string[] = []
    const { asked, grids } = await terminal(true, true, { id: 'afar.shell', mount: (_host, id) => { mounted.push(id); return { focus() {}, dispose() { mounted.push('gone') } } } })
    assert.deepEqual(mounted, ['s1', 'gone'])
    assert.deepEqual(asked, [])
    assert.deepEqual(grids, ['undefinedxundefined', 'undefinedxundefined'], 'no xterm')
  })

  test('afar it takes the keyboard on opening only when it is the pane in front: the front is what this screen keeps', async () => {
    assert.equal((await terminal(true)).focused, true)
    assert.equal((await terminal(true, false)).focused, false)
    assert.equal((await terminal(false, false)).focused, true, 'on the PC, as ever')
  })

  test('afar the program is told of no focus: only what the person types goes', async () => {
    assert.deepEqual((await terminal(true)).typed, ['ls\r'])
    assert.deepEqual((await terminal(false)).typed, ['\x1b[I', 'ls\r', '\x1b[O'], 'on the PC, as ever')
  })

  test('afar no question of a program is answered, in a real xterm: the history asks them again on every opening', async () => {
    const answers = async (watching: boolean): Promise<string[]> => {
      const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
      const out: string[] = []
      term.onData(d => out.push(d))
      if (watching) answerNothing(term)
      await new Promise<void>(done => term.write('$ \x1b[c\x1b[>c\x1b[5n\x1b[6n\x1b[?6n\x1b[4$p\x1b[?25$p\x1bP$qm\x1b\\ola', done))
      assert.equal(term.buffer.active.getLine(0)?.translateToString(true), '$ ola')
      term.input('ls')
      return out
    }
    assert.deepEqual(await answers(true), ['ls'])
    assert.equal((await answers(false)).length, 9, 'on the PC each question has its answer')
  })

  test('on the PC it fits its box and the pty takes the size', async () => {
    const { asked, grids } = await terminal(false)
    assert.equal(asked.filter(b => b.t === 'attach').some(b => 'observe' in b), false)
    assert.deepEqual(asked.filter(b => b.t === 'resize').at(-1), { t: 'resize', slotId: 's1', cols: 100, rows: 30 })
    assert.deepEqual(grids, ['100x30', '100x30'])
  })
})

// ---------- the desks ----------

describe('the door', () => {
  const house = (elsewhere: boolean) => {
    const sent: DeskMap[] = []
    const added: string[] = []
    const port = {
      ...(elsewhere ? { desksElsewhere: true } : {}),
      layoutRestored: () => true, hasPane: () => false, desk: () => ({ asleep: false }), addPane: (s: SlotState) => { added.push(s.slotId) }, log() {},
      layout: () => emptyLayout(), paneType: (c: string) => c, systemDeskName: () => undefined,
      sendDeskMap: (map: DeskMap) => { if (elsewhere) return Promise.resolve(desksAreThePcs()); sent.push(map); return Promise.resolve({ t: 'ok', id: 1 }) },
      sleep() {}, slots: () => [], slot: () => undefined, ownerName: () => undefined, closeGuide: async () => {},
    } as unknown as DoorPort
    return { door: new DoorHost(port, async () => ({ t: 'ok', id: 1 })), sent, added }
  }
  const asked = { slotId: 'a', status: 'running', paneRequest: { deskId: 'd' } } as unknown as SlotState

  test('afar a pane tetherd asks the app for is not born here, and telling the desks fails instead of seeming done', async () => {
    const { door, added } = house(true)
    door.slotsListed([asked])
    door.stateApplied(asked)
    door.layoutSaved()
    assert.deepEqual(added, [])
    await assert.rejects(door.tellDesks(), /as mesas são do computador/)
  })

  test('on the PC it is born and the map goes', async () => {
    const { door, added, sent } = house(false)
    door.slotsListed([asked])
    assert.deepEqual(added, ['a'])
    await door.tellDesks()
    assert.ok(sent.length > 0)
  })
})

// ---------- the extensions that answer for the app ----------

describe('an act on the PC\'s desks', () => {
  const OFF = 'A Regência, que faz isto de longe, está desligada no computador. Ligue-a lá, em Configurações > Extensões.'

  test('with the Regency off there, each one says what did not happen, why and the way out, through the device\'s own wire', async () => {
    globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
    const asked: string[] = [], told: string[] = []
    const session = {
      ended: undefined, sessionId: new Uint8Array(16),
      async request(code: number) {
        const line = opByCode(code)!
        if (!line.mutates) return { status: RES_STATUS.ok, body: {} }
        asked.push(line.name)
        return { status: RES_STATUS.failed, body: { error: 'extension-off' } }
      },
    } as unknown as AfarSession
    const api = afarApi({ house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {}, onLocked: () => {}, reconnect: () => {} } as never)
    api.up(session)
    const pc = new PcActs({ ask: body => api.tether.request(body), tell: text => { told.push(text); return () => {} } })
    const acts: [AppAct, string][] = [
      [{ act: 'panes.move', deskId: 'd1', paneId: 's1', to: 'd2' }, 'A guia não foi movida.'],
      [{ act: 'panes.hibernate', deskId: 'd1', paneId: 's1' }, 'A guia não foi hibernada.'],
      [{ act: 'desks.wake', deskId: 'd1' }, 'A mesa não despertou.'],
      [{ act: 'desks.create', name: 'Obra' }, 'A mesa não foi criada.'],
    ]
    for (const [act, lost] of acts) assert.deepEqual(await pc.act(act, lost), { ok: false, code: 'extension-off', message: OFF })
    assert.deepEqual(asked, acts.map(([a]) => a.act))
    assert.deepEqual(told, acts.map(([, lost]) => `${lost} ${OFF}`))
  })

  test('a refusal comes to the front; the word that it still waits does not', async () => {
    const told: [string, true | undefined][] = []
    const pc = new PcActs({ ask: async () => { await wait(1_600); return { t: 'error', id: 0, code: 'busy', message: 'Ocupada.' } as never }, tell: (text, front) => { told.push([text, front]); return () => {} } })
    await pc.act({ act: 'desks.hibernate', deskId: 'd1' })
    assert.deepEqual(told, [['Esperando o computador…', undefined], ['Ocupada.', true]])
  })

  test('tetherd\'s own code says the same; any other refusal keeps its words', async () => {
    const told: string[] = []
    let code = 'unknown-request'
    const pc = new PcActs({ ask: async () => ({ t: 'error', id: 0, code, message: 'Outra coisa.' }) as never, tell: text => { told.push(text); return () => {} } })
    await pc.act({ act: 'desks.hibernate', deskId: 'd1' })
    code = 'busy'
    await pc.act({ act: 'desks.hibernate', deskId: 'd1' }, 'A mesa não foi hibernada.')
    assert.deepEqual(told, [OFF, 'A mesa não foi hibernada. Outra coisa.'])
  })
})

describe('what tetherd asks the app', () => {
  const heard = () => {
    const events: string[] = []
    const ui = { daemon: { onEvent: (name: string) => { events.push(name); return { dispose() {} } }, request: async () => undefined } }
    sleepBridge(ui as never)
    remoteActs(ui as never, { owners: {} as never, notice() {} })
    remoteShots(ui as never, { shot: async () => ({ ok: false, why: 'x' }) })
    return events
  }
  test('is heard by the PC alone', () => {
    assert.ok(heard().length >= 12, 'on the PC every ask has its listener')
    afar(true)
    assert.deepEqual(heard(), [])
  })
})

// ---------- main.ts ----------

describe('the window', () => {
  const ROOT = join(import.meta.dirname, '../../app/renderer')
  const files = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map(f => ({ f: f.replaceAll('\\', '/'), lines: readFileSync(join(ROOT, f), 'utf8').split(/\r?\n/) }))
  /** Every line of the renderer that does `what`, comments apart. */
  const linesOf = (what: string): string[] => files.flatMap(({ f, lines }) => lines.filter(l => l.includes(what) && !/^\s*(\/\/|\*|\/\*)/.test(l)).map(l => `${f}: ${l.trim()}`))

  for (const [what, file] of [
    ["t: 'desk-map'", 'main.ts'], ['tether.saveLayout(', 'main.ts'], ['tether.loadLayout(', 'main.ts'], ['offerCommands(commands', 'main.ts'],
    ['tether.setActiveDesk(', 'main.ts'], ['tether.perfReport(', 'main.ts'],
  ] as const) {
    test(`\`${what}\` has one way out, and it asks for the mode`, () => {
      const lines = linesOf(what)
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0]!, new RegExp(`^${file}: .*\\bafar\\b`))
    })
  }

  test('a size goes by one method of the terminal, closed to a screen that observes', () => {
    assert.deepEqual(linesOf("t: 'resize'"), ["panel.ts: void window.tether.request({ t: 'resize', slotId: this.slotId, ...size })"])
  })

  test('what the window does on its own leaves before it, afar', () => {
    const main = files.find(x => x.f === 'main.ts')!.lines.join('\n')
    /** The first lines of a function up to the write it must not reach. */
    const before = (from: string, write: string): string => { const at = main.indexOf(from); assert.ok(at > 0, from); const to = main.indexOf(write, at); assert.ok(to > at, write); return main.slice(at, to) }
    assert.match(before('async function onConnection(', '  autoStartPanels()\n'), /\n {2}if \(afar\) return\b/)
    assert.match(before('function loadWantMarks(', "t: 'set-want'"), /\n {2}if \(afar\) return\b/)
    assert.match(before('function migrateEmblemParams(', "t: 'set-slot-identity'"), /\n {2}if \(afar\) return\b/)
    assert.match(before('function startSuspendSweep(', 'setInterval('), /\n {2}if \(suspendTimer \|\| afar\) return\b/)
    assert.match(before('async function syncHabits(', 'habits.migrate('), /afar \? \[\] : loadRecentProfiles\(\)/)
    assert.match(before('function watchedPane(', 'activePanel'), /!personIsHere\(\)/)
    assert.equal(main.split(/(?<!function )autoStartPanels\(\)|(?<!function )startBorn\(\)/).length - 1, 2, 'each is called from the connection alone')
  })
})
