// The pure rules of an attachment that arrives as content (a pasted print): the name, the size of base64 and the ceiling.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ATTACH_MAX_BYTES, base64Size, contentName, contentRefusal, isBase64, isImageType } from '../../extensions/efforts/paste-rules.ts'

const at = new Date(2026, 10, 24, 9, 41, 7)

test('a pasted image with no name of its own takes the channels\' print name; a named one keeps its name', () => {
  assert.equal(contentName({ name: 'image.png', type: 'image/png' }, at), 'Captura de tela 2026-11-24 09.41.07.png')
  assert.equal(contentName({ name: '', type: 'image/png' }, at), 'Captura de tela 2026-11-24 09.41.07.png')
  assert.equal(contentName({ name: '', type: 'image/jpeg' }, at), 'Captura de tela 2026-11-24 09.41.07.jpg')
  assert.equal(contentName({ name: 'planta.webp', type: 'image/webp' }, at), 'planta.webp')
})

test('only image types are taken as content', () => {
  assert.equal(isImageType('image/png'), true)
  assert.equal(isImageType('IMAGE/JPEG'), true)
  assert.equal(isImageType('text/plain'), false)
  assert.equal(isImageType(''), false)
})

test('the size of base64 is worked out without decoding, and bad text is told', () => {
  assert.equal(base64Size(Buffer.from('abcd').toString('base64')), 4)
  assert.equal(base64Size(Buffer.from('abcde').toString('base64')), 5)
  assert.equal(isBase64('aGVsbG8='), true)
  assert.equal(isBase64('not base64!'), false)
  assert.equal(contentRefusal('not base64!'), 'bad-content')
  assert.equal(contentRefusal(''), 'empty')
  assert.equal(contentRefusal('aGVsbG8='), undefined)
})

test('the ceiling is the channels\' own, to the byte', () => {
  const ok = Buffer.alloc(ATTACH_MAX_BYTES).toString('base64')
  const over = Buffer.alloc(ATTACH_MAX_BYTES + 1).toString('base64')
  assert.equal(contentRefusal(ok), undefined)
  assert.equal(contentRefusal(over), 'too-large')
})
