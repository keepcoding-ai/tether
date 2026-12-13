// Ratchet: every feature answers how it reaches the remote app (extensions/types.ts RemoteUse). The compiler already asks a
// literal pane type for `remote`; this covers manifests built at run time, and the agent engines, which are no pane type:
// an extension whose daemon registers an agent (`api.agents.register(`) declares `contributes.remote` with a 'direct' entry.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest, RemoteUse } from '../../extensions/types.ts'
import { CORE_PANE_LAYOUTS } from '../../app/renderer/core-pane-layouts.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const USES: ReadonlySet<RemoteUse> = new Set<RemoteUse>(['direct', 'chat', 'item', 'pc-only'])
const REGISTERS_AGENT = /\bapi\.agents\.register\(/

/** The daemon sources of an extension: daemon.ts and everything under daemon/. */
function daemonSources(id: string): string[] {
  const dir = join(ROOT, 'extensions', id)
  const out: string[] = []
  if (existsSync(join(dir, 'daemon.ts'))) out.push(readFileSync(join(dir, 'daemon.ts'), 'utf8'))
  const sub = join(dir, 'daemon')
  if (existsSync(sub)) {
    for (const e of readdirSync(sub, { recursive: true, withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.ts')) out.push(readFileSync(join(e.parentPath, e.name), 'utf8'))
    }
  }
  return out
}

/** What is wrong with the remote declarations of these manifests; `engines` are the ids that register an agent. */
export function remoteProblems(list: readonly ExtensionManifest[], engines: ReadonlySet<string>): string[] {
  const problems: string[] = []
  for (const m of list) {
    for (const t of m.contributes?.paneTypes ?? []) {
      const use = (t as { remote?: unknown }).remote
      if (!USES.has(use as RemoteUse)) problems.push(`${m.id}: tipo de guia ${t.id} sem remote válido (${String(use)})`)
    }
    for (const f of m.contributes?.remote ?? []) {
      if (!USES.has(f.use)) problems.push(`${m.id}: recurso remoto ${f.id} com use inválido (${String(f.use)})`)
    }
    if (engines.has(m.id) && !m.contributes?.remote?.some((f) => f.use === 'direct')) {
      problems.push(`${m.id}: motor de agente sem contributes.remote 'direct'`)
    }
  }
  return problems
}

const engines = new Set(manifests.map((m) => m.id).filter((id) => daemonSources(id).some((s) => REGISTERS_AGENT.test(s))))

test('the scan finds the agent engines (a scan that finds none would pass anything)', () => {
  for (const id of ['claude', 'codex', 'soul']) assert.ok(engines.has(id), `${id} não foi achado como motor`)
})

test('every pane type and every agent engine of the catalog declares its remote use', () => {
  assert.deepEqual(remoteProblems(manifests, engines), [])
})

test("the core's own pane types declare their remote use", () => {
  for (const l of CORE_PANE_LAYOUTS) assert.ok(USES.has(l.remote), `${l.id}: sem remote válido`)
})

test('a manifest built at run time without remote is caught', () => {
  const built = {
    id: 'built', version: '0.0.0', displayName: 'Built', hosts: ['renderer'],
    contributes: { paneTypes: [{ id: 'x', idPrefix: 'x:', component: 'x', tabComponent: 'x-tab', optionsOf: (p: { id: string }) => ({ id: p.id, component: 'x' }) }] },
  } as unknown as ExtensionManifest
  assert.equal(remoteProblems([built], new Set()).length, 1)
  const engine: ExtensionManifest = { id: 'eng', version: '0.0.0', displayName: 'Eng', hosts: ['daemon'] }
  assert.deepEqual(remoteProblems([engine], new Set(['eng'])), [`eng: motor de agente sem contributes.remote 'direct'`])
})
