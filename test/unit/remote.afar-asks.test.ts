// Everything the app's renderer may ask has one line in the classification of the screen afar (src/remote/afar/, AFAR_ASKS): by
// the house's lines, by the device, never, or still pending. Read from the source: the renderer's own import graph is walked
// from app/renderer/main.ts, and each request, event and method found there must be in a line, so a new one fails here until
// somebody says how a screen afar gets it. What is still pending is printed, by family.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { OBJECT_KEYS } from '../../extensions/for-agents/rules.ts'
import { OBJECT_KEYS_AFAR } from '../../src/remote/afar/house.ts'
import { AFAR_ASKS, askOf } from '../../src/remote/afar/index.ts'
import { OP_CODES } from '../../src/remote/index.ts'
import { PIPE_REACH } from '../../src/remoted/reach.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const IMPORT = /^\s*(?:import|export)\s(?!type\b)[^;'"]*?from\s+'(\.[^']+\.ts)'|import\('(\.[^']+\.ts)'\)|^import\s+'(\.[^']+\.ts)'/gm

/** The renderer's graph: path from the root → text. The probes of the e2e are out of it: no product build has them. */
const files = new Map<string, string>()
const visit = (file: string): void => {
  const at = relative(ROOT, file).replaceAll('\\', '/')
  if (files.has(at) || at.startsWith('test/') || !existsSync(file)) return
  const text = readFileSync(file, 'utf8')
  files.set(at, text)
  for (const m of text.matchAll(IMPORT)) visit(join(dirname(file), (m[1] ?? m[2] ?? m[3])!))
}
visit(join(ROOT, 'app', 'renderer', 'main.ts'))

/** The files that hand a name on (a wrapper with a variable name): what goes through them is named by who calls, checked on the device. */
const WRAPPERS: readonly string[] = [
  'app/renderer/main.ts', 'app/renderer/commands.ts', 'app/renderer/sessions-menu.ts', 'app/renderer/sessions-dialog.ts', 'app/renderer/door/ext-requests.ts', 'app/renderer/door/objects.ts',
  'app/renderer/surface-host.ts', 'extensions/soul/renderer/chat-tab.ts', 'extensions/soul/renderer/chat-pane.ts', 'extensions/soul/renderer/chat-source.ts', 'extensions/soul/chat-protocol.ts',
  'extensions/channels/renderer/local-panes.ts', 'extensions/channels/renderer/channel-pane.ts', 'extensions/channels/renderer/agent-acts.ts', 'extensions/channels/renderer/commands.ts',
  'extensions/computer/pad.ts', 'extensions/for-agents/renderer/direct.ts', 'extensions/for-agents/renderer/direct-source.ts', 'extensions/efforts/renderer.ts', 'extensions/efforts/renderer/client.ts',
  'extensions/efforts/renderer/effort-pane.ts', 'extensions/efforts/renderer/workbench-pane.ts', 'extensions/issues/renderer/client.ts', 'extensions/boards/renderer/client.ts', 'extensions/remote/renderer.ts',
]

const all = [...files.values()].join('\n')
/** The text of a name: a literal, a constant, or a key of a constant object; undefined for a variable. */
function nameOf(arg: string, file: string): string | undefined {
  const lit = /^'([^']+)'/.exec(arg)
  if (lit) return lit[1]
  const near = files.get(file)!
  const alias = (id: string): string => new RegExp(`\\b(\\w+) as ${id}\\b`).exec(near)?.[1] ?? id
  const one = /^([A-Z][A-Z0-9_]*)$/.exec(arg)
  if (one) { const re = new RegExp(`\\b${alias(one[1]!)}(?::[^=\\n]+)? = '([^']+)'`); return (re.exec(near) ?? re.exec(all))?.[1] }
  const key = /^([A-Z][A-Z0-9_]*)\.(\w+)$/.exec(arg)
  if (key) { const re = new RegExp(`\\b${alias(key[1]!)}(?::[^=\\n]+)? = \\{([^}]*)\\}`); const body = (re.exec(near) ?? re.exec(all))?.[1]; return body && new RegExp(`\\b${key[2]}: '([^']+)'`).exec(body)?.[1] }
  return undefined
}

