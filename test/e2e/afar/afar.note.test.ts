// A note away from the PC, on the bench (house.ts): the device opens the note of the PC's desk by its pane, ticks a box and types;
// the file and the PC's own editor follow, and the other way round; a change of both sides is asked about and loses no text; and
// no path of the PC is on the device's page, in what it was told or in what it said.
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import type { Page } from 'playwright-core'
import { root, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House, screenshot } from './house.ts'

const SHOTS = process.env.AFAR_NOTE_SHOTS ?? 'C:/atrium/.tmp/afar-note/shots'
const QUESTION = 'dialog.ask[data-dialog="note-conflict"][open]'

let house: House | undefined
after(() => house?.close())

/** Shows the note's desk and waits for its editor; the pane's id. */
async function openNote(page: Page): Promise<string> {
  await untilTrue('the desks', async () => (await desksShown(page)).some(d => d.name === DESKS.note))
  const desk = (await desksShown(page)).find(d => d.name === DESKS.note)!
  await page.evaluate(id => (window as any).__tether.switchDesk(id), desk.id)
  await page.waitForSelector('.md-task input:visible')
  return desk.panes[0]!
}
const textOn = (page: Page, id: string): Promise<string> => page.evaluate(i => (window as any).__tether.note(i)?.text ?? '', id)
async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.locator('.cm-content:visible').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
}

test('a note opens afar by its pane, saves both ways and loses nothing in a conflict', { timeout: 300_000 }, async () => {
  house = await House.start()
  const file = join(house.home, 'notes', 'plano.md')
  const disk = (): string => readFileSync(file, 'utf8')
  const pc = await house.open('pc')
  const wide = await house.open('afar', { width: 1440, height: 900 })
  const heard: string[] = []
  wide.on('console', m => { heard.push(m.text()) })
  const id = await openNote(pc)
  assert.equal(await openNote(wide), id)

  // A tick and some typing on the device: on the disk, and in the PC's editor.
  await wide.locator('.md-task input:visible').nth(1).click()
  await untilTrue('the tick on disk', async () => disk().includes('- [x] Comprar a tinta'))
  await typeAtEnd(wide, 'Rolo novo')
  await untilTrue('the typing on disk', async () => disk().includes('Rolo novo'))
  await untilTrue('the PC to show it', async () => (await textOn(pc, id)) === disk())
  assert.equal(await textOn(wide, id), disk())
  await screenshot(wide, SHOTS, 'note-1440')

  // Typed on the PC: it appears on the device.
  await typeAtEnd(pc, ' e pincel')
  await untilTrue('the device to show the PC\'s typing', async () => (await textOn(wide, id)).includes('Rolo novo e pincel'))

  // Another program of the PC writes the file: the device, with nothing pending, shows it.
  writeFileSync(file, `${disk()}\nDe um agente`)
  await untilTrue('the device to show another program\'s text', async () => (await textOn(wide, id)).includes('De um agente'))

  // Both sides at once: the file changes while she types (each key puts the save off).
  await typeAtEnd(wide, ' ')
  const typing = wide.keyboard.type('MEU texto que segue enquanto o arquivo muda', { delay: 60 })
  await untilTrue('the first words', async () => (await textOn(wide, id)).includes('MEU'))
  writeFileSync(file, '# Do computador\n')
  await typing
  await wide.waitForSelector(QUESTION)
  assert.equal(disk(), '# Do computador\n', 'nothing is written over it before the choice')
  assert.ok((await textOn(wide, id)).includes('MEU'))
  await screenshot(wide, SHOTS, 'conflict-1440')
  const dialog = await wide.locator(QUESTION).innerText()
  await wide.waitForTimeout(900) // the question drops what is done right after typing (guardTyping)
  await wide.locator(`${QUESTION} [data-choice="keep"]`).click()
  await untilTrue('her text on disk', async () => disk().includes('MEU'))
  await untilTrue('the PC to show it', async () => (await textOn(pc, id)) === disk())

  // The phone.
  const phone = await house.open('afar', { width: 390, height: 844 })
  assert.equal(await openNote(phone), id)
  assert.equal(await textOn(phone, id), disk())
  await screenshot(phone, SHOTS, 'note-390')
  await phone.locator('.md-task input:visible').first().click()
  await untilTrue('the phone\'s tick on the other screens', async () => (await textOn(wide, id)).includes('- [ ] Medir') && (await textOn(pc, id)).includes('- [ ] Medir'))

  // No path of the PC: on the page (attributes included), in the panes kept, in the question, in the console. An html preview's
  // stand-in and the shells' own output (which print their folder) are not the note's: only the note's desk is on screen.
  const pane = await wide.evaluate(i => {
    const t = (window as any).__tether
    return JSON.stringify([t.note(i), t.notes?.()]) + document.querySelector('.cm-content')!.closest('.dv-dockview')!.outerHTML + document.title
  }, id)
  for (const [what, said] of Object.entries({ pane, dialog, console: heard.join('\n') })) assert.equal(said.includes(basename(house.home)), false, `a path of the PC in the ${what}`)

  // The tab's menu offers nothing that needs one.
  await wide.locator('.dv-tab:visible', { hasText: 'plano.md' }).first().click({ button: 'right' })
  await wide.waitForSelector('[role="menu"]:visible, .ctx-menu:visible, .menu:visible')
  const menu = await wide.locator('[role="menu"]:visible, .ctx-menu:visible, .menu:visible').first().innerText()
  console.log('menu afar:', JSON.stringify(menu))
  assert.doesNotMatch(menu, /caminho|Explorer|Renomear|Nova nota|Salvar nota como|prévia/i)
  await screenshot(wide, SHOTS, 'menu-1440')
  console.log('console afar:', JSON.stringify(heard), 'refused:', JSON.stringify(await house.refused()))
})

