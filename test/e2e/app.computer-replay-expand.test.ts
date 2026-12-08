// The replay player of the pad "Computador" (extensions/computer/replay.ts), against the real app (hidden window, private home
// and pipe, its own tetherd; sessions written into the home, nobody touches the screen):
//   1. a grip on the player's bottom edge resizes the screen's height (min 160 px, the action list keeps its room), and the choice
//      is stored and comes back on the next open;
//   2. "Expandir" opens the same replay large in the quick view (time bar, ▶, ‹ ›, the step's caption), on the step the pad was
//      on; Esc closes the card and the pad's player is on the same step (the step the card ended on, when it was moved);
//   3. the picture: the pad's small player shows the thumbnail; the card swaps in the capture's native original (journal.ts,
//      `<stem>.png` beside the thumbnail) when there is one, and keeps the thumbnail when there is none.
// Shots at the pad's real width (330 px) go to TETHER_PAD_SHOTS (nothing without it).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import type { ReplayTestView } from '../../extensions/computer/replay.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { padShot } from './pad-shots.ts'
import { cleanEnv, daemonMain, electronPath, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
    computerReplayLarge(): ReplayTestView | null
  }
}

const pipe = `\\\\.\\pipe\\tether-cupad-expand-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const SHOTS = process.env.TETHER_PAD_SHOTS
const HEIGHT_KEY = 'tether.computer.replayHeight'
const ACTIONS = 12

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('computer replay: the player resizes by its grip (kept), and expands to the quick view and back on the same step', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cupad-expand-'))
  const seeded = seedSessions(home, [{ slotId: 'expand-0', name: 'Agente', startedAt: Date.now() - 3_600_000, actions: ACTIONS, failAt: [7], shotsAt: [0, 5, 9] }])
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env = cleanEnv()
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_DAEMON_START_TIMEOUT_MS: '90000' })
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const win: Page = await app.firstWindow()
    win.setDefaultTimeout(10_000)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await win.waitForSelector('#conn.on', { timeout: 60_000 })
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    const jpeg = await app.evaluate(({ nativeImage }) => {
      const w = 320, h = 180, buf = Buffer.alloc(w * h * 4)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const inWin = x > 30 && x < 290 && y > 20 && y < 160, bar = inWin && y < 34
        const v = bar ? 210 : inWin ? 243 : 28
        const o = (y * w + x) * 4
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = inWin ? v : 34; buf[o + 3] = 255
      }
      return nativeImage.createFromBitmap(buf, { width: w, height: h }).toJPEG(80).toString('base64')
    })
    writeShots(home, seeded, jpeg)
    // The native originals (1280x720 PNG) of the first two captures; the last one has none (an older record, or removed by the caps).
    const png = await app.evaluate(({ nativeImage }) => {
      const w = 1280, h = 720, buf = Buffer.alloc(w * h * 4)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4, v = ((x >> 3) + (y >> 3)) % 2 ? 236 : 40
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = 200; buf[o + 3] = 255
      }
      return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG().toString('base64')
    })
    const shotNames = seeded[0]!.shots
    assert.equal(shotNames.length, 3)
    for (const n of shotNames.slice(0, 2)) writeFileSync(join(home, 'computer', 'shots', 'expand-0', n.replace(/\.jpg$/, '.png')), Buffer.from(png, 'base64'))
    // The quick view's card as the window paints it (capturePage: a locator screenshot waits on fonts a hidden window never settles).
    const peekShot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      const rect = await win.locator('#peek[data-open="true"] .cu-replay.is-large').evaluate(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } })
      const b64 = await app!.evaluate(async ({ BrowserWindow }, r) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(r)).toPNG().toString('base64'), rect)
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    const cardImg = async (): Promise<{ src: string; natural: number }> => win.locator('#peek[data-open="true"] .cu-rp-frame').evaluate(e => ({ src: (e as HTMLImageElement).src.slice(0, 22), natural: (e as HTMLImageElement).naturalWidth }))
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const large = async (): Promise<ReplayTestView | null> => win.evaluate(() => window.__tether.computerReplayLarge())
    const stored = async (): Promise<string | null> => win.evaluate(k => localStorage.getItem(k), HEIGHT_KEY)
    await win.evaluate(k => localStorage.removeItem(k), HEIGHT_KEY)

    const openReplay = async (): Promise<ReplayTestView> => {
      await win.locator(`${PAD} .rpad-foot-label`).click()
      await until('the closed view', async () => { const x = await pad(); return x.view.mode === 'closed' && x.view.closedRows > 0 ? x : undefined })
      const row = `${PAD} .rpad-closed .rpad-row`
      await win.hover(row)
      await win.locator(`${row} [data-act="view"]`).click()
      return (await until('the replay', async () => { const x = await pad(); return x.view.mode === 'detail' && x.replay && !x.replay.loading && x.replay.frameLoaded ? x : undefined })).replay!
    }
    const closeReplay = async (): Promise<void> => {
      await win.keyboard.press('Escape')
      await until('back in the closed view', async () => (await pad()).view.mode === 'closed')
      await win.keyboard.press('Escape')
      await until('back in the list', async () => (await pad()).view.mode === 'list')
    }

    await win.evaluate(() => window.__tether.computerPadOpen())
    await until('the pad filled', async () => (await pad()).view.footer.startsWith('Fechados'))

    // ---- 1. the grip ----
    let r = await openReplay()
    const dpr = await win.evaluate(() => devicePixelRatio)
    const stageW = await win.locator(`${PAD} .cu-rp-stage`).evaluate(e => (e as HTMLElement).clientWidth)
    if (stageW * dpr <= 520) assert.equal(r.src, 'thumb', `the pad's small player (${stageW} css px at ${dpr}x) shows the thumbnail`)
    assert.equal(r.grip, true, 'the pad\'s player has a grip')
    assert.equal(r.expand, true, 'and an expand button')
    assert.equal(r.stageHeight, 200, 'the default height')
    await padShot(app, win, SHOTS, PAD, 'replay-default')
    const grip = await win.locator(`${PAD} .cu-rp-grip`).boundingBox()
    assert.ok(grip, 'the grip is on screen')
    const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2
    await win.mouse.move(gx, gy)
    await win.mouse.down()
    await win.mouse.move(gx, gy + 60, { steps: 6 })
    await win.mouse.up()
    r = (await pad()).replay!
    assert.equal(r.stageHeight, 260, `the height followed the drag (${r.stageHeight})`)
    assert.equal(await stored(), '260', 'and was stored')
    const px = await win.locator(`${PAD} .cu-rp-stage`).evaluate(e => (e as HTMLElement).getBoundingClientRect().height)
    assert.ok(Math.abs(px - 260) <= 2, `the screen is ${px} px high`)
    // The minimum is 160: a long drag up stops there.
    const grip2 = (await win.locator(`${PAD} .cu-rp-grip`).boundingBox())!
    await win.mouse.move(grip2.x + grip2.width / 2, grip2.y + grip2.height / 2)
    await win.mouse.down()
    await win.mouse.move(grip2.x + grip2.width / 2, grip2.y - 400, { steps: 8 })
    await win.mouse.up()
    assert.equal((await pad()).replay!.stageHeight, 160, 'the minimum')
    assert.equal(await stored(), '160')
    // The action list keeps its room: a long drag down stops short of the pad's end.
    const grip3 = (await win.locator(`${PAD} .cu-rp-grip`).boundingBox())!
    await win.mouse.move(grip3.x + grip3.width / 2, grip3.y + grip3.height / 2)
    await win.mouse.down()
    await win.mouse.move(grip3.x + grip3.width / 2, grip3.y + 1500, { steps: 8 })
    await win.mouse.up()
    const big = (await pad()).replay!.stageHeight
    const listPx = await win.locator(`${PAD} .cu-rp-list`).evaluate(e => (e as HTMLElement).clientHeight)
    assert.ok(big > 260 && listPx >= 118, `the stage grew to ${big} and the list kept ${listPx} px`)
    // Back to a middle height, for the shots and for the next open.
    const grip4 = (await win.locator(`${PAD} .cu-rp-grip`).boundingBox())!
    await win.mouse.move(grip4.x + grip4.width / 2, grip4.y + grip4.height / 2)
    await win.mouse.down()
    await win.mouse.move(grip4.x + grip4.width / 2, grip4.y - (big - 280), { steps: 8 })
    await win.mouse.up()
    const kept = (await pad()).replay!.stageHeight
    assert.ok(kept >= 200 && kept < big, `a middle height (${kept})`)
    await padShot(app, win, SHOTS, PAD, 'replay-resized')
    await closeReplay()
    r = await openReplay()
    assert.equal(r.stageHeight, kept, 'the next open restores the height')

    // ---- 2. expand to the quick view and back ----
    for (let i = 0; i < 3; i++) await win.keyboard.press('ArrowRight')
    await until('step 3', async () => (await pad()).replay?.step === 3)
    await win.locator(`${PAD} .cu-rp-expand`).click()
    const lg = await until('the replay in the quick view', async () => { const x = await large(); return x && !x.loading && x.frameLoaded ? x : undefined })
    assert.equal(lg.large, true)
    assert.equal(lg.step, 3, 'the card opens on the pad\'s step')
    assert.equal(lg.count, ACTIONS)
    const card = '#peek[data-open="true"] .cu-replay.is-large'
    assert.equal(await win.locator(card).count(), 1, 'the replay is in the quick view')
    for (const part of ['.cu-rp-bar', '.cu-rp-play', '.cu-rp-prev', '.cu-rp-next', '.cu-rp-cap .cu-rp-words']) assert.equal(await win.locator(`${card} ${part}`).count(), 1, `${part} is in the card`)
    assert.ok((await win.locator(`${card} .cu-rp-words`).textContent())!.length > 0, 'the step\'s caption')
    assert.equal(await win.locator(`${card} .cu-rp-grip, ${card} .cu-rp-expand`).count(), 0, 'no grip and no expand in the card')
    const stagePx = await win.locator(`${card} .cu-rp-stage`).evaluate(e => (e as HTMLElement).getBoundingClientRect().height)
    assert.ok(stagePx > 300, `the screen is large in the card (${stagePx} px)`)
    // ---- 3. the card shows the native original of the step's capture ----
    assert.equal(lg.frame, shotNames[0], 'step 3 shows the first capture')
    await until('the original swapped in', async () => (await large())?.src === 'original')
    const shown = await cardImg()
    assert.equal(shown.src, 'data:image/png;base64,', 'the quick view\'s image is the PNG original')
    assert.equal(shown.natural, 1280, 'at its native size')
    await peekShot('replay-quickview')
    await win.keyboard.press('Escape')
    await until('the card closed', async () => (await win.locator('#peek[data-open="true"]').count()) === 0)
    assert.equal((await pad()).replay!.step, 3, 'Esc: the pad is on the same step')
    assert.equal(await large(), null, 'the card\'s player is gone')

    // Moved in the card, the pad follows to where it ended; the ✕ closes too.
    await win.locator(`${PAD} .cu-rp-expand`).click()
    await until('the card again', async () => { const x = await large(); return x && !x.loading && x.step === 3 ? x : undefined })
    await until('the card holds the keyboard', async () => win.evaluate(() => !!document.activeElement?.closest('.cu-replay-pane')))
    await win.keyboard.press('ArrowRight')
    await until('step 4 in the card', async () => (await large())?.step === 4)
    // No original: the card keeps the thumbnail, silently.
    await win.keyboard.press('End')
    const last = await until('the last step', async () => { const x = await large(); return x && x.step === ACTIONS - 1 && x.frameLoaded ? x : undefined })
    assert.equal(last.frame, shotNames[2], 'the last capture, which has no original')
    await sleep(500)
    assert.equal((await large())!.src, 'thumb', 'the thumbnail stays')
    const kept2 = await cardImg()
    assert.deepEqual([kept2.src, kept2.natural], ['data:image/jpeg;base64', 320], 'the quick view\'s image is the JPEG thumbnail')
    await peekShot('replay-quickview-thumb')
    // Back to a capture with an original: it comes from the pad's cache, at once.
    await win.keyboard.press('Home')
    await until('the original again', async () => { const x = await large(); return x?.step === 0 && x.src === 'original' ? x : undefined })
    for (let i = 0; i < 4; i++) await win.keyboard.press('ArrowRight')
    await until('step 4 in the card again', async () => (await large())?.step === 4)
    await win.locator('#peek[data-open="true"] .peek-close:visible').first().click()
    await until('the card closed again', async () => (await win.locator('#peek[data-open="true"]').count()) === 0)
    assert.equal((await pad()).replay!.step, 4, 'the pad goes to where the card ended')
    await padShot(app, win, SHOTS, PAD, 'replay-after-expand')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
