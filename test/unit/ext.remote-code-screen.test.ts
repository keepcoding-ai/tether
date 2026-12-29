// "Aparelhos", the authenticator code and the ways of each device (extensions/remote/renderer/code-rules.ts, code-view.ts,
// devices-view.ts) against every state and answer of docs/remote/liberar-edicao.md: the section per state, who is named before
// the key goes, the sheet (wrong, over, time out, another connection, done), the switches and what they warn of. The key is
// followed too: after the QR is drawn it is nowhere in the view, nor in the page, nor in the clipboard.
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { before, describe, test } from 'node:test'
import { codeSection, confirmFail, confirmNote, leftText, removeAsk, standing, waysAfterFlip, waysSection, type CodeStatus } from '../../extensions/remote/renderer/code-rules.ts'
import { untilWords } from '../../extensions/remote/renderer/until-words.ts'
import type { ScreenStatus } from '../../extensions/remote/renderer/devices-screen.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const NOW = new Date(2026, 11, 28, 14, 0).getTime()
const at = (h: number, m: number, day = 28): number => new Date(2026, 11, day, h, m).getTime()
const id = (c: string): string => c.repeat(32)
const dev = (c: string, name: string, over: Record<string, unknown> = {}) =>
  ({ id: id(c), name, state: 'active', access: 'code', biometrics: false, createdAt: new Date(NOW - 1000).toISOString(), scopes: ['attention'], ways: ['lock', 'code'], ...over })
const status = (code: Partial<CodeStatus> | undefined, devices: unknown[] = []): ScreenStatus => ({
  on: true, mode: 'own', relay: 'localhost:9', own: { relay: 'localhost:9' }, portal: { state: 'up' }, link: 'up', sessions: 0, devices,
  ...(code ? { code: { state: 'none', onlyWay: [], ...code } } : {}),
}) as unknown as ScreenStatus
const notes = (s: ScreenStatus): string => codeSection(s, NOW)!.notes.map((n) => n.text).join('\n')

describe('the section of the code', () => {
  test('a daemon of before: no section, no switches', () => {
    assert.equal(codeSection(status(undefined), NOW), undefined)
    assert.equal(codeSection(undefined, NOW), undefined)
    assert.equal(waysSection(dev('a', 'PC') as never, undefined, NOW), undefined)
  })
  test('none and removed offer to make a key; on, to change or remove it', () => {
    assert.deepEqual(codeSection(status({}), NOW)!.acts.map((a) => a.label), ['Ligar o código…'])
    assert.deepEqual(codeSection(status({ state: 'removed' }), NOW)!.acts.map((a) => a.label), ['Fazer chave nova…'])
    const on = codeSection(status({ state: 'on', madeAt: new Date(NOW).toISOString() }), NOW)!
    assert.deepEqual(on.acts.map((a) => a.label), ['Trocar a chave…', 'Remover…'])
    assert.match(on.text, /^Ligado\. Chave feita em 28\/12\/2026\.$/)
  })
  test('onlyWay per state: named as locked (removed), as reading only (none); a revoked one is not named', () => {
    const ds = [dev('a', 'Brave'), dev('b', 'Notebook'), dev('c', 'Velho', { state: 'revoked' })]
    const onlyWay = ds.map((d) => d.id)
    assert.match(notes(status({ state: 'removed', onlyWay }, ds)), /^Brave e Notebook estão trancados, sem ler nem escrever/)
    assert.match(notes(status({ state: 'none', onlyWay: [id('a')] }, ds)), /^Brave espera o código: por enquanto só lê\.$/)
    assert.equal(notes(status({ state: 'on', onlyWay }, ds)), '')
    assert.equal(codeSection(status({ state: 'removed', onlyWay }, ds), NOW)!.intent, 'warn')
  })
  test('blockedUntil and pendingUntil say their hour, and only while they last', () => {
    assert.match(notes(status({ state: 'on', blockedUntil: at(15, 5) })), /^Parado até 15:05: .*PIN, digital e rosto seguem valendo/)
    assert.match(notes(status({ pendingUntil: at(14, 10) })), /espera até 14:10 e some sozinha/)
    assert.equal(notes(status({ state: 'on', blockedUntil: NOW - 1, pendingUntil: NOW - 1 })), '')
  })
  test('the hour of another day says the day', () => {
    assert.equal(untilWords(at(14, 5) - 30_000, NOW), 'até 14:05', 'rounded up, never early')
    assert.equal(untilWords(at(9, 1, 29), NOW), 'até amanhã, 09:01')
    assert.equal(untilWords(at(9, 1, 30), NOW), 'até 30/12, 09:01')
  })
  test('removing warns by name who stays locked, and says when nobody does', () => {
    const ds = [dev('a', 'Brave'), dev('b', 'Notebook')]
    assert.match(removeAsk(status({ state: 'on', onlyWay: [id('a')] }, ds)).text, /^Brave fica trancado na hora, sem ler nem escrever/)
    assert.match(removeAsk(status({ state: 'on', onlyWay: ds.map((d) => d.id) }, ds)).text, /^Brave e Notebook ficam trancados/)
    assert.match(removeAsk(status({ state: 'on' }, ds)).text, /Nenhum fica trancado/)
  })
  test('confirming: what changes for who is there', () => {
    const ds = [dev('a', 'Brave')]
    assert.equal(confirmNote(status({}, ds)), undefined)
    assert.match(confirmNote(status({ onlyWay: [id('a')] }, ds))!, /^Depois de confirmar, Brave pede o código até para ler/)
    assert.match(confirmNote(status({ state: 'on' }, ds))!, /vale até você confirmar esta.*libera de novo/)
  })
  test('wrong and over', () => {
    assert.match(confirmFail({ why: 'wrong', triesLeft: 3 }).text, /Restam 3 tentativas/)
    assert.match(confirmFail({ why: 'wrong', triesLeft: 1 }).text, /Resta 1 tentativa\./)
    assert.equal(confirmFail({ why: 'over', triesLeft: 0 }).over, true)
    assert.deepEqual([leftText(NOW + 599_500, NOW), leftText(NOW + 5_000, NOW), leftText(NOW, NOW)], ['10:00', '0:05', undefined])
  })
})

