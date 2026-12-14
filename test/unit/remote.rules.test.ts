// The pure rules of the remote's app screen (RR2.2, extensions/remote/rules.ts): the state icon, the devices' rows, the
// pairing card's phases and words, the typed digits, the confirmations; the QR encoder (renderer/qr.ts) against a vector
// checked module by module with node-qrcode; and the "Aparelhos" section of the Regency's Sistema (system-rules.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SCOPES } from '../../src/remoted/house.ts'
import { PAIR_TTL_MS, PAIR_SAS_WINDOW_MS } from '../../src/remote/constants.ts'
import {
  burnWords, chosenScopes, clockWords, codeGroups, confirmOf, devicesModel, liveCount, migrateScopes, originAllowed, PAIR_SCOPES, pairScreen,
  parseConfig, parseRegistry, qrPayload, qrStepWords, remoteIcon, sanitizeLive, SAS_WARNING, SAS_WINDOW_MS, sasDigits, scopeBits,
  SCOPE_MIGRATION_IDS, SCOPE_NEEDS, SCOPE_WORDS, scopeWords, serializeRegistry, webUrlAllowed, withScopes, type DeviceEntry, type RemoteStatusInput,
} from '../../extensions/remote/rules.ts'
import { encodeQr, qrPath, versionFor } from '../../extensions/remote/renderer/qr.ts'
import { systemModelOf, type SystemInput } from '../../extensions/regency/system-rules.ts'

const NOW = Date.parse('2026-11-27T12:00:00Z')
const iso = (minAgo: number): string => new Date(NOW - minAgo * 60_000).toISOString()
const dev = (id: string, name: string, o: Partial<RemoteStatusInput['devices'][number]> = {}): RemoteStatusInput['devices'][number] =>
  ({ id, name, state: 'active', access: 'code', biometrics: false, createdAt: iso(60 * 24 * 2), ...o })
const status = (o: Partial<RemoteStatusInput> = {}): RemoteStatusInput =>
  ({ on: true, relay: 'relay.exemplo', portal: { state: 'up' }, link: 'up', sessions: 0, fingerprint: 'abcd efgh ijkl mnop qrst', devices: [], ...o })

describe('the state icon', () => {
  test('no answer, off, on with nobody, N connected, trouble', () => {
    assert.equal(remoteIcon(undefined).kind, 'unknown')
    const off = remoteIcon(status({ on: false }))
    assert.deepEqual([off.kind, off.state, off.badge], ['off', 'idle', undefined])
    assert.match(off.title, /desligado/)
    const idle = remoteIcon(status())
    assert.deepEqual([idle.kind, idle.state], ['idle', 'ok'])
    assert.match(idle.title, /nenhum aparelho conectado/)
    const live = remoteIcon(status({ sessions: 3, live: [{ deviceId: 'a', since: iso(1) }, { deviceId: 'b', since: iso(1) }] }))
    assert.deepEqual([live.kind, live.badge, live.state], ['live', 2, 'ok'])
    assert.match(live.title, /2 aparelhos conectados/)
    assert.match(remoteIcon(status({ sessions: 2, live: [{ deviceId: 'a', since: iso(1) }] })).title, /1 aparelho conectado agora/)
    assert.deepEqual([remoteIcon(status({ link: 'down' })).kind, remoteIcon(status({ link: 'down' })).state], ['trouble', 'warn'])
    const refused = remoteIcon(status({ portal: { state: 'refused', reason: 'pasta aberta' } }))
    assert.equal(refused.state, 'error')
    assert.match(refused.title, /pasta aberta/)
  })

  test('the icon counts DEVICES, never sessions; zero when off or when nobody is live', () => {
    assert.equal(liveCount(status({ sessions: 3 })), 0, 'sessions without a live device count nothing')
    assert.equal(liveCount(status({ sessions: 3, live: [{ deviceId: 'a', since: iso(1) }, { deviceId: 'a', since: iso(2) }, { deviceId: 'b', since: iso(1) }] })), 2)
    assert.equal(liveCount(status({ on: false, sessions: 3, live: [{ deviceId: 'a', since: iso(1) }] })), 0)
  })

  test('what the extension passes on of the portal\'s live list: hex id, ISO instant, a word of the vocabulary; nothing else', () => {
    const id = 'ab'.repeat(16)
    assert.deepEqual(sanitizeLive([
      { deviceId: id, since: iso(3), doing: 'watching', extra: 'segredo' },
      { deviceId: 'cd'.repeat(16), since: iso(1), doing: 'lendo o canal #x' },
      { deviceId: 'nao-hex', since: iso(1) },
      { deviceId: id, since: 'ontem' },
      null,
    ]), [{ deviceId: id, since: iso(3), doing: 'watching' }, { deviceId: 'cd'.repeat(16), since: iso(1) }])
    assert.deepEqual(sanitizeLive('x'), [])
    assert.deepEqual(sanitizeLive(undefined), [])
  })
})

