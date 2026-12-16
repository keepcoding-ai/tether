// The "contador" example of the tether-dev skill, read from the .md itself: its manifest passes the same validation the tether
// applies, its files are the ones its hosts name, renderer.js is valid JS, and it really works against a small fake of `ui`
// (the shapes follow references/api/tether-ext.d.ts).
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_FILE } from '../../app/shared/external-ext.ts'
import { manifestProblems } from '../../app/shared/ext-manifest.ts'
import { docExample, writeDocExample, type ExampleFiles } from '../doc-example.ts'

interface FakeEl { tag: string; className: string; textContent: string; children: FakeEl[]; appendChild(c: FakeEl): FakeEl; append(...c: FakeEl[]): void; querySelector(sel: string): FakeEl | null; focus(): void }
interface Entry { id: string; label: string; run(): void }
interface Disposable { dispose(): void }
interface View { element: FakeEl; focus(): void; dispose(): void }
type Activate = (ui: unknown) => Disposable[]

const el = (tag: string): FakeEl => {
  const e: FakeEl = {
    tag, className: '', textContent: '', children: [],
    appendChild: c => { e.children.push(c); return c },
    append: (...c) => { e.children.push(...c) },
    querySelector: sel => (sel === 'button' ? e.children.find(c => c.tag === 'button') ?? null : null),
    focus: () => {},
  }
  return e
}

describe('the contador example of extensao-de-fora.md', () => {
  let dir = ''
  let files: ExampleFiles
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'tether-doc-example-'))
    files = docExample()
    writeDocExample(dir, files)
  })
  after(() => { rmSync(dir, { recursive: true, force: true }) })

  test('the manifest has no problems and its hosts match the files', () => {
    const manifest = JSON.parse(files['manifest.json']) as { hosts: (keyof typeof HOST_FILE)[] }
    assert.deepEqual(manifestProblems(manifest), [])
    assert.deepEqual(manifest.hosts.map(h => HOST_FILE[h]), ['renderer.js'])
  })

  test('renderer.js passes node --check', () => {
    const r = spawnSync(process.execPath, ['--check', join(dir, 'renderer.js')], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  })

  test('renderer.js works: add, show, Zerar, dispose', async () => {
    const mod = await import(pathToFileURL(join(dir, 'renderer.js')).href) as { activate: Activate }
    const values = new Map<string, number>()
    const listeners = new Set<() => void>()
    const commands = new Map<string, () => void>()
    const pads: { id: string; create(host: unknown): View }[] = []
    let bar: { entries(): Entry[]; disposed: boolean; element: FakeEl } | undefined
    const ui = {
      settings: {
        get: (key: string) => values.get(key),
        set: (key: string, v: number) => { values.set(key, v); for (const l of [...listeners]) l() },
        onChange: (_key: string, l: () => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
      },
      kit: {
        actionBar: (o: { menu: string; label: string; entries(): Entry[] }) => {
          const b = { entries: o.entries, disposed: false, element: el('div') }
          bar = b
          return { element: b.element, refresh() {}, changed() {}, dispose: () => { b.disposed = true } }
        },
      },
      commands: { registerCommand: (id: string, run: () => void) => { commands.set(id, run); return { dispose: () => { commands.delete(id) } } } },
      pads: { register: (t: { id: string; create(host: unknown): View }) => { pads.push(t); return { dispose() {} } } },
    }
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { value: { createElement: el }, configurable: true, writable: true })
    try {
      const disposables = mod.activate(ui)
      assert.equal(disposables.length, 2)
      assert.ok(commands.has('contador.add'), 'the command is registered')
      assert.equal(pads[0]?.id, 'contador.pad')

      const view = pads[0]!.create({})
      const out = view.element.children.find(c => c.tag === 'output')!
      assert.equal(out.textContent, '0')
      assert.ok(view.element.children.includes(bar!.element), 'the bar is in the view')
      assert.equal(listeners.size, 1)

      commands.get('contador.add')!()
      assert.equal(out.textContent, '1')
      const rows = bar!.entries()
      assert.deepEqual(rows.map(r => [r.id, r.label]), [['contador.add', 'Somar um'], ['contador.clear', 'Zerar']])
      rows[0]!.run()
      assert.equal(out.textContent, '2')
      rows.find(r => r.label === 'Zerar')!.run()
      assert.equal(out.textContent, '0')
      assert.equal(values.get('total'), 0)

      view.dispose()
      assert.equal(listeners.size, 0, 'dispose stops listening')
      assert.ok(bar!.disposed)
      commands.get('contador.add')!()
      assert.equal(out.textContent, '0', 'a disposed view does not redraw')
    } finally {
      if (saved) Object.defineProperty(globalThis, 'document', saved)
      else delete (globalThis as { document?: unknown }).document
    }
  })
})