describe('the ways of a device', () => {
  const st = (ways: string[], biometrics: boolean, code: CodeStatus['state']): string => standing({ biometrics }, ways as never, code)
  test('what each choice means: writes, only reads, locked (the contract\'s "quem lê sem destravar")', () => {
    for (const c of ['none', 'removed', 'on'] as const) {
      assert.equal(st([], true, c), 'reads')
      assert.equal(st(['lock'], true, c), 'writes')
      assert.equal(st(['lock'], false, c), 'reads')
      assert.equal(st(['lock', 'code'], true, c), 'writes')
    }
    for (const ways of [['code'], ['lock', 'code']]) assert.deepEqual((['none', 'removed', 'on'] as const).map((c) => st(ways, false, c)), ['reads', 'locked', 'writes'])
  })
  test('a way on that cannot serve yet says why; off, it says nothing', () => {
    const s = waysSection(dev('a', 'PC') as never, { state: 'none', onlyWay: [] }, NOW)!
    assert.match(s.lines[0]!.hint!, /não registrou nenhum ao parear/)
    assert.match(s.lines[1]!.hint!, /falta a chave/)
    assert.match(s.text, /^Só leitura/)
    const off = waysSection(dev('a', 'PC', { ways: [] }) as never, { state: 'none', onlyWay: [] }, NOW)!
    assert.deepEqual(off.lines.map((l) => [l.on, l.hint]), [[false, undefined], [false, undefined]])
    assert.match(waysSection(dev('a', 'PC', { biometrics: true }) as never, { state: 'on', onlyWay: [], blockedUntil: at(16, 0) }, NOW)!.lines[1]!.hint!, /Parado até 16:00/)
  })
  test('what it registered no longer serves: locked, with the reason, unless the code serves or that way is off', () => {
    const d = (ways: string[]) => dev('a', 'Brave', { ways, stale: true }) as never
    const at = (ways: string[], state: CodeStatus['state']) => waysSection(d(ways), { state, onlyWay: [] }, NOW)!
    for (const state of ['none', 'removed', 'on'] as const) {
      const s = at(['lock'], state)
      assert.deepEqual([s.standing, s.summary], ['locked', 'trancado'])
      assert.match(s.text, /^Trancado: o que ele registrou não serve no endereço atual do app\./)
      assert.match(s.lines[0]!.hint!, /^Não serve mais: /)
      assert.equal(at([], state).standing, 'reads')
    }
    assert.deepEqual((['none', 'removed', 'on'] as const).map((c) => at(['lock', 'code'], c).standing), ['locked', 'locked', 'writes'])
    assert.match(waysAfterFlip(d(['lock', 'code']), 'code', 'on').ask!.text, /outro endereço do app/)
    assert.equal(waysAfterFlip(d(['lock']), 'lock', 'on').ask?.title, 'Deixar Brave ler?')
    const ds = [dev('a', 'Brave', { stale: true }), dev('b', 'Notebook')]
    assert.match(notes(status({ state: 'none', onlyWay: ds.map((x) => x.id) }, ds)), /^Notebook espera o código: por enquanto só lê\.$/)
  })
  test('a switch warns when the device stops writing, is locked, or starts reading with no proof; else it goes', () => {
    const d = (ways: string[], biometrics = false) => dev('a', 'Brave', { ways, biometrics }) as never
    assert.deepEqual(waysAfterFlip(d(['lock', 'code'], true), 'code', 'on'), { ways: ['lock'] })
    assert.deepEqual(waysAfterFlip(d([]), 'code', 'on'), { ways: ['code'] })
    const reads = waysAfterFlip(d(['lock', 'code']), 'code', 'on')
    assert.deepEqual([reads.ways, reads.ask?.title], [['lock'], 'Deixar Brave só para leitura?'])
    assert.match(reads.ask!.text, /^O outro jeito marcado ainda não serve nele/)
    assert.equal(waysAfterFlip(d(['lock'], true), 'lock', 'on').ask?.go, 'Deixar só leitura')
    assert.equal(waysAfterFlip(d(['lock'], true), 'lock', 'removed').ask?.go, 'Deixar só leitura')
    assert.equal(waysAfterFlip(d(['lock', 'code'], true), 'lock', 'removed').ask?.title, 'Trancar Brave?')
    assert.equal(waysAfterFlip(d([]), 'code', 'removed').ask?.title, 'Trancar Brave?')
    assert.equal(waysAfterFlip(d(['code']), 'code', 'removed').ask?.title, 'Deixar Brave ler?')
  })
})

