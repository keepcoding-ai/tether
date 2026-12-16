// @ts-check
// The tetherd side. EXTERNAL_PROBE_MARKS: as in main.js.
import { appendFileSync } from 'node:fs'

/** @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherDaemon} TetherDaemon */

if (process.env.EXTERNAL_PROBE_MARKS) appendFileSync(process.env.EXTERNAL_PROBE_MARKS, 'daemon\n')

/** @param {TetherDaemon} api */
export function activate(api) {
  return [api.requests.handle('hello', (/** @type {{ from: string }} */ args) => `olá do tetherd para ${args.from}`)]
}
