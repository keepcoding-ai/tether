// The launcher's invocation: the command the shortcut, tether://, the relaunch and apply use, what the flag is accepted to
// mean, the environment the opened version gets, and the flag the build's banner looks for.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, test } from 'node:test'
import { appExe, LAUNCHER_FLAG, launcherCommand, launcherRequest } from '../../src/update/launch-command.ts'
import { cleanLaunchEnv } from '../../src/update/launcher-run.ts'
import { writeCurrent } from '../../src/update/layout.ts'

const root = mkdtempSync(join(tmpdir(), 'tether-command-'))
after(() => rmSync(root, { recursive: true, force: true }))

test('the launcher is the version executable with the flag, accepted only for the install it is in', async () => {
  mkdirSync(join(root, 'versions', '0.1.0'), { recursive: true })
  await writeCurrent(root, { current: '0.1.0', bad: [] })
  const exe = join(root, 'versions', '0.1.0', appExe())
  assert.deepEqual(launcherCommand(root, '0.1.0', ['tether://x']), { exe, args: [LAUNCHER_FLAG + root, 'tether://x'] })
  assert.throws(() => launcherCommand(root, '../x'))
  assert.deepEqual(await launcherRequest([exe, LAUNCHER_FLAG + root, '--relaunched-from=7', 'tether://x'], exe), { root, args: ['--relaunched-from=7', 'tether://x'] })
  assert.equal(await launcherRequest([exe, 'tether://x'], exe), undefined)
  const other = join(root, 'elsewhere')
  assert.deepEqual(await launcherRequest([exe, LAUNCHER_FLAG + other], exe), { refused: other })
  assert.deepEqual(await launcherRequest([exe, LAUNCHER_FLAG + root], join(other, appExe())), { refused: root })
})

test('the opened version inherits no node, hands or PATH entry of a version folder', () => {
  const inside = join(root, 'versions', '0.1.0', 'resources', 'node')
  const env = cleanLaunchEnv({
    Path: [inside, join(root, 'keep')].join(delimiter), TETHER_NODE: join(inside, 'node.exe'), TETHER_HANDS_BUNDLED: join(inside, 'hands.exe'),
    TETHER_HOME: root, ELECTRON_RUN_AS_NODE: '1',
  }, root)
  assert.deepEqual(env, { Path: join(root, 'keep'), TETHER_HOME: root })
  assert.deepEqual(cleanLaunchEnv({ TETHER_NODE: join(root, 'mine', 'node.exe') }, root), { TETHER_NODE: join(root, 'mine', 'node.exe') })
})

test('main.cjs loads the launcher bundle for the same flag', () => {
  const build = readFileSync(join(import.meta.dirname, '../../app/build.mjs'), 'utf8')
  assert.ok(build.includes(`a.startsWith('${LAUNCHER_FLAG}')`))
  assert.ok(build.includes("outfile: join(out, 'launcher.cjs')"))
})