/** What the graph asks of a kind, as keys of the classification, and the calls whose name is a variable outside WRAPPERS. */
function named(call: 'request' | 'onEvent', kind: 'ext' | 'ext-event'): { keys: Set<string>; loose: string[] } {
  const keys = new Set<string>(), loose: string[] = []
  for (const [file, text] of files) {
    for (const m of text.matchAll(new RegExp(`\\.${call}(?:<(?:[^()]|\\([^()]*\\))*?>)?\\(\\s*([^,()\\s]{1,60})`, 'g'))) {
      const arg = m[1]!
      if (arg.startsWith('{') || /^\s*(\/\/|\*)/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index))) continue
      const name = nameOf(arg, file)
      // The core's own half answers under `core`.
      if (name !== undefined) keys.add(`${kind} ${/^extensions\/([^/]+)\//.exec(file)?.[1] ?? 'core'}/${name}`)
      else if (!WRAPPERS.includes(file)) loose.push(`${file}: ${arg}`)
    }
  }
  return { keys, loose }
}

const missing = (keys: Iterable<string>): string[] => [...new Set(keys)].filter((k) => !askOf(k)).sort()

describe('the classification of what the renderer asks, for a screen afar', () => {
  test('the walk sees the renderer whole', () => { assert.ok(files.size > 600, `${files.size} files`) })

  test('every method of window.tether has a line, and no line is of a method that is gone', () => {
    const api = readFileSync(join(ROOT, 'app', 'shared', 'api.ts'), 'utf8')
    const body = api.slice(api.indexOf('export interface TetherApi {'), api.indexOf('declare global'))
    const methods = [...body.matchAll(/^ {2}(\w+)\??[(:]/gm)].map((m) => `api ${m[1]}`)
    assert.ok(methods.length > 100)
    assert.deepEqual(missing(methods), [])
    assert.deepEqual(Object.values(AFAR_ASKS).flatMap((a) => Object.keys(a)).filter((k) => k.startsWith('api ') && !methods.includes(k)), [])
  })

  test('every request of the pipe the renderer sends has a line', () => {
    const sent = new Set<string>()
    for (const text of files.values()) for (const m of text.matchAll(/\bt: '([a-z-]+)'/g)) if (Object.hasOwn(PIPE_REACH, m[1]!)) sent.add(`req ${m[1]}`)
    sent.delete('req ext-request') // its lines are by extension and name
    assert.ok(sent.size > 40)
    assert.deepEqual(missing(sent), [])
  })

  test('every event of the pipe has a line', () => {
    const src = readFileSync(join(ROOT, 'src', 'daemon', 'protocol.ts'), 'utf8')
    const events = [...src.slice(src.indexOf('export type Event ='), src.indexOf('export type DaemonMessage')).matchAll(/^\s*\|\s*\(?\{ t: '([^']+)'/gm)].map((m) => `event ${m[1]}`)
    assert.ok(events.length > 10)
    assert.deepEqual(missing(events.filter((e) => e !== 'event ext-event')), [])
  })

  test('every request to an extension, and every event of one, has a line; a name in a variable only where it is known', () => {
    const asked = named('request', 'ext'), heard = named('onEvent', 'ext-event')
    assert.ok(asked.keys.size > 60 && heard.keys.size > 30)
    assert.deepEqual(missing([...asked.keys, ...heard.keys]), [])
    assert.deepEqual([...asked.loose, ...heard.loose], [], 'a request whose name this test cannot read: name it by a constant, or say it is a wrapper')
  })

  test('the data kept on the desks: every key is said to go or not, and what goes is the closed list', () => {
    assert.deepEqual(missing(Object.values(OBJECT_KEYS).map((k) => `object for-agents/${k}`)), [])
    const goes = Object.keys(AFAR_ASKS.house).filter((k) => k.startsWith('object ') && AFAR_ASKS.house[k]!.by === 'op').map((k) => k.slice('object for-agents/'.length))
    assert.deepEqual(goes.sort(), [...OBJECT_KEYS_AFAR['for-agents']].sort())
  })

  test('each ask is of one family, and what the house answers names lines that exist', () => {
    const seen = new Set<string>()
    for (const asks of Object.values(AFAR_ASKS)) {
      for (const [key, ask] of Object.entries(asks)) {
        assert.equal(seen.has(key), false, `${key} twice`)
        seen.add(key)
        if (ask.by === 'op') for (const line of ask.ops) assert.ok(Object.hasOwn(OP_CODES, line), `${key}: ${line}`)
      }
    }
  })

  test('what is still pending, by family (printed)', (t) => {
    for (const [family, asks] of Object.entries(AFAR_ASKS)) {
      const keys = Object.entries(asks).filter(([, a]) => a.by === 'pending').map(([k]) => k)
      t.diagnostic(`${family}: ${keys.length} pending${keys.length ? `: ${keys.join(', ')}` : ''}`)
    }
  })
})
