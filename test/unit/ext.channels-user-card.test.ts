// Who a user is beside its name, and the card as the form writes it (extensions/channels/renderer/user-rules.ts): nothing the person
// did not touch is lost or changes kind, and a refusal lands on the field it is about.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avatarLook, cardOf, FIELD_REFUSAL, refusalPlace, userTag, valueText, type Card } from '../../extensions/channels/renderer/user-rules.ts'

/** The pair as the form holds it before she touches it. */
const held = (name: string, raw: unknown): { name: string; value: string; raw: unknown; shown: string } => ({ name, value: valueText(raw), raw, shown: valueText(raw) })

test('the tag says the type and the id, cut at 8 only when longer than 20', () => {
  assert.equal(userTag({ type: 'human', id: 'gugac' }), 'humano · gugac')
  assert.equal(userTag({ type: 'soul', id: '3f9a1c20-aaaa-bbbb' }), 'soul · 3f9a1c20-aaaa-bbbb')
  assert.equal(userTag({ type: 'agent', id: '12345678901234567890' }), 'agente · 12345678901234567890')
  assert.equal(userTag({ type: 'agent', id: '123456789012345678901' }), 'agente · 12345678…')
})

test('an avatar is an image only from https or embedded in one of the four kinds', () => {
  assert.deepEqual(avatarLook('🧑'), { text: '🧑' })
  assert.deepEqual(avatarLook('https://a.b/c.png'), { image: 'https://a.b/c.png' })
  assert.deepEqual(avatarLook('data:image/png;base64,AAAA'), { image: 'data:image/png;base64,AAAA' })
  assert.equal(avatarLook('data:image/svg+xml;base64,AAAA'), undefined)
  assert.equal(avatarLook('data:text/html,<b>'), undefined)
  assert.deepEqual(avatarLook('javascript:alert(1)'), { text: 'javascript:alert(1)' })
  assert.equal(avatarLook(undefined), undefined)
})

test('what she did not touch goes back as it was, whatever its kind', () => {
  const list = { a: [1, 2] }
  const fields = [held('idade', 40), held('ativo', false), held('lista', list), { ...held('nota', 'uma\nduas'), value: 'umaduas', shown: 'umaduas' }]
  const r = cardOf({ avatar: '🧑', bio: 'a\nb', bioRaw: 'a\r\nb', bioShown: 'a\nb', fields })
  assert.deepEqual(r, { card: { avatar: '🧑', bio: 'a\r\nb', idade: 40, ativo: false, lista: list, nota: 'uma\nduas' } })
})

test('an edited number or boolean is one again when the text still is; any other text, and a field that was a text, are text', () => {
  const said = (raw: unknown, value: string): unknown => {
    const r = cardOf({ avatar: '', bio: '', fields: [{ ...held('x', raw), value }] })
    return 'card' in r ? r.card.x : r
  }
  assert.equal(said(40, '41'), 41)
  assert.equal(said(40, ' -1.5 '), -1.5)
  assert.equal(said(40, 'true'), true)
  assert.equal(said(true, 'false'), false)
  assert.equal(said(true, '3'), 3)
  for (const text of ['quarenta', '', '007', '0x10', '1e999', 'Infinity']) assert.equal(said(40, text), text)
  assert.equal(said('123', '124'), '124')
})

test('a new pair enters, an edited one is the text written, an empty one and an empty bio go', () => {
  const r = cardOf({ avatar: '', bio: '  ', bioRaw: 'x', bioShown: 'x', fields: [{ ...held('cidade', 'Recife'), value: 'Olinda' }, { name: ' time ', value: 'Sport' }, { name: '', value: '' }] })
  assert.deepEqual(r, { card: { cidade: 'Olinda', time: 'Sport' } as Card })
})

test('a pair with no name, a name twice and the names of the avatar and the bio are refused at the pair', () => {
  const wrong = (...fields: Array<{ name: string; value: string }>): unknown => cardOf({ avatar: '', bio: '', fields })
  assert.deepEqual(wrong({ name: 'a', value: '1' }, { name: '', value: 'x' }), { wrong: 1, why: FIELD_REFUSAL.noName })
  assert.deepEqual(wrong({ name: 'a', value: '1' }, { name: 'a ', value: '2' }), { wrong: 1, why: FIELD_REFUSAL.taken })
  assert.deepEqual(wrong({ name: 'bio', value: 'x' }), { wrong: 0, why: FIELD_REFUSAL.own })
})

test('a refusal of the daemon goes to the field it names, else to the button', () => {
  assert.equal(refusalPlace('avatar: o endereço precisa começar com https://', []), 'avatar')
  assert.equal(refusalPlace('bio tem 1200 caracteres e o limite é 1000: nada foi gravado', []), 'bio')
  assert.equal(refusalPlace('9x: nome de campo: começa com letra', ['ok', '9x']), 1)
  assert.equal(refusalPlace('o cartão sem o avatar tem 5000 bytes', ['ok']), undefined)
})
