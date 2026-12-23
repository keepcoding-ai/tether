// The window "Pasta da issue" (renderer/issue-folder.ts) over the fake DOM: the list (issue.md first, then the attachments in the tab's
// order), what choosing a row does, the buttons, Esc, the keyboard, following the list, and that nothing stays after it closes.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { doc, FNode } from './issues-pane-rig.ts'
import type { IssueAttachment } from '../../extensions/issues/schema.ts'
import { explorerLabel, folderName, openIssueFolder, type IssueFolder } from '../../extensions/issues/renderer/issue-folder.ts'

interface FDialog { open: boolean; showModal(): void; close(): void; isConnected: boolean }
const body = new FNode('body')
Object.assign(doc, { body })
Object.assign(FNode.prototype, { showModal(this: FDialog) { this.open = true }, close(this: FDialog) { this.open = false } })
Object.defineProperty(FNode.prototype, 'isConnected', { get(this: FNode) { return body.contains(this) } })

const NOW = Date.parse('2026-12-14T15:00:00Z')
const att = (name: string, at: string, by = 'a1'): IssueAttachment => ({ name, size: 10, at, by, byName: 'ana' })
const LIST = [att('velha.png', '2026-12-10T10:00:00Z'), att('nova.pdf', '2026-12-14T14:00:00Z')]

interface Rig { win: IssueFolder; el: FNode; calls: string[]; frozen: { now: number }; ended: number; opener: FNode }
function open(list: IssueAttachment[] | undefined = LIST, mac = false): Rig {
  const opener = new FNode('button')
  body.append(opener)
  opener.focus()
  const r = { calls: [], frozen: { now: 0 }, ended: 0, opener } as unknown as Rig
  r.win = openIssueFolder({
    freeze: () => { r.frozen.now++; return { dispose: () => { r.frozen.now-- } } },
    mark: (_id, name) => { const e = new FNode('span'); e.textContent = name; return e as never },
    now: () => NOW, mac,
    backToIssue: () => { r.calls.push('issue') }, openFile: (n) => { r.calls.push(`file:${n}`) }, openFolder: () => { r.calls.push('folder') },
  }, 'A lista não rola', list, () => { r.ended++ })
  r.el = body.querySelector('dialog')!
  return r
}
const names = (r: Rig): (string | undefined)[] => r.el.querySelectorAll('li').map((l) => l.querySelector('button')!.dataset.name)
const act = (r: Rig, k: string): FNode => r.el.querySelectorAll('button').find((b) => b.dataset.fo === k)!
const row = (r: Rig, n: string): FNode => r.el.querySelectorAll('button').find((b) => b.dataset.name === n)!
const focusedName = (): string | undefined => doc.activeElement.dataset.name ?? doc.activeElement.dataset.fo
const key = (r: Rig, k: string, more: object = {}): void => { r.el.fire('keydown', { key: k, stopPropagation: () => {}, ...more }) }

afterEach(() => { body.replaceChildren() })

describe('the rules', () => {
  test('the folder name: lower case, no accents, hyphens', () => {
    assert.equal(folderName('  A lista NÃO rola! '), 'a-lista-nao-rola')
    assert.equal(folderName('???'), 'issue')
    assert.equal(explorerLabel(false), 'Abrir no Explorador')
    assert.equal(explorerLabel(true), 'Abrir no Finder')
  })
})

describe('the window', () => {
  test('lists issue.md first, then the attachments newest first, with who and when; the keyboard starts on the first', () => {
    const r = open()
    assert.equal(r.el.getAttribute('aria-label'), 'Pasta da issue')
    assert.equal(r.el.querySelector('h2')!.textContent, 'a-lista-nao-rola')
    assert.deepEqual(names(r), ['#issue', 'nova.pdf', 'velha.png'])
    assert.equal(r.el.querySelectorAll('li')[0]!.textContent, 'issue.mda issue')
    assert.equal(r.el.querySelectorAll('li')[1]!.textContent.includes('ana'), true)
    assert.equal(focusedName(), '#issue')
    assert.equal(r.frozen.now, 1)
    assert.equal(r.el.querySelectorAll('p').length, 0)
    assert.equal(act(r, 'explorer').textContent, 'Abrir no Explorador')
  })

  test('with no attachment: issue.md and the sentence', () => {
    const r = open([])
    assert.deepEqual(names(r), ['#issue'])
    assert.equal(r.el.querySelector('p')!.textContent, 'Nenhum anexo ainda.')
    r.win.update('x', LIST)
    assert.equal(r.el.querySelectorAll('p').length, 0)
  })

  test('mac says Finder', () => { assert.equal(act(open(LIST, true), 'explorer').textContent, 'Abrir no Finder') })

  test('choosing issue.md closes and goes back to the issue', () => {
    const r = open()
    row(r, '#issue').fire('click')
    assert.deepEqual(r.calls, ['issue'])
    assert.equal(r.win.isOpen, false)
    assert.equal(body.querySelectorAll('dialog').length, 0)
  })

  test('choosing an attachment closes and opens it by the section\'s own function (with or without preview is its call)', () => {
    for (const n of ['velha.png', 'nova.pdf']) {
      const r = open()
      row(r, n).fire('click')
      assert.deepEqual(r.calls, [`file:${n}`])
      assert.equal(r.win.isOpen, false)
    }
  })

  test('the folder button opens the folder and keeps the window; Fechar closes and returns the keyboard', () => {
    const r = open()
    act(r, 'explorer').fire('click')
    assert.deepEqual(r.calls, ['folder'])
    assert.equal(r.win.isOpen, true)
    act(r, 'close').fire('click')
    assert.equal(r.win.isOpen, false)
    assert.equal(r.frozen.now, 0)
    assert.equal(r.ended, 1)
    assert.equal(doc.activeElement === r.opener, true)
  })

  test('Esc closes; the arrows walk the list and Tab wraps', () => {
    const r = open()
    key(r, 'ArrowDown')
    assert.equal(focusedName(), 'nova.pdf')
    key(r, 'ArrowUp'); key(r, 'ArrowUp')
    assert.equal(focusedName(), '#issue')
    act(r, 'close').focus()
    const ev = r.el.fire('keydown', { key: 'Tab', stopPropagation: () => {} })
    assert.equal(ev.defaultPrevented, true)
    assert.equal(focusedName(), '#issue')
    key(r, 'Escape')
    assert.equal(r.win.isOpen, false)
    assert.equal(body.querySelectorAll('dialog').length, 0)
    assert.equal(doc.activeElement === r.opener, true)
  })

  test('follows the list: a new attachment appears and the keyboard stays on its row; a removed row sends it to the first', () => {
    const r = open()
    row(r, 'velha.png').focus()
    r.win.update('A lista não rola', [...LIST, att('mais.txt', '2026-12-14T14:30:00Z')])
    assert.deepEqual(names(r), ['#issue', 'mais.txt', 'nova.pdf', 'velha.png'])
    assert.equal(focusedName(), 'velha.png')
    r.win.update('Outro título', [LIST[1]!])
    assert.equal(r.el.querySelector('h2')!.textContent, 'outro-titulo')
    assert.equal(focusedName(), '#issue')
  })

  test('the tab closing takes the window away and leaves nothing; update after is ignored', () => {
    const r = open()
    r.win.close()
    assert.equal(body.querySelectorAll('dialog').length, 0)
    assert.equal(r.frozen.now, 0)
    assert.equal(r.ended, 1)
    r.win.close()
    r.win.update('x', LIST)
    assert.equal(r.ended, 1)
  })
})