describe('the devices', () => {
  test('rows: declared name as such, last use, how it was paired; revoked ones only counted', () => {
    const m = devicesModel(status({
      devices: [dev('b2', 'Tablet'), dev('a1', 'Telefone', { lastSeenAt: iso(5), access: 'qr' }), dev('c3', 'Velho', { state: 'revoked' }), dev('d4', 'Novo', { state: 'pending' })],
    }), NOW)
    assert.deepEqual(m.rows.map(r => r.id), ['d4', 'b2', 'a1'], 'by name')
    const tel = m.rows.find(r => r.id === 'a1')!
    assert.equal(tel.lastText, 'último uso há 5 min')
    assert.equal(tel.pairedText, 'pareado há 2 d pelo QR')
    assert.match(tel.nameTip, /^Nome que o aparelho declarou/)
    assert.equal(m.rows.find(r => r.id === 'b2')!.lastText, 'nunca usado')
    assert.equal(m.rows.find(r => r.id === 'd4')!.stateText, 'Concluindo o pareamento')
    assert.equal(m.revoked, 1)
    assert.equal(m.empty, undefined)
    assert.deepEqual(m.can, { on: false, off: true, pair: true })
    assert.match(m.headText, /^Ligada pelo relay relay\.exemplo · nenhum aparelho conectado$/)
  })

  test('per device: "Ligado agora há X" with what it does, or "Desligado"; "Encerrar sessão" only for a device that is on', () => {
    const none = devicesModel(status({ sessions: 1, devices: [dev('a1', 'Telefone')] }), NOW)
    assert.equal(none.rows[0]!.can.end, false)
    assert.equal(none.rows[0]!.liveText, 'Desligado')
    const m = devicesModel(status({
      sessions: 3, devices: [dev('a1', 'Alfa'), dev('b2', 'Beta')],
      live: [{ deviceId: 'b2', since: iso(12), doing: 'watching' }, { deviceId: 'b2', since: iso(3) }, { deviceId: 'zz', since: iso(1), doing: 'qualquer coisa' }],
    }), NOW)
    assert.deepEqual(m.rows.map(r => [r.id, r.live, r.can.end]), [['b2', true, true], ['a1', false, false]])
    assert.equal(m.rows[0]!.liveText, 'Ligado agora há 12 min · acompanhando quem espera você', 'the oldest session, the word of the vocabulary')
    assert.equal(m.rows[1]!.liveText, 'Desligado')
    assert.match(m.headText, /2 aparelhos conectados$/, 'the head counts devices live (an unknown one too)')
    const odd = devicesModel(status({ devices: [dev('a1', 'Alfa')], live: [{ deviceId: 'a1', since: iso(1), doing: 'lendo #segredo' }] }), NOW)
    assert.equal(odd.rows[0]!.liveText, 'Ligado agora há 1 min', 'a word out of the vocabulary says nothing')
  })

  test('off: nothing connected, only "Ligar"; pairing waits; trouble says why; no answer is said too', () => {
    const off = devicesModel(status({ on: false, sessions: 2, devices: [dev('a1', 'Telefone')] }), NOW)
    assert.deepEqual(off.can, { on: true, off: false, pair: false })
    assert.equal(off.pairWhy, 'Ligue a remota para parear')
    assert.match(off.rows[0]!.liveText, /a remota está desligada/)
    assert.equal(off.headIntent, 'off')
    const down = devicesModel(status({ link: 'down' }), NOW)
    assert.equal(down.pairWhy, 'Sem conexão com o relay agora')
    assert.equal(down.headIntent, 'warn')
    assert.equal(devicesModel(status(), NOW).empty, 'Nenhum aparelho pareado.')
    assert.equal(devicesModel(undefined, NOW).can.pair, false)
  })

  test('the confirmations of the destructive acts name what falls', () => {
    assert.match(confirmOf('off').sentence, /Todos os aparelhos perdem a conexão/)
    assert.equal(confirmOf('off').go, 'Desligar a remota')
    assert.match(confirmOf('revoke', 'Telefone').sentence, /^Revogar Telefone\?/)
    assert.equal(confirmOf('revoke').go, 'Revogar aparelho')
    assert.equal(confirmOf('end', 'Telefone').go, 'Encerrar sessão')
  })
})

