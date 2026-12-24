// Which extensions are on, and what turning one on or off writes: the one rule of every process. It takes the whole
// catalog (extensions/index.manifests.ts), never one host's index, so the answer is the same in all of them: an id of the
// result is known even when a host has no entry for it, and an id the catalog does not have is unknown (an activation
// error, not "off"). Every host activates its own entries by it (app/shared/ext-activation.ts). Pure.
import type { ProductExtensions } from './ext-product.ts'
import type { ExtensionsSettings } from './vscode-configuration-registry.ts'

/** What the rule reads of a manifest. */
export interface ExtensionNode {
  id: string
  requires?: readonly string[]
  /** Offered only when the tether runs from its source (ExtensionManifest.devOnly): off, with no choice, otherwise. */
  devOnly?: true
  /** No longer offered (ExtensionManifest.retired): on only by a choice already written, which can be taken back and never made. */
  retired?: true
  /** May be turned on while the tether runs (ExtensionManifest.live). */
  live?: true
}

/** Where the tether runs: `fromSource` false is a packaged build (app/shared/unpacked-path.ts runsFromSource). Default: from source. */
export interface ExtensionContext {
  fromSource?: boolean
}

/** The person's explicit choices; an id in both lists is off. */
export type ExtensionChoices = Pick<ExtensionsSettings, 'enabled' | 'disabled'>

/** `none`: not in the product's list, off until the person turns it on. */
export type ExtensionLevel = 'builtin' | 'default' | 'companion' | 'none'

export interface ExtensionStatus {
  level: ExtensionLevel
  /** The person's choice; absent without one, and for a builtin or a companion (theirs is kept in the lists, not read). */
  choice?: boolean
  /** What the level and the choice ask for, before the requirements. */
  wanted: boolean
  state: 'on' | 'off' | 'error'
  /** Wanted, but off: the direct requirements that are off. */
  blockedBy?: string[]
  /**
   * Wanted, but cannot activate: `unknown`, requirements the catalog does not have; `cycle`, it depends on itself (`ids` is
   * its own id); `requirement`, direct requirements that are in error. What a companion follows counts as a requirement.
   */
  error?: { kind: 'unknown' | 'cycle' | 'requirement'; ids: string[] }
}

const followedBy = (product: ProductExtensions, id: string): string | undefined =>
  Object.hasOwn(product.companions, id) ? product.companions[id] : undefined

/** The choice written for `id`; an id in both lists is off. */
const choiceOf = (choices: ExtensionChoices, id: string): boolean | undefined => choices.disabled.includes(id) ? false : choices.enabled.includes(id) ? true : undefined

/** A dev-only extension outside a clone of the source, or a retired one the person did not have on: off, with no choice and no requirement pulled on. */
const unavailable = (node: ExtensionNode | undefined, choices: ExtensionChoices, ctx: ExtensionContext): boolean =>
  (node?.devOnly === true && ctx.fromSource === false) || (node?.retired === true && choiceOf(choices, node.id) !== true)

function levelOf(product: ProductExtensions, id: string): ExtensionLevel {
  if (product.builtin.includes(id)) return 'builtin'
  if (followedBy(product, id) !== undefined) return 'companion'
  return product.default.includes(id) ? 'default' : 'none'
}

/** What `node` depends on: its requirements and, for a companion, what it follows. */
function dependencies(product: ProductExtensions, node: ExtensionNode): string[] {
  const followed = followedBy(product, node.id)
  return [...new Set([...(node.requires ?? []), ...(followed === undefined ? [] : [followed])])]
}

/** The known ids reachable from `id` through dependencies; holds `id` itself only when it is in a cycle. */
function reachable(byId: ReadonlyMap<string, ExtensionNode>, product: ProductExtensions, id: string): Set<string> {
  const out = new Set<string>()
  const pending = [id]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const dep of dependencies(product, byId.get(next)!)) if (byId.has(dep) && !out.has(dep)) { out.add(dep); pending.push(dep) }
  }
  return out
}

