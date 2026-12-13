// Ratchet: every command id an extension contributes (contributes.commands and contributes.keybindings) has the shape the
// core demands at run time (ID_SHAPE, app/renderer/commands.ts). Without this, a malformed id passes every test and breaks the
// extension at startup ("command id malformed"). Same shape as the core: imported, never copied.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isCommandId } from '../../app/renderer/commands.ts'

const EXT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'extensions')

test('the checker rejects a camelCase id and accepts a kebab-case one', () => {
  assert.equal(isCommandId('channels.createBroadcast'), false)
  assert.equal(isCommandId('channels.create-broadcast'), true)
})

test('every command and keybinding id of every extension manifest is well formed', async () => {
  const bad: string[] = []
  let seen = 0
  for (const dir of readdirSync(EXT, { withFileTypes: true })) {
    const file = join(EXT, dir.name, 'manifest.ts')
    if (!dir.isDirectory() || !existsSync(file)) continue
    const { manifest } = (await import(pathToFileURL(file).href)) as { manifest: { contributes?: { commands?: { command: string }[]; keybindings?: { command: string }[] } } }
    const c = manifest.contributes
    for (const [kind, list] of [['command', c?.commands], ['keybinding', c?.keybindings]] as const) {
      for (const item of list ?? []) {
        seen++
        if (!isCommandId(item.command)) bad.push(`${dir.name} (${kind}): ${item.command}`)
      }
    }
  }
  assert.ok(seen > 0, 'no command id was read')
  assert.deepEqual(bad, [], `malformed command ids:\n${bad.join('\n')}`)
})