describe('the pairing card', () => {
  const begun = { pairId: 'ab'.repeat(16), state: 'open' as const, expiresAt: NOW + PAIR_TTL_MS, code: '123 456 789 012 345', qr: '#pair=AQ', fingerprint: 'abcd' }

  test('open: the code and the 2-minute clock; cancel always; no field yet', () => {
    const s = pairScreen(begun, NOW)
    assert.equal(s.phase, 'code')
    assert.equal(s.clock, '2:00')
    assert.equal(s.clockText, 'O código vale por mais 2:00')
    assert.equal(s.canCancel, true)
    assert.equal(s.canType, false)
    assert.equal(pairScreen(begun, NOW + 45_500).clock, '1:15')
    const late = pairScreen(begun, NOW + PAIR_TTL_MS + 1)
    assert.deepEqual([late.phase, late.canCancel], ['over', false])
    assert.match(late.outcome!, /venceu/)
    assert.equal(pairScreen({ ...begun, state: 'revealed' }, NOW).phase, 'arriving')
  })

  test('waiting for the digits: the declared name, what it may do, the warning, its own 2-minute window', () => {
    const v = { ...begun, state: 'waiting-sas' as const, device: { declaredName: 'Telefone do teste', caps: 1, access: 'code' as const }, triesLeft: 3 }
    const s = pairScreen(v, NOW + 10_000, NOW)
    assert.equal(s.phase, 'confirm')
    assert.equal(s.deviceName, 'Telefone do teste')
    assert.equal(s.warning, SAS_WARNING)
    assert.match(SAS_WARNING, /Se alguém \(pessoa ou agente, num canal ou num terminal\) lhe disser quais números digitar, não digite/)
    assert.deepEqual(s.scopes, scopeWords(PAIR_SCOPES))
    assert.equal(s.clock, '1:50')
    assert.equal(s.triesText, undefined)
    assert.equal(s.canType, true)
    assert.equal(pairScreen({ ...v, triesLeft: 2 }, NOW, NOW).triesText, 'Números errados: restam 2 tentativas.')
    assert.equal(pairScreen({ ...v, triesLeft: 1 }, NOW, NOW).triesText, 'Números errados: resta 1 tentativa.')
    assert.equal(pairScreen(v, NOW + SAS_WINDOW_MS, NOW).canType, false, 'the window is over: the field closes')
    assert.equal(SAS_WINDOW_MS, PAIR_SAS_WINDOW_MS)
  })

  test('confirmed, done, burned: the outcome in words; a burn by each reason', () => {
    assert.equal(pairScreen({ ...begun, state: 'confirmed' }, NOW).phase, 'finishing')
    const done = pairScreen({ ...begun, state: 'done', device: { declaredName: 'Telefone', caps: 0, access: 'code' } }, NOW)
    assert.deepEqual([done.phase, done.outcomeIntent], ['done', 'ok'])
    assert.match(done.outcome!, /^Telefone já alcança este tether/)
    const wrong = pairScreen({ ...begun, state: 'burned', burnReason: 'sas-wrong' }, NOW)
    assert.deepEqual([wrong.phase, wrong.title, wrong.outcomeIntent], ['over', 'Pareamento recusado', 'bad'])
    assert.match(wrong.outcome!, /Três vezes/)
    assert.equal(pairScreen({ ...begun, state: 'burned', burnReason: 'cancelled' }, NOW).title, 'Pareamento cancelado')
    for (const r of ['expired', 'collision', 'reveal-mismatch', 'key-reuse', 'protocol', 'p3-timeout', 'sas-wrong', 'sas-window', 'no-ack', 'route-closed', 'cancelled']) {
      assert.notEqual(burnWords(r), burnWords('desconhecido'), r)
    }
  })

  test('the typed digits: only digits, at most six; the code in groups; the clock never negative', () => {
    assert.deepEqual(sasDigits(' 12-34 5'), { digits: '12345', complete: false })
    assert.deepEqual(sasDigits('123 456'), { digits: '123456', complete: true })
    assert.deepEqual(sasDigits('1234567'), { digits: '123456', complete: true })
    assert.deepEqual(sasDigits('abc'), { digits: '', complete: false })
    assert.deepEqual(codeGroups('123 456 789 012 345'), ['123', '456', '789', '012', '345'])
    assert.deepEqual(codeGroups('123456789012345'), ['123', '456', '789', '012', '345'], 'a raw code is grouped too')
    assert.equal(clockWords(-5), '0:00')
    assert.equal(clockWords(61_000), '1:01')
  })

  test('what a pairing grants is the portal\'s default, each scope in words', () => {
    assert.deepEqual([...PAIR_SCOPES], [...DEFAULT_SCOPES])
    for (const w of scopeWords(PAIR_SCOPES)) assert.match(w, /^[a-zà-ú ,]+( \(Direto\))?$/, w)
    assert.deepEqual(scopeWords(['peek:browser', 'peek:browser:person']), ['ver as guias do navegador dos agentes', 'ver a sua guia do navegador'])
  })

  test('the QR payload: the PWA address with the fragment, or the fragment alone', () => {
    assert.equal(qrPayload('#pair=AQ'), '#pair=AQ')
    assert.equal(qrPayload('#pair=AQ', 'https://remota.exemplo'), 'https://remota.exemplo/#pair=AQ')
    assert.equal(qrPayload('#pair=AQ', 'https://remota.exemplo/app/#x'), 'https://remota.exemplo/app/#pair=AQ')
    assert.match(qrStepWords(undefined), /não sabe o endereço do app do celular.*digite o código/)
    assert.match(qrStepWords('https://remota.exemplo'), /aponte a câmera para o QR/)
  })

  test('the phone app\'s address: https, or http only for localhost; no credentials, no fragment; kept by the config', () => {
    for (const ok of ['https://remota.exemplo', 'https://remota.exemplo/app/', 'http://localhost:5173/']) assert.equal(webUrlAllowed(ok), true, ok)
    for (const bad of ['http://remota.exemplo', 'http://127.0.0.1:5173', 'https://u:p@remota.exemplo', 'https://remota.exemplo/#x', 'javascript:alert(1)', 'ftp://x', '', 42, `https://x.exemplo/${'a'.repeat(600)}`]) {
      assert.equal(webUrlAllowed(bad), false, String(bad))
    }
    assert.equal(parseConfig(JSON.stringify({ on: true, relayUrl: 'wss://r.exemplo', webUrl: 'https://remota.exemplo' })).webUrl, 'https://remota.exemplo')
    assert.equal(parseConfig(JSON.stringify({ on: true, webUrl: 'http://remota.exemplo' })).webUrl, undefined, 'a bad address in the file is not used')
  })
})

