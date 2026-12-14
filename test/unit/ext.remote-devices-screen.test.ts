// The words and states of "Aparelhos" (proposal v3, extensions/remote/renderer/devices-screen.ts): the head's state per
// status (first time, off, on, without the server, refused), "N de até 32", a device's line, the server form that never
// starts empty, and the four ways of adding a device.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { askOf, canWords, deviceLine, devicesTitle, keepPlan, pairWays, screenState, serverDraft, serverPlan, STALE_DAEMON_HINT, staleDaemonRefusal, type ScreenStatus } from '../../extensions/remote/renderer/devices-screen.ts'
import { devicesModel, KEEP_DOWN, KEEP_RELAY, KEEP_UNAVAILABLE, KEEP_TERMS, type RemoteStatusInput } from '../../extensions/remote/rules.ts'

const NOW = Date.parse('2026-12-13T12:00:00Z')
const OWN = 'ws://localhost:9/v1/house'
const dev = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id: id.padEnd(32, '0'), name, state: 'active', access: 'code', createdAt: '2026-12-13T11:00:00Z', lastSeenAt: '2026-12-13T11:57:00Z', ...extra,
})
const base = (over: Partial<ScreenStatus> = {}): ScreenStatus => ({
  on: false, mode: 'off', portal: { state: 'off' }, link: 'down', sessions: 0, devices: [], ...over,
} as ScreenStatus)

describe('remote screen: the state first', () => {
  test('no news: unknown, nothing to do', () => {
    assert.equal(screenState(undefined).kind, 'unknown')
  })
  test('never chosen a server: the first time', () => {
    const s = screenState(base())
    assert.deepEqual([s.kind, s.title, s.intent], ['first', 'Use este tether pelo celular', 'off'])
  })
  test('off with a server of before: "desligado", the devices kept, the server named', () => {
    const s = screenState(base({ last: 'own', relay: 'localhost:9', own: { relay: 'localhost:9', relayUrl: OWN }, devices: [dev('a', 'iPhone'), dev('b', 'Brave')] as never }))
    assert.deepEqual([s.kind, s.title, s.server, s.paired], ['off', 'Acesso pelo celular desligado', 'localhost:9', 2])
    assert.equal(s.text, 'Seus 2 aparelhos continuam pareados e voltam sozinhos quando você ligar.')
  })
  test('on and up: green, who is connected', () => {
    const s = screenState(base({ on: true, mode: 'own', relay: 'localhost:9', portal: { state: 'up' }, link: 'up', devices: [dev('a', 'iPhone')] as never, live: [{ deviceId: 'a'.padEnd(32, '0'), since: '2026-12-13T11:59:00Z' }] }))
    assert.deepEqual([s.kind, s.intent, s.title, s.text], ['on', 'ok', 'Seu tether está acessível pelo celular', 'iPhone conectado agora.'])
  })
  test('on without reaching the server: not "off", the warning colour', () => {
    const s = screenState(base({ on: true, mode: 'own', relay: 'localhost:9', portal: { state: 'up' }, link: 'down' }))
    assert.deepEqual([s.kind, s.intent, s.title], ['down', 'warn', 'Sem conexão com o servidor'])
    assert.match(s.text, /^localhost:9 não responde agora/)
  })
  test('refused: red, with the reason', () => {
    const s = screenState(base({ on: true, mode: 'own', portal: { state: 'refused', reason: 'saiu com o código 3' } }))
    assert.deepEqual([s.kind, s.intent, s.text], ['refused', 'bad', 'saiu com o código 3'])
  })
})

