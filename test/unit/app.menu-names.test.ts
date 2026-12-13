// Accessible names on the menus the person opens from the ≡ and from the Sessões button.
// A menu row takes its name from its content, and its content holds the marks' buttons ("Pôr na faixa de ícones", shown on
// focus) and, for a submenu row, the whole open submenu: the reader said all of it. The row's name is its label; the submenu's
// list is named for the row that opens it. A session row names its group, so "Espiar", "Abrir" and "Encerrar" are read with
// the session they act on. The DOM is only built in the app: this proves the rule and that the code calls it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { menuRowName } from '../../app/renderer/menu-row-name.ts'

const root = join(import.meta.dirname, '..', '..')
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8')
/** The text of the function `name` (from its `function` line to the first closing brace at the same indent). */
function bodyOf(src: string, head: string): string {
  const from = src.indexOf(head)
  assert.ok(from >= 0, `${head} not found`)
  const indent = /^\s*/.exec(src.slice(src.lastIndexOf('\n', from) + 1))![0]
  return src.slice(from, src.indexOf(`\n${indent}}\n`, from))
}

describe('menuRowName', () => {
  test('the label alone', () => {
    assert.equal(menuRowName({ label: 'Nova aba' }), 'Nova aba')
  })
  test('a row that asks for attention says so', () => {
    assert.equal(menuRowName({ label: 'Reiniciar o tetherd…', attention: true }), 'Reiniciar o tetherd…, pede atenção')
  })
})

describe('the rows of the context menu and of the ≡', () => {
  const main = read('app', 'renderer', 'main.ts')
  const rowOf = bodyOf(main, 'const rowOf = (item: MenuEntry, sub: boolean)')
  test('a plain row and a submenu row are named by menuRowName', () => {
    assert.ok((rowOf.match(/menuRowName\(item\)/g) ?? []).length >= 2)
  })
  test('the submenu list is named for its row', () => {
    assert.match(rowOf, /ul\.setAttribute\('aria-label', item\.label\)/)
  })
})

describe('the Sessões menu', () => {
  const src = read('app', 'renderer', 'sessions-menu.ts')
  const row = bodyOf(src, 'function sessionRow(')
  test('each session row is a group named for the session', () => {
    assert.match(row, /row\.setAttribute\('role', 'group'\)/)
    assert.match(row, /row\.setAttribute\('aria-label', r\.name\)/)
  })
})