describe('the QR encoder', () => {
  // Checked module by module against node-qrcode (byte mode, level M, mask 3), version 1.
  const VECTOR = ['111111101111001111111', '100000101001101000001', '101110100100001011101', '101110101111101011101', '101110100110001011101', '100000100000001000001', '111111101010101111111', '000000001100000000000', '101101110110001001011', '101110010100100100111', '001101101100111101011', '001100001000100111001', '110100110011000100000', '000000001110001001000', '111111101110000111010', '100000101011110001101', '101110100001001111100', '101110101110010100110', '101110101101010101100', '100000100001101010001', '111111101011110011100']

  test('a fixed vector, module by module', () => {
    const m = encodeQr('#pair=AAAA', { level: 'M', mask: 3 })
    assert.deepEqual([m.version, m.size, m.mask], [1, 21, 3])
    const rows: string[] = []
    for (let y = 0; y < m.size; y++) rows.push([...m.cells.subarray(y * m.size, (y + 1) * m.size)].join(''))
    assert.deepEqual(rows, VECTOR)
  })

  test('versions by length; a pairing link fits; too long is refused; the path draws only dark modules', () => {
    assert.equal(versionFor(14, 'M'), 1)
    assert.equal(versionFor(15, 'M'), 2)
    assert.equal(versionFor(2331, 'M'), 40)
    assert.equal(versionFor(2332, 'M'), undefined)
    const link = `https://remota.exemplo/#pair=${'A'.repeat(118)}`
    const m = encodeQr(link)
    assert.ok(m.version <= 8, `version ${m.version}`)
    assert.ok(m.mask >= 0 && m.mask < 8)
    assert.throws(() => encodeQr('x'.repeat(3000)), RangeError)
    const small = encodeQr('a', { mask: 0 })
    const dark = small.cells.reduce((n, c) => n + c, 0)
    const area = (qrPath(small).match(/h(\d+)/g) ?? []).reduce((n, h) => n + Number(h.slice(1)), 0)
    assert.equal(area, dark)
  })
})

