// The issues extension turned off: nothing of it activates. Driven through the real daemon host (src/daemon/ext-host.ts, the
// one tetherd, the CLI and Electron main use) over the real extension entries, on a temp home whose settings do not enable
// `issues` (it is not in the product's list, so it is off until the person turns it on). The contrast runs the same path with
// `issues` enabled, so every assertion of the off case can actually fail. The renderer side goes through the shared
// activation (app/shared/ext-activation.ts), the host's own seam there, with the real renderer entry.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { activateExtensions } from '../../app/shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import * as issuesRenderer from '../../extensions/issues/renderer.ts'
import { issuesReady } from '../../extensions/issues/daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { removeHome, tempHome } from './daemon.helpers.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await removeHome(h) })

/** Wraps the entry of `id` so its `activate` is counted; everything else of the entry stays the real one. */
function spied<A>(list: readonly ExtensionEntry<A>[], id: string, counter: { n: number }): ExtensionEntry<A>[] {
  return list.map(e => e.manifest.id !== id ? e : { ...e, activate: (api: A) => { counter.n++; return e.activate(api) } })
}

/** Counts the timers created while `fn` runs (setTimeout and setInterval), by who asked: the stack's first extensions/ frame. */
async function timersDuring(fn: () => Promise<void> | void): Promise<string[]> {
  const made: string[] = []
  const realTimeout = globalThis.setTimeout
  const realInterval = globalThis.setInterval
  const note = (kind: string): void => { made.push(`${kind} ${(new Error().stack ?? '').split('\n').find(l => l.includes('extensions')) ?? 'fora de extensions/'}`) }
  globalThis.setTimeout = ((...a: Parameters<typeof setTimeout>) => { note('setTimeout'); return realTimeout(...a) }) as typeof setTimeout
  globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => { note('setInterval'); return realInterval(...a) }) as typeof setInterval
  try { await fn() } finally { globalThis.setTimeout = realTimeout; globalThis.setInterval = realInterval }
  return made
}

/** Activates only issues (and what it requires) through the daemon host and fires `onStarted`, as tetherd does once it owns its pipe. */
function runHost(home: string, enabled: string[], counter: { n: number }): DaemonExtensionHost {
  const only = daemonIndex.filter(e => e.manifest.id === 'issues' || e.manifest.id === 'channels')
  const host = new DaemonExtensionHost({ home, log: () => {}, extensions: spied(only, 'issues', counter), enabled })
  host.activate()
  host.emitStarted()
  return host
}

describe('issues extension off, daemon side', () => {
  test('without `issues` in the settings: activate never runs, no <home>/issues, no door, no timer', async () => {
    const home = tempHome(); homes.push(home)
    const counter = { n: 0 }
    let host!: DaemonExtensionHost
    const timers = await timersDuring(async () => { host = runHost(home, [], counter); await new Promise(r => setImmediate(r)) })
    try {
      assert.deepEqual(host.activated.includes('issues'), false, `issues está desligada mas o host a ativou (activated=${JSON.stringify(host.activated)}); confira o nível de issues em app/shared/ext-product.ts`)
      assert.equal(counter.n, 0, `activate de issues rodou ${counter.n}x com a extensão desligada; o host (src/daemon/ext-host.ts, activationOrder) deve deixá-la de fora`)
      assert.equal(existsSync(join(home, 'issues')), false, `${join(home, 'issues')} existe com issues desligada (home: ${JSON.stringify(readdirSync(home))}); quem abriu o registro fora de onStarted?`)
      assert.equal(issuesReady(), undefined, 'issuesReady() devolveu uma porta com issues desligada; só activate() de issues a cria (extensions/issues/daemon.ts)')
      const mine = timers.filter(t => t.includes('extensions/issues') || t.includes('extensions\\issues'))
      assert.deepEqual(mine, [], `issues criou timers durante a ativação desligada: ${JSON.stringify(mine)}`)
    } finally { host.dispose() }
  })

  test('contrast, with `issues` enabled: activate runs, the record opens, the door resolves', async () => {
    const home = tempHome(); homes.push(home)
    const counter = { n: 0 }
    const host = runHost(home, ['issues'], counter)
    try {
      assert.equal(counter.n, 1, `com issues ligada activate devia rodar 1x e rodou ${counter.n}x (activated=${JSON.stringify(host.activated)}, failed=${JSON.stringify(host.failed)}); o teste do caso desligado não provaria nada`)
      const door = issuesReady()
      assert.ok(door, 'issuesReady() é undefined com issues ligada e ativada; activate() deveria ter posto a porta')
      await door
      // The record creates <home>/issues only at the first write (an empty home is only read), so on a fresh home the proof
      // that it opened is the door itself, which resolves after store.ready; the folder stays absent in both cases.
      assert.equal(existsSync(join(home, 'issues')), false, 'a pasta <home>/issues nasceu na abertura de um home vazio; o registro passou a escrever ao abrir, e o caso desligado deve ser relido')
    } finally { host.dispose() }
    assert.equal(issuesReady(), undefined, 'issuesReady() continua com a porta depois do dispose; o toDisposable de activate deve limpá-la')
  })
})

describe('issues extension off, renderer side', () => {
  const states = (enabled: string[]) => resolveExtensions(manifests, { enabled, disabled: [] }, PRODUCT_EXTENSIONS)
  // The whole index.renderer.ts pulls monaco and the DOM (not loadable in node); the entry of issues alone is the same object it lists.
  const only: ExtensionEntry<never>[] = [{ manifest: issuesRenderer.manifest, activate: issuesRenderer.activate as never }]

  test('off: the renderer entry is left out and its activate never runs; on: it runs', () => {
    assert.match(readFileSync(join(import.meta.dirname, '../../extensions/index.renderer.ts'), 'utf8'), /'\.\/issues\/renderer\.ts'/, 'extensions/index.renderer.ts não lista issues/renderer.ts; o teste cobriria uma entrada que o app não usa')
    const off = { n: 0 }
    const rOff = activateExtensions(spied(only, 'issues', off), () => ({}) as never, new DisposableStore(), states([]))
    assert.equal(off.n, 0, `activate de issues no renderer rodou ${off.n}x desligada (active=${JSON.stringify(rOff.active)}); veja activationOrder em app/shared/ext-activation.ts`)
    assert.deepEqual(rOff.disabled.includes('issues'), true, `issues devia constar em disabled: ${JSON.stringify(rOff)}`)
    const on = { n: 0 }
    const store = new DisposableStore()
    try {
      // With the real renderer api absent, the real activate may throw; the host isolates it, and what counts is that it was called.
      const origErr = console.error; console.error = () => {}
      try { activateExtensions(spied(only, 'issues', on), () => ({}) as never, store, states(['issues'])) } finally { console.error = origErr }
    } finally { store.dispose() }
    assert.equal(on.n, 1, `com issues ligada o activate do renderer devia rodar 1x e rodou ${on.n}x; o caso desligado não provaria nada`)
  })
})
