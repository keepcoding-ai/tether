// The one place that finds links in a text to read (app/shared/linkify.ts), the kinds an extension serves (link-kinds.ts) and
// what the menu and the quick view make of the new targets (agent, speech, effort). Pure.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { linkify, type LinkifyFacts, type LinkifyPiece } from '../../app/shared/linkify.ts'
import { registeredKindOf } from '../../app/shared/links.ts'
import { linkKindHandler, registerLinkKind } from '../../app/renderer/link-kinds.ts'
import { linkCopyText, linkMenuPlan, type LinkMenuLine } from '../../app/renderer/link-menu-rules.ts'
import { linkPreviewOf, type LinkPreviewFacts } from '../../app/renderer/link-preview-rules.ts'

const channels = [{ id: 'c1', name: 'tether-dev' }, { id: 'c0', name: 'geral', closed: true }, { id: 'c2', name: 'geral' }]
const members = [{ id: 's1', name: 'soul · bancada' }, { id: 's2', name: 'atrium' }]
const facts: LinkifyFacts = { os: 'windows', channels, members }

/** Each piece in a short form: text as is, a link as [type:text], a path to confirm as {text}. */
const brief = (pieces: LinkifyPiece[]): string[] =>
  pieces.map(p => (p.kind === 'text' ? p.text : p.kind === 'path' ? `{${p.text}}` : `[${p.type}:${p.text}]`))

describe('linkify', () => {
  test('empty text, plain text', () => {
    assert.deepEqual(linkify('', facts), [])
    assert.deepEqual(brief(linkify('nada aqui', facts)), ['nada aqui'])
  })
  test('each kind, in order, with its target', () => {
    const pieces = linkify('veja https://x.dev/a e C:/atrium/HOME.md:12 em #geral, tether-dev#42 com @bancada', facts)
    assert.deepEqual(brief(pieces), [
      'veja ', '[url:https://x.dev/a]', ' e ', '{C:/atrium/HOME.md:12}', ' em ', '[channel:#geral]', ', ', '[speech:tether-dev#42]', ' com ', '[mention:@bancada]',
    ])
    const targets = pieces.flatMap(p => (p.kind === 'link' ? [p.target] : []))
    assert.deepEqual(targets, [
      { kind: 'external', url: 'https://x.dev/a' },
      { kind: 'channel', id: 'c2' },
      { kind: 'speech', channel: 'c1', seq: 42, name: 'tether-dev' },
      { kind: 'agent', id: 's1' },
    ])
  })
  test('a URL wins over what is read inside it, even when URLs are not asked for', () => {
    assert.deepEqual(brief(linkify('em https://x.dev/#geral/C:/a', facts)), ['em ', '[url:https://x.dev/#geral/C:/a]'])
    assert.deepEqual(brief(linkify('em https://x.dev/#geral fim', { ...facts, find: ['channel'] })), ['em https://x.dev/#geral fim'])
  })
  test('unknown names stay text; an ambiguous mention too', () => {
    assert.deepEqual(brief(linkify('#nada outro#3 @ninguem', facts)), ['#nada outro#3 @ninguem'])
    assert.deepEqual(brief(linkify('@a', { os: 'posix', members: [{ id: '1', name: 'a x' }, { id: '2', name: 'a y' }] })), ['@a'])
  })
  test('speechExists refuses a number; skip and maxPaths leave text alone', () => {
    assert.deepEqual(brief(linkify('tether-dev#9', { ...facts, speechExists: (_c, seq) => seq < 5 })), ['tether-dev#9'])
    assert.deepEqual(brief(linkify('#geral e #geral', { ...facts, skip: [{ start: 0, end: 6 }] })), ['#geral e ', '[channel:#geral]'])
    assert.deepEqual(brief(linkify('C:/a/b C:/a/c', { ...facts, maxPaths: 1 })), ['{C:/a/b}', ' C:/a/c'])
  })
  test('find limits the kinds; a relative path is never one', () => {
    assert.deepEqual(brief(linkify('#geral @atrium', { ...facts, find: ['mention'] })), ['#geral ', '[mention:@atrium]'])
    assert.deepEqual(brief(linkify('veja ./a/b e a/b', facts)), ['veja ./a/b e a/b'])
  })
})

describe('kinds an extension serves', () => {
  test('an effort is the extension\'s; the core kinds are not', () => {
    assert.deepEqual(registeredKindOf({ kind: 'effort', id: 'e_1' }), { kind: 'effort', id: 'e_1' })
    assert.equal(registeredKindOf({ kind: 'agent', id: 's1' }), undefined)
  })
  test('register, last wins, dispose withdraws only its own', () => {
    const opened: string[] = []
    const a = registerLinkKind('effort', { open: id => opened.push(`a:${id}`) })
    const b = registerLinkKind('effort', { open: id => opened.push(`b:${id}`) })
    linkKindHandler('effort')?.open('e_1', {})
    a.dispose()
    assert.ok(linkKindHandler('effort'), 'a stale dispose leaves the newer one')
    b.dispose()
    assert.equal(linkKindHandler('effort'), undefined)
    assert.deepEqual(opened, ['b:e_1'])
  })
})

describe('menu and quick view of the new targets', () => {
  const labels = (plan: LinkMenuLine[]): string[] => plan.map(l => (l === 'sep' ? '-' : 'label' in l ? l.label : ''))
  const mf = { peekable: true, mac: false }
  test('agent, speech and effort rows', () => {
    assert.deepEqual(labels(linkMenuPlan({ kind: 'agent', id: 's1' }, mf)), ['Abrir em guia', 'Espiar', 'Visualizar', '-', 'Copiar link'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'speech', channel: 'c1', seq: 4 }, mf)), ['Abrir em guia', 'Espiar', 'Visualizar', '-', 'Copiar referência'])
    assert.deepEqual(labels(linkMenuPlan({ kind: 'effort', id: 'e_1' }, mf)), [], 'no extension serves it: no menu')
    assert.deepEqual(labels(linkMenuPlan({ kind: 'effort', id: 'e_1' }, { ...mf, registered: true })), ['Abrir em guia', 'Espiar', 'Visualizar', '-', 'Copiar link'])
  })
  test('copy text', () => {
    assert.equal(linkCopyText({ kind: 'agent', id: 's1' }), 'tether://tab/s1')
    assert.equal(linkCopyText({ kind: 'speech', channel: 'c1', seq: 4, name: 'tether-dev' }), 'tether-dev#4')
    assert.equal(linkCopyText({ kind: 'effort', id: 'e_1' }), 'e_1')
  })
  test('quick view', () => {
    const f: LinkPreviewFacts = { paneLive: id => id === 's1', channels: true, tetherBrowser: false, kindPreview: k => k === 'effort' }
    assert.deepEqual(linkPreviewOf({ kind: 'agent', id: 's1' }, f), { kind: 'pane', paneId: 's1' })
    assert.equal(linkPreviewOf({ kind: 'agent', id: 's9' }, f), undefined)
    assert.deepEqual(linkPreviewOf({ kind: 'speech', channel: 'c1', seq: 4 }, f), { kind: 'channel', channelId: 'c1', seq: 4 })
    assert.equal(linkPreviewOf({ kind: 'speech', channel: 'c1', seq: 4 }, { ...f, channels: false }), undefined)
    assert.deepEqual(linkPreviewOf({ kind: 'effort', id: 'e_1' }, f), { kind: 'registered', linkKind: 'effort', id: 'e_1' })
    assert.equal(linkPreviewOf({ kind: 'effort', id: 'e_1' }, { ...f, kindPreview: () => false }), undefined)
  })
})
