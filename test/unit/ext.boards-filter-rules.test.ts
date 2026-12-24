// The board's filter as pure rules: each condition's test and phrase, the folding of the word search, "all hold together".
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readArgs } from '../../extensions/boards/schema.ts'
import { conds, defaultFilter, dirName, emptyFilter, fold, lineOf, newBoardFilter, onlyThisDesk, passes, stagesOf, type Env, type Filter } from '../../extensions/boards/filter-rules.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const NOW = new Date(2026, 11, 12, 15, 0, 0).getTime()
const at = (daysAgo: number): string => new Date(2026, 11, 12 - daysAgo, 9, 30, 0).toISOString()
const names = (id: string): string => ({ s_a: 'Ana', s_b: 'Beto', s_c: 'Caio' })[id] ?? id

function sum(o: Partial<Summary> = {}): Summary {
  return {
    id: 'i_aaaaaaa', number: 7, title: 'Lentidão na troca de mesa', stage: 'doing', owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_b', openedByName: 'Beto',
    tags: ['perf', 'tether'], created: at(20), updated: at(2), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 1, blocked: 0, done: 0, parked: 0 }, ...o,
  }
}
const ok = (f: Filter, o?: Partial<Summary>): boolean => passes(f, sum(o), NOW)

describe('conds, empty and default', () => {
  test('empty holds nothing and passes all; the default is "em aberto"', () => {
    assert.deepEqual(conds(emptyFilter()), [])
    assert.equal(ok(emptyFilter(), { stage: 'closed' }), true)
    assert.deepEqual(defaultFilter().mom, ['planning', 'impeded', 'doing', 'presenting'])
    assert.equal(ok(defaultFilter(), { stage: 'impeded' }), true)
    assert.equal(lineOf(defaultFilter(), names), 'em aberto')
    assert.equal(lineOf(emptyFilter(), names), 'todas as issues, sem filtro')
  })
  test('a new board is born "desta mesa" alone in a desk, "em aberto" outside one; the default stays', () => {
    assert.deepEqual(newBoardFilter(true), { desk: ['here'] })
    assert.equal(lineOf(newBoardFilter(true), names), 'desta mesa')
    assert.deepEqual(newBoardFilter(false), defaultFilter())
    assert.equal(onlyThisDesk(newBoardFilter(true)), true)
    assert.equal(onlyThisDesk({ desk: ['here'], mom: ['doing'] }), false)
    assert.equal(onlyThisDesk({ desk: ['here', 'none'] }), false)
    assert.equal(onlyThisDesk({ desk: ['d_1'] }), false)
    assert.equal(onlyThisDesk(defaultFilter()), false)
  })
  test('a condition with nothing in it is not a condition', () => {
    const f: Filter = { agent: { role: 'any', not: false, v: [] }, tags: { how: 'any', v: [] }, mom: [], text: '  ', date: { by: 'changed', k: 'range' } }
    assert.deepEqual(conds(f), [])
    assert.equal(ok(f), true)
  })
  test('desk is held and said here but not tested (it depends on the place: desk-rules.ts)', () => {
    const f: Filter = { desk: ['here'] }
    assert.deepEqual(conds(f), ['desk'])
    assert.equal(ok(f), true)
  })
})

describe('me', () => {
  test('any: what waits for you; q: open questions; d: deliveries, and only when it is for you', () => {
    assert.equal(ok({ me: 'any' }, { withYou: 1 }), true)
    assert.equal(ok({ me: 'any' }), false)
    assert.equal(ok({ me: 'q' }, { questions: 2, withYou: 2 }), true)
    assert.equal(ok({ me: 'q' }, { delivered: 1, withYou: 1 }), false)
    assert.equal(ok({ me: 'd' }, { delivered: 1, withYou: 1 }), true)
    assert.equal(ok({ me: 'd' }, { delivered: 1, to: 's_c' }), false)
    assert.equal(ok({ me: 'd' }, { questions: 1 }), false)
  })
  test('phrases', () => {
    assert.equal(lineOf({ me: 'any' }, names), 'que esperam por você')
    assert.equal(lineOf({ me: 'q' }, names), 'com pergunta para você')
    assert.equal(lineOf({ me: 'd' }, names), 'com entrega para você')
  })
})

