// The palette's prefixes: what the first character means, the table of the declared ones, the order and the filter of each
// list (palette-rules.ts, palette-agents.ts, the channels' palette-rows.ts), and the box itself on the stand-in page: the
// rows of a prefix, the extension off, the pick, and the selection after the list is drawn again.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENTS_PREFIX, PaneVisits, palettePrefixes, parsePaletteInput, prefixesHint, rankRows, VISITS_MAX, type PalettePrefixProvider, type PaletteRow } from '../../app/renderer/palette-rules.ts'
import { agentRows } from '../../app/renderer/palette-agents.ts'
import { channelRows } from '../../extensions/channels/renderer/palette-rows.ts'
import { manifest as channels } from '../../extensions/channels/manifest.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { manifestProblems } from '../../app/shared/ext-manifest.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'
import type { CommandPalette as Palette, PaletteModeProvider } from '../../app/renderer/palette.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const KNOWN = ['@', '#', '!']
const tick = () => new Promise<void>(r => setImmediate(r))

describe('the first character', () => {
  test('a declared prefix switches the mode, and deleting it goes back to the files', () => {
    assert.deepEqual(parsePaletteInput('#ger', KNOWN), { mode: 'prefix', prefix: '#', query: 'ger' })
    assert.deepEqual(parsePaletteInput('@ ana', KNOWN), { mode: 'prefix', prefix: '@', query: 'ana' })
    assert.deepEqual(parsePaletteInput('!', KNOWN), { mode: 'prefix', prefix: '!', query: '' })
    assert.deepEqual(parsePaletteInput('ger', KNOWN), { mode: 'default', query: 'ger' })
    assert.deepEqual(parsePaletteInput('>#x', KNOWN), { mode: 'commands', query: '#x' })
  })

  test('only as the first character, and only when declared', () => {
    assert.deepEqual(parsePaletteInput('a#b', KNOWN), { mode: 'default', query: 'a#b' })
    assert.deepEqual(parsePaletteInput(' #b', KNOWN), { mode: 'default', query: ' #b' })
    assert.deepEqual(parsePaletteInput('#b'), { mode: 'default', query: '#b' })
  })

  test('the product declares @, # and !; the hint names them with the commands', () => {
    const all = palettePrefixes(manifests)
    assert.deepEqual(all, [{ prefix: '@', name: 'agentes' }, { prefix: '#', name: 'canais', extension: 'Canais' }, { prefix: '!', name: 'broadcasts', extension: 'Canais' }])
    assert.equal(prefixesHint(all), '> comandos  ·  @ agentes  ·  # canais  ·  ! broadcasts')
  })

  test('a taken character stays with the first', () => {
    const other = { displayName: 'Outra', contributes: { palettePrefixes: [{ prefix: '>', name: 'a' }, { prefix: '@', name: 'b' }, { prefix: '#', name: 'c' }, { prefix: '%', name: 'd' }] } }
    assert.deepEqual(palettePrefixes([channels, other]).map(p => [p.prefix, p.name]), [['@', 'agentes'], ['#', 'canais'], ['!', 'broadcasts'], ['%', 'd']])
  })

  test('an extension from outside declares one symbol', () => {
    const wrong = (prefix: unknown) => manifestProblems({ contributes: { palettePrefixes: [{ prefix, name: 'x' }] } }).filter(p => p.field.startsWith('contributes')).map(p => p.field)
    assert.deepEqual(wrong('%'), [])
    for (const bad of ['>', '@', 'a', '1', ' ', '', '%%', undefined]) assert.deepEqual(wrong(bad), ['contributes.palettePrefixes[0].prefix'], String(bad))
  })
})

const channel = (id: string, name: string, createdAt: string, over: Partial<ChannelSummary> = {}): ChannelSummary =>
  ({ id, name, title: name, owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt, ...over }) as ChannelSummary

const LIST = [
  channel('c1', 'geral', '2026-01-01T00:00:00Z'),
  channel('c2', 'obra', '2026-03-01T00:00:00Z', { title: 'Reforma da casa' }),
  channel('c3', 'velho', '2026-04-01T00:00:00Z', { closed: { at: 'x' } as unknown as NonNullable<ChannelSummary['closed']> }),
  channel('b1', 'todos', '2026-02-01T00:00:00Z', { kind: 'broadcast' }),
]
const ids = (rows: readonly PaletteRow[], query: string, visited: readonly string[] = []): string[] => rankRows(rows, query, visited).map(r => r.row.id)

