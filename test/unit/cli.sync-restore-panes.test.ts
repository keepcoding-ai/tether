// A pane whose slot cannot exist yet on a restored machine (its folder has no place here, or its args are still locked)
// must survive the round trip origin -> remote -> new machine -> remote -> origin, with the app open on the new machine.
// Real: the sync CLI and engine, git with a local bare remote, the disk ports, and the renderer's restore policy
// (planRestore). Stood in for: the mounting (DeskSet needs a DOM), taken as "what is mounted is what planRestore returned",
// and tetherd's list, taken as the slot files on disk. No daemon, no network, temporary homes only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { allPanelIds, planRestore, type Layout } from '../../app/renderer/layout.ts'
import { loadWaitingSlots } from '../../app/main/layout-file.ts'
import { Executor } from '../../src/exec/executor.ts'
import { cmdSync, readSyncLast, type SyncIo } from '../../src/cli/sync.ts'
import { readLayoutFile, writeLayoutFile } from '../../src/core/sync/disk-ports.ts'
import { memoryKeyStore } from '../../src/core/sync/keystore.ts'
import { listSlots } from '../../src/core/store-sync.ts'

const PASS = 'test-only-passphrase-1'
let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-restore-')) })
const ex = new Executor({ mode: 'inline' })
after(async () => { await ex.close(); rmSync(root, { recursive: true, force: true }) })

interface Machine { home: string; user: string; err: string; out: string; stdin: string; io: SyncIo }

function machine(): Machine {
  const base = join(root, `m${++seq}`)
  const m = { home: join(base, 'home'), user: join(base, 'user'), err: '', out: '', stdin: '' } as Machine
  mkdirSync(m.home, { recursive: true })
  mkdirSync(m.user, { recursive: true })
  m.io = {
    env: { TETHER_HOME: m.home, TETHER_USER_DIR: m.user, TETHER_PIPE: `tether-test-${process.pid}-${seq}` } as NodeJS.ProcessEnv,
    home: m.home, homedir: m.user,
    out: (t: string) => { m.out += t },
    err: (t: string) => { m.err += t },
    connect: async () => undefined,
    appRunning: () => false,
    keys: memoryKeyStore(),
    kdf: { N: 2 ** 10, r: 8, p: 1 },
    readStdin: async () => m.stdin,
  }
  writeLayoutFile(m.home, layoutOf([]))
  return m
}

async function sync(m: Machine, ...argv: string[]): Promise<void> {
  m.out = ''
  m.err = ''
  assert.equal(await cmdSync(argv, m.io), 0, m.err)
}

const terminal = (id: string, cwd: string): object => ({ id, contentComponent: 'terminal', tabComponent: 'slot-tab', params: { slotId: id, hint: { kind: 'claude', cwd } }, title: id })

/** One desk, one frame, one group with a tab per pane (dockview's own shape); no pane: no desk. */
function layoutOf(panes: { id: string; cwd: string }[]): object {
  const ids = panes.map((p) => p.id)
  const dock = {
    grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ids, activeView: ids[0], id: '1' }, size: 1200 }], size: 800 }, width: 1200, height: 800, orientation: 'HORIZONTAL' },
    panels: Object.fromEntries(panes.map((p) => [p.id, terminal(p.id, p.cwd)])),
    activeGroup: '1',
  }
  const grid = { root: { type: 'branch', data: [{ type: 'leaf', data: { id: 'frame-1', component: 'frame' }, size: 1200 }], size: 800 }, width: 1200, height: 800, orientation: 'HORIZONTAL' }
  const desks = panes.length ? [{ id: 'desk-1', name: 'Mesa A', color: 'blue', frames: { grid, views: { 'frame-1': dock } }, activeFrame: 'frame-1' }] : []
  return { v: 4, desks, activeDesk: desks.length ? 'desk-1' : '' }
}

