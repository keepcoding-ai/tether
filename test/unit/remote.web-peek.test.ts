// "Espiar" from afar (RR6), the device's side with no screen: who may peek and type; which pane offers its terminal; how keys
// are typed on each size; the scale that fits the PTY's real size (the device never resizes it) and the pinch; the
// acknowledgement by what was DRAWN, at least every 32 KiB and within 250 ms, never more than the portal takes; the numbered
// keys (one message on its way, the same number on a resend, a reconnection that resends only a young batch); the cut of a
// paste into messages of at most 4096 bytes in order; the sentences of every close and refusal; and the flow itself over a
// fake session (peek.ts): the frames that come before the open's answer, the acknowledgement of drawn bytes only, the
// biometrics on 0x05 and the same `seq` again, `slow-down`, the reopen with the same terminal session after a cut.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { decodePeekAck, LAST_ANSWER_MAX_CHARS, PEEK_ACK_EVERY_BYTES, PEEK_INPUT_MAX_BYTES, peekInputBody } from '../../src/remote/peek.ts'
import { EVT, opByName, RES_STATUS, toHex, type Bytes } from '../../src/remote/index.ts'
import { createPeeker, type PeekReply, type PeekSession, type PeekSink, type PeekState } from '../../remote/web/src/peek.ts'
import {
  ACK_GAP_MS, ANSWER_TEXT, answerView, AckMeter, anchoredScroll, clearsOnSecretOff, PEEK_TEXT, READ_ROW_PX, VIEW_TEXT, viewsDiffer, closedWords, cutUtf8, droppedWords, fitScale, inputFormOf, KEY_GAP_MS, keyBytes, KeyQueue, lineBytes,
  NO_PEEK, offersTerminal, openRefusal, PASTE_MAX_BYTES, pasteSlices, peekCapsOf, pinchZoom, RESEND_FRESH_MS, secretAfterSend, secretLineType, STRIP, toggleSecretLine, wellFormed, withoutTerminalReports, ZOOM_MAX,
} from '../../remote/web/src/peek-rules.ts'

const utf8 = (s: string): number => new TextEncoder().encode(s).length
/** Read through a call, so an assertion before does not narrow what changes after it. */
const seqOf = (q: KeyQueue): number | undefined => q.flight?.seq
const stateOf = (r: { readonly state: PeekState }): PeekState => r.state

describe('who peeks, at what, and how keys are typed', () => {
  test('the scopes say it, and only with a presence credential', () => {
    assert.deepEqual(peekCapsOf(['peek:terminal:read', 'peek:terminal:write'], true), { read: true, write: true, browser: false })
    assert.deepEqual(peekCapsOf(['peek:terminal:read'], true), { read: true, write: false, browser: false })
    assert.deepEqual(peekCapsOf(['peek:terminal:write'], true), { read: false, write: false, browser: false }, 'typing without seeing is nothing')
    assert.deepEqual(peekCapsOf(['peek:browser'], true), { read: false, write: false, browser: true }, 'the photo of a tab is a scope of its own')
    assert.deepEqual(peekCapsOf(['peek:terminal:read', 'peek:terminal:write', 'peek:browser'], false), NO_PEEK, 'E-8')
  })

  test('a live slot\'s pane offers its terminal; asleep, ended, another kind or no scope does not', () => {
    const caps = { read: true, write: false, browser: false }
    assert.equal(offersTerminal({ type: 'terminal', asleep: false, exited: false }, caps), true)
    assert.equal(offersTerminal({ type: 'terminal', asleep: true, exited: false }, caps), false)
    assert.equal(offersTerminal({ type: 'terminal', asleep: false, exited: true }, caps), false)
    assert.equal(offersTerminal({ type: 'note', asleep: false, exited: false }, caps), false)
    assert.equal(offersTerminal({ type: 'terminal', asleep: false, exited: false }, NO_PEEK), false)
  })

  test('the phone and fingers type in a line; a physical keyboard into the terminal; the TV only sees', () => {
    assert.equal(inputFormOf('mobile', false), 'line')
    assert.equal(inputFormOf('mobile', true), 'line')
    assert.equal(inputFormOf('tablet', true), 'line')
    assert.equal(inputFormOf('tablet', false), 'direct')
    assert.equal(inputFormOf('desktop', false), 'direct')
    assert.equal(inputFormOf('wide', false), 'none')
  })
})

