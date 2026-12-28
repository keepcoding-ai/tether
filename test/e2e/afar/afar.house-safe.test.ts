// The house stays as the PC left it, whatever a screen away from the PC does on the real renderer: opening, switching desk and
// tab, dragging a split, reloading, closing. It sends none of what only the PC sends, on its own or refused.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { Page } from 'playwright-core'
import { sleep, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House, type ShownDesk, type Viewport } from './house.ts'

const WIDE = { width: 1440, height: 900 }
const NARROW = { width: 390, height: 844 }
const EXTENSIONS = ['boards', 'issues', 'channels', 'note', 'for-agents', 'efforts', 'regency']
/** Longer than any debounced save of either page. */
const QUIET_MS = 1000

let house: House | undefined
after(() => house?.close())

/** Waits until neither the house's files nor the afar counts move. */
async function settle(h: House): Promise<void> {
  const read = async (): Promise<string> => JSON.stringify([h.desksFile(), h.layoutFile(), await h.refused(), await h.asked()])
  let last = await read(), since = Date.now()
  await untilTrue('the house to be still', async () => {
    await sleep(200)
    const now = await read()
    if (now !== last) { last = now; since = Date.now() }
    return Date.now() - since >= QUIET_MS
  }, 30_000)
}

async function slotsOf(h: House): Promise<{ slotId: string; status: string; want?: string }[]> {
  const reply = await h.client.request({ t: 'list' }) as { slots: { slotId: string; status: string; want?: string }[] }
  return reply.slots.map(s => ({ slotId: s.slotId, status: s.status, ...(s.want ? { want: s.want } : {}) })).sort((a, b) => a.slotId.localeCompare(b.slotId))
}

/** All the house keeps that a screen could change. */
async function keptBy(h: House, shell: string) {
  await settle(h)
  const objects: Record<string, unknown> = {}
  for (const ext of EXTENSIONS) objects[ext] = (await h.client.request({ t: 'object-get', ext })).objects?.desk ?? {}
  return { desks: h.desksFile(), layout: h.layoutFile(), objects, slots: await slotsOf(h), size: await h.terminalSize(shell) }
}
type Kept = Awaited<ReturnType<typeof keptBy>>

async function assertSafe(h: House, shell: string, before: Kept, scene: string): Promise<void> {
  const now = await keptBy(h, shell)
  assert.deepEqual(await h.refused(), {}, `${scene}: nothing the PC alone sends`)
  assert.deepEqual(await h.asked(), {}, `${scene}: nothing started, stopped or written on its own`)
  for (const key of Object.keys(before) as (keyof Kept)[]) assert.deepEqual(now[key], before[key], `${scene}: ${key}`)
}

/** Name, order, colour and panes of each desk, as a page shows them. */
const look = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as any).__tether.desks().map((d: { id: string; name: string; color: string; panes: string[] }) => ({ id: d.id, name: d.name, color: d.color, panes: [...d.panes].sort() })))
const deskNamed = async (page: Page, name: string): Promise<ShownDesk> => (await desksShown(page)).find(d => d.name === name)!
const front = (page: Page): Promise<{ desk: string; pane: string }> => page.evaluate(() => ({ desk: (window as any).__tether.activeDesk(), pane: (window as any).__tether.activeId() }))

async function openAfar(h: House, viewport: Viewport, desks: unknown[]): Promise<Page> {
  const page = await h.open('afar', viewport)
  await untilTrue('the desks on the device', async () => (await look(page)).length >= desks.length)
  assert.deepEqual(await look(page), desks, `${viewport.width}: the PC's desk names, order, colours and panes`)
  return page
}

/** A person's round on a device: a split dragged, another desk and its second tab, a reload. */
async function use(page: Page, width: number): Promise<void> {
  const to = async (name: string): Promise<ShownDesk> => {
    const desk = await deskNamed(page, name)
    await page.evaluate(id => (window as any).__tether.switchDesk(id), desk.id)
    return desk
  }
  await to(DESKS.split)
  const sash = page.locator('.desk-layer:not(.inactive) .dv-sash').first()
  const from = (await sash.boundingBox())!
  const x = from.x + from.width / 2, y = from.y + from.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + width / 8, y, { steps: 5 })
  await page.mouse.up()
  assert.notEqual((await sash.boundingBox())!.x, from.x, `${width}: the split moved`)

  const tabs = await to(DESKS.shell)
  const second = tabs.panes[1]!
  await page.evaluate(id => (window as any).__tether.activatePanel(id), second)
  await untilTrue('the device to keep its place', () => page.evaluate(async ([desk, pane]) => {
    const kept = await (window as any).tether.afar.loadArrangement()
    return kept?.desk === desk && kept.front?.[desk!] === pane
  }, [tabs.id, second] as const))

  await page.reload()
  await page.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
  await untilTrue('the same desk and tab after a reload', async () => {
    const now = await front(page)
    return now.desk === tabs.id && now.pane === second
  })
}

