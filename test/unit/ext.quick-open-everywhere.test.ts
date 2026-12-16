// Ctrl+P across projects, the pure composition: sections, which root a path opens from, the texts. No DOM.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyTextOf, otherProjects, placeholderText, rootOfPath, samePath, sectionsOf, wantsOthers, type OthersState, type ScopeLike } from '../../extensions/quick-open/everywhere.ts'
import type { ProjectRef, QuickOpenItem, QuickOpenResult } from '../../app/shared/quick-open.ts'

const A: ProjectRef = { path: 'C:/p/alpha', name: 'alpha' }
const B: ProjectRef = { path: 'C:/p/beta', name: 'beta' }
const item = (path: string, project?: ProjectRef): QuickOpenItem => ({ path, label: path.split('/').at(-1)!, description: '', labelMatch: [], descriptionMatch: [], ...(project ? { project } : {}) })
const result = (o: Partial<QuickOpenResult> = {}): QuickOpenResult => ({ root: A.path, recent: [], files: [], total: 0, source: 'rg', truncated: false, pending: false, listMs: 1, searchMs: 1, ...o })
const scope: ScopeLike = { root: A.path, kind: 'project', name: 'alpha' }
const empty = (o: Partial<Parameters<typeof emptyTextOf>[0]> & { others?: OthersState }): string =>
  emptyTextOf({ scope, first: result(), query: 'zz', others: { projects: [B] }, caseSensitive: false, ...o })

describe('quick-open everywhere: sections', () => {
  test('first part untouched, then the others under "em outros projetos"', () => {
    const first = result({ recent: [item('C:/p/alpha/r.md')], files: [item('C:/p/alpha/a.md')] })
    const others = result({ files: [item('C:/p/beta/b.md', B)] })
    const s = sectionsOf(first, 'q', others, false)
    assert.deepEqual(s.map(x => x.label), ['abertos recentemente', 'resultados de arquivo', 'em outros projetos'])
    assert.deepEqual(sectionsOf(first, 'q', undefined, false), s.slice(0, 2))
    assert.equal(s[2]!.items[0]!.project, B)
  })

  test('a file already shown as a pasted path is not repeated (case-insensitive off linux)', () => {
    const first = result({ direct: [item('C:/p/Beta/x.md', B)] })
    const others = result({ files: [item('c:/p/beta/x.md', B), item('C:/p/beta/y.md', B)] })
    const s = sectionsOf(first, 'x', others, false)
    assert.deepEqual(s.map(x => x.label), ['caminho', 'em outros projetos'])
    assert.deepEqual(s[1]!.items.map(i => i.path), ['C:/p/beta/y.md'])
    assert.equal(sectionsOf(first, 'x', others, true)[1]!.items.length, 2)
  })

  test('no section for an empty part; an empty query lists no files', () => {
    assert.deepEqual(sectionsOf(result({ files: [item('C:/p/alpha/a.md')] }), '', result(), false), [])
  })
})

describe('quick-open everywhere: root of a path', () => {
  test('a pasted or other project row opens from its project; the rest from the active root', () => {
    const first = result({ direct: [item('C:/p/beta/d.md', B)], files: [item('C:/p/alpha/a.md')] })
    const others = result({ files: [item('C:/p/beta/o.md', B)] })
    assert.equal(rootOfPath('C:/p/beta/d.md', first, others, false), B.path)
    assert.equal(rootOfPath('c:\\p\\beta\\o.md', first, others, false), B.path)
    assert.equal(rootOfPath('C:/p/alpha/a.md', first, others, false), A.path)
    assert.equal(rootOfPath('C:/p/beta/o.md', first, undefined, false), A.path)
  })

  test('paths and projects', () => {
    assert.ok(samePath('C:\\a\\b\\', 'c:/a/b', false))
    assert.ok(!samePath('C:/a/B', 'c:/a/b', true))
    assert.deepEqual(otherProjects(A.path, [A, B], false), [B])
    assert.deepEqual(otherProjects(undefined, [A, B], false), [A, B])
    assert.ok(wantsOthers('q', [B], result()))
    assert.ok(!wantsOthers(' ', [B], result()))
    assert.ok(!wantsOthers('q', [], result()))
    assert.ok(!wantsOthers('q', [B], result({ error: 'x' })))
  })
})

describe('quick-open everywhere: texts', () => {
  test('placeholder', () => {
    assert.equal(placeholderText(scope, true), 'Procurar arquivo no projeto alpha e nos outros pelo nome (arquivo:linha vai à linha); > procura comandos')
    assert.equal(placeholderText({ root: 'C:/x', kind: 'folder', name: 'x' }, true), 'Procurar arquivo em x e nos outros pelo nome (arquivo:linha vai à linha); > procura comandos')
    assert.equal(placeholderText({ root: undefined, kind: 'none', name: '' }, true), 'Procurar arquivo em todos os projetos pelo nome (arquivo:linha vai à linha); > procura comandos')
    assert.equal(placeholderText(scope, false), 'Procurar arquivo no projeto alpha pelo nome (arquivo:linha vai à linha); > procura comandos')
    assert.equal(placeholderText({ root: undefined, kind: 'none', name: '' }, false), 'Procurar arquivo pelo nome (arquivo:linha vai à linha); > procura comandos')
  })

  test('empty hint keeps the wording and adds the others', () => {
    assert.equal(empty({ query: '', others: { projects: [] } }), 'Digite para procurar arquivos no projeto alpha. Digite > para procurar um comando.')
    assert.equal(empty({ query: '' }), 'Digite para procurar arquivos no projeto alpha e nos outros projetos. Digite > para procurar um comando.')
  })

  test('no match: waiting for the others, nowhere, one project only', () => {
    assert.equal(empty({}), 'Procurando “zz” nos outros projetos…')
    assert.equal(empty({ others: { projects: [B], answer: result({ pending: true }) } }), 'Procurando “zz” nos outros projetos…')
    assert.equal(empty({ others: { projects: [B], answer: result() } }), 'Nenhum arquivo para “zz” em nenhum projeto.')
    assert.equal(empty({ others: { projects: [], } }), 'Nenhum arquivo para “zz” no projeto alpha.')
  })

  test('truncated others and failures are said', () => {
    assert.match(empty({ others: { projects: [B], answer: result({ truncated: true }) } }), /em nenhum projeto\. Parte dos arquivos ficou de fora/)
    assert.match(empty({ others: { projects: [B], failure: 'boom' } }), /^Não consegui listar os arquivos dos outros projetos: /)
    assert.match(empty({ first: result({ error: 'boom' }) }), /^Não consegui listar os arquivos de C:\/p\/alpha: /)
  })
})
