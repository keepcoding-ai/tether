// The placeholder of a desk with no pane: icon, title, the key from the keymap and the "Nova guia" that acts as the "+".
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { EMPTY_DESK_COMMAND, emptyDeskView } from '../../app/renderer/empty-desk-view.ts'
import { shortcutHint } from '../../app/renderer/shortcuts.ts'

describe('mesa sem painéis', () => {
  test('os quatro elementos: ícone, título, atalho e botão', () => {
    const v = emptyDeskView({ isDrawer: false }, 'Ctrl+N')
    assert.deepEqual([v.icon, v.title, v.hint, v.action], ['cards', 'Nenhum painel aberto', 'Ctrl+N', 'Nova guia'])
  })
  test('o ícone é o da mesa: raio na gaveta, o do sistema no Navegador, o da mesa de trabalho nas demais', () => {
    assert.equal(emptyDeskView({ isDrawer: true }, '').icon, 'lightning')
    assert.equal(emptyDeskView({ isDrawer: false, systemIcon: 'globe-simple' }, '').icon, 'globe-simple')
    assert.equal(emptyDeskView({ isDrawer: false }, '').icon, 'cards')
  })
  test('o atalho vem do keymap', () => {
    assert.equal(shortcutHint('pane.new-tab', false), 'Ctrl+N')
  })
  test('o botão roda o comando do "+"', () => {
    const plus = appCommands({ newTab: () => {} } as unknown as CommandHost).find(c => c.id === EMPTY_DESK_COMMAND)
    assert.ok(plus)
    assert.equal(plus.icon, 'plus')
    assert.equal(emptyDeskView({ isDrawer: false }, '').command, 'pane.new-tab')
  })
  test('o dock pinta a vista com o atalho do keymap e o comando do botão', () => {
    const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')
    assert.match(main, /renderEmptyDeskView\(/)
    assert.doesNotMatch(main, /Nenhum painel aberto\./)
  })
})
