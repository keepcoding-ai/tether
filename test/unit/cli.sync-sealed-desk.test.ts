// A desk with a browser tab (address and titles travel sealed, seal.ts) on a machine that cannot open or seal them: the
// passphrase not typed yet, or a system store that does not answer. It must not leave this machine, the folder nor the origin.
// Real: the sync CLI and engine, git with a local bare remote, the disk ports, the restore policy (planRestore). Stood in
// for: the window (DeskSet needs a DOM), taken as "each pane comes back with the keys dockview's panel toJSON writes".
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { planRestore } from '../../app/renderer/layout.ts'
import { isSlotlessPanelId } from '../../app/shared/empty.ts'
import { WEB_COMPONENT, WEB_PANE_PREFIX, WEB_TAB } from '../../extensions/browser/manifest.ts'
import { cmdSync, readSyncLast, type SyncIo } from '../../src/cli/sync.ts'
import { readLayoutFile, writeLayoutFile } from '../../src/core/sync/disk-ports.ts'
import { memoryKeyStore, type KeyStore } from '../../src/core/sync/keystore.ts'
import { LOCKED_NOTE, newKey, openEntity, sealEntity } from '../../src/core/sync/seal.ts'
import { listSlots } from '../../src/core/store-sync.ts'
import { readProfiles, writeProfiles } from '../../src/core/profile-sync.ts'

const PASS = 'test-only-passphrase-1'
const URL_A = 'https://a.example.test/page?x=1'
const URL_B = 'https://b.example.test/page?x=2'
let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-sealed-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

interface Machine { home: string; user: string; err: string; out: string; stdin: string; vault: boolean; io: SyncIo }

/** `vault: false`: the system's key store does not answer (it may answer again later). */
function machine(vault = true): Machine {
  const base = join(root, `m${++seq}`)
  const m = { home: join(base, 'home'), user: join(base, 'user'), err: '', out: '', stdin: '', vault } as Machine
  mkdirSync(m.home, { recursive: true })
  mkdirSync(m.user, { recursive: true })
  const store = memoryKeyStore()
  const answering = (): void => { if (!m.vault) throw new Error('o cofre do sistema não respondeu') }
  const keys: KeyStore = {
    where: 'teste',
    load: async () => { answering(); return await store.load() },
    save: async (r) => { answering(); await store.save(r) },
    warning: () => undefined,
  }
  m.io = {
    env: { TETHER_HOME: m.home, TETHER_USER_DIR: m.user, TETHER_PIPE: `tether-test-${process.pid}-${seq}` } as NodeJS.ProcessEnv,
    home: m.home, homedir: m.user,
    out: (t: string) => { m.out += t },
    err: (t: string) => { m.err += t },
    connect: async () => undefined,
    appRunning: () => false,
    keys,
    kdf: { N: 2 ** 10, r: 8, p: 1 },
    readStdin: async () => m.stdin,
  }
  writeLayoutFile(m.home, { v: 4, desks: [], activeDesk: '' })
  return m
}

async function sync(m: Machine, ...argv: string[]): Promise<void> {
  m.out = ''
  m.err = ''
  assert.equal(await cmdSync(argv, m.io), 0, m.err)
}

type Pane = Record<string, any>
interface Desk { id: string; name: string; frames: { views: Record<string, { panels: Record<string, Pane> }> } }

/** A desk with one terminal (`slot`) and one browser tab (`web:<slot>`) at `url`. */
function deskOf(m: Machine, id: string, name: string, slot: string, url: string): Desk {
  const web = `${WEB_PANE_PREFIX}${slot}`
  const cwd = join(m.user, 'proj')
  mkdirSync(join(m.home, 'slots'), { recursive: true })
  writeFileSync(join(m.home, 'slots', `${slot}.json`), JSON.stringify({ v: 1, slotId: slot, agent: 'claude', cwd, args: [], createdAt: '2026-11-23T10:00:00.000Z' }))
  const grid = (data: object): object => ({ root: { type: 'branch', data: [{ type: 'leaf', data, size: 1200 }], size: 800 }, width: 1200, height: 800, orientation: 'HORIZONTAL' })
  const panels = {
    [slot]: { id: slot, contentComponent: 'terminal', tabComponent: 'slot-tab', params: { slotId: slot, hint: { kind: 'claude', cwd } }, title: slot },
    [web]: { id: web, contentComponent: WEB_COMPONENT, tabComponent: WEB_TAB, params: { tabId: `tab-${slot}`, ownerSlotId: slot, url, title: `Page ${slot}` }, title: `Page ${slot}` },
  }
  const dock = { grid: grid({ views: [slot, web], activeView: slot, id: '1' }), panels, activeGroup: '1' }
  return { id, name, color: 'blue', frames: { grid: grid({ id: 'frame-1', component: 'frame' }), views: { 'frame-1': dock } }, activeFrame: 'frame-1' } as unknown as Desk
}