/** The state of every extension of the catalog, by id. */
export function resolveExtensions(catalog: readonly ExtensionNode[], choices: ExtensionChoices, product: ProductExtensions, ctx: ExtensionContext = {}): Map<string, ExtensionStatus> {
  const byId = new Map(catalog.map(n => [n.id, n]))
  const out = new Map<string, ExtensionStatus>()

  const visit = (node: ExtensionNode): ExtensionStatus => {
    const done = out.get(node.id)
    if (done) return done
    const status = compute(node)
    out.set(node.id, status)
    return status
  }

  const compute = (node: ExtensionNode): ExtensionStatus => {
    const { id } = node
    const level = levelOf(product, id)
    const deps = dependencies(product, node)
    const cyclic = reachable(byId, product, id).has(id)
    const base: Pick<ExtensionStatus, 'level' | 'choice' | 'wanted'> = { level, wanted: true }
    if (unavailable(node, choices, ctx)) return { level, wanted: false, state: 'off' }
    if (level === 'companion') {
      // In a cycle there is nothing to follow; a followed one that is unknown or in error is this one's error too.
      const followed = cyclic ? undefined : byId.get(followedBy(product, id)!)
      if (followed) base.wanted = visit(followed).state !== 'off'
    } else if (level !== 'builtin') {
      const choice = choiceOf(choices, id)
      if (choice !== undefined) base.choice = choice
      base.wanted = choice ?? level === 'default'
    }
    if (!base.wanted) return { ...base, state: 'off' }
    if (cyclic) return { ...base, state: 'error', error: { kind: 'cycle', ids: [id] } }
    const unknown = deps.filter(d => !byId.has(d))
    if (unknown.length) return { ...base, state: 'error', error: { kind: 'unknown', ids: unknown } }
    const inState = (state: ExtensionStatus['state']): string[] => deps.filter(d => visit(byId.get(d)!).state === state)
    const failed = inState('error')
    if (failed.length) return { ...base, state: 'error', error: { kind: 'requirement', ids: failed } }
    const blockedBy = inState('off')
    return blockedBy.length ? { ...base, state: 'off', blockedBy } : { ...base, state: 'on' }
  }

  for (const node of byId.values()) visit(node)
  return out
}

/**
 * The choices after the person turns `id` on or off. On also turns on everything it depends on; builtins and companions
 * on the way take no choice. Off leaves the dependents' choices alone. A choice equal to the default is still written, so
 * it survives a change of level. A builtin, a companion or an unknown id changes nothing (`choices` itself comes back),
 * nor does turning on a dev-only one outside the source or a retired one that is off (turning it off is still written).
 */
export function chooseExtension(catalog: readonly ExtensionNode[], choices: ExtensionChoices, product: ProductExtensions, id: string, on: boolean, ctx: ExtensionContext = {}): ExtensionChoices {
  const byId = new Map(catalog.map(n => [n.id, n]))
  const choosable = (x: string): boolean => { const level = levelOf(product, x); return (level === 'default' || level === 'none') && !unavailable(byId.get(x), choices, ctx) }
  const leavable = (x: string): boolean => { const level = levelOf(product, x); return level === 'default' || level === 'none' }
  if (!byId.has(id) || !(on ? choosable(id) : leavable(id))) return choices
  if (!on) return { enabled: choices.enabled.filter(x => x !== id), disabled: [...new Set([...choices.disabled, id])] }
  const turned = [...new Set([id, ...reachable(byId, product, id)])].filter(choosable)
  return { enabled: [...new Set([...choices.enabled, ...turned])], disabled: choices.disabled.filter(x => !turned.includes(x)) }
}

/**
 * What turning `id` on would turn on besides it, by chooseExtension itself: the ones not wanted now that would be.
 * `refused`: there is an explicit choice against it. A companion is part of what it follows, and is not told apart.
 */
export function turnedOnWith(catalog: readonly ExtensionNode[], choices: ExtensionChoices, product: ProductExtensions, id: string, ctx: ExtensionContext = {}): { id: string; refused: boolean }[] {
  const before = resolveExtensions(catalog, choices, product, ctx)
  const after = resolveExtensions(catalog, chooseExtension(catalog, choices, product, id, true, ctx), product, ctx)
  return [...after].filter(([x, s]) => x !== id && s.level !== 'companion' && s.wanted && !before.get(x)!.wanted)
    .map(([x]) => ({ id: x, refused: before.get(x)!.choice === false }))
}

/**
 * What runs again when `id` is turned on: wanted already, and not on only for what it lacked. The other side of
 * turnedOnWith, which tells the ones whose choice changes.
 */
export function wokenWith(catalog: readonly ExtensionNode[], choices: ExtensionChoices, product: ProductExtensions, id: string, ctx: ExtensionContext = {}): string[] {
  const before = resolveExtensions(catalog, choices, product, ctx)
  const after = resolveExtensions(catalog, chooseExtension(catalog, choices, product, id, true, ctx), product, ctx)
  return [...after].filter(([x, s]) => x !== id && s.state === 'on' && before.get(x)!.wanted && before.get(x)!.state !== 'on').map(([x]) => x)
}

/**
 * What turning `id` on now, over what is `active` (the choices the process runs with), puts on besides what already is; empty
 * when it is on already. Undefined when it has to wait for the next start: `id` or something it brings along is not `live`.
 */
export function liveTurnOn(catalog: readonly ExtensionNode[], active: ExtensionChoices, product: ProductExtensions, id: string, ctx: ExtensionContext = {}): string[] | undefined {
  const live = new Set(catalog.filter(n => n.live).map(n => n.id))
  const before = resolveExtensions(catalog, active, product, ctx)
  const after = resolveExtensions(catalog, chooseExtension(catalog, active, product, id, true, ctx), product, ctx)
  if (!live.has(id) || after.get(id)?.state !== 'on') return undefined
  const ids = [...after].filter(([x, s]) => s.state === 'on' && before.get(x)?.state !== 'on').map(([x]) => x)
  return ids.every(x => live.has(x)) ? ids : undefined
}
