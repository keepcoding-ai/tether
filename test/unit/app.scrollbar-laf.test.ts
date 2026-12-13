// The thin scrollbar: one generator, the static copy in styles.css equal to it, literal colors for guest pages, and the keeper
// that injects/swaps the sheet (app/main/scrollbar-main.ts wires it to Electron).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ScrollbarKeeper, scrollbarRulesLiteral, scrollbarRulesVars, SCROLLBAR_INK, type ScrollbarTarget } from '../../app/shared/scrollbar-laf.ts'
import { PREVIEW_CSS } from '../../app/renderer/preview-style.ts'

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('styles.css carries exactly the generated vars block', () => {
  assert.ok(read('../../app/renderer/styles.css').includes(scrollbarRulesVars()))
})

test('the markdown preview frame uses the same rules', () => {
  assert.ok(PREVIEW_CSS.includes(scrollbarRulesVars()))
})

test('the literal variant has no var() and differs by scheme', () => {
  const dark = scrollbarRulesLiteral('dark'), light = scrollbarRulesLiteral('light')
  assert.ok(!dark.includes('var('))
  assert.ok(dark.includes(SCROLLBAR_INK.dark) && !dark.includes(SCROLLBAR_INK.light))
  assert.ok(light.includes(SCROLLBAR_INK.light))
  assert.notEqual(dark, light)
  assert.ok(!/color-scheme|scrollbar-color|scrollbar-width/.test(dark))
})

test('the inks follow the tokens', () => {
  const tokens = read('../../app/renderer/tokens.css')
  assert.ok(tokens.includes(`--fg-dim: ${SCROLLBAR_INK.dark}`))
  assert.ok(tokens.includes(`--fg-dim: ${SCROLLBAR_INK.light}`))
})

class Fake implements ScrollbarTarget {
  destroyed = false
  n = 0
  live = new Map<string, string>()
  ls = new Map<string, Set<() => void>>()
  isDestroyed(): boolean { return this.destroyed }
  async insertCSS(css: string, o?: { cssOrigin?: string }): Promise<string> { assert.equal(o?.cssOrigin, 'user'); const k = `k${++this.n}`; this.live.set(k, css); return k }
  async removeInsertedCSS(k: string): Promise<void> { this.live.delete(k) }
  on(e: string, l: () => void): void { (this.ls.get(e) ?? this.ls.set(e, new Set()).get(e)!).add(l) }
  removeListener(e: string, l: () => void): void { this.ls.get(e)?.delete(l) }
  emit(e: string): void { for (const l of [...(this.ls.get(e) ?? [])]) l() }
}
const tick = (): Promise<void> => new Promise(r => setTimeout(r, 5))

test('keeper inserts on each dom-ready and swaps on scheme change', async () => {
  const k = new ScrollbarKeeper('dark'), t = new Fake()
  k.track(t); k.track(t)
  assert.equal(t.ls.get('dom-ready')!.size, 1)
  t.emit('dom-ready'); await tick()
  assert.deepEqual([...t.live.values()], [scrollbarRulesLiteral('dark')])
  k.setScheme('light'); await tick()
  assert.deepEqual([...t.live.values()], [scrollbarRulesLiteral('light')])
  t.live.clear(); t.emit('dom-ready'); await tick() // a new document
  assert.deepEqual([...t.live.values()], [scrollbarRulesLiteral('light')])
})

test('a scheme change before the first load inserts nothing; destroyed targets are dropped', async () => {
  const k = new ScrollbarKeeper('dark'), t = new Fake(), u = new Fake()
  k.track(t); k.track(u)
  k.setScheme('light'); await tick()
  assert.equal(t.live.size, 0)
  t.emit('dom-ready'); await tick()
  assert.deepEqual([...t.live.values()], [scrollbarRulesLiteral('light')])
  assert.equal(k.size, 2)
  t.destroyed = true; t.emit('destroyed')
  u.destroyed = true; k.setScheme('dark')
  assert.equal(k.size, 0)
  assert.equal(t.ls.get('dom-ready')!.size, 0)
})
