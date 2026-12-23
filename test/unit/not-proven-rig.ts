// The bench of the three "not proven" suites (agents, issues, efforts): the door's real registry with real `handleRun`, where the
// key of slot S is `key-S`, and the sweep that proves which verbs run without it.
import assert from 'node:assert/strict'
import type { VerbResult } from '../../src/daemon/ext-api.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'

type Args = Record<string, unknown>
export interface Gated { name: string; needsProof: boolean | ((args: Args) => boolean); run: (...a: any[]) => Promise<VerbResult> }

export const data = (r: VerbResult): any => r.data
export const codeOf = (r: VerbResult): unknown => (r.isError ? data(r).error : 'ok')

export function doorFor(ns: string, stateOf: (slotId: string) => unknown) {
  const registry = new VerbRegistry({ keys: { verify: (s: string, k?: string) => k === `key-${s}` }, stateOf } as never)
  const run = async (who: string, name: string, args: Args = {}, key?: string): Promise<VerbResult> =>
    ((await registry.handleRun({ ns, name, slotId: who, args, ...(key ? { key } : {}) } as never, undefined as never)) as unknown as { verb: VerbResult }).verb
  const verbs = {
    register: (v: { ns: string }) => registry.register(v.ns, v as never),
    instructions: () => ({ dispose: () => {} }),
  }
  return { registry, run, verbs }
}

/** Refused before the verb: the code, what to do, the log. */
export function assertRefused(r: VerbResult, ns: string, name: string, who: string, logs: string[]): void {
  assert.equal(codeOf(r), 'not-proven', `${name}: ${r.text}`)
  assert.equal(r.isError, true)
  assert.equal(data(r).proven, false, name)
  assert.match(r.text, new RegExp(`${ns}_\\*.*reinicie a guia.*Nada foi feito\\.$`), name)
  assert.ok(logs.some((l) => l.startsWith(`${ns} ${name} recusado a ${who}: sem prova de identidade`)), name)
}

/**
 * Every verb of `defs`, its `run` replaced by a counter: without proof (no key, a wrong one, another slot's) only the names of
 * `free` reach it, marked; with the slot's own key all of them do.
 */
export async function sweep(o: { ns: string; defs: readonly Gated[]; run: ReturnType<typeof doorFor>['run']; logs: string[]; who: string; other: string; free: string[]; proof: string[]; args?: Record<string, Args> }): Promise<void> {
  assert.deepEqual(o.defs.map((d) => d.name).sort(), [...o.free, ...o.proof].sort(), 'a new verb has to be decided here')
  for (const def of o.defs) {
    const real = def.run
    let reached = 0
    def.run = async () => { reached++; return { text: 'feito', data: {} } }
    try {
      for (const key of [undefined, 'wrong', `key-${o.other}`]) {
        o.logs.length = 0
        reached = 0
        const r = await o.run(o.who, def.name, o.args?.[def.name] ?? {}, key)
        if (o.free.includes(def.name)) {
          assert.equal(reached, 1, `${def.name} reads without proof`)
          assert.equal(data(r).proven, false, def.name)
          assert.match(r.text, /sem prova de identidade/, def.name)
        } else {
          assert.equal(reached, 0, `${def.name} ran without proof`)
          assertRefused(r, o.ns, def.name, o.who, o.logs)
        }
      }
      reached = 0
      const r = await o.run(o.who, def.name, o.args?.[def.name] ?? {}, `key-${o.who}`)
      assert.equal(reached, 1, `${def.name} with proof`)
      assert.deepEqual([r.text, data(r).proven], ['feito', undefined], def.name)
    } finally { def.run = real }
  }
}

/** Fails closed: a verb that does not say, or whose rule throws, is refused. */
export async function failsClosed(o: { ns: string; def: Gated; run: ReturnType<typeof doorFor>['run']; logs: string[]; who: string }): Promise<void> {
  const { needsProof, run } = o.def
  let reached = 0
  o.def.run = async () => { reached++; return { text: 'feito', data: {} } }
  try {
    for (const rule of [undefined, 0, null, () => undefined, () => { throw new Error('boom') }]) {
      o.def.needsProof = rule as never
      assertRefused(await o.run(o.who, o.def.name), o.ns, o.def.name, o.who, o.logs)
    }
    assert.equal(reached, 0)
  } finally { o.def.needsProof = needsProof; o.def.run = run }
}
