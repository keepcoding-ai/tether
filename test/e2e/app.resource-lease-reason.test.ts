// The lease's end as the person reads it (modelo das pranchetas de gestão, items 3 and 7): a resource the tether closed because
// its lease ran out says "prazo vencido" in the closed view of its pad, in the three pads — a closed tab, a closed computer
// session and a process the tether stopped — written into the home before the app opens. And Processos, with only stopped
// processes, says that nothing is open (the stopped ones are in Fechados), not that there is no process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ProcCard, ProcEvent } from '../../src/daemon/procs.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { daemonMain, launchHidden, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    browserPadOpen(): void
    computerPadOpen(): void
  }
}

const pipe = `\\\\.\\pipe\\tether-lease-${process.pid}`
const PADS = [
  { id: 'browser.tabs', title: 'Browser' },
  { id: 'computer.control', title: 'Computador' },
  { id: 'processes.list', title: 'Processos' },
] as const

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

function seedHome(home: string, work: string): void {
  const now = Date.now()
  mkdirSync(join(home, 'browser'), { recursive: true })
  const items = [{ id: 'expired-0', ownerSlotId: 'leaser-0', ownerName: 'Prazo', title: 'Vencida', url: 'https://site.test/v', closedAt: now - 60_000, by: 'expired' }]
  writeFileSync(join(home, 'browser', 'closed-tabs.json'), JSON.stringify({ v: 1, items }))
  const dir = join(home, 'procs')
  mkdirSync(dir, { recursive: true })
  const iso = (ms: number): string => new Date(now - ms).toISOString()
  const by = { kind: 'agent' as const, slotId: 'leaser-1', name: 'agente-prazo' }
  const tether = { kind: 'external' as const, label: 'tether' }
  const card: ProcCard = { v: 1, name: 'vencido', command: 'node', args: ['server.mjs'], cwd: work, env: {}, ports: [], stopGraceMs: 5000, info: {}, registeredBy: by, createdAt: iso(5 * 3_600_000), owner: 'agente-prazo', purpose: 'serviço' }
  const events: ProcEvent[] = [
    { v: 1, ts: iso(5 * 3_600_000), kind: 'registered', by },
    { v: 1, ts: iso(5 * 3_600_000 - 1000), kind: 'started', by, run: 1, pid: 1 },
    { v: 1, ts: iso(3_600_000), kind: 'stop-requested', by: tether, run: 1, reason: 'prazo vencido' },
    { v: 1, ts: iso(3_600_000 - 1000), kind: 'ended', run: 1, code: 0, at: iso(3_600_000 - 1000), cause: 'requested' },
  ]
  writeFileSync(join(dir, 'vencido.json'), JSON.stringify(card))
  writeFileSync(join(dir, 'vencido.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n')
}

test('a resource closed by its lease says "prazo vencido" in the closed view of each pad', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-lease-'))
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  seedHome(home, work)
  seedSessions(home, [{ slotId: 'leaser-2', name: 'Prazo', startedAt: Date.now() - 2 * 3_600_000, actions: 3, closedBy: 'expired' }])
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    for (const pad of PADS) {
      const P = `#pads [data-pad="${pad.id}"]`
      if (pad.id === 'browser.tabs') await win.evaluate(() => window.__tether.browserPadOpen())
      else if (pad.id === 'computer.control') await win.evaluate(() => window.__tether.computerPadOpen())
      else await win.click(`.sb-icon[data-pad="${pad.id}"]`)
      if (pad.id === 'computer.control') {
        // A computer session whose lease ran out ended by itself: it stays on the pad's list as abandoned (session-rules.ts, `keep`),
        // saying why on its own row, instead of going to the closed view. Same reason, seen where the person now finds it.
        await until(`${pad.title}: the agent's group`, async () => win.locator(`${P} .rpad-group`).isVisible())
        await win.click(`${P} .rpad-group`)
        const subs = await until(`${pad.title}: the abandoned row`, async () => {
          const s = await win.locator(`${P} .rpad[data-mode="list"] .rpad-row:not(.rpad-group) .rpad-sub`).allTextContents()
          return s.length ? s : undefined
        })
        assert.ok(subs.some(s => s.includes('prazo vencido')), `${pad.title}: the abandoned row says why (${JSON.stringify(subs)})`)
        continue
      }
      await until(`${pad.title}: the closed footer`, async () => win.locator(`${P} .rpad-foot`).isVisible())
      if (pad.id === 'processes.list') {
        const empty = await until('Processos: the empty line', async () => { const t = await win.textContent(`${P} .rpad-list .rpad-empty`); return t || undefined })
        assert.doesNotMatch(empty, /^Nenhum processo\./, `Processos with only stopped ones: not "no process" (${empty})`)
        assert.match(empty, /aberto/, `Processos: says nothing is open (${empty})`)
      }
      await win.click(`${P} .rpad-foot-label`)
      const subs = await until(`${pad.title}: the closed row`, async () => {
        const s = await win.locator(`${P} .rpad[data-mode="closed"] .rpad-closed .rpad-row .rpad-sub`).allTextContents()
        return s.length ? s : undefined
      })
      assert.ok(subs.some(s => s.includes('prazo vencido')), `${pad.title}: the closed row says why (${JSON.stringify(subs)})`)
      await win.locator(`${P} .rpad-closed`).focus()
      await win.keyboard.press('Escape')
      await until(`${pad.title}: back to the list`, async () => (await win.locator(`${P} .rpad[data-mode="list"]`).count()) === 1)
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    try { rmSync(home, { recursive: true, force: true }) } catch { /* the home of a test */ }
  }
})