describe('agent', () => {
  test('roles: owner, to, opened, any', () => {
    assert.equal(ok({ agent: { role: 'owner', not: false, v: ['s_a'] } }), true)
    assert.equal(ok({ agent: { role: 'owner', not: false, v: ['s_b'] } }), false)
    assert.equal(ok({ agent: { role: 'opened', not: false, v: ['s_b'] } }), true)
    assert.equal(ok({ agent: { role: 'to', not: false, v: ['user'] } }), true)
    assert.equal(ok({ agent: { role: 'any', not: false, v: ['s_c', 's_b'] } }), true)
    assert.equal(ok({ agent: { role: 'any', not: false, v: ['s_c'] } }), false)
    assert.equal(ok({ agent: { role: 'owner', not: false, v: ['s_a'] } }, { owner: undefined }), false)
  })
  test('not inverts the role', () => {
    assert.equal(ok({ agent: { role: 'owner', not: true, v: ['s_a'] } }), false)
    assert.equal(ok({ agent: { role: 'owner', not: true, v: ['s_c'] } }), true)
    assert.equal(ok({ agent: { role: 'any', not: true, v: ['s_b'] } }), false)
  })
  test('phrases', () => {
    const f = (role: 'any' | 'owner' | 'to' | 'opened', not: boolean, v: string[]): string => lineOf({ agent: { role, not, v } }, names)
    assert.equal(f('any', false, ['s_a']), 'com Ana')
    assert.equal(f('owner', false, ['s_a', 's_b']), 'dirigidas por Ana ou Beto')
    assert.equal(f('to', false, ['s_c']), 'para Caio')
    assert.equal(f('opened', false, ['s_a', 's_b', 's_c']), 'abertas por Ana, Beto ou Caio')
    assert.equal(f('any', true, ['s_a']), 'sem Ana')
    assert.equal(f('owner', true, ['s_a']), 'não dirigidas por Ana')
    assert.equal(f('to', true, ['s_a']), 'que não são para Ana')
    assert.equal(f('opened', true, ['s_a']), 'não abertas por Ana')
  })
})

describe('dir (the project: the folder of the owner\'s slot)', () => {
  const env: Env = { folderOf: (slot) => ({ s_a: 'C:\\work\\tether', s_b: '/home/x/atrium', s_c: 'C:\\work\\tether' })[slot] }
  const at2 = (f: Filter, o?: Partial<Summary>): boolean => passes(f, sum(o), NOW, undefined, env)
  test('the owner works in one of the folders; any of them will do; no owner, an unknown slot or no env never passes', () => {
    assert.equal(at2({ dir: ['C:\\work\\tether'] }), true)
    assert.equal(at2({ dir: ['/home/x/atrium'] }), false)
    assert.equal(at2({ dir: ['/home/x/atrium', 'C:\\work\\tether'] }), true)
    assert.equal(at2({ dir: ['C:\\work\\tether'] }, { owner: 's_b' }), false)
    assert.equal(at2({ dir: ['C:\\work\\tether'] }, { owner: undefined }), false)
    assert.equal(at2({ dir: ['C:\\work\\tether'] }, { owner: 's_zz' }), false)
    assert.equal(ok({ dir: ['C:\\work\\tether'] }), false, 'without the slots nothing is known')
    assert.equal(passes({ dir: ['C:\\work\\tether'] }, sum({ owner: 's_c' }), NOW, 'dir', env), true, 'skip leaves it out')
  })
  test('the issue is not touched: the folder comes from the slot, whatever the summary says', () => {
    const s = sum()
    assert.equal(passes({ dir: ['C:\\work\\tether'] }, s, NOW, undefined, env), true)
    assert.equal(passes({ dir: ['C:\\work\\tether'] }, s, NOW, undefined, { folderOf: () => '/other' }), false)
    assert.equal(Object.keys(s).includes('dir'), false)
  })
  test('an empty list is no condition; the name of a project is the last segment', () => {
    assert.deepEqual(conds({ dir: [] }), [])
    assert.deepEqual(conds({ dir: ['/x'] }), ['dir'])
    assert.equal(dirName('C:\\work\\tether\\'), 'tether')
    assert.equal(dirName('/home/x/atrium'), 'atrium')
  })
  test('phrases', () => {
    assert.equal(lineOf({ dir: ['C:\\work\\tether'] }, names), 'do projeto tether')
    assert.equal(lineOf({ dir: ['/a/tether', '/b/atrium', '/c/kai'] }, names), 'dos projetos tether, atrium ou kai')
    assert.equal(lineOf({ me: 'any', dir: ['/a/tether'], mom: ['doing'] }, names), 'que esperam por você, do projeto tether, em andando')
  })
})

