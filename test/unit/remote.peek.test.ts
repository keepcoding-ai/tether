// Peeking at a terminal, the pure half (RR6 6.2, fio-spec 19; src/remote/peek.ts): the strict bodies of the three ops, the
// acknowledgement a device writes, and the cut of the ring a screen starts from (from the end, on a character, and as far
// as it can on a line or an escape sequence).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  decodePeekAck, encodePeekAck, PEEK_ACK_EVERY_BYTES, PEEK_FRAME_MAX_BYTES, PEEK_INPUT_MAX_BYTES, PEEK_RING_MAX_BYTES, PEEK_SEQ_MAX,
  PEEK_WINDOW_BYTES, peekCloseArgs, peekInputArgs, peekOpenArgs, ringTail,
} from '../../src/remote/peek.ts'
import { MAX_RECORD_CONTENT } from '../../src/remote/constants.ts'

const text = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(b)

describe('the numbers of the flow fit the wire', () => {
  test('a frame fits a record; the window holds several frames; a device acknowledges well inside the window', () => {
    assert.ok(PEEK_FRAME_MAX_BYTES + 4 <= MAX_RECORD_CONTENT)
    assert.ok(PEEK_WINDOW_BYTES >= 4 * PEEK_FRAME_MAX_BYTES)
    assert.ok(PEEK_ACK_EVERY_BYTES * 2 <= PEEK_WINDOW_BYTES, 'the window never closes on a device that acknowledges by the rule')
    assert.ok(PEEK_RING_MAX_BYTES <= 256 * 1024)
  })
})

describe('the bodies of the terminal ops are strict', () => {
  test('open: a slot by its id, and nothing that is not one', () => {
    assert.deepEqual(peekOpenArgs({ slotId: 's_1.a:b-c' }), { slotId: 's_1.a:b-c' })
    for (const b of [{}, { slotId: '' }, { slotId: 7 }, { slotId: 'a b' }, { slotId: '../x' }, { slotId: 'x'.repeat(65) }, { slotId: 'a\nb' }])
      assert.equal(peekOpenArgs(b), 'bad-request', JSON.stringify(b))
  })

  test('close: a stream number', () => {
    assert.deepEqual(peekCloseArgs({ stream: 3 }), { stream: 3 })
    for (const b of [{}, { stream: 0 }, { stream: -1 }, { stream: 1.5 }, { stream: '3' }, { stream: 2 ** 32 }]) assert.equal(peekCloseArgs(b), 'bad-request', JSON.stringify(b))
  })

  test('input: keys as they are (controls too), numbered from 1, within the ceiling in bytes of UTF-8', () => {
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 1, data: 'ls -la\r' }), { stream: 1, seq: 1, data: 'ls -la\r', bytes: 7 })
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 2, data: '\x03\x1b[A\t' }), { stream: 1, seq: 2, data: '\x03\x1b[A\t', bytes: 5 })
    assert.deepEqual(peekInputArgs({ stream: 1, seq: PEEK_SEQ_MAX, data: 'é😀' }), { stream: 1, seq: PEEK_SEQ_MAX, data: 'é😀', bytes: 6 })
    for (const b of [
      {}, { stream: 1, seq: 1 }, { stream: 1, seq: 0, data: 'x' }, { stream: 1, seq: 1.5, data: 'x' }, { stream: 1, seq: PEEK_SEQ_MAX + 1, data: 'x' },
      { stream: 0, seq: 1, data: 'x' }, { stream: 1, seq: 1, data: '' }, { stream: 1, seq: 1, data: 7 }, { stream: 1, seq: '1', data: 'x' },
      { stream: 1, seq: 1, data: '\ud83d' }, { stream: 1, seq: 1, data: 'a\ude00b' }, { stream: 1, seq: 1, data: ['x'] },
    ]) assert.equal(peekInputArgs(b), 'bad-request', JSON.stringify(b))
    assert.equal(typeof peekInputArgs({ stream: 1, seq: 1, data: 'x'.repeat(PEEK_INPUT_MAX_BYTES) }), 'object')
    assert.equal(peekInputArgs({ stream: 1, seq: 1, data: 'x'.repeat(PEEK_INPUT_MAX_BYTES + 1) }), 'too-long')
    assert.equal(peekInputArgs({ stream: 1, seq: 1, data: 'é'.repeat(PEEK_INPUT_MAX_BYTES / 2 + 1) }), 'too-long', 'the ceiling is in bytes, not in characters')
  })

  test('an acknowledgement is four bytes: the total drawn, modulo 2^32', () => {
    for (const n of [0, 1, 65_536, 0x7fff_ffff, 0xffff_ffff]) assert.equal(decodePeekAck(encodePeekAck(n)), n)
    assert.equal(decodePeekAck(encodePeekAck(2 ** 32 + 5)), 5)
    for (const len of [0, 3, 5, 8]) assert.equal(decodePeekAck(new Uint8Array(len)), undefined)
  })
})

describe('the tail of the ring a screen starts from', () => {
  test('a ring within the ceiling goes whole, byte for byte', () => {
    const ring = 'linha 1\r\n\x1b[31mvermelho\x1b[0m\r\nação 😀\r\n$ '
    assert.equal(text(ringTail(ring, 1024)), ring)
    assert.equal(ringTail('', 1024).length, 0)
  })

  test('a longer one is cut from the end, never above the ceiling, and starts right after a line feed', () => {
    const lines = Array.from({ length: 500 }, (_, i) => `linha ${i} ${'x'.repeat(40)}`).join('\r\n')
    const tail = ringTail(lines, 4096)
    assert.ok(tail.length <= 4096 && tail.length > 4096 - 64)
    const got = text(tail)
    assert.ok(lines.endsWith(got), 'the end of the ring, with no gap')
    assert.match(got, /^linha \d+ x/, 'it starts on a whole line')
  })

  test('with no line feed in reach it starts on an ESC, never inside the sequence', () => {
    const cell = '\x1b[38;5;200mX'
    const screen = cell.repeat(2000)
    const got = text(ringTail(screen, 1000))
    assert.ok(got.startsWith('\x1b[38;5;200mX') && screen.endsWith(got))
  })

  test('the cut never splits a character: multi-byte text and pairs survive whole', () => {
    const ring = 'ç😀é'.repeat(3000)
    for (const max of [100, 101, 102, 103, 1000, 4095]) {
      const tail = ringTail(ring, max)
      assert.ok(tail.length <= max)
      const got = text(tail) // fatal: a broken character would throw
      assert.ok(ring.endsWith(got) && !got.includes('�'), `max ${max}`)
    }
  })

  test('with nothing to align on, the tail still starts on a character and keeps the end', () => {
    const got = text(ringTail('a'.repeat(10_000) + 'FIM', 512))
    assert.equal(got.length, 512)
    assert.ok(got.endsWith('FIM'))
  })
})
