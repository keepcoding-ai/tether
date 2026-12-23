// Inside a chosen type the chooser creates first: the rows that create lead and are the highlight, whatever was typed,
// then the other actions, and the things that already exist come last under their own title. The rule is the core's
// (chooser-rules.ts typeRows), so the order a source gives its rows in does not matter. The real chooser (chooser.ts) on
// the stand-in page, with made-up sources.
import { before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chooserOf, loadEmpty, press, search, settle } from './support/empty-dom.ts'
import { channelExact, channelLabel } from '../../extensions/channels/renderer/broadcast-rules.ts'
import { CHOOSER_TYPES, BOARD_TYPE, ISSUE_TYPE, type ChooserSourceItem } from '../../app/renderer/chooser-types.ts'

before(loadEmpty)

const section = { label: 'Canais', icon: 'chats-circle' }
const existing = (id: string, extra: Partial<ChooserSourceItem> = {}): ChooserSourceItem => ({ id, name: id, hint: '', icon: 'chats-circle', section, button: { verb: 'open', name: id }, ...extra })
const create = (id: string, name: string): ChooserSourceItem => ({ id, name, hint: '', icon: 'plus', section: { label: 'Novo', icon: 'plus' }, button: { verb: 'create', name } })
const picker: ChooserSourceItem = { ...existing('pick', { name: 'Escolher…' }), action: true }
/** The rows as an extension may give them: what creates comes last. */
const ROWS = [existing('geral'), existing('obra', { exact: ['#16'] }), picker, create('new', 'Criar canal…'), create('new-broadcast', 'Criar broadcast…')]

type View = ReturnType<typeof chooserOf>
const listOf = (view: View) => view.element.querySelector('.ch-list')!.children.map(e => (e.classList.contains('ch-sep') ? `# ${e.textContent}` : `${e.dataset.id}${e.classList.contains('hl') ? ' *' : ''}`))

function box(items: (query?: string) => readonly ChooserSourceItem[] | Promise<readonly ChooserSourceItem[]>, opts: { remote?: boolean; scope?: string } = {}) {
  const opened: string[] = []
  const scope = opts.scope ?? 'channel'
  const source = { items, ...(opts.remote ? { remote: true } : {}) }
  const view = chooserOf({
    profiles: () => [], recentProfiles: () => [], habits: () => Promise.resolve({ desk: { folders: [], profiles: [] }, global: { folders: [], profiles: [] } }),
    pickFolder: () => Promise.resolve(null), openProfiles: () => {}, types: () => [...CHOOSER_TYPES, ISSUE_TYPE], sources: () => [{ scope, source }],
  }, { mode: 'popup', origin: 'add', state: { scope }, onOpen: (choice: { ref?: string }) => { opened.push(choice.ref!); return Promise.resolve(undefined) }, onCancel() {} })
  return { view, opened }
}

describe('a type with things that exist', () => {
  test('every type but Perfis has a title that says its list already exists', () => {
    for (const t of [...CHOOSER_TYPES, ISSUE_TYPE, BOARD_TYPE]) {
      if (t.scope === 'profile') assert.equal(t.existing, undefined)
      else assert.match(t.existing!, /que já existem$/)
    }
  })

  test('what creates comes first and highlighted, then the actions, then the existing ones under their title', async () => {
    const { view, opened } = box(() => ROWS)
    await settle()
    assert.deepEqual(listOf(view), ['# Novo', 'src:channel:new *', 'src:channel:new-broadcast', '# Abrir', 'src:channel:pick', '# Canais que já existem', 'src:channel:geral', 'src:channel:obra'])
    press(view, 'Enter')
    await settle()
    assert.deepEqual(opened, ['new'])
    view.dispose()
  })

  test('a typed text filters the list but keeps what creates, and Enter still creates', async () => {
    const { view, opened } = box(() => ROWS)
    search(view, 'gera')
    assert.deepEqual(listOf(view), ['# Novo', 'src:channel:new *', 'src:channel:new-broadcast', '# Canais que já existem', 'src:channel:geral'])
    search(view, 'zzz')
    assert.deepEqual(listOf(view), ['# Novo', 'src:channel:new *', 'src:channel:new-broadcast'])
    press(view, 'Enter')
    await settle()
    assert.deepEqual(opened, ['new'])
    view.dispose()
  })

  test('a text that names one row exactly puts it first', async () => {
    const { view, opened } = box(() => ROWS)
    search(view, '#16')
    assert.deepEqual(listOf(view), ['src:channel:obra *', '# Novo', 'src:channel:new', 'src:channel:new-broadcast'])
    press(view, 'Enter')
    await settle()
    assert.deepEqual(opened, ['obra'])
    view.dispose()
  })

  test('a channel named with its # or ! comes first; part of a name still creates', async () => {
    const channel = (name: string, kind?: 'broadcast') => { const c = { name, ...(kind ? { kind } : {}) }; return existing(name, { name: channelLabel(c), exact: channelExact(c) }) }
    for (const [typed, first] of [['#geral', 'src:channel:geral'], ['geral', 'src:channel:geral'], ['!todos', 'src:channel:todos'], ['ger', 'src:channel:new']]) {
      const { view } = box(() => [channel('geral'), channel('todos', 'broadcast'), create('new', 'Criar canal…')])
      search(view, typed!)
      assert.equal(listOf(view).find(l => l.endsWith(' *')), `${first} *`, typed)
      view.dispose()
    }
  })

  test('Enter before a source asked by request has answered opens what the typed text gives, not the old row', async () => {
    const rows = (query = ''): Promise<readonly ChooserSourceItem[]> => Promise.resolve([create(`new:${query}`, `Criar issue: ${query}`)])
    const { view, opened } = box(rows, { remote: true, scope: 'issue' })
    await settle()
    search(view, 'telhado')
    press(view, 'Enter')
    await settle()
    assert.deepEqual(opened, ['new:telhado'])
    view.dispose()
  })
})

describe('Tudo keeps its groups', () => {
  test('no type chosen: no title of existing things', async () => {
    const { view } = box(() => ROWS.map(r => ({ ...r, primary: true })), { scope: 'all' })
    await settle()
    assert.ok(!listOf(view).some(l => l.endsWith('que já existem')))
    view.dispose()
  })
})
