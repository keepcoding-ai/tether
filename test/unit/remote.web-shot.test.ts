// "Espiar" a browser tab on the web (RR6, fio-spec 21): the rules of the screen (remote/web/src/shot-rules.ts) and what the
// view's source never does (remote/web/src/shot-view.ts): markup from the house, a URL kept after the next photo.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { b64url } from '../../src/remote/bytes.ts'
import { SHOT_CHUNK_BYTES, SHOT_MAX_BYTES, SHOT_REFRESH_MS } from '../../src/remote/peek-browser.ts'
import { NO_PEEK } from '../../remote/web/src/peek-rules.ts'
import {
  assembleShot, canRefreshByHand, canZoom, headButtonsIconOnly, offersShot, partOffsets, pinchTo, refreshDue, shotForm, shotWords, ZOOM_MAX,
} from '../../remote/web/src/shot-rules.ts'

const CAPS = { read: false, write: false, browser: true }
const jpeg = (n: number): Uint8Array => { const b = new Uint8Array(n); b.set([0xff, 0xd8, 0xff, 0xe0]); return b }

describe('which tab offers a photo, and what the person reads', () => {
  test('a browser tab awake, to a device of peek:browser; never a terminal, a tab asleep or without the scope', () => {
    assert.equal(offersShot({ id: 'web:t1', asleep: false }, CAPS), true)
    assert.equal(offersShot({ id: 'web:t1', asleep: true }, CAPS), false)
    assert.equal(offersShot({ id: 's_1', asleep: false }, CAPS), false)
    assert.equal(offersShot({ id: 'web:t1', asleep: false }, NO_PEEK), false)
  })

  test('the sentences of the RR5 acts and of a tab not live; the pace says nothing and keeps the photo', () => {
    assert.equal(shotWords('no-app'), 'O tether não está aberto na máquina.')
    assert.equal(shotWords('extension-off'), 'A Regência, que tira esta foto, está desligada no computador. Ligue-a lá, em Configurações > Extensões.')
    assert.equal(shotWords('not-shown'), 'A guia não está à vista na máquina.')
    assert.equal(shotWords('busy'), undefined)
    assert.equal(shotWords('slow-down'), undefined)
    for (const c of ['unknown-pane', 'too-large', 'locked', 'cut', 'no-answer', 'x-y']) assert.ok(shotWords(c) && !shotWords(c)!.includes(c), `${c}: a sentence, never the code`)
  })

  test('no-scope: its own sentence, and a refusal with a sentence stops the automatic refresh', () => {
    const words = shotWords('no-scope')
    assert.equal(words, 'Este aparelho não tem permissão para ver a sua guia do navegador.')
    assert.notEqual(words, shotWords('x-y'))
    const stopped = words !== undefined
    assert.equal(refreshDue({ open: true, visible: true, locked: false, flying: false, stopped, lastAt: 0, now: SHOT_REFRESH_MS }), false)
  })
})

describe('when it refreshes by itself, and its four sizes', () => {
  const base = { open: true, visible: true, locked: false, flying: false, stopped: false, lastAt: 0, now: SHOT_REFRESH_MS }
  test('every ~3 s while open and visible; never hidden, locked, on its way, stopped by a refusal or too soon', () => {
    assert.equal(SHOT_REFRESH_MS, 3_000)
    assert.equal(refreshDue(base), true)
    assert.equal(refreshDue({ ...base, now: SHOT_REFRESH_MS - 1 }), false)
    for (const k of ['visible', 'open'] as const) assert.equal(refreshDue({ ...base, [k]: false }), false, k)
    for (const k of ['locked', 'flying', 'stopped'] as const) assert.equal(refreshDue({ ...base, [k]: true }), false, k)
  })

  test('the phone takes the screen and zooms; the tablet and the desk the centre; the TV only sees', () => {
    assert.equal(shotForm('mobile', true), 'full')
    assert.equal(shotForm('tablet', true), 'center')
    assert.equal(shotForm('desktop', false), 'full', 'no Regency centre yet: the casing')
    assert.equal(shotForm('wide', true), 'center')
    assert.deepEqual(['mobile', 'tablet', 'desktop', 'wide'].map(t => canRefreshByHand(t as never)), [true, true, true, false])
    assert.deepEqual(['mobile', 'tablet', 'desktop', 'wide'].map(t => canZoom(t as never)), [true, false, false, false])
    assert.equal(pinchTo(1, 100, 300), 3)
    assert.equal(pinchTo(2, 100, 10), 1)
    assert.equal(pinchTo(3, 100, 1000), ZOOM_MAX)
  })

  test('the header buttons are icons only on the phone; the other sizes keep the word', () => {
    assert.deepEqual(['mobile', 'tablet', 'desktop', 'wide'].map(t => headButtonsIconOnly(t as never)), [true, false, false, false])
  })
})

describe('the chunks make the image back, checked', () => {
  test('whole, of the size said, a JPEG within the ceiling; anything else is nothing', () => {
    const img = jpeg(SHOT_CHUNK_BYTES * 2 + 5)
    const chunks = [0, ...partOffsets(img.length)].map(at => b64url(img.subarray(at, at + SHOT_CHUNK_BYTES)))
    assert.deepEqual(partOffsets(img.length), [SHOT_CHUNK_BYTES, SHOT_CHUNK_BYTES * 2])
    assert.deepEqual(assembleShot(img.length, chunks), img)
    assert.equal(assembleShot(img.length + 1, chunks), undefined, 'a chunk missing')
    assert.equal(assembleShot(img.length, [...chunks, 'AA']), undefined, 'more than said')
    assert.equal(assembleShot(4, [b64url(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))]), undefined, 'not a JPEG')
    assert.equal(assembleShot(SHOT_MAX_BYTES + 1, chunks), undefined)
    assert.equal(assembleShot(4, ['a+b/']), undefined)
    assert.deepEqual(partOffsets(SHOT_CHUNK_BYTES), [])
  })
})

describe("the view's source", () => {
  const src = readFileSync(join(import.meta.dirname, '../../remote/web/src/shot-view.ts'), 'utf8')
  test('no markup from the house: never innerHTML nor insertAdjacentHTML; the image only by a blob: URL', () => {
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), false)
    assert.match(src, /URL\.createObjectURL\(new Blob\(\[bytes as BlobPart\], \{ type: 'image\/jpeg' \}\)\)/)
  })
  test('the URL before is revoked at each photo, and on close', () => {
    assert.match(src, /this\.img\.src = url\s*\n\s*this\.revoke\(\)/)
    assert.match(src, /private stop\(\): void \{[\s\S]*?this\.revoke\(\)/)
  })
})