describe('remote screen: the devices', () => {
  test('"N de até 32" while on; the count alone otherwise', () => {
    assert.equal(devicesTitle(2, true), 'Seus aparelhos · 2 de até 32')
    assert.equal(devicesTitle(2, false), 'Seus aparelhos · 2')
  })
  test('a device\'s line: connected or seen, and what it may do', () => {
    const s = base({ on: true, mode: 'own', portal: { state: 'up' }, link: 'up', devices: [dev('a', 'iPhone', { scopes: ['attention', 'channels'] }), dev('b', 'Brave')] as never, live: [{ deviceId: 'a'.padEnd(32, '0'), since: '2026-12-13T11:59:00Z' }] })
    const rows = devicesModel(s as RemoteStatusInput, NOW).rows
    assert.equal(deviceLine(rows.find(r => r.name === 'iPhone')!), 'conectado agora · pode 2 de 16 coisas')
    assert.equal(deviceLine(rows.find(r => r.name === 'Brave')!), 'visto há 3 min')
    assert.equal(canWords({ scopes: [] }), undefined)
  })
  test('every destructive act asks, in the screen\'s words', () => {
    assert.deepEqual(askOf('revoke', 'iPhone'), { title: 'Desconectar iPhone?', text: 'Ele perde o acesso na hora. Para voltar, será preciso adicioná-lo de novo.', go: 'Desconectar' })
    assert.equal(askOf('off').go, 'Desligar')
    assert.match(askOf('server').text, /deixam de entrar/)
  })
})

describe('remote screen: the server', () => {
  test('the form starts from the address in force, never empty when there is one', () => {
    assert.deepEqual(serverDraft(base({ own: { relay: 'localhost:9', relayUrl: OWN, webUrl: 'https://pwa.example/' } })), { relayUrl: OWN, webUrl: 'https://pwa.example/' })
    assert.deepEqual(serverDraft(base()), { relayUrl: '', webUrl: '' })
  })
  test('what it sends, and why it cannot', () => {
    assert.match(serverPlan(base(), { relayUrl: '', webUrl: '' }).error ?? '', /Digite o endereço do servidor/)
    assert.match(serverPlan(base(), { relayUrl: 'ws://relay.exemplo/v1/house', webUrl: '' }).error ?? '', /servidor inválido/)
    assert.match(serverPlan(base(), { relayUrl: OWN, webUrl: 'ftp://x' }).error ?? '', /página do celular inválido/)
    assert.deepEqual(serverPlan(base(), { relayUrl: OWN, webUrl: '' }), { voids: false, args: { relay: 'own', relayUrl: OWN, webUrl: '' } })
  })
  test('another server with devices paired asks first', () => {
    const s = base({ on: true, relay: 'localhost:9', devices: [dev('a', 'iPhone')] as never })
    const p = serverPlan(s, { relayUrl: 'ws://localhost:10/v1/house', webUrl: '' })
    assert.equal(p.voids, true)
    assert.equal(p.args?.confirmRelayChange, true)
    assert.equal(serverPlan(s, { relayUrl: OWN, webUrl: '' }).voids, false, 'the same server asks nothing')
  })
})

