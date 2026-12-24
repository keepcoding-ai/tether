// Which extensions are on and what a choice writes (app/shared/ext-state.ts), over small catalogs and the real one.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chooseExtension, resolveExtensions, turnedOnWith, wokenWith, type ExtensionChoices, type ExtensionNode } from '../../app/shared/ext-state.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../../app/shared/ext-product.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { HOSTS } from '../../extensions/types.ts'

const node = (id: string, ...requires: string[]): ExtensionNode => ({ id, requires })
const choices = (enabled: string[] = [], disabled: string[] = []): ExtensionChoices => ({ enabled, disabled })
const product = (p: Partial<ProductExtensions> = {}): ProductExtensions => ({ builtin: [], default: [], companions: {}, ...p })

describe('resolveExtensions', () => {
  const list = product({ builtin: ['core'], default: ['def'], companions: { comp: 'def' } })
  const catalog = [node('comp', 'def'), node('core'), node('def'), node('exp')]
  const at = (id: string, c: ExtensionChoices) => resolveExtensions(catalog, c, list).get(id)

  test('no choice: builtin and default are on, the companion follows, anything else is off', () => {
    assert.deepEqual(Object.fromEntries(resolveExtensions(catalog, choices(), list)), {
      core: { level: 'builtin', wanted: true, state: 'on' },
      def: { level: 'default', wanted: true, state: 'on' },
      comp: { level: 'companion', wanted: true, state: 'on' },
      exp: { level: 'none', wanted: false, state: 'off' },
    })
  })

  test('a choice wins over the level; in both lists, disabled wins', () => {
    assert.deepEqual(at('exp', choices(['exp'])), { level: 'none', choice: true, wanted: true, state: 'on' })
    assert.deepEqual(at('def', choices([], ['def'])), { level: 'default', choice: false, wanted: false, state: 'off' })
    assert.deepEqual(at('def', choices(['def'])), { level: 'default', choice: true, wanted: true, state: 'on' })
    for (const id of ['exp', 'def']) assert.equal(at(id, choices([id], [id]))?.choice, false)
  })

  test('a builtin and a companion ignore old choices', () => {
    assert.deepEqual(at('core', choices([], ['core'])), { level: 'builtin', wanted: true, state: 'on' })
    assert.deepEqual(at('comp', choices([], ['comp'])), { level: 'companion', wanted: true, state: 'on' })
    assert.deepEqual(at('comp', choices(['comp'], ['def'])), { level: 'companion', wanted: false, state: 'off' })
  })

  test('a companion follows the effective state of the other, not its choice', () => {
    const r = resolveExtensions([node('comp'), node('f', 'x'), node('x')], choices(['f']), product({ companions: { comp: 'f' } }))
    assert.deepEqual(r.get('f'), { level: 'none', choice: true, wanted: true, state: 'off', blockedBy: ['x'] })
    assert.deepEqual(r.get('comp'), { level: 'companion', wanted: false, state: 'off' })
  })

  test('a change of level moves only who has no choice; a choice a builtin ignores comes back with the level', () => {
    const state = (c: ExtensionChoices, p: ProductExtensions) => resolveExtensions([node('a')], c, p).get('a')?.state
    const levels = [product(), product({ default: ['a'] }), product({ builtin: ['a'] })]
    assert.deepEqual(levels.map(p => state(choices(), p)), ['off', 'on', 'on'])
    assert.deepEqual(levels.map(p => state(choices(['a']), p)), ['on', 'on', 'on'])
    assert.deepEqual(levels.map(p => state(choices([], ['a']), p)), ['off', 'off', 'on'])
  })

  test('A -> B -> C off: both are off, each names what it lacks, and their choices stay; C on brings them back', () => {
    const abc = [node('a', 'b'), node('b', 'c'), node('c')]
    const c = choices(['a', 'b'], ['c'])
    const r = resolveExtensions(abc, c, product())
    assert.deepEqual(r.get('a'), { level: 'none', choice: true, wanted: true, state: 'off', blockedBy: ['b'] })
    assert.deepEqual(r.get('b'), { level: 'none', choice: true, wanted: true, state: 'off', blockedBy: ['c'] })
    assert.deepEqual(c, choices(['a', 'b'], ['c']))
    assert.deepEqual([...resolveExtensions(abc, choices(['a', 'b', 'c']), product()).values()].map(s => s.state), ['on', 'on', 'on'])
  })

  test('a requirement with no entry in a host is known; one the catalog does not have is an error', () => {
    // The host has entries for `a` and `c` only; the result still carries `b`, and why `a` is off.
    const abc = [node('a', 'b'), node('b', 'c'), node('c'), node('z', 'nowhere')]
    const hostEntries = ['a', 'c', 'z']
    const r = resolveExtensions(abc, choices(['z']), product({ default: ['a', 'b'] }))
    assert.ok(!hostEntries.includes('b') && r.has('b'))
    assert.deepEqual([r.get('a')?.state, r.get('a')?.blockedBy], ['off', ['b']])
    assert.ok(!r.has('nowhere'))
    assert.deepEqual(r.get('z'), { level: 'none', choice: true, wanted: true, state: 'error', error: { kind: 'unknown', ids: ['nowhere'] } })
  })

  test('unknown and cyclic requirements are errors, even beside one that is off, and reach the dependents', () => {
    const r = resolveExtensions(
      [node('d', 'a'), node('a', 'b'), node('b', 'a'), node('u', 'off', 'zz'), node('v', 'u', 'off'), node('off'), node('self', 'self')],
      choices([], ['b']), product({ default: ['a', 'b', 'd', 'u', 'v', 'self'] }))
    assert.deepEqual(r.get('a')?.error, { kind: 'cycle', ids: ['a'] }) // also with the other end turned off
    assert.equal(r.get('b')?.state, 'off')
    assert.deepEqual(r.get('self')?.error, { kind: 'cycle', ids: ['self'] })
    assert.deepEqual(r.get('d')?.error, { kind: 'requirement', ids: ['a'] })
    assert.deepEqual(r.get('u')?.error, { kind: 'unknown', ids: ['zz'] })
    assert.deepEqual(r.get('v')?.error, { kind: 'requirement', ids: ['u'] })
  })

  test('a companion whose followed one is unknown, in error or in a cycle with it is an error', () => {
    const r = resolveExtensions([node('c1'), node('c2'), node('bad', 'zz'), node('c3'), node('f', 'c3')], choices(['bad', 'f']),
      product({ companions: { c1: 'zz', c2: 'bad', c3: 'f' } }))
    assert.deepEqual(['c1', 'c2', 'c3', 'f'].map(id => r.get(id)?.error?.kind), ['unknown', 'requirement', 'cycle', 'cycle'])
  })

  test('an id named like an object member is no companion', () => {
    assert.equal(resolveExtensions([node('constructor')], choices(), product()).get('constructor')?.level, 'none')
  })
})

