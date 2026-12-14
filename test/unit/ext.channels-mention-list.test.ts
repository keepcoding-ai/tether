// The pure rules of the "@" autocomplete (extensions/channels/renderer/mentions.ts): trigger, filter, token, insertion, spans.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'
import { applyMention, applyPick, channelChoices, channelSpans, filterChannelOptions, filterMentionOptions, listTrigger, mentionedNames, mentionSpans, mentionToken, mentionTrigger, plain } from '../../extensions/channels/renderer/mentions.ts'

const NAMES = ['claude · conferente', 'codex · conferência', 'soul · bancada']

test('the trigger: @ at the start or after whitespace, with the term up to the caret', () => {
  assert.deepEqual(mentionTrigger('@', 1), { start: 0, term: '' })
  assert.deepEqual(mentionTrigger('oi @cla', 7), { start: 3, term: 'cla' })
  assert.deepEqual(mentionTrigger('oi\n@so', 6), { start: 3, term: 'so' })
  assert.deepEqual(mentionTrigger('oi @cla pronto', 7), { start: 3, term: 'cla' }, 'the caret in the middle reads up to itself')
})

test('no trigger: e-mail, caret past a space, no @', () => {
  assert.equal(mentionTrigger('a@b', 3), undefined)
  assert.equal(mentionTrigger('oi @cla ', 8), undefined)
  assert.equal(mentionTrigger('oi', 2), undefined)
  assert.equal(mentionTrigger('@@a', 3), undefined)
})

test('filter: todos first, anywhere in the name, case- and accent-blind', () => {
  assert.deepEqual(filterMentionOptions('', NAMES).map(o => o.name), ['todos', ...NAMES])
  assert.deepEqual(filterMentionOptions('CONFER', NAMES).map(o => o.name), NAMES.filter(n => n.includes('confer')))
  assert.deepEqual(filterMentionOptions('conferencia', NAMES).map(o => o.name), ['codex · conferência'])
  assert.deepEqual(filterMentionOptions('tod', NAMES).map(o => o.name), ['todos'])
  assert.deepEqual(filterMentionOptions('zzz', NAMES), [])
  assert.equal(plain('Conferência'), 'conferencia')
})

test('the token is a segment that resolves back to that member alone', () => {
  assert.equal(mentionToken('claude · conferente', NAMES), 'claude')
  assert.equal(mentionToken('soul · bancada', NAMES), 'soul')
  assert.equal(mentionToken('todos', NAMES), 'todos')
  const twins = ['claude · bancada', 'soul · bancada']
  assert.equal(mentionToken('soul · bancada', twins), 'soul')
})

test('insertion replaces @term with "@token " and puts the caret after the space', () => {
  const t = mentionTrigger('oi @cla pronto', 7)!
  assert.deepEqual(applyMention('oi @cla pronto', t, 7, 'claude'), { text: 'oi @claude  pronto', caret: 11 })
})

test('the "#" trigger: same rules as "@", and it says which mark opened', () => {
  assert.deepEqual(listTrigger('#', 1), { mark: '#', start: 0, term: '' })
  assert.deepEqual(listTrigger('veja #ob', 8), { mark: '#', start: 5, term: 'ob' })
  assert.deepEqual(listTrigger('oi @cla', 7), { mark: '@', start: 3, term: 'cla' })
  assert.equal(listTrigger('a#b', 3), undefined, 'a "#" inside a word does not trigger')
  assert.equal(listTrigger('veja #ob ', 9), undefined)
  assert.equal(mentionTrigger('veja #ob', 8), undefined, 'the "@" rules ignore "#"')
})

