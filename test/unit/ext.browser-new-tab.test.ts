// "Navegador: nova guia" with an input (an agent's): the tab answered once it is there, or the reason it is not. The opening
// itself is renderer.ts's; here it is of paper, wired as renderer.ts wires it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newTabAct, type OpenedTab } from '../../extensions/browser/agent-acts.ts'
import { manifest, NEW_TAB_COMMAND_ID as ID } from '../../extensions/browser/manifest.ts'
import { withInput } from '../../extensions/command-input.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

function setup(opened: OpenedTab = { tab: 't1', pane: 'web:t1' }) {
  const w = windowOf(manifest)
  const did: unknown[] = []
  const act = newTabAct({ hasDesk: id => id === 'd2', open: async (url, desk) => { did.push(['open', url, desk]); return opened } })
  w.commands.registerCommand(ID, withInput(act, (_source, arg) => { did.push(['gesture', arg]) }))
  return { ...w, did }
}

test('opens and answers the tab: on the desk named, or with none in front', async () => {
  const s = setup()
  assertDeclared(s.info(ID), { desk: 'desk' }, 'house')
  assert.deepEqual(resultOf(await s.agent(ID, { url: 'https://a.test/x', desk: 'd2' })), { tab: 't1', pane: 'web:t1', url: 'https://a.test/x' })
  assert.deepEqual(resultOf(await s.agent(ID, { url: 'a.test' })), { tab: 't1', pane: 'web:t1', url: 'https://a.test' })
  assert.deepEqual(s.did, [['open', 'https://a.test/x', 'd2'], ['open', 'https://a.test', undefined]])
})

test('an address that is not http or https is refused with its reason, and nothing opens', async () => {
  const s = setup()
  assert.match(failureOf(await s.agent(ID, { url: 'file:///C:/x/palavra.html' })), /file: address is not supported here: only http and https/)
  for (const url of ['javascript:palavra', 'data:text/html,palavra', 'about:blank', 'a palavra', 'https://']) {
    const why = failureOf(await s.agent(ID, { url }))
    assert.match(why, /only http and https/, url)
    assert.doesNotMatch(why, /palavra/)
  }
  assert.deepEqual(s.did, [])
})

test('the ceiling, the browser off and a tab that did not open each say so, never the address', async () => {
  for (const [why, says] of [['full', /already has 30 tabs/], ['off', /browser of the tether is off/], ['failed', /could not open/], ['no-desk', /could not be drawn/]] as const) {
    const told = failureOf(await setup({ why }).agent(ID, { url: 'https://a.test/?token=palavra' }))
    assert.match(told, says)
    assert.doesNotMatch(told, /palavra/)
  }
})

test('a desk that does not exist: refused before anything opens, or when it went away meanwhile', async () => {
  const s = setup()
  assert.match(failureOf(await s.agent(ID, { url: 'https://a.test', desk: 'd9' })), /no desk "d9"/)
  assert.deepEqual(s.did, [])
  assert.match(failureOf(await setup({ why: 'no-desk' }).agent(ID, { url: 'https://a.test', desk: 'd2' })), /no desk "d2"/)
})

test('the person\'s gesture, and a caller of the app with `{ url, deskId }`, go their own way', () => {
  const s = setup()
  s.person(ID)
  s.person(ID, { url: 'https://a.test', deskId: 'd9' })
  assert.deepEqual(s.did, [['gesture', undefined], ['gesture', { url: 'https://a.test', deskId: 'd9' }]])
})

test('its input is in no log: tetherd logs the input of a function with a houseEffect only', () => {
  const info = setup().info(ID)
  assert.equal(info.houseEffect, undefined)
  assert.equal(info.secret, undefined)
})
