// web-bridge.install with an input (an agent's) and without one: the folder is prepared, no browser opens and no guide shows.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withInput } from '../../extensions/command-input.ts'
import { installAct } from '../../extensions/web-bridge/agent-acts.ts'
import { manifest } from '../../extensions/web-bridge/manifest.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const ID = 'web-bridge.install'
const chrome = { id: 'chrome', name: 'Google Chrome', exe: 'C:/x/chrome.exe', extensionsUrl: 'chrome://extensions' }

function setup(o: { browsers?: unknown[]; fails?: string } = {}) {
  const w = windowOf(manifest)
  const calls: unknown[][] = []
  const boxes: string[] = []
  const invoke = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'browsers') return o.browsers ?? [chrome]
    calls.push([name, ...args])
    return o.fails ? { ok: false, message: o.fails } : { ok: true, dir: 'C:/home/current', extensionId: 'abc', port: 1, browser: chrome, daemon: 'running', before: [] }
  }
  w.commands.registerCommand(ID, withInput(installAct({ invoke } as never), () => { boxes.push('guide') }))
  return { ...w, calls, boxes }
}

test('web-bridge.install: prepares the folder with the browser closed, and says what is left to the person', async () => {
  const s = setup()
  assertDeclared(s.info(ID), undefined, 'house')
  const r = resultOf(await s.agent(ID, { browser: 'chrome' })) as Record<string, string>
  assert.deepEqual([r.folder, r.extension, r.browser], ['C:/home/current', 'abc', 'Google Chrome'])
  assert.match(r.next!, /Load unpacked/)
  assert.deepEqual([s.calls, s.boxes], [[['install', 'chrome', { open: false }]], []])
})

test('web-bridge.install: without an input, the person\'s guide', () => {
  const s = setup()
  s.person(ID)
  assert.deepEqual([s.calls, s.boxes], [[], ['guide']])
})

test('web-bridge.install: an unknown browser, none at all and a failed copy are told', async () => {
  const s = setup()
  assert.match(failureOf(await s.agent(ID, { browser: 'lynx' })), /no browser "lynx"; there is chrome/)
  assert.deepEqual(s.calls, [])
  assert.match(failureOf(await setup({ browsers: [] }).agent(ID, { browser: 'chrome' })), /no browser that takes/)
  assert.match(failureOf(await setup({ fails: 'sem espaço' }).agent(ID, { browser: 'chrome' })), /sem espaço/)
})
