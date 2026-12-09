// Builds the macOS computer use executor: executor-mac/main.swift -> executor-mac/build/tether-computer-executor.
// `npm run computer:mac:build`. In dev the daemon also builds it on first use when it is missing or older than the source;
// a packaged app must ship it prebuilt (it lands in app.asar.unpacked with the rest of extensions/**).
import { join } from 'node:path'
import { buildMacExecutor } from '../executor-launcher.ts'
import { MAC_EXECUTOR_BINARY, MAC_EXECUTOR_SOURCE } from '../executor-host.ts'

if (process.platform !== 'darwin') {
  console.error('o executor do macOS só compila no macOS')
  process.exit(1)
}
const dir = join(import.meta.dirname, '..')
const started = Date.now()
await buildMacExecutor(join(dir, MAC_EXECUTOR_SOURCE), join(dir, MAC_EXECUTOR_BINARY))
console.log(`executor do macOS compilado em ${join(dir, MAC_EXECUTOR_BINARY)} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
