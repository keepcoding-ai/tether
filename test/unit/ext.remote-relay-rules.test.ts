// The relay of the remote (RR8 step 5, extensions/remote/rules.ts): off / the Keep's / the person's own, the migration of
// the config of before, the Keep's terms accepted with their version, and the relay section of the screen (what going
// ahead does, the terms, the trust sentence, the warning that a change leaves the paired devices out).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { audOf } from '../../src/remoted/relay.ts'
import {
  acceptCurrent, KEEP_RELAY, KEEP_TERMS, OWN_TRUST, pairedRelay, parseConfig, relayAud, relayChangeVoids, relayDraft, relayPanel, RELAY_CHANGE_WARNING, RELAY_OPTIONS,
  servedRelay, type DeviceView, type RemoteStatusInput,
} from '../../extensions/remote/rules.ts'

const OWN = 'wss://relay.minha.casa/v1/house'
const WEB = 'https://app.minha.casa/'

describe('the config: off by default; the config of before migrates without losing anything', () => {
  test('nothing chosen yet (no file, an unreadable one, an empty object): off, no relay, no acceptance', () => {
    for (const text of [undefined, 'not json', '{}', 'null']) {
      const c = parseConfig(text)
      assert.deepEqual(c, { v: 2, mode: 'off', houseName: 'tether' }, String(text))
      assert.equal(servedRelay(c), undefined)
    }
  })

  test('v1 on:false: off, its relay and app address kept as the last own relay', () => {
    const c = parseConfig(JSON.stringify({ v: 1, on: false, relayUrl: OWN, webUrl: WEB, houseName: 'Casa' }))
    assert.deepEqual(c, { v: 2, mode: 'off', last: 'own', relayUrl: OWN, webUrl: WEB, houseName: 'Casa' })
    assert.equal(servedRelay(c), undefined)
    assert.deepEqual(pairedRelay(c), { relayUrl: OWN, webUrl: WEB }, 'the devices still belong to it')
  })

  test('v1 on:true with a relay: own with that relay, and NO acceptance of the Keep\'s terms', () => {
    const c = parseConfig(JSON.stringify({ v: 1, on: true, relayUrl: OWN, webUrl: WEB, houseName: 'Casa' }))
    assert.deepEqual(c, { v: 2, mode: 'own', last: 'own', relayUrl: OWN, webUrl: WEB, houseName: 'Casa' })
    assert.equal(c.accepted, undefined)
    assert.deepEqual(servedRelay(c), { relayUrl: OWN, webUrl: WEB })
    // Even when the relay of before is the Keep's address: it was configured by hand, nobody accepted anything.
    assert.equal(parseConfig(JSON.stringify({ on: true, relayUrl: KEEP_RELAY.relayUrl })).mode, 'own')
  })

  test('v1 on:true without a relay: off (nothing to serve)', () => {
    assert.deepEqual(parseConfig(JSON.stringify({ on: true })), { v: 2, mode: 'off', houseName: 'tether' })
  })

  test('v2 round trip; a v2 file that does not hold together falls back to off', () => {
    const accepted = { version: 1, at: '2026-11-29T10:00:00.000Z' }
    const keep = { v: 2, mode: 'keep', last: 'keep', relayUrl: OWN, accepted, houseName: 'Casa' }
    assert.deepEqual(parseConfig(JSON.stringify(keep)), keep)
    assert.deepEqual(servedRelay(parseConfig(JSON.stringify(keep)), true), { relayUrl: KEEP_RELAY.relayUrl, webUrl: KEEP_RELAY.webUrl })
    // T8-9: the Keep's relay taken down (or not up yet, as built) serves nothing, whatever the config says.
    assert.equal(servedRelay(parseConfig(JSON.stringify(keep)), false), undefined)
    assert.deepEqual(servedRelay(parseConfig(JSON.stringify(keep))), KEEP_RELAY.available ? servedRelay(parseConfig(JSON.stringify(keep)), true) : undefined)
    assert.deepEqual(servedRelay(parseConfig(JSON.stringify({ ...keep, mode: 'own', last: 'own' })), false), { relayUrl: OWN }, 'an own relay does not depend on it')
    assert.equal(parseConfig(JSON.stringify({ ...keep, accepted: undefined })).mode, 'off', 'keep without an acceptance')
    assert.equal(parseConfig(JSON.stringify({ ...keep, accepted: { version: 0, at: accepted.at } })).mode, 'off', 'an acceptance of no version')
    assert.equal(parseConfig(JSON.stringify({ v: 2, mode: 'own' })).mode, 'off', 'own without a relay')
    assert.equal(parseConfig(JSON.stringify({ v: 2, mode: 'later' })).mode, 'off', 'an unknown mode')
    assert.equal(parseConfig(JSON.stringify({ v: 2, mode: 'off', last: 'own' })).last, undefined, 'a last own relay that is not there')
  })
})