describe('the lists', () => {
  test('# has the open channels, ! the broadcasts; the newest first', () => {
    assert.deepEqual(channelRows(LIST, 'channel', () => 0).map(r => [r.title, r.info]), [['#obra', 'dono: você · 2 membros'], ['#geral', 'dono: você · 2 membros']])
    assert.deepEqual(channelRows(LIST, 'broadcast', () => 1).map(r => [r.title, r.info]), [['!todos', '1 mensagem nova']])
  })

  test('the channel visited last comes first', () => {
    assert.deepEqual(ids(channelRows(LIST, 'channel', () => 0), '', ['other', 'channel:c1']), ['c1', 'c2'])
  })

  test('# filters by the name and by the title, with what matched', () => {
    const rows = channelRows(LIST, 'channel', () => 0)
    assert.deepEqual(rankRows(rows, 'ger', []).map(r => [r.row.id, r.title, r.detail]), [['c1', [{ start: 1, end: 4 }], []]])
    assert.deepEqual(rankRows(rows, 'reforma', []).map(r => [r.row.id, r.title, r.detail]), [['c2', [], [{ start: 0, end: 7 }]]])
    assert.deepEqual(ids(rows, 'membros'), [], 'the facts at the right are not searched')
  })

  test('@ has the running agents, then the stopped ones, each with its desk; a visit reorders inside its group', () => {
    const agent = (id: string, name: string, alive: boolean, place: string) => ({ id, name, alive, place, icon: 'sparkle' })
    const rows = agentRows([agent('s1', 'Ana', false, 'Mesa 1'), agent('s2', 'Bia', true, 'Obra'), agent('s3', 'Caio', true, 'Mesa 1'), agent('s4', 'Davi', false, 'Obra')])
    assert.deepEqual(rows.map(r => [r.id, r.section, r.detail]), [['s2', 'rodando', 'Obra'], ['s3', 'rodando', 'Mesa 1'], ['s1', 'parados', 'Mesa 1'], ['s4', 'parados', 'Obra']])
    assert.deepEqual(ids(rows, '', ['s4', 's3']), ['s3', 's2', 's4', 's1'])
    assert.deepEqual(ids(rows, 'obra', ['s4']), ['s2', 's4'], 'by the desk')
    assert.deepEqual(ids(rows, 'cai'), ['s3'])
  })

  test('the visits: most recent first, once each, capped, a damaged store is empty', () => {
    const saved: (readonly string[])[] = []
    const v = new PaneVisits({ load: () => ['a', 3, 'b'], save: x => { saved.push(x) } })
    v.note('b'); v.note('b'); v.note(undefined)
    assert.deepEqual(saved, [['b', 'a']])
    for (let i = 0; i < VISITS_MAX + 5; i++) v.note(`p${i}`)
    assert.equal(v.list().length, VISITS_MAX)
    assert.deepEqual(new PaneVisits({ load: () => ({}), save() {} }).list(), [])
  })
})