describe('the scale: the PTY\'s real size, fitted', () => {
  test('the phone fits the width; the others fit it whole; each within its ceiling', () => {
    const term = { w: 960, h: 480 }
    assert.equal(fitScale(term, { w: 374, h: 700 }, 'mobile'), 374 / 960, 'across, whatever the height')
    assert.equal(fitScale(term, { w: 900, h: 300 }, 'desktop'), 300 / 480, 'whole: the height decides here')
    assert.equal(fitScale(term, { w: 3000, h: 3000 }, 'desktop'), 1.5, 'never more than 1.5 on a desk')
    assert.equal(fitScale(term, { w: 3000, h: 3000 }, 'wide'), 3, 'the TV grows it up to 3')
    assert.equal(fitScale({ w: 0, h: 0 }, { w: 300, h: 300 }, 'mobile'), 1, 'nothing measured yet')
  })

  test('the phone opens legible (RR6 6.4): a row of at least 11 px, the width moves; "Ver tudo" fits the width as before; the others are unchanged', () => {
    // 100 columns at 7.8 px and 30 rows of 16 px on a 374 px box: fitted, a letter is ~4 px and a row ~6 px.
    const term = { w: 780, h: 480 }
    const box = { w: 374, h: 600 }
    const all = fitScale(term, box, 'mobile', 'all', 16)
    assert.equal(all, 374 / 780)
    assert.ok(16 * all < 8, 'fitted, the row is too low to read')
    const read = fitScale(term, box, 'mobile', 'read', 16)
    assert.ok(16 * read >= READ_ROW_PX - 1e-9, `${16 * read}`)
    assert.ok(term.w * read > box.w, 'so the width scrolls under a finger')
    assert.equal(fitScale(term, box, 'mobile', 'read', 0), all, 'no row measured yet: the width')
    assert.equal(fitScale(term, box, 'mobile'), all, 'the default is the old fit')
    // Never below the fit nor above the ceiling of the phone.
    assert.equal(fitScale({ w: 100, h: 100 }, box, 'mobile', 'read', 16), 1.5)
    assert.equal(fitScale({ w: 400, h: 100 }, { w: 374, h: 600 }, 'mobile', 'read', 8), 11 / 8, 'a row that is low already: the 11 px')
    // Only the phone has the choice.
    for (const tier of ['tablet', 'desktop', 'wide'] as const) assert.equal(fitScale(term, { w: 900, h: 500 }, tier, 'read', 16), fitScale(term, { w: 900, h: 500 }, tier), tier)
  })

  test('the toggle shows only where the two views differ: a narrow terminal is already legible fitted', () => {
    assert.equal(viewsDiffer({ w: 780, h: 480 }, { w: 374, h: 600 }, 16), true)
    assert.equal(viewsDiffer({ w: 390, h: 480 }, { w: 374, h: 600 }, 16), false, '48 columns: fitted it is ~0.96, a row of 15 px')
    assert.equal(viewsDiffer({ w: 780, h: 480 }, { w: 374, h: 600 }, 0), false, 'nothing measured')
    assert.deepEqual([VIEW_TEXT.all, VIEW_TEXT.read], ['Ver tudo', 'Ampliar'])
    assert.ok(PEEK_TEXT.line.length <= 14, 'the line\'s hint fits the field')
  })

  test('the pinch zooms from the fitted size up to four times, and the point under the fingers stays', () => {
    assert.equal(pinchZoom(1, 100, 200), 2)
    assert.equal(pinchZoom(1, 100, 50), 1, 'never smaller than fitted')
    assert.equal(pinchZoom(2, 100, 1000), ZOOM_MAX)
    assert.equal(pinchZoom(1.5, 0, 100), 1.5, 'no start, no change')
    // The content point under x=100 at scale 0.5 with scroll 0 is 200; at scale 1 it is under x=100 again with scroll 100.
    assert.equal(anchoredScroll(0, 100, 0.5, 1), 100)
    assert.equal(anchoredScroll(50, 10, 1, 0.5), 20)
  })
})

