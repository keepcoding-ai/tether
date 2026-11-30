// The product's list of extension levels (app/shared/ext-product.ts) against the real manifests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const extDir = new URL('../../extensions/', import.meta.url)
const manifests = new Map<string, ExtensionManifest>()
for (const dir of readdirSync(extDir)) {
  const file = new URL(`${dir}/manifest.ts`, extDir)
  if (!existsSync(file)) continue
  const { manifest } = await import(file.href) as { manifest: ExtensionManifest }
  manifests.set(manifest.id, manifest)
}

const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
const listed = [...builtin, ...byDefault, ...Object.keys(companions)]
const requiresOf = (id: string): readonly string[] => manifests.get(id)?.requires ?? []

test('every listed id exists, in one group only; only the experimental extensions are left out', () => {
  assert.deepEqual(listed.filter(id => !manifests.has(id)), [])
  assert.equal(new Set(listed).size, listed.length)
  assert.deepEqual([...manifests.keys()].filter(id => !listed.includes(id)).sort(), ['efforts', 'regency'])
})

test('a builtin requires only builtins; a default, only builtins or defaults', () => {
  for (const id of builtin) for (const r of requiresOf(id)) assert.ok(builtin.includes(r), `${id} requer ${r}`)
  for (const id of byDefault) for (const r of requiresOf(id)) assert.ok(builtin.includes(r) || byDefault.includes(r), `${id} requer ${r}`)
})

test('a companion follows a builtin or a default, and requires only builtins, it, or what it requires', () => {
  for (const [id, followed] of Object.entries(companions)) {
    assert.ok(builtin.includes(followed) || byDefault.includes(followed), `${id} segue ${followed}`)
    const on = new Set([...builtin, followed])
    for (const x of on) for (const r of requiresOf(x)) on.add(r) // a Set visits what is added while iterating
    for (const r of requiresOf(id)) assert.ok(on.has(r), `${id} requer ${r}`)
  }
})