describe('chooseExtension', () => {
  const list = product({ builtin: ['core'], default: ['def'], companions: { comp: 'def' } })
  const catalog = [node('top', 'mid', 'core'), node('mid', 'def'), node('def'), node('core'), node('comp', 'def')]

  test('on: with all it requires, out of disabled, past the builtins; the result is on', () => {
    const c = chooseExtension(catalog, choices(['other'], ['def', 'top', 'kept']), list, 'top', true)
    assert.deepEqual([[...c.enabled].sort(), c.disabled], [['def', 'mid', 'other', 'top'], ['kept']])
    assert.equal(resolveExtensions(catalog, c, list).get('top')?.state, 'on')
  })

  test('on: a required companion takes no choice, but what it follows does', () => {
    const c = chooseExtension([...catalog, node('x', 'comp')], choices([], ['def']), list, 'x', true)
    assert.deepEqual([[...c.enabled].sort(), c.disabled], [['def', 'x'], []])
  })

  test('off: only itself; the dependents keep their choices and are blocked', () => {
    const c = chooseExtension(catalog, choices(['top', 'mid', 'def']), list, 'def', false)
    assert.deepEqual(c, choices(['top', 'mid'], ['def']))
    assert.deepEqual(resolveExtensions(catalog, c, list).get('mid')?.blockedBy, ['def'])
  })

  test('a choice equal to the default is written, repeating one changes nothing, and a conflict is resolved', () => {
    const on = chooseExtension(catalog, choices(), list, 'def', true)
    assert.deepEqual(on, choices(['def']))
    assert.deepEqual(chooseExtension(catalog, on, list, 'def', true), on)
    assert.deepEqual(chooseExtension(catalog, choices(), list, 'mid', false), choices([], ['mid']))
    assert.deepEqual(chooseExtension(catalog, choices(['def'], ['def']), list, 'def', true), choices(['def']))
    assert.deepEqual(chooseExtension(catalog, choices(['def'], ['def']), list, 'def', false), choices([], ['def']))
  })

  test('a builtin, a companion or an unknown id changes nothing', () => {
    const c = choices(['comp'], ['core'])
    for (const id of ['core', 'comp', 'nowhere']) for (const on of [true, false]) assert.equal(chooseExtension(catalog, c, list, id, on), c)
  })

  test('unknown and cyclic requirements: only known ids are written, and it ends', () => {
    const c = chooseExtension([node('a', 'b', 'zz'), node('b', 'a')], choices(), product(), 'a', true)
    assert.deepEqual([...c.enabled].sort(), ['a', 'b'])
  })
})