describe('the acknowledgement of what was drawn (fio-spec 19 V2)', () => {
  test('nothing drawn, nothing to say; drawn, within 250 ms; 32 KiB drawn, at once', () => {
    const m = new AckMeter()
    assert.equal(m.due(0), undefined)
    m.draw(100, 1000)
    const wait = m.due(1000)!
    assert.ok(wait > 0 && wait <= 250, `${wait}`)
    assert.ok(m.due(1000 + wait)! <= 0)
    m.draw(PEEK_ACK_EVERY_BYTES, 1010)
    assert.equal(m.due(1010), 0)
    assert.equal(m.sent(1010), 100 + PEEK_ACK_EVERY_BYTES)
    assert.equal(m.due(1011), undefined, 'all acknowledged')
  })

  test('two acknowledgements are never closer than the gap (the portal closes a stream above 64 a second)', () => {
    const m = new AckMeter()
    m.draw(PEEK_ACK_EVERY_BYTES, 0)
    m.sent(0)
    m.draw(PEEK_ACK_EVERY_BYTES, 1)
    assert.equal(m.due(1), ACK_GAP_MS - 1)
    assert.ok(1000 / ACK_GAP_MS <= 64)
  })

  test('the total counts from the open, modulo 2^32', () => {
    const m = new AckMeter()
    m.draw(2 ** 32 + 5, 0)
    assert.equal(m.sent(0), 5)
  })
})

describe('the keys (fio-spec 19 V8)', () => {
  test('numbered from 1, one message on its way; what is typed meanwhile gathers in the next', () => {
    const q = new KeyQueue()
    q.type('ls', 0)
    const a = q.take()!
    assert.deepEqual([a.seq, a.data], [1, 'ls'])
    q.type('\r', 5)
    q.type('pwd\r', 6)
    assert.equal(q.take(), undefined, 'one on its way at a time')
    q.ok(1)
    const b = q.take()!
    assert.deepEqual([b.seq, b.data], [2, '\rpwd\r'])
  })

  test('a reconnection: what the house took is let go; the immediate batch goes again with its number while young, else it is said', () => {
    const q = new KeyQueue()
    q.type('echo a\r', 1000)
    q.take()
    assert.deepEqual(q.rebase(1, 1500), { do: 'none' }, 'the house had taken it')
    assert.equal(q.flight, undefined)
    q.type('echo b\r', 2000)
    q.take()
    assert.deepEqual(q.rebase(1, 2500), { do: 'resend' })
    assert.equal(seqOf(q), 2, 'the same number')
    q.ok(2)
    q.type('echo c\r', 3000)
    q.take()
    assert.deepEqual(q.rebase(2, 3000 + RESEND_FRESH_MS + 1), { do: 'dropped', since: 3000 })
    assert.ok(q.idle, 'old keys are not typed blindly')
    // The house forgot the session (15 min): it expects 1 again.
    q.type('x', 9000)
    q.take()
    assert.deepEqual(q.rebase(0, 9001), { do: 'resend' })
    assert.equal(seqOf(q), 1)
  })

  test('a paste goes in messages of at most 4096 bytes, in order, cut between characters', () => {
    const big = `${'a'.repeat(4095)}é${'😀'.repeat(2000)}`
    const slices = pasteSlices(big)
    assert.equal(slices.join(''), big, 'nothing lost, in order')
    assert.ok(slices.every(s => utf8(s) <= PEEK_INPUT_MAX_BYTES && s.length > 0), 'each within the ceiling')
    assert.equal(slices[0], 'a'.repeat(4095), 'the two bytes of é do not fit after 4095')
    for (const s of slices) assert.equal(wellFormed(s), s, 'no pair cut in half')
    const q = new KeyQueue()
    q.type(big, 0)
    const sent: string[] = []
    for (let b = q.take(); b; b = q.take()) { sent.push(b.data); q.ok(b.seq) }
    assert.deepEqual(sent, slices)
    assert.equal(q.accepted, slices.length)
  })

  test('a lone surrogate goes as U+FFFD; a paste past 256 KiB is refused whole', () => {
    assert.equal(wellFormed('a\ud800b'), 'a�b')
    assert.equal(wellFormed('\udc00'), '�')
    assert.equal(wellFormed('ok😀'), 'ok😀')
    assert.deepEqual(cutUtf8('😀😀', 5), ['😀', '😀'])
    const q = new KeyQueue()
    assert.equal(q.type('x'.repeat(PASTE_MAX_BYTES + 1), 0), false)
    assert.ok(q.idle)
  })

  test('the strip\'s keys are the terminal\'s bytes, the arrows by its cursor mode; a line ends in Enter', () => {
    assert.deepEqual(STRIP.map(k => k.label), ['Esc', 'Tab', 'Ctrl+C', '←', '↑', '↓', '→', 'Enter'])
    assert.equal(keyBytes('ctrl-c', false), '\x03')
    assert.equal(keyBytes('up', false), '\x1b[A')
    assert.equal(keyBytes('up', true), '\x1bOA')
    assert.equal(keyBytes('enter', false), '\r')
    assert.equal(lineBytes('echo oi'), 'echo oi\r')
  })

  test('"Senha": the field is a password, the send carries the same keys and the field goes back to text', () => {
    let secret = false
    assert.equal(secretLineType(secret), 'text')
    secret = toggleSecretLine(secret)
    assert.equal(secret, true)
    assert.equal(secretLineType(secret), 'password')
    assert.equal(lineBytes('hunter2'), 'hunter2\r', 'the bytes do not depend on the mode')
    secret = secretAfterSend(secret, false)
    assert.equal(secretLineType(secret), 'password', 'a refused send keeps the switch for another try')
    secret = secretAfterSend(secret, true)
    assert.equal(secret, false)
    assert.equal(secretLineType(secret), 'text')
    assert.equal(toggleSecretLine(toggleSecretLine(false)), false, 'touching twice is off again')
    assert.equal(clearsOnSecretOff(true, toggleSecretLine(true)), true, 'switching off clears the field')
    assert.equal(clearsOnSecretOff(false, toggleSecretLine(false)), false, 'switching on keeps the text')
  })
})

