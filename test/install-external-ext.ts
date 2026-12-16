// Installs an extension from outside into a test home, as the registry says it is (app/shared/installed-extensions.ts): copies
// its folder to <home>/extensions/<id>/<digest>/ and writes it in installed.json. Never against a real home.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionManifest } from '../extensions/types.ts'
import { digestOf } from '../src/core/extension-install.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, INSTALLED_FORMAT, MANIFEST_FILE, type InstalledEntry, type InstalledRegistry } from '../app/shared/installed-extensions.ts'

export const EXTERNAL_PROBE = join(import.meta.dirname, 'fixtures', 'external-ext')

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

/** `change` edits the entry before it is written (a wrong registry). Answers the entry and the folder the extension is in. */
export function installExternal(home: string, source: string, change: (entry: InstalledEntry) => InstalledEntry = e => e): { entry: InstalledEntry; dir: string } {
  const { id, version, displayName = id, hosts = ['main'], contributes } = JSON.parse(readFileSync(join(source, MANIFEST_FILE), 'utf8')) as ExtensionManifest
  const paneTypes = (contributes?.paneTypes ?? []).map(({ id, idPrefix, component, tabComponent }) => ({ id, idPrefix, component, tabComponent }))
  const names = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(f => statSync(join(source, f)).isFile()).sort()
  const files = Object.fromEntries(names.map(f => [f.replaceAll('\\', '/'), sha256(readFileSync(join(source, f)))]))
  const digest = digestOf(files)
  const base = join(home, EXTENSIONS_DIR)
  const dir = join(base, id, digest)
  mkdirSync(dir, { recursive: true })
  cpSync(source, dir, { recursive: true })
  const path = join(base, INSTALLED_FILE)
  const before = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as InstalledRegistry).extensions : []
  const entry = change({ id, displayName, hosts, paneTypes, version, digest, source, installedAt: '2026-01-01T00:00:00.000Z', files })
  const registry: InstalledRegistry = { v: INSTALLED_FORMAT, extensions: [...before, entry] }
  writeFileSync(path, JSON.stringify(registry, null, 2))
  return { entry, dir }
}
