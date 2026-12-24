// Whether the hands would find Claude Code (app/main/claude-for-hands.ts): the tether's discovery held to the PATH and
// <home>/.local/bin. Made-up folders and empty files; nothing is run.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { claudeForHands } from '../../app/main/claude-for-hands.ts'
import type { Executor } from '../../src/exec/executor.ts'
import { tempDirs } from './tmp.helpers.ts'

const dirs = tempDirs('tether-claude-for-hands-')
after(() => dirs.cleanup())
const win = process.platform === 'win32'
const put = (dir: string, name: string): void => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), '') }
const envOf = (home: string, ...path: string[]): NodeJS.ProcessEnv => ({ [win ? 'Path' : 'PATH']: path.join(delimiter), USERPROFILE: home, HOME: home, SHELL: '' })

test('on the PATH, and where the installer puts it even off the PATH; it appears without a restart', async () => {
  const home = dirs.make()
  const bin = join(home, 'bin')
  mkdirSync(bin)
  if (win) assert.equal(await claudeForHands(envOf(home, bin)), false)
  put(bin, win ? 'claude.cmd' : 'claude')
  assert.equal(await claudeForHands(envOf(home, bin)), true)
  const other = dirs.make()
  put(join(other, '.local', 'bin'), win ? 'claude.exe' : 'claude')
  assert.equal(await claudeForHands(envOf(other)), true)
})

test('on Windows a script with no extension is not enough, and hides nothing after it', { skip: !win }, async () => {
  const home = dirs.make()
  const [a, b] = [join(home, 'a'), join(home, 'b')]
  put(a, 'claude'); mkdirSync(b)
  assert.equal(await claudeForHands(envOf(home, a, b)), false)
  put(b, 'claude.exe')
  assert.equal(await claudeForHands(envOf(home, a, b)), true)
})

test('what the tether finds outside those folders does not count: the hands does not look there', async () => {
  const home = dirs.make()
  const seen: string[] = []
  const exec = { run: async (op: string) => { seen.push(op); return join(home, 'elsewhere', 'claude.exe') } } as unknown as Executor
  assert.equal(await claudeForHands(envOf(home, join(home, 'bin')), exec), false)
  assert.deepEqual(seen, ['resolveClaude'])
})