describe('tags', () => {
  test('any, all, none', () => {
    assert.equal(ok({ tags: { how: 'any', v: ['x', 'perf'] } }), true)
    assert.equal(ok({ tags: { how: 'any', v: ['x'] } }), false)
    assert.equal(ok({ tags: { how: 'all', v: ['perf', 'tether'] } }), true)
    assert.equal(ok({ tags: { how: 'all', v: ['perf', 'x'] } }), false)
    assert.equal(ok({ tags: { how: 'none', v: ['x'] } }), true)
    assert.equal(ok({ tags: { how: 'none', v: ['x', 'perf'] } }), false)
  })
  test('phrases', () => {
    assert.equal(lineOf({ tags: { how: 'any', v: ['x'] } }, names), 'com a etiqueta x')
    assert.equal(lineOf({ tags: { how: 'any', v: ['x', 'y', 'z'] } }, names), 'com as etiquetas x, y ou z')
    assert.equal(lineOf({ tags: { how: 'all', v: ['x', 'y'] } }, names), 'com as etiquetas x e y')
    assert.equal(lineOf({ tags: { how: 'none', v: ['x'] } }, names), 'sem a etiqueta x')
    assert.equal(lineOf({ tags: { how: 'none', v: ['x', 'y'] } }, names), 'sem as etiquetas x ou y')
  })
})

