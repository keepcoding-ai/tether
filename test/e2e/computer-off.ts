// The computer extension off in a test's private home. While on, the app registers a REAL global Windows shortcut
// (Ctrl+Alt+Esc) on the person's machine, so a test that does not need it turns it off before the app opens and confirms it.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { waitUntil } from '../unit/daemon.helpers.ts'

type Settings = Record<string, unknown> & { extensions?: Record<string, unknown> & { disabled?: string[] } }

/** The home's settings.json, read the way the product reads it; empty when there is none. */
function settingsOf(home: string): Settings {
  const file = join(home, 'settings.json')
  const parsed = parseSettings(existsSync(file) ? readFileSync(file, 'utf8') : '')
  assert.deepEqual(parsed.errors, [], 'settings.json reads')
  return parsed.value as Settings
}

/** Adds `computer` to the disabled extensions and keeps everything else of settings.json. Call before the app opens. */
export function turnComputerOff(home: string): void {
  const now = settingsOf(home)
  const disabled = now.extensions?.disabled ?? []
  if (!disabled.includes('computer')) {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ ...now, extensions: { ...now.extensions, disabled: [...disabled, 'computer'] } }))
  }
  assert.ok(settingsOf(home).extensions?.disabled?.includes('computer'), 'settings.json turns computer off: the app is not opened otherwise')
}

/** The app's log says which extensions its main process turned on (a line per launch): `computer` is in none. */
export async function confirmComputerOff(home: string): Promise<void> {
  const lines = (): string[] => {
    try { return readFileSync(join(home, 'tether-app.log'), 'utf8').split('\n').filter(l => l.includes('extensões (main): ativas')) } catch { return [] }
  }
  await waitUntil(() => lines().length > 0, 20_000, 'the app logged its extensions')
  for (const l of lines()) {
    const ids = /ativas ([^;]*);/.exec(l)?.[1]?.split(',').map(x => x.trim()) ?? []
    assert.ok(ids.includes('browser') && !l.includes('computer'), `computer did not turn on: ${l}`)
  }
  console.log(`computer off: ${lines().at(-1)!.trim()}`)
}