describe('"Aparelhos" in the Regency\'s Sistema', () => {
  const base: SystemInput = { now: NOW, procs: [], agents: [], profiles: [], folders: [] }

  test('absent without the remote (the five sections as before); present before Ajustes, its count the connected ones', () => {
    assert.deepEqual(systemModelOf(base).sections.map(s => s.id), ['processes', 'ronda', 'profiles', 'projects', 'settings'])
    assert.equal(systemModelOf(base).devices, undefined)
    const m = systemModelOf({ ...base, devices: { on: true, devices: 2, live: 1, text: 'ligado' } })
    assert.deepEqual(m.sections.map(s => s.id), ['processes', 'ronda', 'profiles', 'projects', 'devices', 'settings'])
    assert.deepEqual(m.sections[4], { id: 'devices', label: 'Aparelhos', count: 1, dot: false })
    assert.deepEqual(m.devices, { on: true, devices: 2, live: 1, text: 'ligado' })
  })
})

describe('the registry: scope migrations, once per device, marked on the device (v stays 1)', () => {
  const OLD = ['attention', 'channels', 'regency:read', 'peek:terminal:read', 'peek:browser']
  const entry = (o: Partial<DeviceEntry> = {}): DeviceEntry => ({
    deviceId: 'ab'.repeat(16), pubD: '04' + '11'.repeat(64), name: 'Telefone', access: 'code', state: 'active', scopes: [...OLD],
    createdAt: iso(60), maxVerUsed: 1, tickets: [], usedKeyIds: [], denied: [], ...o,
  })

  test('a device paired before, with peek:browser, gets peek:browser:person and the marker', () => {
    const r = migrateScopes([entry()])
    assert.equal(r.migrated, 1)
    assert.deepEqual(r.devices[0]!.scopes, [...OLD, 'peek:browser:person', 'chats', 'direct', 'items'])
    assert.deepEqual(r.devices[0]!.scopeMigrations, ['person-tab', 'chats', 'direct', 'items'])
    assert.deepEqual([...SCOPE_MIGRATION_IDS], ['person-tab', 'chats', 'direct', 'items'])
  })

  test('without peek:browser it does not get it, but is marked (turning peek:browser on later does not bring it back)', () => {
    const r = migrateScopes([entry({ scopes: ['attention'] })])
    assert.deepEqual([r.migrated, r.devices[0]!.scopes, r.devices[0]!.scopeMigrations], [1, ['attention'], ['person-tab', 'chats', 'direct', 'items']])
  })

  test('chats (M2): a device that could see the desks (regency:read) gets the chats once; one that could not, does not', () => {
    // Already given the person's tab: only the chats' migration runs.
    const seen = migrateScopes([entry({ scopeMigrations: ['person-tab'] })])
    assert.equal(seen.migrated, 1)
    assert.deepEqual(seen.devices[0]!.scopes, [...OLD, 'chats', 'direct', 'items'])
    assert.deepEqual(seen.devices[0]!.scopeMigrations, ['person-tab', 'chats', 'direct', 'items'])
    const blind = migrateScopes([entry({ scopes: ['attention', 'channels'], scopeMigrations: ['person-tab'] })])
    assert.deepEqual([blind.migrated, blind.devices[0]!.scopes, blind.devices[0]!.scopeMigrations], [1, ['attention', 'channels'], ['person-tab', 'chats', 'direct', 'items']])
    // The person switched chats off after it: it stays off.
    const off = migrateScopes([{ ...seen.devices[0]!, scopes: [...OLD] }])
    assert.equal(off.migrated, 0)
    assert.ok(!off.devices[0]!.scopes.includes('chats'))
    // A device that already holds chats is not given it twice.
    const held = migrateScopes([entry({ scopes: [...OLD, 'chats'], scopeMigrations: ['person-tab'] })])
    assert.deepEqual(held.devices[0]!.scopes, [...OLD, 'chats', 'direct', 'items'])
  })

  test('direct: who could see the terminals reads the Direto, who could type in them writes to it; once, and kept off after', () => {
    const marks = ['person-tab', 'chats']
    const both = migrateScopes([entry({ scopes: [...OLD, 'peek:terminal:write'], scopeMigrations: marks })])
    assert.deepEqual([both.migrated, both.devices[0]!.scopes, both.devices[0]!.scopeMigrations], [1, [...OLD, 'peek:terminal:write', 'direct', 'direct:write', 'items'], [...marks, 'direct', 'items']])
    const reads = migrateScopes([entry({ scopeMigrations: marks })])
    assert.deepEqual(reads.devices[0]!.scopes, [...OLD, 'direct', 'items'], 'peek:terminal:read alone: the Direto read only')
    const none = migrateScopes([entry({ scopes: ['attention', 'chats', 'regency:read'], scopeMigrations: marks })])
    assert.deepEqual([none.devices[0]!.scopes, none.devices[0]!.scopeMigrations], [['attention', 'chats', 'regency:read', 'items'], [...marks, 'direct', 'items']], 'chats or the desks never bring the Direto')
    const off = migrateScopes([{ ...both.devices[0]!, scopes: [...OLD] }])
    assert.equal(off.migrated, 0)
  })

  test('items: who could see the desks reads issues, boards and efforts, who could manage agents acts on them; once, marked, kept off after', () => {
    const marks = ['person-tab', 'chats', 'direct']
    const both = migrateScopes([entry({ scopes: [...OLD, 'manage:agents'], scopeMigrations: marks })])
    assert.deepEqual([both.migrated, both.devices[0]!.scopes, both.devices[0]!.scopeMigrations], [1, [...OLD, 'manage:agents', 'items', 'items:write'], [...marks, 'items']])
    const reads = migrateScopes([entry({ scopeMigrations: marks })])
    assert.deepEqual(reads.devices[0]!.scopes, [...OLD, 'items'], 'regency:read alone: reading only')
    // manage:agents without regency:read: items:write needs items (SCOPE_NEEDS), so neither comes.
    const blind = migrateScopes([entry({ scopes: ['attention', 'manage:agents'], scopeMigrations: marks })])
    assert.deepEqual([blind.devices[0]!.scopes, blind.devices[0]!.scopeMigrations], [['attention', 'manage:agents'], [...marks, 'items']])
    // Given once: the person switched them off after it, and they stay off; a second run changes nothing.
    const off = migrateScopes([{ ...both.devices[0]!, scopes: [...OLD, 'manage:agents'] }])
    assert.deepEqual([off.migrated, off.devices[0]!.scopes], [0, [...OLD, 'manage:agents']])
    assert.deepEqual(migrateScopes(both.devices).migrated, 0)
    // A device that already holds them is not given them twice.
    const held = migrateScopes([entry({ scopes: [...OLD, 'manage:agents', 'items', 'items:write'], scopeMigrations: marks })])
    assert.deepEqual(held.devices[0]!.scopes, [...OLD, 'manage:agents', 'items', 'items:write'])
    assert.equal(SCOPE_NEEDS['items:write'], 'items')
    assert.deepEqual(scopeWords(['items', 'items:write']), ['ver issues, quadros e frentes', 'mexer em issues e quadros e responder decisões'])
  })

  test('marked and without the scope (the person switched it off): stays without; nothing to write', () => {
    const d = entry({ scopeMigrations: ['person-tab', 'chats', 'direct', 'items'] })
    const r = migrateScopes([d])
    assert.equal(r.migrated, 0)
    assert.equal(r.devices[0], d, 'the same row, untouched')
    assert.ok(!r.devices[0]!.scopes.includes('peek:browser:person'))
  })

  test('twice is once; a revoked device is left alone; a marker that does not parse never raises power', () => {
    const once = migrateScopes([entry(), entry({ deviceId: 'cd'.repeat(16), state: 'revoked' })])
    const twice = migrateScopes(once.devices)
    assert.equal(twice.migrated, 0)
    assert.deepEqual(twice.devices, once.devices)
    assert.equal(once.devices[1]!.scopeMigrations, undefined)
    const odd = migrateScopes([entry({ scopeMigrations: 'person-tab' as unknown as string[] })])
    assert.deepEqual([odd.migrated, odd.devices[0]!.scopes, odd.devices[0]!.scopeMigrations], [1, OLD, ['person-tab', 'chats', 'direct', 'items']])
  })

  test('fields the registry does not know, and an unknown applied id, survive the read, the migration and the write', () => {
    const text = JSON.stringify({ v: 1, devices: [{ ...entry({ scopes: [...OLD, 'future:scope'] }), futureField: { x: 1 }, scopeMigrations: ['future-one'] }] })
    const read = parseRegistry(text)
    assert.equal(read.dropped, 0)
    const r = migrateScopes(read.devices)
    const back = JSON.parse(serializeRegistry(r.devices)) as { v: number; devices: Record<string, unknown>[] }
    assert.equal(back.v, 1)
    assert.deepEqual(back.devices[0]!.futureField, { x: 1 })
    assert.deepEqual(back.devices[0]!.scopes, [...OLD, 'future:scope', 'peek:browser:person', 'chats', 'direct', 'items'])
    assert.deepEqual(back.devices[0]!.scopeMigrations, ['future-one', 'person-tab', 'chats', 'direct', 'items'])
  })

  test('the person\'s choice: known families only (refused, never dropped), SCOPE_FAMILIES order, the hierarchy applied', () => {
    assert.deepEqual(chosenScopes(['peek:browser', 'attention', 'attention']), { scopes: ['attention', 'peek:browser'] })
    assert.deepEqual(chosenScopes(['attention', 'peek:browser:person']), { scopes: ['attention'] }, 'the "Você" tab goes with peek:browser')
    assert.deepEqual(chosenScopes(['peek:browser', 'peek:browser:person']), { scopes: ['peek:browser', 'peek:browser:person'] })
    assert.deepEqual(chosenScopes(['attention', 'peek:terminal:write']), { scopes: ['attention'] }, 'typing goes with seeing the terminals')
    assert.deepEqual(chosenScopes(['peek:terminal:read', 'peek:terminal:write']), { scopes: ['peek:terminal:read', 'peek:terminal:write'] })
    assert.deepEqual(chosenScopes([]), { scopes: [] })
    assert.deepEqual(chosenScopes(['attention', 'admin']), { refused: 'unknown' })
    for (const bad of [undefined, 'attention', [1], [null], Array(100).fill('attention')]) assert.deepEqual(chosenScopes(bad), { refused: 'shape' }, JSON.stringify(bad))
  })

  test('the choice written: foreign scopes of a newer version kept, every migration marked; the audit\'s bits', () => {
    const d = withScopes(entry({ scopes: [...OLD, 'future:scope'], scopeMigrations: ['future-one'] }), ['attention'])
    assert.deepEqual([d.scopes, d.scopeMigrations], [['attention', 'future:scope'], ['future-one', 'person-tab', 'chats', 'direct', 'items']])
    assert.equal(migrateScopes([d]).migrated, 0, 'no migration after the person chose')
    assert.equal(scopeBits(['attention']), '1')
    assert.equal(scopeBits(['peek:browser:person', 'future:scope']), (1 << 10).toString(16))
  })

  test('only the app sets a device\'s scopes; the bench widens it to cli/test, never to a remote', () => {
    assert.equal(originAllowed('device.scopes', 'app', false), true)
    for (const c of ['cli', 'test', 'remote', undefined]) assert.equal(originAllowed('device.scopes', c, false), false, String(c))
    assert.equal(originAllowed('device.scopes', 'remote', true), false)
  })

  test('the row carries every scope in the person\'s words, on or off; the "Você" tab off without peek:browser', () => {
    const m = devicesModel(status({ devices: [dev('a1', 'Telefone', { scopes: ['attention', 'peek:browser:person'] }), dev('b2', 'Velho')] }), NOW)
    const tel = m.rows.find(r => r.id === 'a1')!
    assert.deepEqual(tel.scopes.map(s => s.id), Object.keys(SCOPE_WORDS))
    assert.deepEqual(tel.scopes.find(s => s.id === 'attention'), { id: 'attention', words: 'ver quem espera você', on: true })
    assert.deepEqual(tel.scopes.find(s => s.id === 'peek:browser:person'), { id: 'peek:browser:person', words: 'ver a sua guia do navegador', on: false, needs: 'peek:browser' })
    assert.equal(tel.can.scopes, true)
    const old = m.rows.find(r => r.id === 'b2')!
    assert.deepEqual([old.scopes, old.can.scopes], [[], false], 'a daemon that did not say them: nothing to switch')
  })
})
