// The app side. EXTERNAL_PROBE_MARKS (a file path): each import of this file adds a line, so a test sees that it did not happen.
import { appendFileSync } from 'node:fs'

if (process.env.EXTERNAL_PROBE_MARKS) appendFileSync(process.env.EXTERNAL_PROBE_MARKS, 'main\n')

/** @param {any} api TetherMain */
export function activate(api) {
  return [api.ipc().handle('hello', () => 'olá do app')]
}
