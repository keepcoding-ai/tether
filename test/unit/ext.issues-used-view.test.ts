// The section "Recursos" of the issue's tab: the words and the order of its rows (used-view-rules.ts), and what the section does with
// them (used-section.ts): when it is there, what opens, and what its presses ask of the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { PlanItem, Used } from '../../extensions/issues/schema.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { outlived } from '../../extensions/issues/used-rules.ts'
import { USED_VIEW } from '../../extensions/issues/words.ts'
import { UsedSection, type UsedPorts } from '../../extensions/issues/renderer/used-section.ts'
import { CLEAN_SHOWN, endedOf, folderToOpen, kindLabel, leftText, lookOf, lowerFirst, shownPath, undoText, untilText, usedView, type UsedInput } from '../../extensions/issues/renderer/used-view-rules.ts'
import { FNode } from './issues-pane-rig.ts'

const NOW = Date.parse('2026-12-14T18:00:00')
const AT = '2026-12-12T10:00:00'
const by = { at: AT, by: 'a1', byName: 'Nilo', updated: AT, updatedBy: 'a1', updatedByName: 'Nilo' }
const use = (id: string, text: string, more: Partial<Used> = {}): Used => ({ id, text, ...by, kind: 'process', where: 'localhost:5173', undo: 'parar.', until: { words: 'fechar a issue' }, state: 'in-use', ...more }) as Used
const ended = (id: string, text: string, endedAt: string, more: Partial<Used> = {}): Used => use(id, text, { state: 'clean', endedAt, ...more })
const step = (id: string, text: string, state: PlanItem['state']): PlanItem => ({ id, text, ...by, state }) as PlanItem
const walk = derivePlan([step('p1', 'Conferir', 'done'), step('p2', 'Pousar', 'planned')])
const view = (used: Used[], more: Partial<UsedInput> = {}) => usedView({ used, walk, owner: 'Nilo', files: new Set(), now: NOW, ...more })

describe('what one entry says', () => {
  test('the kind: the synonyms, with or without accents, have an icon and a name; another word is its own name', () => {
    assert.deepEqual(['folder', 'pasta', 'file', 'Arquivo', 'process', 'processo', 'docker', 'container', 'contêiner', 'conteiner', 'túnel', 'constructor'].map(lookOf),
      ['folder', 'folder', 'file', 'file', 'process', 'process', 'docker', 'docker', 'docker', 'docker', 'other', 'other'])
    assert.deepEqual(['folder', 'file', 'processo', 'contêiner', 'túnel'].map(kindLabel), ['Pasta', 'Arquivo', 'Processo', 'Contêiner do Docker', 'túnel'])
  })

  test('the place: a Windows path takes backslashes; a folder opens itself, a file the folder it is in, the rest nothing', () => {
    assert.equal(shownPath('C:/trabalho/busca'), 'C:\\trabalho\\busca')
    assert.equal(shownPath('/home/ana/busca'), '/home/ana/busca')
    assert.equal(folderToOpen('folder', 'C:/trabalho/busca'), 'C:\\trabalho\\busca')
    assert.equal(folderToOpen('file', 'C:/trabalho/um.log'), 'C:\\trabalho')
    assert.equal(folderToOpen('file', 'C:/um.log'), 'C:\\')
    assert.equal(folderToOpen('process', 'localhost:5173'), undefined)
  })

  test('until when: the milestone by its text, the words without a second "até", and the past of a milestone that ended', () => {
    const until = (u: Used['until']): string => untilText(use('u1', 'x', { until: u }), walk)
    assert.equal(until({ milestone: 'p2' }), 'até o fim de “Pousar”')
    assert.equal(until({ words: 'fechar a issue' }), 'até fechar a issue')
    assert.equal(until({ words: 'até fechar a issue' }), 'até fechar a issue')
    assert.equal(until({ words: 'Até sexta' }), 'até sexta')
    assert.equal(until({ milestone: 'p1' }), 'servia até o fim de “Conferir”')
    assert.equal(until({ milestone: 'p9' }), 'servia até o fim de um marco')
  })

  test('how it is undone: its own words, else the tether removes the folder or the file', () => {
    const bare = (kind: string): string => { const { undo: _undo, ...u } = use('u1', 'x', { kind }); return undoText(u) }
    assert.equal(undoText(use('u1', 'x')), 'parar.')
    assert.equal(bare('folder'), 'apagar a pasta.')
    assert.equal(bare('file'), 'apagar o arquivo.')
  })

  test('why it was left: the gender of the kind, and one final dot whatever the reason ends in', () => {
    const left = (kind: string, why: string): string => leftText(use('u1', 'x', { kind, state: 'left', left: why }))
    assert.equal(left('folder', 'um arquivo está aberto'), 'Deixada para trás: um arquivo está aberto.')
    assert.equal(left('process', 'sem agente para limpar.'), 'Deixado para trás: sem agente para limpar.')
    assert.equal(left('file', 'quem usa?'), 'Deixado para trás: quem usa?')
  })

  test('a milestone that ended is told by the same rule the daemon has', () => {
    const entries = [use('u1', 'a', { until: { milestone: 'p1' } }), use('u2', 'b', { until: { milestone: 'p2' } }), use('u3', 'c', { until: { milestone: 'p9' } }), use('u4', 'd'), ended('u5', 'e', AT, { until: { milestone: 'p1' } })]
    assert.deepEqual(entries.map((u) => endedOf(u, walk)), ['done', undefined, 'gone', undefined, undefined])
    for (const u of entries) assert.equal(endedOf(u, walk) !== undefined, outlived(u, walk), u.id)
  })
})

