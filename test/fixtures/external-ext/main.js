// @ts-check
// The app side. EXTERNAL_PROBE_MARKS (a file path): each import of this file adds a line, so a test sees that it did not happen.
import { appendFileSync } from 'node:fs'

/**
 * @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherMain} TetherMain
 * @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').MainIpc<{ invoke: { hello(): string } }>} Ipc
 */

if (process.env.EXTERNAL_PROBE_MARKS) appendFileSync(process.env.EXTERNAL_PROBE_MARKS, 'main\n')

/** @param {TetherMain} api */
export function activate(api) {
  /** @type {Ipc} */
  const ipc = api.ipc()
  return [ipc.handle('hello', () => 'olá do app')]
}