describe('typing straight in: the terminal\'s own reports never reach the PTY (RR6 B-4)', () => {
  const E = '\x1b'
  test('each form of mouse report and of focus report goes away', () => {
    const reports = [
      `${E}[M !!`, `${E}[M#\x7f\x7f`, // X10
      `${E}[<0;12;5M`, `${E}[<0;12;5m`, `${E}[<64;1;1M`, // SGR 1006
      `${E}[<0;1234;567M`, // SGR-pixels 1016
      `${E}[32;12;5M`, // URXVT 1015
      `${E}[I`, `${E}[O`, // focus 1004
    ]
    for (const r of reports) assert.equal(withoutTerminalReports(r), '', JSON.stringify(r))
  })

  test('keys, arrows, F1-F4, Alt+O/Alt+I, text with M/I/O and a bracketed paste pass untouched', () => {
    const kept = [
      'abc', 'MIO', 'M', 'I', 'O', '\r', '\x7f', '\x03', E,
      `${E}[A`, `${E}[B`, `${E}OA`, `${E}[1;5C`, `${E}[3~`, `${E}[Z`,
      `${E}OP`, `${E}OQ`, `${E}OR`, `${E}OS`, `${E}[1;2P`,
      `${E}O`, `${E}I`, `${E}OM`, `${E}[200~colado M I O${E}[201~`,
      `${E}[200~${E}[<0;1;1M${E}[I${E}[201~`,
    ]
    for (const k of kept) assert.equal(withoutTerminalReports(k), k, JSON.stringify(k))
  })

  test('a mixed chunk loses only the report', () => {
    assert.equal(withoutTerminalReports(`ls${E}[<0;3;4M${E}[A`), `ls${E}[A`)
    assert.equal(withoutTerminalReports(`${E}[I${E}[<0;3;4m${E}[M !!x${E}[O`), 'x')
    assert.equal(withoutTerminalReports(`a${E}[I${E}[200~p${E}[<0;1;1M${E}[201~b`), `a${E}[200~p${E}[<0;1;1M${E}[201~b`)
  })

  test('the opinion: a program turns on ?1000h, a click while typing carries nothing to the PTY', () => {
    // xterm answers the click with the report of the mode the program asked for (here X10/normal, then SGR); none goes on.
    const typed: string[] = []
    const onData = (d: string): void => { const k = withoutTerminalReports(d); if (k) typed.push(k) }
    onData(`${E}[M  !`); onData(`${E}[<0;40;12M`); onData(`${E}[<0;40;12m`); onData(`${E}[I`)
    assert.deepEqual(typed, [])
    onData('q')
    assert.deepEqual(typed, ['q'])
  })
})