const setDesks = (m: Machine, desks: Desk[]): void => writeLayoutFile(m.home, { v: 4, desks, activeDesk: desks[0]?.id ?? '' })
const desksOf = (m: Machine): Desk[] => readLayoutFile(m.home).desks as Desk[]
const names = (m: Machine): string[] => desksOf(m).map((d) => d.name).sort()
const web = (desks: Desk[], slot: string): Pane | undefined => desks.flatMap((d) => Object.values(d.frames.views)).map((v) => v.panels[`${WEB_PANE_PREFIX}${slot}`]).find(Boolean)
const urlOn = (m: Machine, slot: string): unknown => web(desksOf(m), slot)?.params.url

/** What dockview's DockviewPanel.toJSON writes of a pane; any other key of the file is gone after the window saves. */
const DOCKVIEW_KEYS = ['id', 'contentComponent', 'tabComponent', 'params', 'title', 'renderer', 'minimumHeight', 'maximumHeight', 'minimumWidth', 'maximumWidth', 'pinned']

/** The app open on `m`: the window restored the file and saves the live arrangement before the sync. */
function appFlush(m: Machine): void {
  const slotless = (id: string): boolean => isSlotlessPanelId(id) || id.startsWith(WEB_PANE_PREFIX)
  const plan = planRestore(readLayoutFile(m.home), new Set(listSlots(m.home).map((s) => s.slotId)), slotless)
  assert.ok(plan.layout)
  const live = structuredClone(plan.layout) as unknown as { desks: Desk[] }
  for (const d of live.desks) {
    for (const v of Object.values(d.frames.views)) {
      for (const [id, p] of Object.entries(v.panels)) v.panels[id] = Object.fromEntries(Object.entries(p).filter(([k]) => DOCKVIEW_KEYS.includes(k)))
    }
  }
  writeLayoutFile(m.home, live)
}

function bareRemote(): string {
  const dir = join(root, `remote${++seq}.git`)
  execFileSync('git', ['init', '--bare', '-b', 'main', dir], { stdio: 'ignore' })
  return dir
}

function remoteDesks(remote: string): Desk[] {
  const git = (...args: string[]): string => execFileSync('git', ['-C', remote, ...args], { encoding: 'utf8' })
  return git('ls-tree', '-r', '--name-only', 'main', 'desks/').split('\n').filter(Boolean).map((f) => JSON.parse(git('show', `main:${f}`)) as Desk)
}

const rename = (m: Machine, from: string, to: string): void => setDesks(m, desksOf(m).map((d) => (d.name === from ? { ...d, name: to } : d)))

/** Machine A with Mesa A sent, under a passphrase. */
async function origin(remote: string): Promise<Machine> {
  const a = machine()
  setDesks(a, [deskOf(a, 'desk-1', 'Mesa A', 'sa', URL_A)])
  await sync(a, 'connect', remote)
  a.stdin = JSON.stringify({ next: PASS })
  await sync(a, 'passphrase', 'set', '--stdin')
  return a
}