describe('remote screen: the Keep\'s relay', () => {
  const KEEP_HOST = 'relay.tether.keepcoding.app'
  const accepted = { version: KEEP_TERMS.version, at: '2026-12-13T11:00:00.000Z' }
  test('the first time it is the choice: the text, "Aceitar e ligar", the version read in the request; accepted, "Ligar" alone', () => {
    assert.equal(screenState(base()).kind, 'first')
    assert.deepEqual(keepPlan(base()), { terms: KEEP_TERMS.text, label: 'Aceitar e ligar', voids: false, args: { relay: 'keep', accept: KEEP_TERMS.version } })
    assert.deepEqual(keepPlan(base({ accepted })), { label: 'Ligar', voids: false, args: { relay: 'keep' } })
    const newer = keepPlan(base({ accepted, keepTerms: { version: KEEP_TERMS.version + 1, text: 'Texto novo.' } }))
    assert.deepEqual([newer?.terms, newer?.args.accept], ['Texto novo.', KEEP_TERMS.version + 1], 'the text of the daemon, asked again')
    assert.equal(keepPlan(base(), false), undefined, 'withdrawn: not offered')
  })
  test('from an own server: the same host asks nothing, another one with devices paired asks first', () => {
    const on = (relay: string): ScreenStatus => base({ on: true, mode: 'own', last: 'own', relay, devices: [dev('a', 'iPhone')] as never })
    assert.deepEqual([keepPlan(on(KEEP_HOST))?.voids, keepPlan(on(KEEP_HOST))?.args], [false, { relay: 'keep', accept: KEEP_TERMS.version }])
    assert.deepEqual([keepPlan(on('localhost:9'))?.voids, keepPlan(on('localhost:9'))?.args.confirmRelayChange], [true, true])
    assert.equal(keepPlan({ ...on('localhost:9'), devices: [] })?.voids, false, 'nobody paired: nothing to lose')
    assert.equal(new URL(KEEP_RELAY.relayUrl).host, KEEP_HOST)
  })
  test('on it, or off after it, the screen says its name and never its address', () => {
    const up = screenState(base({ on: true, mode: 'keep', last: 'keep', relay: KEEP_HOST, accepted, portal: { state: 'up' }, link: 'up' }))
    assert.deepEqual([up.kind, up.server, up.keep], ['on', 'Relay da Keep', true])
    const off = screenState(base({ last: 'keep', relay: KEEP_HOST, accepted }))
    assert.deepEqual([off.kind, off.server, off.keep], ['off', 'Relay da Keep', true])
    const down = screenState(base({ on: true, mode: 'keep', last: 'keep', relay: KEEP_HOST, accepted, portal: { state: 'up' }, link: 'down' }))
    assert.match(down.text, /^O Relay da Keep não responde agora/)
    assert.equal(screenState(base({ on: true, mode: 'own', relay: KEEP_HOST, portal: { state: 'up' }, link: 'up' })).keep, undefined)
  })
})

describe('remote screen: adding a device', () => {
  const v = { pairId: 'p'.repeat(32), state: 'open' as const, expiresAt: NOW + 120_000, code: '677946652637872', qr: '#pair=abc' }
  test('with the page known: the link carries it, the code in groups of three', () => {
    const w = pairWays(v, 'https://pwa.example/app')
    assert.deepEqual([w.link, w.code, w.codeText, w.noLink], ['https://pwa.example/app/#pair=abc', '677946652637872', '677 946 652 637 872', undefined])
  })
  test('without it: no link, and the reason', () => {
    const w = pairWays(v, undefined)
    assert.equal(w.link, undefined)
    assert.match(w.noLink ?? '', /não sabe o endereço da página do celular/)
  })
})

describe('remote screen: a tetherd older than the screen', () => {
  test('the screen says the Keep is up and the tetherd refuses it as unavailable: the restart hint', () => {
    assert.equal(staleDaemonRefusal(KEEP_UNAVAILABLE, true), true)
    assert.equal(staleDaemonRefusal(KEEP_DOWN, true), true)
    assert.equal(staleDaemonRefusal(`Erro: ${KEEP_UNAVAILABLE}`, true), true)
  })
  test('the sentence the tetherd of 8cbe6658 sends is still matched (it is fixed in that build)', () => {
    assert.equal(staleDaemonRefusal('O relay da Keep ainda não está disponível.', true), true)
    assert.equal(staleDaemonRefusal('O relay da Keep está indisponível: a remota não liga por ele. Escolha o seu relay ou espere ele voltar.', true), true)
  })
  test('the screen also says it is not available: the refusal stays as it is', () => {
    assert.equal(staleDaemonRefusal(KEEP_UNAVAILABLE, false), false)
    assert.equal(staleDaemonRefusal(KEEP_DOWN, false), false)
  })
  test('any other error, or none, is not it', () => {
    assert.equal(staleDaemonRefusal('sem relay válido configurado', true), false)
    assert.equal(staleDaemonRefusal('', true), false)
    assert.equal(staleDaemonRefusal(undefined, true), false)
  })
  test('the words', () => {
    assert.equal(STALE_DAEMON_HINT, 'O tether foi atualizado, mas uma parte dele ainda é a antiga. Reinicie o tetherd para ligar o Relay da Keep.')
  })
})