describe('the person\'s words', () => {
  test('each close has its sentence; "Espiar de novo" only where it can work', () => {
    for (const why of ['locked', 'scope', 'ended', 'stalled', 'replaced', 'gone', 'protocol']) {
      const w = closedWords(why)
      assert.ok(w.text.length > 10 && !w.text.includes(why), `${why}: ${w.text}`)
    }
    assert.equal(closedWords('ended').again, false)
    assert.equal(closedWords('locked').again, false)
    assert.equal(closedWords('stalled').again, true)
    assert.equal(closedWords('replaced').again, true)
  })

  test('the refusals of an open, never the code', () => {
    const of = (status: number, error?: string) => openRefusal({ status, body: error ? { error } : {} })
    assert.match(of(RES_STATUS.failed, 'not-running').text, /Nada está rodando/)
    assert.match(of(RES_STATUS.notFound, 'unknown-slot').text, /não existe mais/)
    assert.match(of(RES_STATUS.limit, 'too-many').text, /terminais demais/)
    assert.equal(of(RES_STATUS.failed, 'timeout').again, true)
    assert.equal(of(RES_STATUS.locked).code, 'locked')
    for (const r of [of(RES_STATUS.failed, 'not-running'), of(RES_STATUS.limit, 'too-many'), of(RES_STATUS.noScope)]) assert.doesNotMatch(r.text, /[a-z]+-[a-z]+/)
    assert.match(droppedWords(new Date(2026, 10, 28, 14, 32, 5).getTime()), /depois de 14:32:05 pode não ter chegado/)
  })
})

// ---- the flow over a fake session (peek.ts) ---------------------------------------------------------------------------

const OPEN = opByName('peek.terminal.open')!.code
const INPUT = opByName('peek.terminal.input')!.code
const CLOSE = opByName('peek.terminal.close')!.code
const SCREEN = EVT.peekScreen.code
const CLOSED = EVT.peekClosed.code

interface Call { op: number; body: Record<string, unknown>; actId?: string; answer(r: PeekReply): void }

/** A session whose answers the test gives by hand, in order; its BIN frames are kept. */
class FakeSession implements PeekSession {
  ended: unknown = undefined
  readonly calls: Call[] = []
  readonly bins: { stream: number; total: number }[] = []
  request(op: number, body?: Record<string, unknown> | Bytes, o?: { actId?: Bytes }): Promise<PeekReply> {
    return new Promise(answer => {
      const b = body instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(body)) : (body ?? {})
      this.calls.push({ op, body: b, ...(o?.actId ? { actId: toHex(o.actId) } : {}), answer })
    })
  }
  bin(stream: number, data: Uint8Array): void { this.bins.push({ stream, total: decodePeekAck(data)! }) }
  last(op: number): Call { const c = [...this.calls].reverse().find(x => x.op === op); assert.ok(c, `a call of ${op}`); return c }
}

/** A screen that draws when told to (`flush`), as xterm calls back once it parsed. */
class FakeSink implements PeekSink {
  text = ''
  resets = 0
  size = ''
  changes = 0
  readonly #held: (() => void)[] = []
  #dec = new TextDecoder()
  screen(cols: number, rows: number, reset: boolean): void { if (reset) { this.text = ''; this.resets++ } this.size = `${cols}x${rows}` }
  write(data: Uint8Array, drawn: () => void): void { this.text += this.#dec.decode(data, { stream: true }); this.#held.push(drawn) }
  changed(): void { this.changes++ }
  flush(): void { for (const d of this.#held.splice(0)) d() }
}

function bench(window: () => Promise<{ ok: true } | { ok: false; fail: 'cancelled' }> = async () => ({ ok: true })) {
  let clock = 1_000_000
  const timers: { at: number; fn: () => void }[] = []
  const windows: number[] = []
  const p = createPeeker({
    window: () => { windows.push(clock); return window() },
    canType: () => true,
    now: () => clock,
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn }; timers.push(t); return t },
    clearTimer: h => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1) },
  })
  const tick = (ms: number): void => {
    const end = clock + ms
    for (;;) {
      const next = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      timers.splice(timers.indexOf(next), 1)
      clock = Math.max(clock, next.at)
      next.fn()
    }
    clock = end
  }
  return { p, tick, windows }
}

const settle = (): Promise<void> => new Promise(r => setImmediate(r))
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