interface Pane { id: string; cwd: string; args?: string[] }
function seed(m: Machine, panes: Pane[]): void {
  mkdirSync(join(m.home, 'slots'), { recursive: true })
  for (const p of panes) {
    writeFileSync(join(m.home, 'slots', `${p.id}.json`), JSON.stringify({ v: 1, slotId: p.id, agent: 'claude', cwd: p.cwd, args: p.args ?? [], createdAt: '2026-11-23T10:00:00.000Z' }))
  }
  writeLayoutFile(m.home, layoutOf(panes))
}

/**
 * The app open on `m` as a sync cycle starts: the window restored the file (main.ts restoreLayout: planRestore over the slots
 * tetherd lists and the ones the sync left waiting, read as main reads them) and the flush before the child (main.ts onFlushLayout) writes the live arrangement.
 */
async function appFlush(m: Machine): Promise<void> {
  const waiting = await loadWaitingSlots(ex, m.home)
  const plan = planRestore(readLayoutFile(m.home), new Set(listSlots(m.home).map((s) => s.slotId)), undefined, waiting && new Set(waiting.map((w) => w.slotId)))
  assert.ok(plan.layout)
  writeLayoutFile(m.home, plan.layout)
}

const panesOf = (m: Machine): string[] => allPanelIds(readLayoutFile(m.home) as unknown as Layout).sort()

function remotePanes(remote: string): string[] {
  const git = (...args: string[]): string => execFileSync('git', ['-C', remote, ...args], { encoding: 'utf8' })
  const files = git('ls-tree', '-r', '--name-only', 'main', 'desks/').split('\n').filter(Boolean)
  return files.flatMap((f) => {
    const desk = JSON.parse(git('show', `main:${f}`)) as { frames: { views: Record<string, { panels: object }> } }
    return Object.values(desk.frames.views).flatMap((v) => Object.keys(v.panels))
  }).sort()
}

function bareRemote(): string {
  const dir = join(root, `remote${++seq}.git`)
  execFileSync('git', ['init', '--bare', '-b', 'main', dir], { stdio: 'ignore' })
  return dir
}

/** Origin sends; a new machine connects; its next cycle runs (with the app open or not); origin syncs again. */
async function roundTrip(a: Machine, b: Machine, remote: string, appOpen: boolean): Promise<{ arrived: string[]; restored: string[]; remote: string[]; origin: string[] }> {
  if (appOpen) await appFlush(b)
  await sync(b, 'connect', remote, '--from-app')
  const arrived = panesOf(b)
  if (appOpen) await appFlush(b) // the window reloaded with what arrived; the next cycle (periodic, change, "now") starts
  await sync(b, 'now', '--from-app')
  const out = { arrived, restored: panesOf(b), remote: remotePanes(remote) }
  await sync(a, 'now')
  return { ...out, origin: panesOf(a) }
}

const everywhere = (ids: string[]): object => ({ arrived: ids, restored: ids, remote: ids, origin: ids })