test('the "#" list: groups first (Conversas, Mesas, Efforts), the rule\'s order inside, the current channel last, even when typing', () => {
  const at = new Date().toISOString()
  const ch = (id: string, name: string, extra: Partial<ChannelSummary> = {}): ChannelSummary =>
    ({ id, name, title: name, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: at, ...extra })
  const open = [
    ch('e', 'obra-effort', { linked: true }), ch('m', 'obra-mesa', { desk: 'd' }), ch('t3', 'obra 10'), ch('t2', 'obra 2'),
    ch('t1', 'Óbito'), ch('t0', 'zeta'), ch('x', 'obra-velha', { closed: { at, by: 'user' } as ChannelSummary['closed'] }),
  ]
  const all = channelChoices(open, 't2')
  assert.deepEqual(all.map(c => c.name), ['Óbito', 'obra 2', 'obra 10', 'zeta', 'obra-mesa', 'obra-effort'], 'closed is out')
  assert.deepEqual(filterChannelOptions('', all).map(c => c.name), ['Óbito', 'obra 10', 'zeta', 'obra-mesa', 'obra-effort', 'obra 2'], 'the current one goes last')
  assert.deepEqual(filterChannelOptions('obra', all).map(c => c.name), ['obra 10', 'obra-mesa', 'obra-effort', 'obra 2'], 'a term keeps the order of the groups')
  assert.deepEqual(filterChannelOptions('OBITO', all).map(c => c.name), ['Óbito'])
})

test('the "#" list with stars: favourites first in the name order, the current one last even when starred, no headers', () => {
  const at = new Date().toISOString()
  const ch = (id: string, name: string, extra: Partial<ChannelSummary> = {}): ChannelSummary =>
    ({ id, name, title: name, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: at, ...extra })
  const open = [
    ch('a', 'alfa'), ch('z', 'zeta', { starred: true }), ch('m', 'mesa-x', { desk: 'd', starred: true }),
    ch('e', 'effort-y', { linked: true, starred: true }), ch('b', 'beta', { starred: true }),
    ch('x', 'velha', { starred: true, closed: { at, by: 'user' } as ChannelSummary['closed'] }),
  ]
  const all = channelChoices(open, 'b')
  assert.deepEqual(all.map(c => c.name), ['beta', 'effort-y', 'mesa-x', 'zeta', 'alfa'], 'closed stays out even with a star')
  assert.ok(all.every(c => Object.keys(c).sort().join() === 'current,name'), 'only names: no headers')
  assert.deepEqual(filterChannelOptions('', all).map(c => c.name), ['effort-y', 'mesa-x', 'zeta', 'alfa', 'beta'], 'the current starred channel goes last')
})

test('the "#" filter: anywhere in the name, case- and accent-blind, the current channel last', () => {
  const chans = [{ name: 'obra', current: true }, { name: 'conferência', current: false }, { name: 'obras-gerais', current: false }]
  assert.deepEqual(filterChannelOptions('', chans).map(c => c.name), ['conferência', 'obras-gerais', 'obra'])
  assert.deepEqual(filterChannelOptions('OBR', chans).map(c => c.name), ['obras-gerais', 'obra'])
  assert.deepEqual(filterChannelOptions('conferencia', chans).map(c => c.name), ['conferência'])
  assert.deepEqual(filterChannelOptions('zzz', chans), [])
})

test('the "#" insertion puts "#name " and leaves the "@" rules alone', () => {
  const t = listTrigger('veja #ob pronto', 8)!
  assert.deepEqual(applyPick('veja #ob pronto', t, 8, 'obra', '#'), { text: 'veja #obra  pronto', caret: 11 })
})

test('"#" spans: only whole names of known channels, case-blind', () => {
  const text = 'veja #Obra, #nada e a#obra e #obras'
  assert.deepEqual(channelSpans(text, ['obra']), [{ start: 5, end: 10, name: 'obra' }])
  assert.deepEqual(channelSpans('#obra-x', ['obra']), [], 'the name must be whole')
  assert.deepEqual(mentionedNames('veja #obra', ['obra']), [], 'a "#" never addresses anybody')
})

test('spans: only mentions of known members, with the @', () => {
  const text = 'oi @soul e @fulano, @todos'
  assert.deepEqual(mentionSpans(text, NAMES), [{ start: 3, end: 8, name: 'soul · bancada' }])
  assert.equal(text.slice(3, 8), '@soul')
})

test('"#" list: a term of digits only is an issue number and offers no channel', () => {
  const chans = [{ name: 'sala-16', current: false }, { name: '16-norte', current: false }]
  assert.deepEqual(filterChannelOptions('16', chans), [])
  assert.deepEqual(filterChannelOptions('sala-1', chans).map(c => c.name), ['sala-16'])
  assert.deepEqual(filterChannelOptions('sa', chans).map(c => c.name), ['sala-16'])
  assert.equal(filterChannelOptions('', chans).length, 2)
})