describe('the box', () => {
  let CommandPalette: typeof Palette
  before(async () => { ({ CommandPalette } = await loadView<{ CommandPalette: typeof Palette }>('app/renderer/palette.ts')) })

  function open(o: { rows?: PaletteRow[]; off?: boolean } = {}) {
    const el = (tag: string, cls = ''): FakeElement => { const e = new FakeElement(tag); e.className = cls; return e }
    const dialog = Object.assign(el('dialog'), {
      open: false,
      showModal() { dialog.open = true },
      close() { dialog.open = false; dialog.fire('close') },
    })
    const input = Object.assign(el('input'), { placeholder: 'base' }), list = el('ul'), empty = el('p', 'pal-empty'), hint = el('p', 'pal-hint')
    dialog.append(input, list, empty, hint)
    page.body.append(dialog)
    const st = { rows: o.rows ?? [], opened: [] as string[], visits: [] as string[], watching: 0, changed: () => {}, searched: [] as string[] }
    const channelsOf: PalettePrefixProvider = {
      prefix: '#', placeholder: 'Digite o nome de um canal.', emptyText: 'Nenhum canal aberto.',
      rows: () => st.rows, open: id => { assert.equal(dialog.open, false); st.opened.push(id) },
      onDidChange: l => { st.watching++; st.changed = l; return { dispose: () => { st.watching-- } } },
    }
    const files: PaletteModeProvider = {
      id: 'f', command: 'palette.quick-open', hint: 'arquivos', searchingText: '…', begin() {}, end() {}, open: async () => {},
      search: async text => {
        st.searched.push(text)
        return { pending: false, emptyText: () => 'nada', render: (ul, base) => { const li = document.createElement('li'); li.id = base; li.className = 'pal-item'; li.dataset.file = '#notas.md'; ul.append(li); return 1 } }
      },
    }
    const all = palettePrefixes([channels])
    const box = new CommandPalette(dialog as unknown as HTMLDialogElement, { available: () => [], recents: () => [] } as unknown as ConstructorParameters<typeof Palette>[1], () => files, { list: async () => [], edit: async () => {} }, {
      all: () => all, provider: p => (p === '#' && !o.off ? channelsOf : undefined), visited: () => st.visits, noteVisit: id => { st.visits.unshift(id) },
    })
    const type = (text: string): void => { input.value = text; input.fire('input') }
    const key = (k: string): void => { input.fire('keydown', { key: k, code: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }) }
    const selected = (): string | undefined => list.querySelector('li.selected')?.dataset.row
    box.show('default')
    return { box, dialog, list, empty, hint, st, type, key, selected }
  }
  const row = (id: string, over: Partial<PaletteRow> = {}): PaletteRow => ({ id, title: `#${id}`, icon: 'chats-circle', paneId: `channel:${id}`, ...over })

  test('the empty box names the prefixes that answer; a letter takes the line away', async () => {
    const b = open()
    await tick()
    assert.equal(b.hint.hidden, false)
    assert.equal(b.hint.textContent, '> comandos  ·  # canais')
    b.type('n')
    assert.equal(b.hint.hidden, true)
  })

  test('the prefix lists its rows, Enter opens the selected one, and the watch ends with the box', async () => {
    const b = open({ rows: [row('geral'), row('obra')] })
    b.type('#')
    assert.equal(b.box.mode, 'prefix')
    assert.deepEqual(b.box.shown(), ['geral', 'obra'])
    assert.equal(b.hint.textContent, 'Digite o nome de um canal.')
    assert.equal(b.st.watching, 1)
    b.type('#ob')
    assert.deepEqual(b.box.shown(), ['obra'])
    assert.equal(b.list.querySelector('.pal-title b')?.textContent, 'ob')
    b.key('Enter'); await tick()
    assert.deepEqual([b.st.opened, b.st.visits, b.st.watching], [['obra'], ['channel:obra'], 0])
  })

  test('a click opens the row', async () => {
    const b = open({ rows: [row('geral'), row('obra')] })
    b.type('#')
    b.list.querySelectorAll('li.pal-item')[1]!.click(); await tick()
    assert.deepEqual(b.st.opened, ['obra'])
  })

  test('deleting the prefix goes back to the files; a file named with it is found by the rest of its name', async () => {
    const b = open({ rows: [row('geral')] })
    b.type('#'); b.type(''); await tick()
    assert.equal(b.box.mode, 'default')
    assert.equal(b.st.watching, 0)
    b.type('notas'); await tick()
    assert.deepEqual(b.box.shown(), ['#notas.md'])
    assert.ok(!b.st.searched.includes('#'))
  })

  test('the extension off: one plain line, and Enter does nothing', () => {
    const b = open({ off: true })
    for (const text of ['#', '!', '#obra']) {
      b.type(text)
      assert.deepEqual(b.box.shown(), [])
      assert.equal(b.empty.hidden, false)
      assert.match(b.empty.textContent, /^A extensão Canais está desligada\. Ligue em Extensões para ver (canais|broadcasts) aqui\.$/)
      assert.equal(b.hint.hidden, true)
    }
    b.key('Enter')
    assert.equal(b.dialog.open, true)
  })

  test('no row at all, and no row for the text', () => {
    const b = open()
    b.type('#'); assert.equal(b.empty.textContent, 'Nenhum canal aberto.')
    b.st.rows = [row('geral')]; b.st.changed()
    assert.deepEqual([b.box.shown(), b.empty.hidden], [['geral'], true])
    b.type('#zzz'); assert.equal(b.empty.textContent, 'Nada encontrado para “zzz”.')
  })

  test('drawn again, the same row stays selected; gone, its place does; a new text starts at the first', () => {
    const b = open({ rows: [row('a'), row('b'), row('c')] })
    b.type('#'); b.key('ArrowDown')
    assert.equal(b.selected(), 'b')
    b.st.rows = [row('new'), row('a'), row('b'), row('c')]; b.st.changed()
    assert.equal(b.selected(), 'b')
    b.st.rows = [row('new'), row('a'), row('c')]; b.st.changed()
    assert.equal(b.selected(), 'c')
    b.type('# '); assert.equal(b.selected(), 'new')
  })

  test('a row never moved to by key also stays when another is born above it', () => {
    const b = open({ rows: [row('a'), row('b')] })
    b.type('#')
    b.st.rows = [row('new'), row('a'), row('b')]; b.st.changed()
    assert.equal(b.selected(), 'a')
  })
})

test('the core prefix is the one of the agents', () => { assert.equal(AGENTS_PREFIX, '@') })