describe('sync: a pane whose slot is waiting on the restored machine', () => {
  test('place with no folder here, app open: the pane stays on every machine', async () => {
    const remote = bareRemote()
    const [a, b] = [machine(), machine()]
    seed(a, [{ id: 's1', cwd: join(a.user, 'proj') }, { id: 's2', cwd: join(root, 'outside', 'work') }])
    await sync(a, 'connect', remote)
    const got = await roundTrip(a, b, remote, true)
    assert.deepEqual(listSlots(b.home).map((s) => s.slotId), ['s1'], 's2 waits for a folder')
    assert.deepEqual(got, everywhere(['s1', 's2']))
    assert.deepEqual(await loadWaitingSlots(ex, b.home), [{ slotId: 's2', place: 'work', rel: '' }])

    // The person says which folder it is: the slot is born there, with no sync, and the other machine loses nothing.
    const there = join(b.user, 'meu-trabalho')
    mkdirSync(there)
    const last = readFileSync(join(b.home, 'sync-last.json'), 'utf8')
    b.out = ''
    assert.equal(await cmdSync(['folder', 's2', join(b.user, 'nao-existe'), '--from-app', '--json'], b.io), 1)
    assert.equal((JSON.parse(b.out) as { error: { code: string } }).error.code, 'no-folder')
    await sync(b, 'folder', 's2', there, '--from-app', '--json')
    assert.deepEqual((JSON.parse(b.out) as { report: { born: string[] } }).report.born, ['s2'])
    assert.equal(readFileSync(join(b.home, 'sync-last.json'), 'utf8'), last, 'it is not a sync')
    assert.deepEqual(listSlots(b.home).map((s) => [s.slotId, s.cwd]), [['s1', join(b.user, 'proj')], ['s2', there]])
    assert.deepEqual(await loadWaitingSlots(ex, b.home), [])
    await appFlush(b)
    await sync(b, 'now', '--from-app')
    await sync(a, 'now')
    assert.deepEqual([panesOf(b), remotePanes(remote), panesOf(a)], [['s1', 's2'], ['s1', 's2'], ['s1', 's2']])
    assert.deepEqual(listSlots(a.home).map((s) => s.cwd), [join(a.user, 'proj'), join(root, 'outside', 'work')], "A's folders are A's")
  })

  test('args still locked (passphrase not typed yet), app open: the pane stays, and unlocking brings its slot', async () => {
    const remote = bareRemote()
    const [a, b] = [machine(), machine()]
    seed(a, [{ id: 's1', cwd: join(a.user, 'proj') }, { id: 's2', cwd: join(a.user, 'proj'), args: ['--model', 'x'] }])
    await sync(a, 'connect', remote)
    a.stdin = JSON.stringify({ next: PASS })
    await sync(a, 'passphrase', 'set', '--stdin')
    const got = await roundTrip(a, b, remote, true)
    assert.ok(readSyncLast(b.home)?.ok)
    assert.deepEqual(listSlots(b.home).map((s) => s.slotId), ['s1'], 's2 waits for the key')
    assert.deepEqual(await loadWaitingSlots(ex, b.home), [{ slotId: 's2', locked: true }])
    b.out = ''
    assert.equal(await cmdSync(['folder', 's2', b.user, '--from-app', '--json'], b.io), 1, 'it waits for the passphrase, not for a folder')
    assert.equal((JSON.parse(b.out) as { error: { code: string } }).error.code, 'locked')
    b.stdin = JSON.stringify({ passphrase: PASS })
    await sync(b, 'passphrase', 'unlock', '--stdin')
    assert.deepEqual(listSlots(b.home).map((s) => s.slotId).sort(), ['s1', 's2'], 'the key brought the slot')
    assert.deepEqual(await loadWaitingSlots(ex, b.home), [], 'a born slot waits no more')
    assert.deepEqual({ ...got, unlocked: panesOf(b) }, { ...everywhere(['s1', 's2']), unlocked: ['s1', 's2'] })
  })

  test('control: the same trip with the app closed keeps the pane (codecs and engine alone do not lose it)', async () => {
    const remote = bareRemote()
    const [a, b] = [machine(), machine()]
    seed(a, [{ id: 's1', cwd: join(a.user, 'proj') }, { id: 's2', cwd: join(root, 'outside', 'work') }])
    await sync(a, 'connect', remote)
    assert.deepEqual(await roundTrip(a, b, remote, false), everywhere(['s1', 's2']))
  })

  test('control: with no slot known at all nothing is pruned (an empty list is not trusted)', async () => {
    const remote = bareRemote()
    const [a, b] = [machine(), machine()]
    seed(a, [{ id: 's2', cwd: join(root, 'outside', 'work') }])
    await sync(a, 'connect', remote)
    assert.deepEqual(await roundTrip(a, b, remote, true), everywhere(['s2']))
  })
})
