// The tetherd side. EXTERNAL_PROBE_MARKS: as in main.js.
import { appendFileSync } from 'node:fs'

if (process.env.EXTERNAL_PROBE_MARKS) appendFileSync(process.env.EXTERNAL_PROBE_MARKS, 'daemon\n')

/** @param {any} api TetherDaemon */
export function activate(api) {
  return [api.requests.handle('hello', args => `olá do tetherd para ${args.from}`)]
}