describe('turnedOnWith', () => {
  const list = product({ builtin: ['core'], default: ['def'], companions: { comp: 'def' } })
  const catalog = [node('top', 'mid', 'core', 'nowhere'), node('mid', 'def'), node('def'), node('core'), node('comp', 'def')]

  test('only what was not wanted and would be, however deep; a companion, a builtin and an unknown one are not told', () => {
    assert.deepEqual(turnedOnWith(catalog, choices([], ['def']), list, 'top'), [{ id: 'def', refused: true }, { id: 'mid', refused: false }])
    assert.deepEqual(turnedOnWith(catalog, choices(), list, 'top'), [{ id: 'mid', refused: false }])
    assert.deepEqual(turnedOnWith(catalog, choices(['mid']), list, 'top'), [])
  })
})

describe('wokenWith', () => {
  const catalog = [node('far', 'base'), node('deep', 'far'), node('both', 'base', 'other'), node('base'), node('other')]
  const woken = (c: ExtensionChoices, id = 'base') => wokenWith(catalog, c, product(), id).sort()

  test('what is wanted and was stopped for lack of it, however deep', () => {
    assert.deepEqual(woken(choices(['far'])), ['far'])
    assert.deepEqual(woken(choices(['far', 'deep'])), ['deep', 'far'])
  })

  test('not what still lacks something else, what the person has off, nor what is on already', () => {
    assert.deepEqual(woken(choices(['both'])), [])
    assert.deepEqual(woken(choices(['both', 'other'])), ['both'])
    assert.deepEqual(woken(choices([], ['far'])), [])
    assert.deepEqual(woken(choices(['deep'])), [], 'what it needs is off by itself')
    assert.deepEqual(woken(choices(['base', 'far'])), [])
  })

  test('also by what goes on with it; what goes on with it is not woken', () => {
    assert.deepEqual(woken(choices(['both', 'other']), 'far'), ['both'])
    assert.deepEqual(turnedOnWith(catalog, choices(['both', 'other']), product(), 'far').map(x => x.id), ['base'])
  })

  test('an id that takes no choice wakes nothing', () => {
    assert.deepEqual(woken(choices(['far']), 'nowhere'), [])
    assert.deepEqual(wokenWith([node('core', 'x'), node('far', 'core')], choices(['far']), product({ builtin: ['core'] }), 'core'), [])
  })
})

