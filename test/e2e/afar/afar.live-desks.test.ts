// A screen afar stays on the PC's desks while they change: on the PC a desk is born, renamed, recoloured and closed and a pane
// moves; the page afar follows each one, and what was being typed in a channel's box stays, in the same box, with the keyboard.
// AFAR_SHOTS=<folder> keeps the captures.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import type { Page } from 'playwright-core'
import { removeHome } from '../../unit/daemon.basics.ts'
import { ask, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House, screenshot, type ShownDesk } from './house.ts'

let house: House | undefined
/** Where the house finds its `claude`: a stand-in with no LLM (somebody has to hear the channel for its box to be on). */
const bin = mkdtempSync(join(tmpdir(), 'tether-afar-bin-'))
after(async () => { await house?.close(); await removeHome(bin) })

function standInClaude(): void {
  const agent = resolve(import.meta.dirname, '..', '..', 'fixtures', 'channels', 'agent.cjs')
  const env = { ECHO_LOG: join(bin, 'echo.log'), CHAN_LOG: join(bin, 'chan.log'), OPEN_STREAM: '1' }
  const win = process.platform === 'win32'
  const lines = win ? ['@echo off', ...Object.entries(env).map(([k, v]) => `set "${k}=${v}"`), `"${process.execPath}" "${agent}" %*`] : ['#!/bin/sh', ...Object.entries(env).map(([k, v]) => `export ${k}='${v}'`), `exec '${process.execPath}' '${agent}' "$@"`]
  writeFileSync(join(bin, win ? 'claude.cmd' : 'claude'), lines.join(win ? '\r\n' : '\n') + '\n', { mode: 0o755 })
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`
}

const t = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> => page.evaluate(([n, a]) => (window as any).__tether[n as string](...(a as unknown[])), [name, args] as const) as Promise<T>
const named = async (page: Page, name: string): Promise<ShownDesk | undefined> => (await desksShown(page)).find(d => d.name === name)
const TYPED = 'medir a sala antes de'

test('the desks of the PC change and the page afar follows, with the text typed in a channel still there', { timeout: 240_000 }, async () => {
  standInClaude()
  house = await House.start()
  const shots = process.env.AFAR_SHOTS ?? join(house.home, 'shots')
  const pc = await house.open('pc')
  // An agent on a desk of its own, called into the channel.
  const crew = await t<string>(pc, 'createDesk', 'after')
  await t(pc, 'renameDesk', crew, 'Agente')
  const shellDesk = (await named(pc, DESKS.shell))!
  await pc.evaluate(([d, cwd]) => (window as any).__tether.createSlotOn({ deskId: d, kind: 'claude', cwd }), [crew, house.home] as const)
  await untilTrue('the agent', async () => (await named(pc, 'Agente'))!.panes.some(p => p !== undefined) && (await t<{ slotId: string; kind: string; status: string }[]>(pc, 'slots')).some(s => s.kind === 'claude' && s.status === 'running'), 60_000)
  const agent = (await t<{ slotId: string; kind: string }[]>(pc, 'slots')).find(s => s.kind === 'claude')!.slotId
  const [room] = (await ask<{ channels: { id: string }[] }>(pc, 'channels', 'list')).channels
  await ask(pc, 'channels', 'join', { channel: room!.id, agent })

  const afar = await house.open('afar')
  const lost: string[] = []
  afar.on('pageerror', e => lost.push(String(e)))
  const layout = async (): Promise<string> => JSON.stringify((await desksShown(afar)).map(d => [d.name, d.panes]))
  const channel = (await named(afar, DESKS.channel))!
  await t(afar, 'switchDesk', channel.id)
  const box = afar.locator('.desk-layer:not(.inactive) textarea.ch-field').first()
  await box.click()
  await box.pressSequentially(TYPED)
  await box.evaluate(el => { (el as any).sameBox = true })
  const typing = (): Promise<unknown> => box.evaluate(el => ({ same: (el as any).sameBox === true, value: (el as HTMLTextAreaElement).value, keyboard: document.activeElement === el, shown: el.getClientRects().length > 0 }))
  const kept = { same: true, value: TYPED, keyboard: true, shown: true }
  assert.deepEqual(await typing(), kept)
  await screenshot(afar, shots, 'channel-before')

  // Born, renamed, recoloured, moved in the row.
  const id = await t<string>(pc, 'createDesk', 'after')
  await t(pc, 'renameDesk', id, 'Reforma')
  await t(pc, 'recolorDesk', id, 'red')
  await t(pc, 'moveDesk', id, 0)
  await untilTrue('the new desk afar', async () => (await desksShown(afar))[0]?.name === 'Reforma')
  assert.deepEqual((await t<{ name: string; color: string }[]>(afar, 'desks')).map(d => [d.name, d.color]), (await t<{ name: string; color: string }[]>(pc, 'desks')).map(d => [d.name, d.color]))
  assert.deepEqual(await typing(), kept)

  // A pane of another desk comes to hers, as a tab beside the channel.
  const [moved] = (await named(pc, DESKS.split))!.panes as [string]
  await t(pc, 'movePaneToDesk', moved, channel.id)
  await untilTrue('the moved pane afar', async () => (await named(afar, DESKS.channel))!.panes.includes(moved))
  await untilTrue('the desk it left', async () => !(await named(afar, DESKS.split))!.panes.includes(moved))
  assert.deepEqual(await typing(), kept)
  await screenshot(afar, shots, 'channel-with-the-pane-that-came')

  // A shell says where its terminal is; the agent opens on its conversation, with no way to the terminal it does not have here.
  const face = (): Promise<string | undefined> => afar.evaluate(() => [...document.querySelectorAll<HTMLElement>('.desk-layer:not(.inactive) .panel-face')].find(e => e.getClientRects().length > 0)?.dataset.face)
  await t(afar, 'switchDesk', shellDesk.id)
  await untilTrue('the word on the shell', async () => (await afar.locator('.desk-layer:not(.inactive) .panel-face').first().textContent()) === 'O terminal fica no computador.')
  await screenshot(afar, shots, 'shell')
  await t(afar, 'switchDesk', crew)
  await untilTrue('the conversation of the agent', async () => (await face()) === 'for-agents.direct' && (await afar.locator('.desk-layer:not(.inactive) .fa-direct').count()) === 1)
  await afar.waitForTimeout(800)
  assert.equal(await afar.locator('.xterm').count(), 0, 'no terminal is made afar')
  assert.equal(await afar.locator('.desk-layer:not(.inactive)').getByText('terminal', { exact: false }).count(), 0)
  await screenshot(afar, shots, 'agent')
  await t(pc, 'switchDesk', crew)
  assert.equal(await pc.locator('.panel-face').count(), 0, 'the PC keeps the terminal')

  // Only what serves here: no control of what needs the PC, nor of the acts that are its own; an act asked anyway does nothing.
  const offered = (page: Page): Promise<string[]> => t<{ id: string; available: boolean }[]>(page, 'commands').then(l => l.filter(c => c.available).map(c => c.id))
  await t(pc, 'switchDesk', shellDesk.id)
  await pc.locator('.desk-layer:not(.inactive) .dv-tab').first().click() // a pane in front: the acts on a pane are on
  const [here, there] = [await offered(afar), await offered(pc)]
  for (const id of ['pane.new', 'pane.move', 'pane.close', 'desk.new', 'daemon.restart', 'extensions.show', 'settings.show', 'explorer.open-folder', 'window.close']) {
    assert.ok(there.includes(id), `${id} on the PC`)
    assert.ok(!here.includes(id), `${id} afar`)
  }
  for (const id of ['palette.show', 'desk.next', 'sessions.search', 'pane.details']) assert.ok(here.includes(id), `${id} afar`)
  const seen = (page: Page): Promise<number> => page.evaluate(() => [...document.querySelectorAll('#btn-new, #btn-extensions, #conn-restart, .desk-add, .tab-act.add, .dv-tab .close, .sb-icon[data-pad="explorer.files"]')].filter(e => (e as HTMLElement).style.display !== 'none' && !(e as HTMLElement).hidden).length)
  assert.equal(await seen(afar), 0)
  assert.ok((await seen(pc)) > 5)
  const rows = await layout()
  await t(afar, 'createDesk', 'after')
  await t(afar, 'renameDesk', channel.id, 'Outro nome')
  await t(afar, 'movePaneToDesk', moved, shellDesk.id)
  assert.equal(await layout(), rows, 'the desks change on the PC only')

  // The desk she is on is closed: the nearest one, with a word about it; the channel's box still has its text.
  await t(afar, 'switchDesk', id)
  await t(pc, 'closeDesk', id)
  await untilTrue('the closed desk afar', async () => !(await named(afar, 'Reforma')))
  const now = await desksShown(afar)
  assert.equal(now.filter(d => d.active).length, 1)
  assert.equal(now[0]!.active, true, 'the desk that was beside it')
  await untilTrue('the word about it', async () => (await t<{ text: string } | undefined>(afar, 'uiToast'))?.text === 'A mesa "Reforma" foi fechada no computador.')
  await screenshot(afar, shots, 'desk-closed')
  await t(afar, 'switchDesk', channel.id)
  assert.deepEqual({ ...(await typing() as object), keyboard: true }, kept)

  // What is afar is what the PC has, and nothing was written back.
  await untilTrue('the same desks on both', async () => (await layout()) === JSON.stringify((await desksShown(pc)).map(d => [d.name, d.panes])), 10_000)
  const refused = await house.refused()
  for (const type of ['desk-map', 'resize', 'set-want', 'saveLayout', 'functions-offer', 'attach']) assert.equal(refused[type] ?? 0, 0, `${type} was sent from afar`)
  assert.deepEqual(lost, [])
})