describe('the section as a whole', () => {
  test('no entries: no section', () => {
    assert.equal(view([]), undefined)
    assert.equal(usedView({ used: undefined, walk, files: new Set(), now: NOW }), undefined)
  })

  test('the head counts what is in use and what was left, and says neither when all is clean', () => {
    const left = (id: string): Used => use(id, 'x', { state: 'left', left: 'preso' })
    const head = (used: Used[]) => { const v = view(used)!; return [v.inUse, v.leftBehind] }
    assert.deepEqual(head([use('u1', 'a'), use('u2', 'b')]), ['2 em uso', undefined])
    assert.deepEqual(head([use('u1', 'a'), left('u2')]), ['1 em uso', '1 deixado para trás'])
    assert.deepEqual(head([left('u1'), left('u2')]), [undefined, '2 deixados para trás'])
    assert.deepEqual(head([ended('u1', 'a', AT)]), [undefined, undefined])
  })

  test('the order: what outlived its milestone, the rest in use, then what was left; the note names the owner, or only the milestone', () => {
    const used = [use('u1', 'a'), use('u2', 'b', { state: 'left', left: 'preso' }), use('u3', 'c', { until: { milestone: 'p1' } }), use('u4', 'd', { until: { milestone: 'p9' } })]
    const rows = view(used)!.rows
    assert.deepEqual(rows.map((r) => r.id), ['u3', 'u4', 'u1', 'u2'])
    assert.deepEqual(rows.map((r) => r.ended), [{ how: 'O marco terminou.', told: 'Nilo foi avisado para desfazer.' }, { how: 'O marco saiu do plano.', told: 'Nilo foi avisado para desfazer.' }, undefined, undefined])
    assert.equal(rows[3]!.until, undefined, 'what was left serves nothing any more')
    assert.deepEqual(usedView({ used, walk, files: new Set(), now: NOW })!.rows[0]!.ended, { how: 'O marco terminou.' })
  })

  test('what ended well: one line with the last one, its rows in the order they ended, each with its word and its moment', () => {
    const { clean } = view([
      ended('u1', 'Servidor', '2026-12-14T16:42:00', { kind: 'processo' }), ended('u2', 'Registro', '2026-12-13T17:05:00', { kind: 'file' }), ended('u3', 'Cópia de trabalho', '2026-12-14T16:44:00', { kind: 'folder' }),
      ended('u4', 'Banco', '2026-12-14T16:43:00', { kind: 'docker' }), ended('u5', 'Túnel', '2026-12-10T09:00:00', { kind: 'túnel' }),
    ])!
    assert.equal(clean!.shut, '5 limpos, o último: cópia de trabalho')
    assert.equal(clean!.open, '5 limpos')
    assert.deepEqual(clean!.rows.map((r) => [r.id, r.done]), [['u5', 'desfeito 10 dez, 09:00'], ['u2', 'apagado ontem, 17:05'], ['u1', 'parado hoje, 16:42'], ['u4', 'removido hoje, 16:43'], ['u3', 'apagada hoje, 16:44']])
    const one = view([ended('u1', 'Servidor', AT)])!.clean!
    assert.deepEqual([one.shut, one.open], ['1 limpo: servidor', '1 limpo'])
    assert.equal(lowerFirst('API de teste'), 'API de teste')
    assert.equal(lowerFirst('Árvore'), 'árvore')
  })

  test('what became an attachment says which, and whether it is still there', () => {
    const used = [ended('u1', 'Medições', AT, { kind: 'file', state: 'kept', file: 'tempos.csv' })]
    assert.deepEqual(view(used, { files: new Set(['tempos.csv']) })!.clean!.rows[0]!.file, { name: 'tempos.csv', there: true })
    assert.deepEqual([view(used)!.clean!.rows[0]!.file, view(used)!.clean!.rows[0]!.done], [{ name: 'tempos.csv', there: false }, 'guardado como anexo:'])
  })

  test('a long list of ended ones shows the latest and says how many more there are', () => {
    const many = Array.from({ length: CLEAN_SHOWN + 2 }, (_, i) => ended(`u${i + 1}`, `n${i + 1}`, new Date(Date.parse(AT) + i * 60_000).toISOString()))
    const { clean } = view(many)!
    assert.deepEqual([clean!.rows.length, clean!.older, clean!.rows[0]!.id, clean!.rows.at(-1)!.id], [CLEAN_SHOWN, 2, 'u3', `u${CLEAN_SHOWN + 2}`])
    assert.equal(USED_VIEW.older(2), 'e mais 2, mais antigos')
  })
})