// ---------------------------------------------------------------- the view itself, on the stand-in page

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const URI = `otpauth://totp/Tether:casa?secret=${SECRET}&issuer=Tether&algorithm=SHA1&digits=6&period=30`
interface View { element: FakeElement; paint(): void; dispose(): void; snapshot(): any }
let Devices: new (host: unknown) => View
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }

before(async () => {
  Devices = (await loadView<{ DevicesView: typeof Devices }>('extensions/remote/renderer/devices-view.ts')).DevicesView
  Object.assign(globalThis, { Path2D: class { constructor(_d: string) {} } })
})

function screen(s: ScreenStatus, answers: Record<string, (a: any) => unknown> = {}) {
  const calls: [string, unknown][] = []
  const copied: string[] = []
  let filled = 0
  const h = {
    now: NOW, status: s, calls, copied, get filled() { return filled },
    view: undefined as unknown as View,
    q: (sel: string): FakeElement => { const e = h.view.element.querySelector(sel); assert.ok(e, `no ${sel} in: ${h.view.element.textContent}`); return e },
    click: async (sel: string): Promise<void> => { h.q(sel).click(); await settle() },
    type: async (text: string): Promise<void> => { const i = h.q('[data-field="code"]'); i.value = text; i.fire('input'); await settle() },
  }
  const plain = page.createElement
  page.createElement = (tag) => {
    const e = plain(tag)
    if (tag === 'canvas') Object.assign(e, { width: 0, height: 0, getContext: () => ({ fillRect() {}, scale() {}, fill() { filled++ } }) })
    return e
  }
  h.view = new Devices({
    status: () => h.status, now: () => h.now, refresh: async () => {}, webUrl: () => undefined, openExternal() {}, runCommand() {}, pairTickMs: 1e6,
    shield: async () => {},
    copy: (t: string) => { copied.push(t) },
    request: async (name: string, a: unknown) => { calls.push([name, a]); return answers[name]?.(a) },
  })
  page.body.append(h.view.element)
  h.view.paint()
  return h
}
const made = (): unknown => ({ uri: URI, expiresAt: NOW + 600_000 })