describe('a retired extension', () => {
  const catalog: ExtensionNode[] = [{ id: 'old', retired: true }, node('puller', 'old'), node('x')]
  const at = (c: ExtensionChoices) => resolveExtensions(catalog, c, product()).get('old')

  test('without a choice, or refused, it is off; with the choice already written it stays on', () => {
    assert.deepEqual(at(choices()), { level: 'none', wanted: false, state: 'off' })
    assert.equal(at(choices([], ['old']))?.state, 'off')
    assert.equal(at(choices(['old'], ['old']))?.state, 'off', 'in both lists: off')
    assert.deepEqual(at(choices(['old'])), { level: 'none', choice: true, wanted: true, state: 'on' })
  })

  test('it cannot be turned on, by itself or pulled by another; turning it off is written and is for good', () => {
    for (const c of [choices(), choices([], ['old'])]) assert.equal(chooseExtension(catalog, c, product(), 'old', true), c)
    const pulled = chooseExtension(catalog, choices(), product(), 'puller', true)
    assert.deepEqual(pulled, choices(['puller']))
    assert.deepEqual(resolveExtensions(catalog, pulled, product()).get('puller')?.blockedBy, ['old'])
    assert.deepEqual(turnedOnWith(catalog, choices(), product(), 'puller'), [])
    const off = chooseExtension(catalog, choices(['old', 'x']), product(), 'old', false)
    assert.deepEqual(off, choices(['x'], ['old']))
    assert.equal(chooseExtension(catalog, off, product(), 'old', true), off)
  })

  test('claude-soul is the retired one of the product', () => {
    assert.deepEqual(manifests.filter(m => m.retired).map(m => m.id), ['claude-soul'])
    const none = choices()
    assert.equal(chooseExtension(manifests, none, PRODUCT_EXTENSIONS, 'claude-soul', true), none)
    assert.equal(resolveExtensions(manifests, choices(['claude-soul']), PRODUCT_EXTENSIONS).get('claude-soul')?.state, 'on')
  })
})

describe('the real catalog', () => {
  test('no choice: everything listed is on; the off-by-default and experimental ones are off, claude-soul among them', () => {
    const r = resolveExtensions(manifests, choices(), PRODUCT_EXTENSIONS)
    assert.deepEqual([...r].filter(([, s]) => s.state !== 'on').map(([id, s]) => [id, s.state]).sort(), [['aider', 'off'], ['boards', 'off'], ['claude-soul', 'off'], ['codewhale', 'off'], ['conductor-hands', 'off'], ['conductor-soul', 'off'], ['crush', 'off'], ['efforts', 'off'], ['grok', 'off'], ['hands', 'off'], ['hermes', 'off'], ['issues', 'off'], ['omp', 'off'], ['openclaude', 'off'], ['openclaw', 'off'], ['opencode', 'off'], ['qwen', 'off'], ['regency', 'off'], ['soul', 'off'], ['tether-dev', 'off']])
  })

  test('the answer does not depend on the host: each one finds its extensions in it, whatever the order of the catalog', () => {
    const c = choices(['regency', 'efforts'], ['channels', 'for-agents', 'note'])
    const r = resolveExtensions(manifests, c, PRODUCT_EXTENSIONS)
    for (const host of HOSTS) {
      const own = manifests.filter(m => m.hosts.includes(host))
      // Each host starts the catalog with its own extensions, as if it walked its index first.
      const asHost = resolveExtensions([...own, ...manifests.filter(m => !own.includes(m))], c, PRODUCT_EXTENSIONS)
      for (const m of manifests) assert.deepEqual(asHost.get(m.id), r.get(m.id), `${host}: ${m.id}`)
    }
    for (const id of ['regency', 'efforts']) assert.deepEqual([r.get(id)?.state, r.get(id)?.blockedBy], ['off', ['channels']])
    for (const id of Object.keys(PRODUCT_EXTENSIONS.companions)) assert.equal(r.get(id)?.state, 'off', id)
    assert.equal(r.get('note')?.state, 'on')
  })

  test('the choice knows the renderer-only extensions: two of them change, the builtin one does not', () => {
    const c = choices()
    for (const id of ['frame-pads', 'processes']) {
      assert.deepEqual(chooseExtension(manifests, c, PRODUCT_EXTENSIONS, id, false), choices([], [id]))
      assert.deepEqual(chooseExtension(manifests, choices([], [id]), PRODUCT_EXTENSIONS, id, true), choices([id]))
    }
    for (const on of [true, false]) assert.equal(chooseExtension(manifests, c, PRODUCT_EXTENSIONS, 'settings-screen', on), c)
  })
})
