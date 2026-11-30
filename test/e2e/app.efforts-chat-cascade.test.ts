// The channel mounted inside the effort pane (".ef-wb") keeps its own button colours and fonts. The Workbench's reset
// (`.ef-wb :is(button, select, input):where(:not(.ch-pane *, .ef-ep-members *))`) leaves the mounted channel alone: `.ch-send`,
// `.ch-newbar`, `.ch-pf-go`, `.ch-pollbtn`, `.ch-pf-cancel` and a button of the members column (moved into `.ef-ep-members`) keep their own. Measured in a bare Chromium (Electron, offscreen) with the real stylesheets in
// the order of app/renderer/index.html, in both themes; the same buttons outside `.ef-wb` are the reference.
// Run alone: node --test test/e2e/app.efforts-chat-cascade.test.ts   (no daemon, no app build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { guardAppEnv } from './app-env.ts'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const rendererDir = join(root, 'app', 'renderer')
const OUT = process.env.CASCADE_OUT ?? join(root, 'test', 'e2e', 'artifacts')
const BUTTONS = ['ch-send', 'ch-newbar', 'ch-pf-go', 'ch-pollbtn', 'ch-pf-cancel', 'ch-act']

/** The stylesheets of index.html, in order, that exist on disk (dist/ ones need `npm run app:build`; none matters here). */
function stylesheets(): string[] {
  const html = readFileSync(join(rendererDir, 'index.html'), 'utf8')
  return [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => resolve(rendererDir, m[1]!)).filter(existsSync)
}

const PROBE = `(() => {
  const out = {}
  for (const where of ['inside', 'outside']) {
    for (const el of document.querySelectorAll('[data-where="' + where + '"] button')) {
      const s = getComputedStyle(el)
      out[where + ':' + el.className] = { color: s.color, font: [s.fontStyle, s.fontWeight, s.fontSize, s.fontFamily].join('|') }
    }
  }
  return out
})()`

test('the channel in the effort pane keeps its own button colours and fonts', { timeout: 60_000 }, () => {
  mkdirSync(OUT, { recursive: true })
  const chat = BUTTONS.filter(c => c !== 'ch-act').map(c => `<button class="${c}">${c}</button>`).join('')
  const page = `<!doctype html><html><head><meta charset="utf-8">
${stylesheets().map(f => `<link rel="stylesheet" href="${pathToFileURL(f).href}">`).join('\n')}
</head><body>
<div class="ef-wb ef-ep" data-where="inside" style="height:160px"><div class="ch-pane">${chat}</div><div class="ef-ep-members"><div class="ch-members"><button class="ch-act">members</button></div></div></div>
<div data-where="outside" style="padding:8px">${chat}<div class="ch-members"><button class="ch-act">members</button></div></div>
</body></html>`
  writeFileSync(join(OUT, 'fixture.html'), page)
  writeFileSync(join(OUT, 'probe.js'), PROBE)
  const electronPath = require('electron') as string
  const home = tempHome()
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v
  env.TETHER_HOME = home
  env.TETHER_PIPE = uniquePipe(home)
  const r = spawnSync(electronPath, [`--user-data-dir=${join(home, 'electron-data')}`, join(import.meta.dirname, 'css-probe-main.cjs'), join(OUT, 'fixture.html'), join(OUT, 'probe.js'), join(OUT, 'result.json'), join(OUT, 'shot')], { stdio: 'inherit', env: guardAppEnv(env), timeout: 50_000 })
  removeHome(home)
  assert.equal(r.status, 0, 'probe electron failed')
  const result = JSON.parse(readFileSync(join(OUT, 'result.json'), 'utf8')) as Record<string, Record<string, { color: string; font: string }>>
  for (const theme of ['light', 'dark']) {
    for (const c of BUTTONS) {
      const inside = result[theme]![`inside:${c}`]
      const outside = result[theme]![`outside:${c}`]
      assert.ok(inside && outside, `${c} measured in ${theme}`)
      assert.deepEqual(inside, outside, `.${c} inside .ef-wb must match .${c} outside it (${theme})`)
    }
  }
})
