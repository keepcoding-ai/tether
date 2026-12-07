import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8')
const icons = read('../../app/renderer/icons.ts')
const main = read('../../app/renderer/main.ts')
const pinLook = /pin: \{ off: '([a-z-]+)', on: '([a-z-]+)', set: 'Pôr na faixa de ícones'/.exec(main)

test('the pin action keeps the push-pin glyph, and it is registered', () => {
  assert.ok(pinLook, 'the pin mark look exists in main.ts')
  assert.equal(pinLook![1], 'push-pin')
  assert.equal(pinLook![2], 'push-pin-fill')
  assert.match(icons, /'push-pin': pushPin/)
  assert.match(icons, /'push-pin-fill': pushPinFill/)
})

test('"Não suspender" uses a glyph different from the pin', () => {
  const cmds = appCommands(new Proxy({}, { get: () => () => {} }) as unknown as CommandHost)
  const noSuspend = cmds.filter(c => c.id === 'pane.no-suspend' || c.id === 'pane.allow-suspend')
  assert.equal(noSuspend.length, 2)
  for (const c of noSuspend) {
    assert.notEqual(c.icon, pinLook![1])
    assert.notEqual(c.icon, pinLook![2])
    assert.ok(icons.includes(`'${c.icon}': `), `${c.icon} is registered`)
  }
})
