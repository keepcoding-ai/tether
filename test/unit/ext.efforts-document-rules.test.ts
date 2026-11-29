// The pure rules of the body and the attachments (renderer/body-rules.ts, renderer/attachment-rules.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { attachmentPathOf, attachRefusal, attachSummary, iconOf, renameTo, typeLabel, usablePaths } from '../../extensions/efforts/renderer/attachment-rules.ts'
import { bodyConflict } from '../../extensions/efforts/renderer/body-rules.ts'

describe('body rules', () => {
  test('a change from outside is a conflict only when it differs from what the draft started from and from the draft', () => {
    assert.equal(bodyConflict('a', 'a', 'meu'), false)
    assert.equal(bodyConflict('a', 'b', 'meu'), true)
    assert.equal(bodyConflict('a', 'meu', 'meu'), false)
  })
})

describe('attachment rules', () => {
  test('kind, icon and the path under the effort folder', () => {
    assert.equal(typeLabel('print.PNG'), 'imagem')
    assert.equal(typeLabel('regua.md'), 'markdown')
    assert.equal(typeLabel('x.json'), 'JSON')
    assert.equal(typeLabel('x.abc'), 'ABC')
    assert.equal(typeLabel('LEIAME'), 'arquivo')
    assert.equal(iconOf('a.png'), 'file-image')
    assert.equal(iconOf('a.pdf'), 'file-pdf')
    assert.equal(iconOf('a.md'), 'file-text')
    assert.equal(attachmentPathOf('C:\\h\\efforts\\e_1\\EFFORT.md', 'a.png'), 'C:\\h\\efforts\\e_1\\attachments\\a.png')
    assert.equal(attachmentPathOf('/h/efforts/e_1/EFFORT.md', 'a.png'), '/h/efforts/e_1/attachments/a.png')
  })

  test('refusals in plain words, the rename and the dropped paths', () => {
    assert.match(attachRefusal({ code: 'secret-file' }), /segredo/)
    assert.match(attachRefusal({ code: 'name-taken' }), /Já existe/)
    assert.equal(attachRefusal({ message: 'outra' }), 'outra')
    assert.equal(renameTo('  ', 'a.txt'), undefined)
    assert.equal(renameTo('a.txt', 'a.txt'), undefined)
    assert.equal(renameTo(' b.txt ', 'a.txt'), 'b.txt')
    assert.deepEqual(usablePaths(['', '/a', '/a', '/b']), ['/a', '/b'])
    assert.equal(attachSummary(2, []), undefined)
    assert.equal(attachSummary(1, ['x: não.']), '1 anexado. x: não.')
  })
})
