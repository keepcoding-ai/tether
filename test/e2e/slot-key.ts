// The identity of a fake agent, for a test that calls a verb in its name on the pipe: a stand-in that writes its own pane's
// TETHER_SLOT_KEY to a private file of the test's folder and then runs the fake agent, and the reading of that file.
// The key is the bench's own and dies with the pane; nothing here, nor what uses it, prints it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const keyFile = (dir: string, slotId: string): string => join(dir, `who-${slotId}.json`)

/** Writes into `dir` the script that runs `agent` (a .cjs) and tells its key; returns its path, to run in the agent's place. */
export function keyedAgent(dir: string, agent: string): string {
  mkdirSync(dir, { recursive: true })
  const wrap = join(dir, 'keyed-agent.cjs')
  writeFileSync(wrap, `const fs = require('node:fs'), path = require('node:path')\nfs.writeFileSync(path.join(${JSON.stringify(dir)}, 'who-' + process.env.TETHER_SLOT_ID + '.json'), JSON.stringify({ key: process.env.TETHER_SLOT_KEY }))\nrequire(${JSON.stringify(agent)})\n`)
  return wrap
}

/** The key of the slot's last launch; undefined before the first. */
export function slotKeyOf(dir: string, slotId: string): string | undefined {
  const f = keyFile(dir, slotId)
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { key?: string }).key : undefined
}