describe('the Keep\'s terms: accepted with the version read', () => {
  test('the current version counts; an older one asks again', () => {
    assert.equal(acceptCurrent(undefined), false)
    assert.equal(acceptCurrent({ version: KEEP_TERMS.version, at: 'x' }), true)
    assert.equal(acceptCurrent({ version: KEEP_TERMS.version - 1, at: 'x' }), false)
    assert.match(KEEP_TERMS.text, /^O relay não lê o que passa por ele: tudo vai cifrado de ponta a ponta\./)
    assert.match(KEEP_TERMS.text, /Quem publica o app web que você abre no aparelho faz parte da confiança\.$/)
  })

  test('the Keep\'s addresses live in one place and pass the transport rules', () => {
    assert.match(KEEP_RELAY.relayUrl, /^wss:\/\/[^/]+\/v1\/house$/)
    assert.match(KEEP_RELAY.webUrl, /^https:\/\//)
  })
})

describe('a relay change leaves the paired devices out (their tickets carry the relay host)', () => {
  test('the aud is the portal\'s (audOf); only another host voids, another path does not', () => {
    for (const u of [OWN, KEEP_RELAY.relayUrl, 'ws://localhost:9/v1/house', 'wss://Relay.Exemplo:8443/x']) assert.equal(relayAud(u), audOf(u), u)
    const c = parseConfig(JSON.stringify({ on: true, relayUrl: OWN }))
    assert.equal(relayChangeVoids(c, 'wss://relay.minha.casa/outro'), false, 'same host')
    assert.equal(relayChangeVoids(c, KEEP_RELAY.relayUrl), true)
    assert.equal(relayChangeVoids(parseConfig(undefined), KEEP_RELAY.relayUrl), false, 'never on: no device to lose')
  })
})

const device = (id: string, state: DeviceView['state'] = 'active'): DeviceView =>
  ({ id, name: 'Telefone', state, access: 'code', createdAt: '2026-11-29T10:00:00.000Z' }) as DeviceView
const status = (o: Partial<RemoteStatusInput> = {}): RemoteStatusInput =>
  ({ on: false, mode: 'off', portal: { state: 'off' }, link: 'down', sessions: 0, devices: [], ...o })

describe('the relay section of the screen', () => {
  test('off by default: "Desligada" picked, nothing to do; the three options in the person\'s words', () => {
    const s = status()
    const p = relayPanel(s, relayDraft(s))
    assert.equal(p.current, 'off')
    assert.equal(p.action, 'none')
    assert.deepEqual(p.options.map((o) => o.label), ['Desligada', 'Relay da Keep', 'Relay próprio'])
  })

  test('as built, the Keep\'s relay is not up: its option disabled with the sentence; picked anyway, nothing to do', () => {
    assert.equal(KEEP_RELAY.available, false)
    const p = relayPanel(status(), { choice: 'keep', relayUrl: '', webUrl: '' })
    assert.deepEqual([p.action, p.goLabel, p.terms, p.args], ['none', undefined, undefined, undefined])
    assert.deepEqual(p.options.find((o) => o.id === 'keep'), { ...RELAY_OPTIONS[1], disabled: true, why: 'Ainda não disponível.' })
    assert.ok(p.options.filter((o) => o.id !== 'keep').every((o) => !o.disabled), 'off and own stay')
    assert.equal(relayPanel(status(), { choice: 'keep', relayUrl: '', webUrl: '' }, true).options[1]!.disabled, undefined, 'up: the option is there')
  })

  // From here on the Keep's relay is up (the third argument): the path it will take once published.
  test('the Keep\'s relay never accepted: the terms and "Aceitar e ligar", with the version in the request', () => {
    const p = relayPanel(status(), { choice: 'keep', relayUrl: '', webUrl: '' }, true)
    assert.equal(p.action, 'accept-on')
    assert.equal(p.goLabel, 'Aceitar e ligar')
    assert.equal(p.terms, KEEP_TERMS.text)
    assert.deepEqual(p.args, { relay: 'keep', accept: KEEP_TERMS.version })
  })

  test('accepted already: "Ligar" without the terms; on it with an older version: it stays on and asks again', () => {
    const accepted = { version: KEEP_TERMS.version, at: '2026-11-29T10:00:00.000Z' }
    const p = relayPanel(status({ accepted }), { choice: 'keep', relayUrl: '', webUrl: '' }, true)
    assert.deepEqual([p.action, p.goLabel, p.terms], ['on', 'Ligar', undefined])
    assert.deepEqual(p.args, { relay: 'keep' })
    const on = status({ on: true, mode: 'keep', last: 'keep', accepted })
    assert.equal(relayPanel(on, relayDraft(on), true).action, 'none')
    const old = status({ on: true, mode: 'keep', last: 'keep', accepted: { version: KEEP_TERMS.version - 1, at: accepted.at } })
    const q = relayPanel(old, relayDraft(old), true)
    assert.deepEqual([q.action, q.goLabel, q.terms], ['accept', 'Aceitar', KEEP_TERMS.text])
    assert.match(q.notice ?? '', /segue ligada/)
  })

  test('own: the trust sentence and no terms; the relay is required and checked; the same addresses again do nothing', () => {
    const p = relayPanel(status(), { choice: 'own', relayUrl: OWN, webUrl: WEB })
    assert.deepEqual([p.action, p.goLabel, p.trust, p.terms, p.error], ['on', 'Ligar', OWN_TRUST, undefined, undefined])
    assert.deepEqual(p.args, { relay: 'own', relayUrl: OWN, webUrl: WEB })
    assert.match(relayPanel(status(), { choice: 'own', relayUrl: '', webUrl: '' }).error ?? '', /Digite o endereço do relay/)
    assert.match(relayPanel(status(), { choice: 'own', relayUrl: 'ws://relay.exemplo', webUrl: '' }).error ?? '', /relay inválido/)
    assert.match(relayPanel(status(), { choice: 'own', relayUrl: OWN, webUrl: 'http://app.exemplo' }).error ?? '', /app do celular inválido/)
    const on = status({ on: true, mode: 'own', last: 'own', relay: 'relay.minha.casa', own: { relay: 'relay.minha.casa', webUrl: WEB } })
    assert.equal(relayPanel(on, relayDraft(on)).action, 'none', 'nothing typed: the own relay in force')
    const web = relayPanel(on, { choice: 'own', relayUrl: '', webUrl: 'https://outro.app/' })
    assert.deepEqual([web.action, web.goLabel, web.warn], ['on', 'Salvar', undefined])
  })

  test('a change of relay with paired devices warns and asks the confirmation; a revoked one does not count', () => {
    const on = status({ on: true, mode: 'own', last: 'own', relay: 'relay.minha.casa', own: { relay: 'relay.minha.casa' }, devices: [device('a'.repeat(32))] })
    const keep = relayPanel(on, { choice: 'keep', relayUrl: '', webUrl: '' }, true)
    assert.equal(keep.warn, RELAY_CHANGE_WARNING)
    assert.equal(keep.args?.confirmRelayChange, true)
    const other = relayPanel(on, { choice: 'own', relayUrl: 'wss://outro.relay/v1/house', webUrl: '' })
    assert.equal(other.warn, RELAY_CHANGE_WARNING)
    assert.equal(relayPanel(on, { choice: 'own', relayUrl: 'wss://relay.minha.casa/v2', webUrl: '' }).warn, undefined, 'same host')
    const revoked = { ...on, devices: [device('b'.repeat(32), 'revoked')] }
    assert.equal(relayPanel(revoked, { choice: 'keep', relayUrl: '', webUrl: '' }, true).warn, undefined)
    const off = { ...on, on: false, mode: 'off' as const }
    assert.equal(relayPanel(off, { choice: 'keep', relayUrl: '', webUrl: '' }, true).warn, RELAY_CHANGE_WARNING, 'off, the devices still belong to the last relay')
    assert.deepEqual(relayPanel(on, { choice: 'off', relayUrl: '', webUrl: '' }).action, 'off')
  })
})