test('a screen afar changes nothing in the house', { timeout: 180_000 }, async t => {
  const h = house = await House.start()

  // Before any PC page: a shell of an older app, ended and with no `want`.
  const seeded = h.desksFile().desks as { name: string; panes: { id: string }[] }[]
  const paneOf = (name: string): string => seeded.find(d => d.name === name)!.panes[0]!.id
  const legacy = paneOf(DESKS.shell), shell = paneOf(DESKS.split)
  await h.endAsLegacy(legacy)
  const legacyNow = async () => (await slotsOf(h)).find(s => s.slotId === legacy)
  assert.deepEqual(await legacyNow(), { slotId: legacy, status: 'exited' })
  await t.test('an ended shell with no want stays ended', async () => {
    const before = await keptBy(h, shell)
    for (const viewport of [WIDE, NARROW]) {
      const page = await h.open('afar', viewport)
      await page.evaluate(id => (window as any).__tether.switchDesk(id), (await deskNamed(page, DESKS.shell)).id)
      await assertSafe(h, shell, before, `legacy shell, ${viewport.width}`)
      await page.context().close()
    }
  })

  // The PC: it starts that shell (which shows the scene was real), then a second tab, a colour and data on a desk.
  const pc = await h.open('pc')
  await untilTrue('the PC to start the ended shell', async () => (await legacyNow())?.status === 'running')
  const tabbed = await deskNamed(pc, DESKS.shell), split = await deskNamed(pc, DESKS.split)
  await pc.evaluate(async ([desk, cwd]) => {
    const t = (window as any).__tether
    t.switchDesk(desk)
    await t.createSlotOn({ deskId: desk, kind: 'shell', cwd })
  }, [tabbed.id, h.home] as const)
  await untilTrue('the second tab to be saved', async () => h.desksFile().desks.find((d: { id: string }) => d.id === tabbed.id).panes.length === 2)
  await pc.evaluate(([colored, desk]) => { const t = (window as any).__tether; t.recolorDesk(colored, 'red'); t.switchDesk(desk) }, [tabbed.id, split.id] as const)
  await h.client.request({ t: 'object-set', ext: 'boards', kind: 'desk', objectId: split.id, key: 'probe', value: 'kept' })

  let before = await keptBy(h, shell)
  const desks = await look(pc)

  let wide!: Page, narrow!: Page
  await t.test('devices open, move about, reload', async () => {
    wide = await openAfar(h, WIDE, desks)
    await assertSafe(h, shell, before, 'opened at 1440')
    narrow = await openAfar(h, NARROW, desks)
    await assertSafe(h, shell, before, 'opened at 390')
    await use(wide, WIDE.width)
    await assertSafe(h, shell, before, 'used at 1440')
    await use(narrow, NARROW.width)
    await assertSafe(h, shell, before, 'used at 390')
  })

  /** The PC creates a desk: it is added to the house, the rest stays as it was, and it is still there a while later. */
  const pcCreates = async (name: string, scene: string): Promise<void> => {
    const id = await pc.evaluate(n => {
      const t = (window as any).__tether
      const made = t.createDesk('after') as string
      t.renameDesk(made, n)
      return made
    }, name)
    const has = (file: any): boolean => file.desks.some((d: { id: string; name: string }) => d.id === id && d.name === name)
    await untilTrue(`the desk "${name}" to be saved`, async () => has(h.desksFile()) && has(h.layoutFile()))
    const now = await keptBy(h, shell)
    assert.ok(has(now.desks) && has(now.layout), `${scene}: the new desk stays`)
    const others = (file: any) => file.desks.filter((d: { id: string }) => d.id !== id)
    assert.deepEqual(others(now.desks), before.desks.desks, `${scene}: the other desks`)
    assert.deepEqual(others(now.layout), before.layout.desks, `${scene}: the other desks in layout.json`)
    assert.deepEqual([now.objects, now.slots, now.size], [before.objects, before.slots, before.size], scene)
    before = now
    await assertSafe(h, shell, before, scene)
  }

  await t.test('the PC creates a desk with devices open, and after they closed', async () => {
    await pcCreates('Com o aparelho aberto', 'with devices open')
    for (const page of [wide, narrow]) {
      await page.reload()
      await page.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
      await untilTrue('the new desk on the device', async () => (await look(page)).length > desks.length)
      assert.deepEqual(await look(page), await look(pc), 'the device shows the desks as the PC does')
    }
    await assertSafe(h, shell, before, 'devices reloaded')
    await wide.context().close()
    await narrow.context().close()
    await assertSafe(h, shell, before, 'devices closed')
    await pcCreates('Depois de fechar', 'after the devices closed')
  })

  await h.close()
  assert.deepEqual(h.alive(), [])
  house = undefined
})