describe('sync: a desk with a browser tab on a machine that cannot open or seal it', () => {
  test('passphrase not typed, app open: the ciphertext survives the window, the origin keeps the address, the passphrase opens it', async () => {
    const remote = bareRemote()
    const a = await origin(remote)
    const sent = web(remoteDesks(remote), 'sa')
    const b = machine()
    await sync(b, 'connect', remote, '--from-app')
    assert.equal(web(desksOf(b), 'sa')?.title, LOCKED_NOTE)
    appFlush(b)
    await sync(b, 'now', '--from-app')
    assert.deepEqual(web(remoteDesks(remote), 'sa'), sent, 'nothing changed on B: the folder is as A sent it')
    appFlush(b)
    rename(b, 'Mesa A', 'Mesa A2') // and a real change on B's desk
    await sync(b, 'now', '--from-app')
    assert.deepEqual(web(remoteDesks(remote), 'sa'), sent)
    await sync(a, 'now')
    assert.deepEqual([names(a), urlOn(a, 'sa'), web(desksOf(a), 'sa')?.title], [['Mesa A2'], URL_A, 'Page sa'])
    appFlush(b)
    b.stdin = JSON.stringify({ passphrase: PASS })
    await sync(b, 'passphrase', 'unlock', '--stdin')
    assert.deepEqual([urlOn(b, 'sa'), web(desksOf(b), 'sa')?.title], [URL_A, 'Page sa'])
  })

  test('no vault: the desk held on this machine survives the import and goes out once the vault answers', async () => {
    const remote = bareRemote()
    const a = await origin(remote)
    const b = machine(false)
    setDesks(b, [deskOf(b, 'desk-1', 'Mesa B', 'sb', URL_B)])
    writeProfiles(b.home, [{ id: 'mine', name: 'Meu', agent: 'claude', args: ['--model', 'x'] }])
    await sync(b, 'connect', remote)
    assert.ok(readSyncLast(b.home)?.report?.held.some((k) => k.startsWith('desks/')), 'the desk was held')
    assert.deepEqual([names(b), urlOn(b, 'sb')], [['Mesa A', 'Mesa B'], URL_B])
    assert.ok(readProfiles(b.home, { raw: true }).profiles.some((p) => p.id === 'mine'), 'a held profile stays too')
    rename(a, 'Mesa A', 'Mesa A2')
    await sync(a, 'now')
    await sync(b, 'now')
    assert.deepEqual([names(b), urlOn(b, 'sb')], [['Mesa A2', 'Mesa B'], URL_B])
    b.vault = true
    await sync(b, 'now')
    assert.deepEqual(remoteDesks(remote).map((d) => d.name).sort(), ['Mesa A2', 'Mesa B'])
    await sync(a, 'now')
    assert.deepEqual([names(a), urlOn(a, 'sa')], [['Mesa A2', 'Mesa B'], URL_A])
  })

  test('the vault stops answering on the origin: its unsent change stays, and what came locked opens when the vault is back', async () => {
    const remote = bareRemote()
    const a = await origin(remote)
    setDesks(a, [...desksOf(a), deskOf(a, 'desk-2', 'Mesa C', 'sc', URL_A)])
    await sync(a, 'now')
    const b = machine()
    await sync(b, 'connect', remote)
    a.vault = false
    const edited = desksOf(a)
    web(edited, 'sa')!.params.url = URL_B
    setDesks(a, edited)
    rename(b, 'Mesa C', 'Mesa C2')
    await sync(b, 'now')
    await sync(a, 'now')
    assert.deepEqual([names(a), urlOn(a, 'sa')], [['Mesa A', 'Mesa C2'], URL_B], 'the held change stands')
    appFlush(a)
    a.vault = true
    await sync(a, 'now')
    assert.deepEqual([urlOn(a, 'sa'), urlOn(a, 'sc')], [URL_B, URL_A])
    assert.equal(remoteDesks(remote).length, 2)
  })

  test('a pane locked by an older tether (marker on the pane, or already lost to the window) goes back as the folder has it', () => {
    const m = machine()
    const sealed = sealEntity('desks', deskOf(m, 'd1', 'Mesa A', 'sa', URL_A), { keys: [newKey()] })
    for (const kept of [true, false]) {
      const desk = structuredClone(openEntity('desks', 'd1', sealed, undefined).value) as Desk
      const pane = web([desk], 'sa')!
      if (kept) pane.sealed = pane.params.sealed
      delete pane.params.sealed
      assert.deepEqual(sealEntity('desks', desk, { keys: [newKey()] }, sealed), sealed)
    }
  })
})