describe('mom: the real stage decides', () => {
  test('a stage in the list lets the issue in', () => {
    assert.equal(ok({ mom: ['doing'] }), true)
    assert.equal(ok({ mom: ['planning', 'presenting'] }), false)
    assert.equal(ok(defaultFilter(), { stage: 'closed' }), false)
    assert.equal(ok(defaultFilter(), { stage: 'presenting' }), true)
    // a suspended issue is still in its stage
    assert.equal(ok({ mom: ['doing'] }, { rest: 'suspended' }), true)
  })
  test('the rests are moments too: suspended comes in by its stage or by its rest, hibernated only when named', () => {
    assert.equal(ok({ mom: ['suspended'] }, { rest: 'suspended' }), true)
    assert.equal(ok({ mom: ['suspended'] }), false, 'a live issue is not a suspended one')
    assert.equal(ok({ mom: ['suspended'] }, { rest: 'suspended', stage: 'presenting' }), true, 'any open stage')
    assert.equal(ok({ mom: ['closed', 'suspended'] }, { rest: 'suspended', stage: 'planning' }), true)
    assert.equal(ok({ mom: ['doing'] }, { rest: 'hibernated' }), false, 'a stage alone never lets a hibernated one in')
    assert.equal(ok({ mom: ['doing', 'hibernated'] }, { rest: 'hibernated' }), true)
    assert.equal(ok({ mom: ['hibernated'] }, { rest: 'hibernated', stage: 'planning' }), true)
    assert.equal(ok({ mom: ['hibernated'] }, { stage: 'doing' }), false)
    assert.equal(ok({}, { rest: 'hibernated' }), false, 'a board with no moment condition does not list the hibernated either')
  })
  test('stagesOf with a rest: the open columns are read too (a suspended issue keeps its column)', () => {
    assert.deepEqual(stagesOf({ mom: ['suspended'] }), ['planning', 'impeded', 'doing', 'presenting'])
    assert.deepEqual(stagesOf({ mom: ['closed', 'hibernated'] }), ['planning', 'impeded', 'doing', 'presenting', 'closed'])
    assert.deepEqual(stagesOf({ mom: ['doing', 'suspended'] }), ['planning', 'impeded', 'doing', 'presenting'])
  })
  test('an old saved record (stages only) loads as it was, and the new values are accepted; the sentence of each', () => {
    const old = readArgs('create', { name: 'Velho', filter: { mom: ['planning', 'doing'], text: 'x' } }).filter
    assert.deepEqual(old, { mom: ['planning', 'doing'], text: 'x' })
    assert.deepEqual(readArgs('create', { name: 'Novo', filter: { mom: ['doing', 'hibernated'] } }).filter, { mom: ['doing', 'hibernated'] })
    assert.throws(() => readArgs('create', { name: 'x', filter: { mom: ['dormant'] } }))
    assert.equal(lineOf({ mom: ['suspended'] }, names), 'em suspensas')
    assert.equal(lineOf({ mom: ['hibernated'] }, names), 'em hibernadas')
    assert.equal(lineOf({ mom: ['suspended', 'hibernated'] }, names), 'em suspensas ou hibernadas')
    assert.equal(lineOf({ mom: ['planning', 'impeded', 'doing', 'presenting', 'hibernated'] }, names), 'em aberto e hibernadas')
    assert.equal(lineOf({ mom: ['closed', 'suspended'] }, names), 'em encerradas ou suspensas')
  })
  test('stagesOf: the stages the filter lets in, or all', () => {
    assert.deepEqual(stagesOf({ mom: ['presenting', 'planning'] }), ['planning', 'presenting'])
    assert.deepEqual(stagesOf({}), ['planning', 'impeded', 'doing', 'presenting', 'closed'])
  })
  test('phrases', () => {
    assert.equal(lineOf({ mom: ['planning', 'impeded', 'doing', 'presenting'] }, names), 'em aberto')
    assert.equal(lineOf({ mom: ['planning', 'impeded', 'doing', 'presenting', 'closed'] }, names), 'em qualquer momento')
    assert.equal(lineOf({ mom: ['planning', 'impeded', 'doing', 'closed'] }, names), 'menos apresentando')
    assert.equal(lineOf({ mom: ['doing'] }, names), 'em andando')
    assert.equal(lineOf({ mom: ['impeded', 'doing', 'closed'] }, names), 'menos planejando e apresentando')
    assert.equal(lineOf({ mom: ['planning', 'doing', 'presenting'] }, names), 'menos impedidas e encerradas', 'impedida unticked: no longer "em aberto"')
  })
})

