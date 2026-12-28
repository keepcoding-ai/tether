// What each pane type declares in `work` (app/renderer/pane-work.ts). Registering a type needs the DOM and Electron, so the
// declarations are read from the sources with TypeScript's parser. A type is an object literal with both `create` and
// `has`; its name is the layout it spreads, the layout given to `live(...)`, or its literal `id`.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const SKIP = new Set(['node_modules', 'dist', 'vendor'])

const NOTE = 'extensions/note/renderer.ts'
const MAIN = 'app/renderer/main.ts'
/** Types with nothing to lose. A type enters here only after its content was checked. */
const NOTHING_TO_LOSE = [
  `${MAIN} afarPaneLayout`, // the stand-in of a pane that cannot open away from the PC: its title and a sentence
  `${MAIN} extensionsLayout`,
  `${MAIN} t`, // the stand-in of a disabled extension's type
  `${MAIN} terminalLayout`,
  `${NOTE} imagePreviewLayout`,
  `${NOTE} mdPreviewLayout`,
  'extensions/computer/replay-pane.ts REPLAY_LAYOUT',
  'extensions/faults-screen/renderer.ts FAULTS_SCREEN_LAYOUT',
  'extensions/perf-screen/renderer.ts PERF_SCREEN_LAYOUT',
  'extensions/processes/renderer.ts process',
  'extensions/quick-actions/renderer.ts QUICK_ACTIONS_LAYOUT',
  'extensions/remote/renderer.ts DEVICES_LAYOUT',
  'extensions/search/renderer/preview-panel.ts REPLACE_PREVIEW_LAYOUT',
]
/** The only type that may ignore content that can be lost. Nothing else enters here. */
const MAY_LOSE = `${NOTE} htmlPreviewLayout`

interface Declared { name: string; work: string | undefined; none: string | undefined }

function declaredIn(path: string, text: string): Declared[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const out: Declared[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const prop = (name: string): ts.ObjectLiteralElementLike | undefined => node.properties.find(p => p.name?.getText(file) === name)
      if (prop('create') && prop('has')) {
        const spread = node.properties.find(ts.isSpreadAssignment)
        const id = prop('id')
        const call = ts.isCallExpression(node.parent) && node.parent.expression.getText(file) === 'live' ? node.parent.arguments[0] : undefined
        const name = spread?.expression.getText(file) ?? call?.getText(file)
          ?? (id && ts.isPropertyAssignment(id) && ts.isStringLiteral(id.initializer) ? id.initializer.text : '?')
        const work = prop('work')
        const value = work && ts.isPropertyAssignment(work) ? work.initializer : undefined
        const none = value && ts.isObjectLiteralExpression(value)
          ? value.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(file) === 'none')?.initializer
          : undefined
        out.push({ name: `${path} ${name}`, work: work && (value?.getText(file) ?? '?'), none: none && (ts.isStringLiteral(none) ? none.text : '') })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(join(dir, e.name)) } else if (e.name.endsWith('.ts')) yield join(dir, e.name)
  }
}

const types = ['app/renderer', 'extensions'].flatMap(root => [...walk(join(ROOT, root))])
  .flatMap(f => declaredIn(relative(ROOT, f).replaceAll('\\', '/'), readFileSync(f, 'utf8')))

test('the note answers for its content', () => {
  assert.equal(types.find(t => t.name === `${NOTE} noteLayout`)?.work, "'content'")
})

test('every pane type declares what it may lose', () => {
  assert.deepEqual(types.filter(t => t.work === undefined).map(t => t.name), [])
})

test('only the listed types declare nothing to lose, each with its reason', () => {
  const none = types.filter(t => t.work !== undefined && t.work !== "'content'")
  assert.deepEqual(none.map(t => t.name).sort(), [...NOTHING_TO_LOSE, MAY_LOSE].sort())
  for (const t of none) assert.ok(t.none?.trim(), `${t.name}: a written reason`)
})

test('only the HTML preview may ignore content that can be lost, and its reason says so', () => {
  assert.deepEqual(types.filter(t => /exception|may be lost/.test(t.none ?? '')).map(t => t.name), [MAY_LOSE])
})

test('the reading finds each form of declaration, and an unreadable one is not taken for an answer', () => {
  const found = declaredIn('x.ts', `
    live(aLayout, { create, has: f, work: { none: 'r' } })
    reg({ ...B, create() {}, has: f, work: 'content' })
    reg({ id: 'c', create, has: f })
    reg({ id: 'd', create, has: f, work })
    reg({ id: 'e', create, has: f, work: { none: reason } })
    other({ create, work: 'content' })
  `)
  assert.deepEqual(found, [
    { name: 'x.ts aLayout', work: "{ none: 'r' }", none: 'r' },
    { name: 'x.ts B', work: "'content'", none: undefined },
    { name: 'x.ts c', work: undefined, none: undefined },
    { name: 'x.ts d', work: '?', none: undefined },
    { name: 'x.ts e', work: '{ none: reason }', none: '' },
  ])
})
