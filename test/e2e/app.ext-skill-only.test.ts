// E2E of what someone with only the installed tether has (#65), against the real tetherd on a private home/pipe, hidden window:
//   1. the person turns on "Criação de extensões" (tether-dev) in the "Extensões" screen and installs, from its folder,
//      test/fixtures/lembretes: an extension written by an agent that had nothing but the shipped tether-dev skill (kept as it was
//      delivered, never adjusted to pass);
//   2. after a restart its command opens the pad; reminders are added and one is erased; after another restart the others are there;
//   3. an agent started there (a stand-in, TETHER_SOUL_CMD) is handed the tether-dev and processes skills, written under
//      <TETHER_HOME>/skills: every file they cite is in the copy and none cites a path of the tether's source;
//   4. what the processes skill says of the pad holds: a stopped process waits in the footer "Fechados N · somem em N dias".
// The folder picker is replaced in main (ipcMain 'folder:pick'). Every kill goes through test/kill.ts (pid + creation time).
// With SKILL_ONLY_SHOTS_DIR set (and only then) it also photographs each step into that folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  commands(): { id: string }[]
  runCommand(id: string): Promise<string>
  slots(): { slotId: string; kind: string; status: string }[]
  text(id: string): string
  processesPad(): { mode: string; footer: string } | null
}
declare const window: { __tether: Hooks }
declare const document: { activeElement: { className: string } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const CLI = join(root, 'bin', 'tether.mjs')
const FIXTURE = join(root, 'test', 'fixtures', 'lembretes')
const pipe = `\\\\.\\pipe\\tether-ext-skill-only-${process.pid}`
const SHOTS = process.env.SKILL_ONLY_SHOTS_DIR
const PROCS = '#pads div[data-pad="processes.list"]'

/** Stands in for an agent: prints the skills it was handed, as it finds them on disk. */
const FAKE_AGENT = `
const fs = require('node:fs'), path = require('node:path')
for (const dir of (process.env.SOUL_CLI_SHARED_FOLDERS || '').split(path.delimiter).filter(Boolean)) {
  const skills = path.join(dir, 'skills')
  console.log('Skills recebidas em ' + skills)
  for (const s of fs.readdirSync(skills)) console.log('  ' + s)
  console.log('Arquivos de tether-dev:')
  for (const f of fs.readdirSync(path.join(skills, 'tether-dev'), { recursive: true })) console.log('  ' + f)
}
console.log('FIM DAS SKILLS')
setInterval(() => {}, 1000)
`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(150)
  }
  throw new Error(`timed out: ${what}`)
}
/** No variable of the shell's own tether, Electron or Claude reaches the test's. */
function cleanEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:ELECTRON_|CLAUDE|TETHER_|SOUL_)/i.test(k)) env[k] = v
  return { ...env, TETHER_PIPE: pipe, TETHER_HOME: home }
}

