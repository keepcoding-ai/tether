// The manifests of the E2E probes, beside the catalog (index.manifests.ts) only in a build made with
// TETHER_TEST_EXTENSIONS=1; every other build drops them. Only the app's bundled entries (app/renderer/main.ts and
// app/main/main.ts) import this file: tetherd and the CLI run .ts as it is, with no define, and the package has no test/.
// A probe has no level: each E2E turns on the ones it uses (settings.json `extensions.enabled`).
import type { ExtensionManifest } from './types.ts'
import { manifest as agentsProbe } from '../test/e2e/fixtures/agents-probe/manifest.ts'
import { manifest as doorProbe } from '../test/e2e/fixtures/door-probe/manifest.ts'
import { manifest as surfaceProbe } from '../test/e2e/fixtures/surface-probe/manifest.ts'
import { manifest as systemDeskProbe } from '../test/e2e/fixtures/system-desk-probe/manifest.ts'

declare const __TETHER_TEST_EXTENSIONS__: boolean | undefined

export const testManifests: readonly ExtensionManifest[] =
  typeof __TETHER_TEST_EXTENSIONS__ !== 'undefined' && __TETHER_TEST_EXTENSIONS__ ? [agentsProbe, doorProbe, surfaceProbe, systemDeskProbe] : []
