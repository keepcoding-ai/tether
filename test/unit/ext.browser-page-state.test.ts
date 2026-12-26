// The state of a tab's page as an agent reads it (page-state.ts): from the main frame's events, with the browser's own text and
// code, and never a user name or a password. An isolated being asks through tetherd's registry.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FunctionCall, FunctionOutcome } from '../../app/shared/functions.ts'
import { runCommandFunction } from '../../app/renderer/window-functions.ts'
import { pageStateAct } from '../../extensions/browser/agent-acts.ts'
import { manifest, PAGE_STATE_COMMAND_ID as ID } from '../../extensions/browser/manifest.ts'
import { LoadWatch, pageStateOf, publicUrl, type PageState } from '../../extensions/browser/page-state.ts'
import { withInput } from '../../extensions/command-input.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { Reach } from '../../src/daemon/door/reach.ts'
import { SlotKeys } from '../../src/daemon/door/slot-key.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { FunctionRegistry } from '../../src/daemon/functions/registry.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const tab = { title: 'A', url: 'https://a.test/' }

test('born loading, loaded once the page came and stopped, and loading again at the next address', () => {
  const load = new LoadWatch()
  assert.equal(pageStateOf(tab, load).state, 'loading')
  load.started('https://a.test/'); load.committed('https://a.test/')
  assert.equal(pageStateOf(tab, load).state, 'loading', 'the page came and its parts are still on their way')
  load.stopped()
  assert.deepEqual(pageStateOf(tab, load), { title: 'A', url: 'https://a.test/', state: 'loaded' })
  load.started('https://b.test/')
  assert.deepEqual(pageStateOf(tab, load), { title: 'A', url: 'https://b.test/', state: 'loading' })
})

