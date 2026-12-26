// A window with only the commands an extension registers, for the tests of what an agent runs: the manifest's commands and the
// ones registered in code reach the app's own registry, and run through the app's own door (app/renderer/window-functions.ts).
import assert from 'node:assert/strict'
import { commandFromContribution, CommandRegistry, type Command, type RunContext, type RunSource } from '../../app/renderer/commands.ts'
import { commandFunction, runCommandFunction } from '../../app/renderer/window-functions.ts'
import type { FunctionInfo, FunctionResult } from '../../app/shared/functions.ts'
import { PERSONS_POWER } from '../../extensions/command-input.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { unknownShape, validateInput } from '../../src/daemon/functions/validate.ts'

/** Fields whose name says they hold the id of an owned thing: each must be in `targets`. */
const NAMES_AN_OWNED_THING = /^(pane|desk|channel|issue|agent|voter|to|after|joinChannel|browserFor)s?$/

export function windowOf(manifest: ExtensionManifest) {
  const registry = new CommandRegistry(() => ({ pane: false, desks: 1, drawerOpen: false, focus: 'none' }))
  const declared = new Map((manifest.contributes?.commands ?? []).map(c => [c.command, c]))
  const dispose = (): void => {}
  const commands = {
    registerCommand: (id: string, run: (source?: RunSource, arg?: unknown, ctx?: RunContext) => unknown) => {
      const c = declared.get(id)
      assert.ok(c, `${id} is in the manifest`)
      registry.register(commandFromContribution(c, run))
      return { dispose }
    },
    register: (...list: Command[]) => { registry.register(...list); return { dispose } },
    ids: () => registry.all().map(c => c.id),
    run: (id: string, arg?: unknown, ctx?: RunContext) => registry.get(id)?.run('menu', arg, ctx),
  }
  return {
    commands, registry,
    info: (id: string): FunctionInfo => commandFunction(registry.get(id)!),
    /** An agent runs it, in the call `c`: the input is checked as tetherd does, then the window runs the command. */
    agent: async (id: string, input: Record<string, unknown>, settleMs = 5_000): Promise<FunctionResult> => {
      const c = registry.get(id)
      assert.ok(c, `${id} is registered`)
      assert.deepEqual(validateInput(commandFunction(c).input, input), [], `the input of ${id} is the one it declares`)
      return runCommandFunction(registry, { call: 'c', id: `command.${id}`, input }, settleMs)
    },
    /** The person runs it, from the palette or (with an argument) from a menu. */
    person: (id: string, arg?: unknown): unknown => registry.get(id)!.run(arg === undefined ? 'palette' : 'menu', arg),
  }
}

/** What the agent's run answered, which must have been done and told. */
export function resultOf(r: FunctionResult): unknown {
  assert.ok(r.ok, r.ok ? '' : r.message)
  const output = r.output as { outcome: string; result?: unknown }
  assert.equal(output.outcome, 'ran')
  return output.result
}

export function failureOf(r: FunctionResult): string {
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.code, 'failed')
  return r.ok ? '' : r.message
}

/** A command that acts with the person's power over something shared is of the house, its targets kept. */
export function assertPersonsActsAreOfTheHouse(infos: readonly FunctionInfo[]): void {
  for (const i of infos) if (i.description.includes(PERSONS_POWER)) assert.equal(i.scope, 'house', `${i.id} acts with the person's power`)
}

/** A declaration tetherd takes, that says when to use it and leaves no field of an owned thing out of `targets`. */
export function assertDeclared(info: FunctionInfo, targets: Readonly<Record<string, string>> | undefined, scope: 'desk' | 'house' | 'person'): void {
  assert.equal(unknownShape(info.input), undefined, info.id)
  assert.equal(info.undeclaredInput, undefined, info.id)
  assert.match(info.description, /^[A-Z][^"]*\buse it\b|^Use it /i, info.id)
  assert.deepEqual(info.targets, targets, info.id)
  assert.equal(info.scope, scope, info.id)
  assertPersonsActsAreOfTheHouse([info])
  for (const field of Object.keys(info.input.properties ?? {})) {
    if (NAMES_AN_OWNED_THING.test(field)) assert.ok(info.targets?.[field], `${info.id}: "${field}" names an owned thing and is in no target`)
  }
}
