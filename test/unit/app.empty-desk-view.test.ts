// The placeholder of a desk with no pane: icon, title, the key from the keymap and the "Nova guia" that acts as the "+".
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { EMPTY_DESK_COMMAND, emptyDeskView, setOwnEmptyState } from '../../app/renderer/empty-desk-view.ts'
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

describe('o estado vazio próprio de uma mesa (o de uma extensão)', () => {
  // The agent desk is born (and its empty frame drawn) before the extension sets its own empty state: the desk on screen is
  // drawn again, or it keeps "Nenhum painel aberto".
  test('pôr redesenha a mesa já na tela; tirar volta ao genérico e redesenha de novo', () => {
    const own = new Map<string, () => HTMLElement>()
    const repainted: string[] = []
    const draw = (): HTMLElement => ({}) as HTMLElement
    const dispose = setOwnEmptyState(own, 'm1', draw, id => repainted.push(id))
    assert.equal(own.get('m1'), draw)
    assert.deepEqual(repainted, ['m1'])
    dispose()
    assert.equal(own.has('m1'), false)
    assert.deepEqual(repainted, ['m1', 'm1'])
  })
  test('tirar um que já foi trocado não apaga o novo nem redesenha', () => {
    const own = new Map<string, () => HTMLElement>()
    const repainted: string[] = []
    const first = setOwnEmptyState(own, 'm1', () => ({}) as HTMLElement, id => repainted.push(id))
    const second = (): HTMLElement => ({}) as HTMLElement
    setOwnEmptyState(own, 'm1', second, id => repainted.push(id))
    first()
    assert.equal(own.get('m1'), second)
    assert.equal(repainted.length, 2)
  })
  test('as duas portas (mesa de sistema e mesa de agente) passam pela mesma regra', () => {
    const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')
    assert.equal(main.match(/setOwnEmptyState\(systemDeskEmpty, deskId, draw, repaintEmptyDesk\)/g)?.length, 2)
    assert.doesNotMatch(main, /systemDeskEmpty\.set\(/)
  })
})