test('a failure keeps the browser\'s text and code, through its error page, until the next load', () => {
  const load = new LoadWatch()
  load.started('https://nowhere.test/')
  load.failed(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nowhere.test/')
  load.started('chrome-error://chromewebdata/'); load.stopped()
  assert.deepEqual(pageStateOf(tab, load), { title: 'A', url: 'https://nowhere.test/', state: 'failed', error: { text: 'ERR_NAME_NOT_RESOLVED', code: -105 } })
  load.started('https://a.test/'); load.committed('https://a.test/'); load.stopped()
  assert.equal(pageStateOf(tab, load).error, undefined)
})

test('a load given up: replaced by another says nothing; with no page behind it failed, with one the page stays', () => {
  const load = new LoadWatch()
  load.started('https://a.test/file.zip'); load.failed(-3, 'ERR_ABORTED', 'https://a.test/file.zip')
  assert.equal(load.state, 'loading')
  load.stopped()
  assert.deepEqual(pageStateOf(tab, load).error, { text: 'ERR_ABORTED', code: -3 })
  load.started('https://a.test/'); load.committed('https://a.test/'); load.stopped()
  load.started('https://a.test/file.zip'); load.failed(-3, 'ERR_ABORTED', 'https://a.test/file.zip'); load.stopped()
  assert.deepEqual(pageStateOf(tab, load), { title: 'A', url: 'https://a.test/', state: 'loaded' })
})

test('a new tab whose load is given up before any page came failed: the blank page of its birth is no page', () => {
  const early = new LoadWatch()
  early.stopped()
  assert.equal(early.state, 'failed', 'nothing came')
  const load = new LoadWatch()
  load.started('about:blank'); load.committed('about:blank'); load.stopped()
  assert.equal(load.state, 'loaded', 'the blank page was what was asked')
  load.started('http://localhost:9/'); load.failed(-3, 'ERR_ABORTED', 'http://localhost:9/'); load.stopped()
  assert.deepEqual(pageStateOf({ title: '', url: 'about:blank' }, load), { title: '', url: 'http://localhost:9/', state: 'failed', error: { text: 'ERR_ABORTED', code: -3 } })
})

test('an address where nothing listens failed: the proxy\'s 502 comes as an empty page, and a load given up after it has no page to go back to', () => {
  const load = new LoadWatch()
  load.started('https://a.test/'); load.committed('https://a.test/'); load.stopped()
  load.started('http://localhost:9/'); load.committed('http://localhost:9/', 502); load.stopped()
  assert.deepEqual(pageStateOf({ title: '', url: 'http://localhost:9/' }, load), { title: '', url: 'http://localhost:9/', state: 'failed', error: { text: 'HTTP 502: the server of the address was not reached' } })
  load.started('https://a.test/file.zip'); load.stopped()
  assert.equal(load.state, 'failed')
  load.started('https://a.test/gone'); load.committed('https://a.test/gone', 404); load.stopped()
  assert.equal(load.state, 'loaded', 'the site answered: its page is there')
})

test('a page the network filter refused says so, and why; the reason does not reach the next load', () => {
  const load = new LoadWatch()
  load.started('http://localhost:9/'); load.blocked('local-without-ticket'); load.failed(-20, 'ERR_BLOCKED_BY_CLIENT', 'http://localhost:9/'); load.stopped()
  const { state, error } = pageStateOf(tab, load)
  assert.deepEqual([state, error?.code], ['failed', -20])
  assert.match(error!.text, /only with the person's permission/)
  load.started('https://nowhere.test/'); load.failed(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nowhere.test/')
  assert.equal(load.error?.text, 'ERR_NAME_NOT_RESOLVED')
})

test('a page whose process ended failed; a file page tells the file\'s address, never the internal one', () => {
  const load = new LoadWatch()
  load.started('https://a.test/'); load.committed('https://a.test/'); load.stopped()
  assert.equal(pageStateOf({ ...tab, crashed: 'gone' }, load).state, 'failed')
  const file = { title: 'P', url: 'file:///C:/site/p.html', kind: 'file' as const }
  load.started('tether-file://f01/p.html')
  assert.equal(pageStateOf(file, load).url, file.url)
  load.committed('tether-file://f01/p.html'); load.stopped()
  const lost = pageStateOf({ ...file, problem: { kind: 'missing', title: 'Arquivo não encontrado', text: 'C:\\site\\p.html' } }, load)
  assert.deepEqual([lost.state, lost.error], ['failed', { text: 'the file is not there' }])
})

test('no user name and no password: in the address of the tab, of a load that failed, or in a title made of the address', () => {
  assert.equal(publicUrl('https://ana:palavra@a.test/x?q=1'), 'https://a.test/x?q=1')
  assert.equal(publicUrl('https://a.test'), 'https://a.test', 'one with neither is left as it is')
  const load = new LoadWatch()
  load.failed(-106, 'ERR_INTERNET_DISCONNECTED', 'http://ana:palavra@b.test/')
  const s = JSON.stringify([
    pageStateOf({ title: 'http://ana:palavra@b.test/', url: 'https://ana:palavra@a.test/' }, load),
    pageStateOf({ title: 'x', url: 'https://ana:palavra@a.test/' }, { state: 'loaded', url: undefined, error: undefined }),
  ])
  assert.doesNotMatch(s, /palavra|ana/)
})

const LOADED: PageState = { ...tab, state: 'loaded' }
function setup() {
  const w = windowOf(manifest)
  const asked: string[] = []
  w.commands.registerCommand(ID, withInput(pageStateAct(async pane => { asked.push(pane); return pane === 'web:mine' || pane === 'web:hers' ? LOADED : pane === 'web:asleep' ? null : undefined }), () => {}))
  return { ...w, asked }
}

test('answers the state; a pane with no tab and a tab not loaded say so', async () => {
  const s = setup()
  assertDeclared(s.info(ID), { pane: 'pane' }, 'desk')
  assert.match(s.info(ID).description, /call it again/)
  assert.deepEqual(resultOf(await s.agent(ID, { pane: 'web:mine' })), LOADED)
  assert.match(failureOf(await s.agent(ID, { pane: 'web:none' })), /no browser tab in a pane "web:none"/)
  assert.match(failureOf(await s.agent(ID, { pane: 'web:asleep' })), /not loaded/)
})

test('an isolated being: a tab out of its reach answers as an invented id, and is not asked about', async () => {
  const s = setup()
  const reach = new Reach()
  reach.teach('pane', (being, pane) => being === 'being-guest' && pane === 'web:mine')
  const functions = new FunctionRegistry({ verbs: new VerbRegistry({ keys: new SlotKeys(), stateOf: () => undefined, reach }), log: () => {}, reach })
  const ctx = { client: 'app', conn: 1, send: (m: Record<string, unknown>) => { void runCommandFunction(s.registry, m as unknown as FunctionCall).then(r => functions.handleResult({ t: 'function-result', id: 1, ...r }, ctx as never)) } }
  functions.handleOffer({ t: 'functions-offer', id: 1, host: 'window', functions: [s.info(ID)] }, ctx as never)
  const run = (pane: string): Promise<FunctionOutcome> => functions.run(beingFunctionCaller({ id: 'being-guest', name: 'guest' }), `command.${ID}`, { pane })
  assert.ok((await run('web:mine')).ok)
  const [hers, invented] = [await run('web:hers'), await run('web:none')]
  assert.equal(!hers.ok && hers.code, 'unknown-target')
  assert.equal(JSON.stringify(hers).replace('web:hers', 'X'), JSON.stringify(invented).replace('web:none', 'X'))
  assert.deepEqual(s.asked, ['web:mine'])
})