describe('making the key', () => {
  test('QR, wrong, then right: the section says it is on, and the key is nowhere', async () => {
    const tries = [{ confirmed: false, why: 'wrong', triesLeft: 4 }, { confirmed: true }]
    const h = screen(status({}), { 'code.new': made, 'code.confirm': () => tries.shift() })
    await h.click('[data-rr="code-new"]')
    let c = h.view.snapshot().code
    assert.deepEqual([c.sheet.phase, c.sheet.drawn, h.filled], ['code', true, 1])
    assert.equal(h.q('.rr-main').hidden, true)
    assert.equal(h.q('[data-role="code-clock"]').textContent, '10:00')
    assert.equal(h.q('[data-rr="code-go"]').disabled, true)
    // The key: not in the view's state, not in an attribute or a text of the page, not copied.
    const all = inspect(h.view, { depth: 14, maxArrayLength: null, maxStringLength: null, showHidden: true })
    for (const s of [SECRET, 'otpauth:']) assert.equal(all.includes(s), false, 'the key stayed in the view')
    await h.type('111 111')
    assert.equal(h.q('[data-rr="code-go"]').disabled, false)
    await h.click('[data-rr="code-go"]')
    assert.match(h.view.snapshot().code.sheet.text, /Restam 4 tentativas/)
    assert.equal(h.q('[data-field="code"]').value, '')
    await h.type('222222')
    h.status = status({ state: 'on' })
    h.q('[data-field="code"]').fire('keydown', { key: 'Enter' })
    await settle()
    c = h.view.snapshot().code
    assert.equal(c.sheet, undefined)
    assert.match(c.state, /✓ Código do autenticador ligado.*Ligado\./)
    assert.equal(h.q('.rr-main').hidden, false)
    assert.deepEqual(h.calls, [['code.new', undefined], ['code.confirm', { code: '111111' }], ['code.confirm', { code: '222222' }]])
    assert.deepEqual(h.copied, [])
    h.view.dispose()
  })
  for (const [name, answer] of [
    ['the tries are over', () => ({ confirmed: false, why: 'over', triesLeft: 0 })],
    ['the key is of another connection', () => { throw Object.assign(new Error('essa chave é de outra tela'), { code: 'door-denied' }) }],
  ] as const) {
    test(`${name}: the QR goes and another is offered`, async () => {
      const h = screen(status({}), { 'code.new': made, 'code.confirm': answer })
      await h.click('[data-rr="code-new"]')
      await h.type('123456')
      await h.click('[data-rr="code-go"]')
      const c = h.view.snapshot().code.sheet
      assert.deepEqual([c.phase, c.drawn, h.view.element.querySelector('canvas')], ['over', false, null])
      await h.click('[data-rr="code-again"]')
      assert.deepEqual([h.view.snapshot().code.sheet.phase, h.view.snapshot().code.sheet.drawn], ['code', true])
      h.view.dispose()
    })
  }
  test('the time runs out by itself', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    const h = screen(status({}), { 'code.new': made })
    await h.click('[data-rr="code-new"]')
    h.now += 1_000
    t.mock.timers.tick(1000)
    assert.equal(h.q('[data-role="code-clock"]').textContent, '9:59')
    h.now += 600_000
    t.mock.timers.tick(1000)
    assert.equal(h.view.snapshot().code.sheet.phase, 'over')
    h.view.dispose()
  })
  test('a refusal of code.new is said in the section; another of code.confirm, in the sheet', async () => {
    const no = (): never => { throw new Error('não deu') }
    const a = screen(status({}), { 'code.new': no })
    await a.click('[data-rr="code-new"]')
    assert.match(a.view.snapshot().code.state, /não deu/)
    a.view.dispose()
    const b = screen(status({}), { 'code.new': made, 'code.confirm': no })
    await b.click('[data-rr="code-new"]')
    await b.type('123456')
    await b.click('[data-rr="code-go"]')
    assert.match(b.view.snapshot().code.sheet.text, /não deu/)
    b.q('[data-field="code"]').fire('keydown', { key: 'Escape' })
    assert.equal(b.view.snapshot().code.sheet, undefined, 'Esc closes')
    b.view.dispose()
  })
})

describe('removing the key and choosing the ways, on the screen', () => {
  test('"Remover…" names who is locked and does nothing until it is confirmed', async () => {
    const h = screen(status({ state: 'on', onlyWay: [id('a')] }, [dev('a', 'Brave')]))
    await h.click('[data-rr="code-remove"]')
    assert.match(h.view.snapshot().dialog.text, /^Brave fica trancado/)
    await h.click('[data-rr="ask-cancel"]')
    assert.deepEqual(h.calls, [])
    await h.click('[data-rr="code-remove"]')
    await h.click('[data-rr="ask-go"]')
    assert.deepEqual(h.calls, [['code.remove', undefined]])
    assert.equal(h.view.snapshot().dialog, undefined)
    h.view.dispose()
  })
  test('the switches: the last way that serves asks first; another goes at once; a refusal is said on the device', async () => {
    let refuse = false
    const h = screen(status({ state: 'on' }, [dev('a', 'Brave')]), { 'device.ways': () => { if (refuse) throw new Error('aparelho desconhecido') } })
    await h.click('[data-rr="device-more"]')
    assert.deepEqual(h.view.element.querySelectorAll('[data-rr="way"]').map((b) => [b.textContent, b.getAttribute('aria-checked')]),
      [['PIN, digital ou rosto deste aparelho', 'true'], ['Código do autenticador', 'true']])
    await h.click('[data-way="lock"]')
    assert.deepEqual(h.calls, [['device.ways', { device: id('a'), ways: ['code'] }]])
    await h.click('[data-way="code"]')
    assert.match(h.q('.rr-dialog-box').textContent, /^Deixar Brave só para leitura\?/)
    assert.equal(h.calls.length, 1)
    refuse = true
    await h.click('[data-rr="ask-go"]')
    assert.deepEqual(h.calls[1], ['device.ways', { device: id('a'), ways: ['lock'] }])
    assert.match(h.q('.rr-free').textContent, /aparelho desconhecido/)
    h.view.dispose()
  })
})