describe('the flow of a peek (peek.ts)', () => {
  test('frames before the open\'s answer are drawn once it is read; the acknowledgement counts what was DRAWN', async () => {
    const { p, tick } = bench()
    const s = new FakeSession()
    p.attach(s)
    const sink = new FakeSink()
    const run = p.open('slot-1', sink)
    const open = s.last(OPEN)
    assert.deepEqual(open.body, { slotId: 'slot-1' })
    assert.ok(open.actId, 'the open carries the terminal session\'s id')
    // The house writes the screen and the ring right after its answer; the session hands the event over first.
    assert.equal(p.heard(SCREEN, { stream: 7, cols: 100, rows: 30, reset: true }), true)
    p.bin(7, bytes('olá '))
    p.bin(9, bytes('another stream'))
    assert.equal(sink.text, '', 'nothing drawn before the answer names the stream')
    open.answer({ status: RES_STATUS.ok, body: { stream: 7, cols: 100, rows: 30, seq: 0 } })
    await settle()
    assert.deepEqual([sink.text, sink.size, sink.resets], ['olá ', '100x30', 1])
    assert.equal(run.state.s, 'open')
    // A character split between two frames is the screen's to join.
    const e = bytes('é')
    p.bin(7, e.subarray(0, 1))
    p.bin(7, e.subarray(1))
    assert.equal(sink.text, 'olá é')
    tick(1_000)
    assert.deepEqual(s.bins, [], 'arrived is not drawn: no acknowledgement yet')
    sink.flush()
    tick(250)
    assert.deepEqual(s.bins, [{ stream: 7, total: bytes('olá é').length }])
    p.bin(7, new Uint8Array(PEEK_ACK_EVERY_BYTES).fill(0x41))
    sink.flush()
    tick(ACK_GAP_MS)
    assert.equal((s.bins as { total: number }[]).at(-1)!.total, bytes('olá é').length + PEEK_ACK_EVERY_BYTES, '32 KiB drawn: at once')
    // A reset clears; the total still counts from the open.
    p.heard(SCREEN, { stream: 7, cols: 100, rows: 30, reset: true })
    assert.equal(sink.text, '')
    run.close()
    assert.deepEqual(s.last(CLOSE).body, { stream: 7 })
  })

  test('typing: the biometrics first; 0x05 asks it again and the SAME seq goes; slow-down waits and goes again', async () => {
    const { p, tick, windows } = bench()
    const s = new FakeSession()
    p.attach(s)
    const sink = new FakeSink()
    const run = p.open('slot-1', sink)
    s.last(OPEN).answer({ status: RES_STATUS.ok, body: { stream: 3, cols: 80, rows: 24, seq: 0 } })
    await settle()
    assert.equal(run.type('nada'), false, 'read only until "Digitar"')
    await run.startTyping()
    assert.equal(run.typing, 'on')
    assert.equal(windows.length, 1)
    run.type('echo a\r')
    const first = s.last(INPUT)
    assert.deepEqual(first.body, peekInputBody(3, 1, 'echo a\r'))
    assert.equal(typeof (first.body as { pad?: unknown }).pad, 'string', 'every message of keys goes padded')
    run.type('b')
    first.answer({ status: RES_STATUS.presenceRequired, body: {} })
    await settle()
    assert.equal(windows.length, 2, 'the window asked again')
    tick(KEY_GAP_MS)
    const again = s.last(INPUT)
    assert.notEqual(again, first)
    assert.deepEqual(again.body, peekInputBody(3, 1, 'echo a\r'), 'the same message, the same number')
    again.answer({ status: RES_STATUS.limit, body: { error: 'slow-down' } })
    await settle()
    const n = s.calls.length
    tick(500)
    assert.equal(s.calls.length, n, 'it waits')
    tick(1_000)
    assert.deepEqual(s.last(INPUT).body, peekInputBody(3, 1, 'echo a\r'))
    s.last(INPUT).answer({ status: RES_STATUS.ok, body: { seq: 1 } })
    await settle()
    tick(KEY_GAP_MS)
    assert.deepEqual(s.last(INPUT).body, peekInputBody(3, 2, 'b'), 'what gathered goes next')
    s.last(INPUT).answer({ status: RES_STATUS.ok, body: { seq: 2 } })
    await settle()
    run.stopTyping()
    assert.equal(run.type('x'), false)
  })

  test('a cancelled biometrics types nothing and says so', async () => {
    const { p } = bench(async () => ({ ok: false, fail: 'cancelled' }))
    const s = new FakeSession()
    p.attach(s)
    const run = p.open('slot-1', new FakeSink())
    s.last(OPEN).answer({ status: RES_STATUS.ok, body: { stream: 1, cols: 80, rows: 24, seq: 0 } })
    await settle()
    await run.startTyping()
    assert.equal(run.typing, 'off')
    assert.match(run.notice?.text ?? '', /biometria foi cancelada/)
    assert.equal(s.calls.filter(c => c.op === INPUT).length, 0)
  })

  test('a cut: the peek waits; the next session reopens the same terminal session and resends only what it did not take', async () => {
    const { p, tick } = bench()
    const s1 = new FakeSession()
    p.attach(s1)
    const sink = new FakeSink()
    const run = p.open('slot-1', sink)
    const open1 = s1.last(OPEN)
    open1.answer({ status: RES_STATUS.ok, body: { stream: 1, cols: 80, rows: 24, seq: 0 } })
    await settle()
    await run.startTyping()
    run.type('echo 1\r')
    s1.last(INPUT).answer({ status: RES_STATUS.ok, body: { seq: 1 } })
    await settle()
    tick(KEY_GAP_MS)
    run.type('echo 2\r')
    // The session falls with the second message on its way.
    s1.ended = { by: 'route' }
    p.detach()
    s1.last(INPUT).answer({ status: -1, body: {} })
    await settle()
    assert.equal(run.state.s, 'waiting')
    const s2 = new FakeSession()
    p.attach(s2)
    const open2 = s2.last(OPEN)
    assert.equal(open2.actId, open1.actId, 'the same terminal session')
    open2.answer({ status: RES_STATUS.ok, body: { stream: 2, cols: 80, rows: 24, seq: 1 } })
    await settle()
    tick(KEY_GAP_MS)
    assert.deepEqual(s2.last(INPUT).body, peekInputBody(2, 2, 'echo 2\r'), 'the batch the house did not take, once, with its number')
  })

  test('the house closes the peek: the sentence, "Espiar de novo" reopens with the same id; a closed stream of another is not this one', async () => {
    const { p } = bench()
    const s = new FakeSession()
    p.attach(s)
    const run = p.open('slot-1', new FakeSink())
    const open = s.last(OPEN)
    open.answer({ status: RES_STATUS.ok, body: { stream: 4, cols: 80, rows: 24, seq: 0 } })
    await settle()
    p.heard(CLOSED, { stream: 99, why: 'ended' })
    assert.equal(run.state.s, 'open', 'another stream\'s close')
    p.heard(CLOSED, { stream: 4, why: 'stalled' })
    assert.equal(run.state.s, 'closed')
    const st = stateOf(run)
    assert.deepEqual(st.s === 'closed' && [st.again, /conexão lenta/.test(st.text)], [true, true])
    run.again()
    assert.notEqual(s.last(OPEN).actId, open.actId, 'the person\'s touch is a new terminal session')
    const touched = s.last(OPEN).actId
    s.last(OPEN).answer({ status: RES_STATUS.failed, body: { error: 'not-running' } })
    await settle()
    const after = stateOf(run)
    assert.equal(after.s === 'closed' && after.again, false)
    // An automatic reopen (the session fell and came back) keeps the id it has.
    const run2 = p.open('slot-2', new FakeSink())
    const o2 = s.last(OPEN)
    o2.answer({ status: RES_STATUS.ok, body: { stream: 5, cols: 80, rows: 24, seq: 0 } })
    await settle()
    p.detach()
    const s3 = new FakeSession()
    p.attach(s3)
    await settle()
    assert.equal(s3.last(OPEN).actId, o2.actId, 'automatic reopen keeps the id')
    assert.notEqual(touched, o2.actId)
    assert.ok(run2)
  })
})