test('the previews afar: markdown and image drawn from the pane, html in its place, and a note\'s relative links quiet', { timeout: 300_000 }, async () => {
  house ??= await House.start()
  const at = (name: string): string => join(house!.home, 'notes', name)
  copyFileSync(join(root, 'brand', 'assets', 'bridge', 'icon-16.png'), at('ponto.png'))
  writeFileSync(at('pagina.html'), '<p>oi</p>')
  writeFileSync(at('lista.md'), '# Lista\n\n![um ponto](ponto.png)\n\n[o plano](plano.md)\n')
  const pc = await house.open('pc')
  const desk = (await desksShown(pc)).find(d => d.name === DESKS.note)!
  await pc.evaluate(id => (window as any).__tether.switchDesk(id), desk.id)
  await pc.evaluate(async p => { for (const f of p) await (window as any).__tether.openFile(f) }, [at('ponto.png'), at('pagina.html'), at('lista.md')])
  await untilTrue('the note on the PC', async () => pc.evaluate(() => (window as any).__tether.notes().some((n: { path: string }) => n.path.endsWith('lista.md'))))
  const md = await pc.evaluate(() => (window as any).__tether.openPreview(false) as string)
  const image = await pc.evaluate(() => (window as any).__tether.imagePreviews()[0].id as string)
  await untilTrue('the PC to tell the panes', async () => [md, image].every(p => JSON.stringify(house!.desksFile()).includes(p)))

  const afar = await house.open('afar')
  const heard: string[] = []
  afar.on('console', m => { heard.push(m.text()) })
  await untilTrue('the desks', async () => (await desksShown(afar)).some(d => d.panes.includes(md)))
  await afar.evaluate(id => (window as any).__tether.switchDesk(id), desk.id)
  const show = async (title: string): Promise<void> => { await afar.locator('.dv-tab:visible', { hasText: title }).first().click() }

  await show('Prévia: lista.md')
  await untilTrue('the markdown drawn', async () => afar.evaluate(id => (window as any).__tether.preview(id)?.text.includes('Lista'), md))
  const drawn = await afar.evaluate(id => (window as any).__tether.preview(id).html as string, md)
  assert.match(drawn, /um ponto/, 'an image by a relative path stays as its alt text')
  assert.doesNotMatch(drawn, /<img/)
  await screenshot(afar, SHOTS, 'preview-md-1440')

  await show('Prévia: ponto.png')
  await untilTrue('the image drawn', async () => afar.evaluate(id => (window as any).__tether.imagePreview(id)?.width === 16, image))
  await screenshot(afar, SHOTS, 'preview-image-1440')

  await show('Prévia: pagina.html')
  await afar.getByText('esta guia só abre no computador').locator('visible=true').first().waitFor()
  await screenshot(afar, SHOTS, 'preview-html-1440')

  // Saved on the PC: the preview follows with nothing asked of the device.
  await pc.evaluate(() => { const t = (window as any).__tether; t.focusPanel?.(t.notes().find((n: { path: string }) => n.path.endsWith('lista.md')).id) })
  await pc.locator('.dv-tab:visible', { hasText: /^lista\.md/ }).first().click()
  await typeAtEnd(pc, 'mais um')
  await show('Prévia: lista.md')
  await untilTrue('the preview to follow', async () => afar.evaluate(id => (window as any).__tether.preview(id)?.text.includes('mais um'), md))

  const page = await afar.evaluate(i => { const t = (window as any).__tether; return JSON.stringify([t.preview(i[0]), t.imagePreview(i[1])]) + document.querySelector('.dv-dockview')!.outerHTML }, [md, image])
  for (const [what, said] of Object.entries({ page, console: heard.join('\n') })) assert.equal(said.includes(basename(house.home)), false, `a path of the PC in the ${what}`)
})