function section(ports: Partial<UsedPorts> = {}) {
  const asked: string[] = []
  const state = { folded: false }
  const sec = new UsedSection({
    openFolder: async (path) => { asked.push(`folder ${path}`); return { ok: true } }, openFile: (name, how) => { asked.push(`file ${name} ${how}`) }, mac: false,
    onMenu: (item) => { asked.push(`menu ${item}`) }, strips: { make: () => new FNode('span') as never, tab: () => {}, click: () => false } as never,
    say: (t) => { asked.push(`say ${t}`) }, now: () => NOW, folded: () => state.folded, toggle: () => { state.folded = !state.folded; sec.refold() }, ...ports,
  })
  const el = sec.element as unknown as FNode
  const press = (does: string, at = 0): void => { el.fire('click', { target: el.querySelectorAll('[data-used]').filter((b) => b.dataset.used === does)[at], button: 0 }) }
  const update = (used: Used[], files: string[] = []): void => { sec.update({ used, walk, owner: 'Nilo', files: new Set(files) }) }
  return { sec, el, asked, press, update, rows: () => el.querySelectorAll('[data-res]').map((r) => r.dataset.res) }
}

describe('the section on the tab', () => {
  const used = [use('u1', 'Cópia', { kind: 'folder', where: 'C:/trabalho/busca' }), use('u2', 'Servidor'), ended('u3', 'Medições', AT, { kind: 'file', state: 'kept', file: 'tempos.csv' })]

  test('hidden with nothing used; the head folds it; a name shows how it is undone and hides it again', () => {
    const s = section()
    s.update([])
    assert.equal(s.el.hidden, true)
    s.update(used)
    assert.equal(s.el.hidden, false)
    assert.deepEqual(s.rows(), ['u1', 'u2'])
    assert.doesNotMatch(s.el.textContent, /Como se desfaz/)
    s.press('how', 1)
    assert.match(s.el.textContent, /Como se desfaz: parar\./)
    s.press('how', 1)
    assert.doesNotMatch(s.el.textContent, /Como se desfaz/)
    s.press('head')
    assert.deepEqual(s.rows(), [])
    assert.match(s.el.textContent, /Recursos2 em uso/)
  })

  test('a folder\'s place and an attachment\'s name ask the app; without its files, or with the attachment gone, they are plain text', () => {
    const s = section()
    s.update(used, ['tempos.csv'])
    s.press('place')
    s.press('clean')
    s.press('file')
    assert.deepEqual(s.asked, ['folder C:\\trabalho\\busca', 'file tempos.csv peek'])
    s.update(used)
    assert.equal(s.el.querySelectorAll('[data-used]').some((b) => b.dataset.used === 'file'), false)
    assert.match(s.el.textContent, /guardado como anexo: tempos\.csv/)
    const bare = section({ openFolder: undefined, openFile: undefined } as never)
    bare.update(used, ['tempos.csv'])
    assert.equal(bare.el.querySelectorAll('[data-used]').some((b) => b.dataset.used === 'place'), false)
  })

  test('a link to an entry opens what hides it', () => {
    const s = section()
    s.update(used)
    s.press('head')
    assert.equal(s.sec.reveal('u3'), true)
    assert.deepEqual(s.rows(), ['u1', 'u2', 'u3'])
    assert.equal(s.sec.reveal('u9'), false)
  })
})