describe("the record of a process (RR6 6.4, fio-spec 20): the same flow, read only", () => {
  const OPEN_PROC = opByName('peek.proc.open')!.code
  const CLOSE_PROC = opByName('peek.proc.close')!.code

  test('it opens by name with `peek.proc.open`, draws and acknowledges as a terminal, and closes with `peek.proc.close`', async () => {
    const { p, tick } = bench()
    const s = new FakeSession()
    p.attach(s)
    const sink = new FakeSink()
    const run = p.open('build', sink, 'proc')
    assert.equal(run.source, 'proc')
    assert.deepEqual(s.last(OPEN_PROC).body, { name: 'build' })
    assert.equal(s.calls.some(c => c.op === OPEN), false, 'never the terminal op')
    s.last(OPEN_PROC).answer({ status: RES_STATUS.ok, body: { stream: 5, cols: 100, rows: 30, seq: 0 } })
    await settle()
    p.heard(SCREEN, { stream: 5, cols: 100, rows: 30, reset: true })
    p.bin(5, bytes('linha 1\r\n'))
    assert.deepEqual([sink.text, sink.resets, sink.size], ['linha 1\r\n', 1, '100x30'])
    sink.flush()
    tick(300)
    assert.deepEqual(s.bins.at(-1), { stream: 5, total: 9 }, 'acknowledged by what was drawn, as a terminal')
    run.close()
    assert.deepEqual(s.last(CLOSE_PROC).body, { stream: 5 })
    assert.equal(s.calls.some(c => c.op === CLOSE), false)
  })

  test('there is no "Digitar" and no key: not with the write scope (canType is true here), not after asking', async () => {
    const { p, windows } = bench()
    const s = new FakeSession()
    p.attach(s)
    const run = p.open('build', new FakeSink(), 'proc')
    s.last(OPEN_PROC).answer({ status: RES_STATUS.ok, body: { stream: 5, cols: 100, rows: 30, seq: 0 } })
    await settle()
    assert.equal(run.canType, false)
    await run.startTyping()
    assert.deepEqual([run.typing, windows.length], ['off', 0], 'the biometrics is not even asked')
    assert.equal(run.type('rm -rf /\r'), false)
    assert.equal(s.calls.some(c => c.op === INPUT), false)
    // A terminal of the same peeker types as before.
    const term = p.open('slot-1', new FakeSink())
    assert.equal(term.canType, true)
  })

  test('its own words: a process that is gone, a refusal for the scope; the terminal keeps its own', () => {
    assert.match(openRefusal({ status: RES_STATUS.notFound, body: { error: 'unknown-slot' } }, 'proc').text, /Este processo não existe mais/)
    assert.match(openRefusal({ status: RES_STATUS.notFound, body: { error: 'unknown-slot' } }).text, /Esta guia não existe mais/)
    assert.doesNotMatch(openRefusal({ status: RES_STATUS.noScope, body: {} }, 'proc').text, /terminais/)
    assert.equal(openRefusal({ status: RES_STATUS.locked, body: {} }, 'proc').code, 'locked')
  })

  test('a reconnection reopens the same session with the same id, over the process op', async () => {
    const { p } = bench()
    const s1 = new FakeSession()
    p.attach(s1)
    p.open('build', new FakeSink(), 'proc')
    const first = s1.last(OPEN_PROC)
    first.answer({ status: RES_STATUS.ok, body: { stream: 1, cols: 100, rows: 30, seq: 0 } })
    await settle()
    p.detach()
    const s2 = new FakeSession()
    p.attach(s2)
    assert.equal(s2.last(OPEN_PROC).actId, first.actId)
    assert.deepEqual(s2.last(OPEN_PROC).body, { name: 'build' })
  })
})

