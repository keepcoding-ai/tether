// What goes through the launcher in an installed tether: the relaunch, the shortcuts and tether://. Temp folders only: no
// shortcut nor registry of the machine is read or written.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { commandInside, lastingCommand, planShortcut, routeShortcuts, startCommand, type ShortcutLink } from '../../app/main/launcher-links.ts'
import { commandLineFor } from '../../app/main/protocol-association.ts'
import { appExe, LAUNCHER_FLAG, launcherCommand } from '../../src/update/launch-command.ts'
import { writeCurrent } from '../../src/update/layout.ts'

const root = mkdtempSync(join(tmpdir(), 'tether links '))
after(() => rmSync(root, { recursive: true, force: true }))
const exe = (v: string): string => join(root, 'versions', v, appExe())
const elsewhere = join(tmpdir(), 'other', appExe())

describe('launcher links', () => {
  test('an installed tether restarts and is linked through the launcher; any other one through its executable', async () => {
    for (const v of ['0.1.0', '0.2.0']) mkdirSync(join(root, 'versions', v), { recursive: true })
    await writeCurrent(root, { current: '0.2.0', previous: '0.1.0', confirmed: '0.1.0', bad: [] })
    assert.deepEqual(await startCommand(exe('0.2.0'), ['--x']), { exe: exe('0.2.0'), args: [LAUNCHER_FLAG + root, '--x'] })
    assert.deepEqual(await startCommand(elsewhere, ['--x']), { exe: elsewhere, args: ['--x'] })
    // on probation the lasting links stay with the healthy version's launcher
    assert.deepEqual(await lastingCommand(exe('0.2.0')), { root, exe: exe('0.1.0'), args: [LAUNCHER_FLAG + root] })
    await writeCurrent(root, { current: '0.2.0', confirmed: '0.2.0', bad: [] })
    assert.equal((await lastingCommand(exe('0.2.0')))!.exe, exe('0.2.0'))
    assert.equal(await lastingCommand(elsewhere), undefined)
  })

  test('a shortcut of this install is rewritten once, keeping its other arguments; another tether is left', () => {
    const command = launcherCommand(root, '0.2.0')
    const flag = `"${LAUNCHER_FLAG}${root}"`
    assert.deepEqual(planShortcut({ target: exe('0.1.0') }, root, command), { target: command.exe, args: flag, cwd: join(root, 'versions', '0.2.0') })
    assert.equal(planShortcut({ target: exe('0.1.0'), args: `"${LAUNCHER_FLAG}${root}" --mine` }, root, command)!.args, `${flag} --mine`)
    assert.equal(planShortcut({ target: command.exe, args: flag }, root, command), undefined)
    assert.equal(planShortcut({ target: elsewhere }, root, command), undefined)
  })

  test('only the shortcuts that exist are written', () => {
    const written: [string, ShortcutLink][] = []
    routeShortcuts(['menu.lnk', 'absent.lnk', 'other.lnk'], {
      readShortcutLink: path => {
        if (path === 'absent.lnk') throw new Error('ENOENT')
        return { target: path === 'menu.lnk' ? exe('0.1.0') : elsewhere }
      },
      writeShortcutLink: (path, _op, options) => { written.push([path, options]); return true },
    }, root, launcherCommand(root, '0.2.0'), 'app.id', () => {})
    assert.deepEqual(written.map(([p, o]) => [p, o.target]), [['menu.lnk', exe('0.2.0')]])
    assert.equal((written[0]![1] as { appUserModelId?: string }).appUserModelId, 'app.id')
  })

  test('a tether:// command of this install is its own to update', () => {
    const { exe: launcher, args } = launcherCommand(root, '0.1.0')
    assert.equal(commandInside(commandLineFor(launcher, args), root), true)
    assert.equal(commandInside(commandLineFor(exe('0.1.0'), []), root), true)
    assert.equal(commandInside(commandLineFor(elsewhere, [LAUNCHER_FLAG + root]), root), false)
  })
})