/** A path into the tether's repository, which whoever only installed the tether does not have. */
const SOURCE_PATH = /(?<![\w-])(?:src|extensions|app|test|scripts|bin|remote|docs|\.claude)\/[\w.*<-][\w./*<>-]*/g
const filesOf = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name))
/** The files a skill's .md cites: `references/x` from the skill's folder, a relative link from the file's own. */
function cited(skill: string, file: string): string[] {
  const text = readFileSync(file, 'utf8')
  return [
    ...[...text.matchAll(/`(references\/[\w./-]*\w)`/g)].map(m => join(skill, m[1]!)),
    ...[...text.matchAll(/\]\((?!\w+:)([^)#\s]+)(?:#[^)]*)?\)/g)].map(m => resolve(dirname(file), m[1]!)),
  ]
}

interface Run { app: ElectronApplication; page: Page; errors: string[]; daemon: Owned }

test('with only the installed tether: an extension made from the shipped skill works, and an agent gets skills that cite only what is there', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-skill-only-'))
  const work = join(home, 'trabalho')
  mkdirSync(work)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  writeFileSync(join(home, 'fake-agent.cjs'), FAKE_AGENT)
  writeFileSync(join(work, 'stay.cjs'), `console.log('pronto'); setInterval(() => {}, 1 << 30)`)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul'], disabled: ['computer', 'web-bridge'] } }))
  const seen = new Set<number>()
  let run: Run | undefined

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => new Promise(res => {
    execFile(process.execPath, [CLI, ...args], { env: cleanEnv(home), cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => { res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }) })
  })
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }
  const ls = async (): Promise<{ name: string; status: string; pid?: number }[]> => {
    const all = JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string; status: string; pid?: number }[]
    for (const p of all) if (p.pid) seen.add(p.pid)
    return all
  }

  async function stop(): Promise<void> {
    if (!run) return
    const { app, daemon } = run
    run = undefined
    await killElectron(app, root)
    if (await killOwned(daemon, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${daemon.pid} is no longer ours; not killed`)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && pidAlive(daemon.pid)) await sleep(200)
  }

  /** The app and tetherd again over the same home. */
  async function restart(): Promise<Page> {
    if (run) assert.deepEqual(run.errors, [], 'no page errors before the restart')
    await stop()
    const env = { ...cleanEnv(home), TETHER_E2E_HIDDEN: '1', TETHER_SOUL_CMD: `"${process.execPath}" "${join(home, 'fake-agent.cjs')}"` }
    const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid && pidAlive(pid), 'the app spawned a tetherd')
    run = { app, page, errors, daemon: await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }) }
    await app.evaluate(({ ipcMain, BrowserWindow }, folder) => {
      ipcMain.removeHandler('folder:pick')
      ipcMain.handle('folder:pick', () => folder)
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    }, FIXTURE)
    return page
  }
  const shoot = async (page: Page, name: string): Promise<void> => {
    if (!SHOTS) return
    await sleep(400)
    await page.screenshot({ path: join(SHOTS, `${name}.png`) })
  }

  try {
    // ---------- 1. the screen: turn tether-dev on, install lembretes ----------
    let page = await restart()
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const dev = page.locator('.ext-row[data-ext="tether-dev"]')
    await dev.waitFor()
    assert.equal(await dev.locator('.ext-toggle').getAttribute('aria-checked'), 'false', 'off until the person turns it on')
    await dev.locator('.ext-toggle').click()
    await dev.locator('.ext-toggle[aria-checked="true"]').waitFor()
    await dev.scrollIntoViewIfNeeded()
    await shoot(page, '01-extensoes-criacao-de-extensoes-ligada')

    await page.locator('.ext-install').click()
    const card = page.locator('dialog[data-dialog="extension-install"]')
    await card.waitFor()
    assert.match(await card.innerText(), /Instalar Lembretes\?/)
    await shoot(page, '02-cartao-de-instalar-lembretes')
    await card.locator('button.choice[data-choice="install"]').click()
    const row = page.locator('.ext-row[data-ext="lembretes"]')
    await row.locator('.ext-pending', { hasText: 'Liga depois de "Reiniciar o app"' }).waitFor()
    await row.scrollIntoViewIfNeeded()
    await shoot(page, '03-lembretes-instalada-espera-reiniciar')

    // ---------- 2. use: add three, erase one, restart ----------
    page = await restart()
    await page.waitForFunction(() => window.__tether.commands().some(c => c.id === 'lembretes.new'))
    assert.equal(await page.evaluate(() => window.__tether.runCommand('lembretes.new')), 'ran')
    await page.locator('.lembretes-input').waitFor()
    await page.waitForFunction(() => document.activeElement?.className === 'lembretes-input')
    const items = (): Promise<string[]> => page.locator('.lembretes-item .lembretes-text').allInnerTexts()
    const texts = ['Ligar para a gráfica', 'Comprar café', 'Revisar o contrato']
    for (const [i, text] of texts.entries()) {
      await page.locator('.lembretes-input').fill(text)
      if (i === 0) await page.keyboard.press('Enter')
      else await page.locator('.lembretes-add').click()
      await page.locator('.lembretes-item', { hasText: text }).waitFor()
    }
    assert.deepEqual(await items(), texts)
    await shoot(page, '04-prancheta-lembrete-com-tres')
    const coffee = page.locator('.lembretes-item', { hasText: 'Comprar café' })
    await coffee.hover()
    await coffee.locator('.ab-act[data-id="lembretes.remove"]').click()
    await coffee.waitFor({ state: 'detached' })
    const kept = [texts[0]!, texts[2]!]
    assert.deepEqual(await items(), kept)
    await shoot(page, '05-um-apagado-ficam-dois')
    await sleep(1500) // the app is killed, not closed: room for settings.json to reach the disk
    page = await restart()
    // The side bars are restored with the app: open the pad only if it did not come back open.
    const open = await page.locator('.lembretes-input').waitFor({ timeout: 5_000 }).then(() => true, () => false)
    if (!open) await page.evaluate(() => window.__tether.runCommand('lembretes.new'))
    await page.locator('.lembretes-item').first().waitFor()
    assert.deepEqual(await items(), kept, 'the others stayed after the restart')
    await shoot(page, '06-depois-de-reiniciar-os-dois-continuam')

    // ---------- 3. what an agent started here is handed ----------
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click('#dlg-new .ch-item[data-id="soul"]')
    await page.click('#dlg-new .btn.primary.go')
    const slot = await until('the agent runs', async () => (await page.evaluate(() => window.__tether.slots())).find(s => s.kind === 'soul' && s.status === 'running'))
    const said = await until('the agent said its skills', async () => { const t = await page.evaluate(id => window.__tether.text(id), slot.slotId); return t.includes('FIM DAS SKILLS') && t })
    assert.match(said, /^\s*tether-dev\s*$/m)
    assert.match(said, /^\s*processes\s*$/m)
    await shoot(page, '07-agente-recebe-tether-dev-e-processes')
    const given = join(home, 'skills', 'soul', 'skills')
    for (const name of ['tether-dev', 'processes']) {
      const skill = join(given, name)
      assert.ok(existsSync(join(skill, 'SKILL.md')), `${name} was written under TETHER_HOME/skills`)
      const files = filesOf(skill)
      const source = files.flatMap(f => (readFileSync(f, 'utf8').match(SOURCE_PATH) ?? []).map(p => `${relative(given, f)}: ${p}`))
      assert.deepEqual(source, [], `${name} cites no path of the tether's source`)
      const missing = files.filter(f => f.endsWith('.md')).flatMap(f => cited(skill, f).filter(p => !existsSync(p)).map(p => `${relative(given, f)}: ${p}`))
      assert.deepEqual(missing, [], `every file ${name} cites is in the copy`)
    }
    assert.ok(cited(join(given, 'tether-dev'), join(given, 'tether-dev', 'SKILL.md')).length > 0, 'the check above read real citations')

    // ---------- 4. the Processos pad has the footer the processes skill describes ----------
    for (const name of ['site', 'fila']) await ok(['proc', 'start', name, '--purpose', 'demonstração', '--', 'node', join(work, 'stay.cjs')])
    await until('both run', async () => (await ls()).filter(p => p.status === 'running').length === 2)
    await ok(['proc', 'stop', 'fila', '--reason', 'terminou'])
    assert.equal(await page.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    const footer = await until('the footer', async () => { const f = (await page.evaluate(() => window.__tether.processesPad()))?.footer; return f?.startsWith('Fechados 1 ') && f })
    assert.equal(footer, 'Fechados 1 · somem em 30 dias')
    await shoot(page, '08-processos-rodape-fechados')
    await page.locator(`${PROCS} .rpad-foot`).click()
    await page.locator(`${PROCS} .rpad-closed .rpad-row[data-key="c:fila"]`).waitFor()
    await shoot(page, '09-processos-lista-dos-fechados')
    assert.deepEqual(run!.errors, [], 'no page errors')
  } finally {
    if (run) {
      const host = await cli(['proc', 'host', '--json'])
      try { const h = JSON.parse(host.stdout) as { pid: number } | null; if (h) seen.add(h.pid) } catch { /* no host */ }
      await cli(['proc', 'host', 'stop', '--force'])
    }
    await stop().catch(e => console.error(String(e)))
    for (let i = 0; i < 20 && [...seen].some(pidAlive); i++) await sleep(500)
    const left = [...seen].filter(pidAlive)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
    assert.deepEqual(left, [], 'processes left after the test')
  }
})