describe('date', () => {
  test('changed: hoje, 7, 30, >7, >30', () => {
    const f = (k: '0' | '7' | '30' | '>7' | '>30'): Filter => ({ date: { by: 'changed', k } })
    assert.equal(ok(f('0'), { updated: at(0) }), true)
    assert.equal(ok(f('0'), { updated: at(1) }), false)
    assert.equal(ok(f('7'), { updated: at(7) }), true)
    assert.equal(ok(f('7'), { updated: at(8) }), false)
    assert.equal(ok(f('30'), { updated: at(30) }), true)
    assert.equal(ok(f('>7'), { updated: at(7) }), false)
    assert.equal(ok(f('>7'), { updated: at(8) }), true)
    assert.equal(ok(f('>30'), { updated: at(31) }), true)
    assert.equal(ok(f('>30'), { updated: at(30) }), false)
  })
  test('opened reads created', () => {
    assert.equal(ok({ date: { by: 'opened', k: '7' } }, { created: at(3), updated: at(30) }), true)
    assert.equal(ok({ date: { by: 'changed', k: '7' } }, { created: at(3), updated: at(30) }), false)
  })
  test('range: from, to, both, on the local calendar', () => {
    assert.equal(ok({ date: { by: 'changed', k: 'range', a: '2026-12-10', b: '2026-12-10' } }, { updated: at(2) }), true)
    assert.equal(ok({ date: { by: 'changed', k: 'range', a: '2026-12-11' } }, { updated: at(2) }), false)
    assert.equal(ok({ date: { by: 'changed', k: 'range', b: '2026-12-09' } }, { updated: at(2) }), false)
    assert.equal(ok({ date: { by: 'changed', k: 'range', b: '2026-12-10' } }, { updated: at(2) }), true)
  })
  test('phrases', () => {
    const line = (date: NonNullable<Filter['date']>): string => lineOf({ date }, names)
    assert.equal(line({ by: 'changed', k: '0' }), 'mexidas hoje')
    assert.equal(line({ by: 'changed', k: '7' }), 'mexidas nos últimos 7 dias')
    assert.equal(line({ by: 'changed', k: '>30' }), 'paradas há mais de 30 dias')
    assert.equal(line({ by: 'opened', k: '30' }), 'abertas nos últimos 30 dias')
    assert.equal(line({ by: 'opened', k: '>7' }), 'abertas há mais de 7 dias')
    assert.equal(line({ by: 'changed', k: 'range', a: '2026-12-01', b: '2026-12-09' }), 'mexidas de 1 dez a 9 dez')
    assert.equal(line({ by: 'opened', k: 'range', a: '2026-12-01' }), 'abertas desde 1 dez')
    assert.equal(line({ by: 'changed', k: 'range', b: '2026-12-09' }), 'mexidas até 9 dez')
  })
})

describe('text', () => {
  test('folds accents and case; every word must hit title, now, owner, tags or the number', () => {
    assert.equal(fold('  LENTIDÃO '), 'lentidao')
    assert.equal(ok({ text: 'lentidao' }), true)
    assert.equal(ok({ text: 'LENTIDÃO troca' }), true)
    assert.equal(ok({ text: 'lentidao inexistente' }), false)
    assert.equal(ok({ text: 'ana' }), true)
    assert.equal(ok({ text: 'tether' }), true)
    assert.equal(ok({ text: 'compilando' }, { now: 'Compilando o renderer' }), true)
    assert.equal(ok({ text: 'compilando' }), false)
  })
  test('the number: issue#7 and #7', () => {
    assert.equal(ok({ text: 'issue#7' }), true)
    assert.equal(ok({ text: '#7' }), true)
    assert.equal(ok({ text: '#8' }), false)
  })
  test('a question or a plan line that is not title/now/owner/tag does not count', () => {
    assert.equal(ok({ text: 'pergunta' }, { question: 'uma pergunta aberta' }), false)
  })
  test('phrase', () => {
    assert.equal(lineOf({ text: 'lentidão' }, names), 'com “lentidão”')
    assert.equal(lineOf({ text: 'a b c' }, names), 'com “a”, “b” e “c”')
  })
})

describe('all together', () => {
  test('every condition has to hold; the sentence follows the order of the page', () => {
    const f: Filter = { mom: ['planning', 'impeded', 'doing', 'presenting'], tags: { how: 'any', v: ['perf'] }, me: 'any' }
    assert.equal(ok(f, { withYou: 1 }), true)
    assert.equal(ok(f, { withYou: 1, stage: 'closed' }), false)
    assert.equal(ok(f, { withYou: 1, tags: [] }), false)
    assert.equal(ok(f), false)
    assert.equal(lineOf(f, names), 'que esperam por você, com a etiqueta perf, em aberto')
  })
  test('skip leaves one condition out', () => {
    const f: Filter = { me: 'any', mom: ['doing'] }
    assert.equal(passes(f, sum(), NOW, 'me'), true)
    assert.equal(passes(f, sum(), NOW), false)
  })
})
