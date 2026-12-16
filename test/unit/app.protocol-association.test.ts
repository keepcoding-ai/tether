// The tether:// association with the OS (app/main/protocol-association.ts): reading the registry, comparing commands.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { commandLineFor, describeCommand, parseDefaultValue, readDefaultScript, sameCommand } from '../../app/main/protocol-association.ts'

const EXE = String.raw`D:\atrium\workspace\tether\node_modules\electron\dist\electron.exe`
const MAIN = String.raw`D:\atrium\workspace\tether\app\dist\main.cjs`

describe('tether:// association', () => {
  test('the command line Electron writes', () => {
    assert.equal(commandLineFor(EXE, [MAIN]), `"${EXE}" "${MAIN}" "%1"`)
    assert.equal(commandLineFor(String.raw`C:\T\Tether.exe`, []), String.raw`"C:\T\Tether.exe" "%1"`)
  })

  test('the value read from the registry: accents kept, nothing when missing or empty', () => {
    const command = String.raw`"C:\Users\João\Programação\Tether.exe" "%1"`
    assert.equal(parseDefaultValue(`${command}\r\n`), command)
    assert.equal(parseDefaultValue(''), undefined)
    assert.equal(parseDefaultValue('\r\n'), undefined)
  })

  test('the read asks by the default value, not by its localized name, and answers in UTF-8', () => {
    const script = readDefaultScript(String.raw`HKCU\Software\Classes\tether\shell\open\command`)
    assert.match(script, /'Registry::HKEY_CURRENT_USER\\Software\\Classes\\tether\\shell\\open\\command'/)
    assert.match(script, /OutputEncoding = \[Text\.Encoding\]::UTF8/)
    assert.match(script, /GetValue\(''\)/)
  })

  test('same command whatever the case and separators; another checkout is not', () => {
    const mine = commandLineFor(EXE, [MAIN])
    assert.equal(sameCommand(mine.toUpperCase().replace(/\\/g, '/'), mine), true)
    assert.equal(sameCommand(mine.replace(String.raw`workspace\tether`, String.raw`workspace\tether\.claude\worktrees\links`), mine), false)
    assert.equal(sameCommand(undefined, mine), false)
  })

  test('what the person is shown: the tether folder from sources, the executable when packaged', () => {
    assert.equal(describeCommand(`"${EXE}" "${MAIN}" "%1"`), String.raw`D:\atrium\workspace\tether`)
    assert.equal(describeCommand(String.raw`"C:\T\Tether.exe" "%1"`), String.raw`C:\T\Tether.exe`)
  })
})
