// A desk with no pane (a drawer reopened after its last pane closed) shows the "Nenhum painel aberto" placeholder and no
// terminal is born by itself: a shell exists only by the person's act (the "Terminal rápido" command, the chooser, the "+").
// main.ts cannot be loaded here, so this reads its source: the only way into quickShell is the command's host.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')

function body(name: string): string {
  const start = main.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `${name} exists`)
  const next = main.indexOf('\nfunction ', start + 1)
  return main.slice(start, next < 0 ? undefined : next)
}

describe('mesa sem painéis não abre terminal sozinha', () => {
  test('entrar numa gaveta vazia não chama o terminal rápido', () => {
    assert.doesNotMatch(body('enterSystemDesk'), /quickShell\(/)
  })
  test('só o comando da pessoa chama o terminal rápido', () => {
    const calls = [...main.matchAll(/quickShell\(/g)].length
    // the declaration and the command host entry (`quickShell: () => { void quickShell() }`)
    assert.equal(calls, 2)
  })
  test('nenhum caminho de mesa/gaveta vazia cria slot de shell sozinho', () => {
    const creators = [...main.matchAll(/t: 'create', kind: 'shell'/g)].length
    assert.equal(creators, 1) // inside quickShell only
  })
})