describe("an agent's last answer, the device's side (RR6 6.4)", () => {
  test('the text goes as it came, with a note when it is old or was cut; "…cortado" never invented', () => {
    assert.deepEqual(answerView({ ok: true, body: { text: 'feito\nem 2 passos', at: '2026-11-28T10:00:00.000Z' } }), { kind: 'text', text: 'feito\nem 2 passos', notes: [], at: '2026-11-28T10:00:00.000Z' })
    const v = answerView({ ok: true, body: { text: 'x', stale: true, cut: true } })
    assert.deepEqual(v.kind === 'text' && v.notes, [ANSWER_TEXT.stale, ANSWER_TEXT.cut])
    assert.match(ANSWER_TEXT.cut, /^…cortado/)
    // A house that sent more than its ceiling is clipped again here, and said so.
    const long = answerView({ ok: true, body: { text: 'a'.repeat(LAST_ANSWER_MAX_CHARS + 10) } })
    assert.deepEqual([long.kind === 'text' && long.text.length, long.kind === 'text' && long.notes], [LAST_ANSWER_MAX_CHARS, [ANSWER_TEXT.cut]])
  })

  test('no answer is a clear sentence; a failure never shows a code', () => {
    for (const body of [{ none: true }, {}, { text: '' }, { text: ' \n ' }, { text: 7 }]) assert.deepEqual(answerView({ ok: true, body }), { kind: 'none', text: 'Este agente ainda não respondeu.' }, JSON.stringify(body))
    assert.equal(answerView({ ok: false, code: 'locked' }).kind, 'error')
    assert.match(answerView({ ok: false, code: 'locked' }).text, /trancou/)
    assert.equal(answerView({ ok: false, code: 'cut' }).text, ANSWER_TEXT.failed)
    assert.doesNotMatch(answerView({ ok: false, code: 'ops-xyz-123' }).text, /xyz/)
  })

  test('the box draws the text as text: no innerHTML anywhere in the view, `textContent` for the answer', () => {
    const src = readFileSync(new URL('../../remote/web/src/last-answer.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/)
    assert.match(src, /pre\.textContent = v\.text/)
  })
})
