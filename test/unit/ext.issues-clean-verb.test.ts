// `issues clean` end to end, by the registered verb: the real child, real folders, the record after it. What is asked wrong is refused
// before anything happens; what one target suffers stays with it.
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { bench, box, data, slash, slot, there } from './issues-clean-rig.ts'

test('five folders and one refused: four clean, one line each, one write', async () => {
  const b = await bench()
  const fsOf = [await b.folder('um'), await b.folder('dois'), await b.folder('tres'), await b.folder('quatro'), await b.folder('cinco')]
  b.slots.push(slot('c1', 'caio', { cwd: join(fsOf[2]!.path, 'sub') }))
  const before = (await ops.readDocument(b.ctx, 1)).rev
  const r = await b.ana('clean', { all: true })
  assert.equal(r.isError ?? false, false, r.text)
  const lines = r.text.split('\n')
  assert.match(lines[0]!, /^#1 \(i_\w+\) · rev \d+: limpou 4 de 5\.$/)
  assert.equal(lines.length, 6)
  assert.match(lines[3]!, new RegExp(`^${fsOf[2]!.id} "tres" \\(pasta, .*\\): segue em uso\\. Há uma guia trabalhando em .*Saída: `))
  assert.deepEqual(fsOf.map((f) => there(f.path)), [false, false, true, false, false])
  assert.equal(await fs.readFile(join(fsOf[2]!.path, 'a.txt'), 'utf8'), 'tres')
  assert.deepEqual(Object.values(await b.states()), ['clean', 'clean', 'in-use', 'clean', 'clean'])
  assert.deepEqual([data(r).cleaned, data(r).total, data(r).results[fsOf[2]!.id].code, data(r).rev], [4, 5, 'protected', before + 1])
  const [last] = await ops.readActivity(b.ctx, { issue: 1, limit: 1 })
  assert.match(last!.text, /^limpou 4 de 5 \(segue em uso: u\d+ "tres"\): limpou u/)
  // The pane left: the rest goes, and what is gone counts as clean.
  b.slots.pop()
  assert.match((await b.ana('clean', { ids: [fsOf[2]!.id] })).text, /limpou 1 de 1/)
})

test('a junction inside: undone, and what it leads to is whole', async () => {
  const b = await bench()
  const outside = join(b.ground, 'fora')
  await fs.mkdir(outside)
  await fs.writeFile(join(outside, 'codigo.ts'), 'vale')
  const f = await b.folder('com-link')
  await fs.symlink(outside, join(f.path, 'node_modules'), 'junction')
  const r = await b.ana('clean', { ids: [f.id] })
  assert.match(r.text, /: limpo \(1 link desfeito, sem tocar no que há do outro lado\)\./)
  assert.equal(there(f.path), false)
  assert.equal(await fs.readFile(join(outside, 'codigo.ts'), 'utf8'), 'vale')
})

test('keep: attached before the removal; one that fails keeps only its folder', async () => {
  const b = await bench()
  const [good, bad] = [await b.folder('boa'), await b.folder('ruim')]
  const loose = join(b.ground, 'relato.md')
  await fs.writeFile(loose, '# relato')
  const file = await b.use(loose, 'arquivo')
  await fs.writeFile(join(bad.path, '.env'), 'x')
  const r = await b.ana('clean', { all: true, keep: [join(good.path, 'a.txt'), slash(loose), join(bad.path, '.env')] })
  assert.match(r.text, /limpou 2 de 3/)
  assert.match(r.text, /"boa" .*: limpo; guardado na issue: a\.txt\./)
  assert.match(r.text, /"relato\.md" .*: guardado na issue como relato\.md e removido da máquina\./)
  assert.match(r.text, /"ruim" .*: segue em uso\. Não foi removido porque .*\.env não pôde ser guardado: .*segredo/)
  assert.deepEqual([there(good.path), there(loose), there(bad.path)], [false, false, true])
  assert.deepEqual([(await b.used(file)).state, (await b.used(file)).file, (await b.used(good.id)).state, (await b.used(bad.id)).state], ['kept', 'relato.md', 'clean', 'in-use'])
  const doc = await ops.readDocument(b.ctx, 1)
  assert.deepEqual(doc.attachments!.map((x) => x.name).sort(), ['a.txt', 'relato.md'])
  assert.equal(await fs.readFile((await ops.attachmentPath(b.ctx, { issue: 1, name: 'relato.md' })).path, 'utf8'), '# relato')
})

test('what is asked wrong is refused before anything happens', async () => {
  const b = await bench()
  const f = await b.folder('fica')
  const none = async (args: Record<string, unknown>, error: string, words: RegExp, who = b.ana): Promise<void> => {
    const r = await who('clean', args)
    assert.deepEqual([r.isError, data(r).error], [true, error], r.text)
    assert.match(r.text, words)
  }
  await none({}, 'bad-arg', /ids .*milestone .*all: true/)
  await none({ all: true, ids: [f.id] }, 'bad-arg', /vieram ids e all/)
  await none({ ids: ['u99'] }, 'no-item', /u99/)
  await none({ milestone: 'p99' }, 'no-item', /p99/)
  await none({ all: true, keep: [join(b.ground, 'outro.txt')] }, 'bad-arg', /não está em nada do que esta chamada limpa/)
  await none({ all: true, keep: ['a.txt'] }, 'bad-path', /^.*keep: "a\.txt"/)
  await none({ all: true }, 'not-owner', /só o dono limpa .*ana/, b.bia)
  await assert.rejects(Object.fromEntries(ISSUE_REQUESTS).clean!(b.ctx, await ops.authorOf(b.ctx, 'user'), { issue: 1, all: true }), { code: 'not-owner' })
  assert.equal(await fs.readFile(join(f.path, 'a.txt'), 'utf8'), 'fica')
  assert.equal((await ops.readDocument(b.ctx, 1)).attachments!.length, 0)
  await b.ana('resource', { ids: [f.id], state: 'left', left: 'x' })
  await none({ ids: [f.id] }, 'settled', /state in-use/)
  await b.ana('close')
  await none({ all: true }, 'bad-state', /fechada/)
  assert.equal(there(f.path), true)
})

test('by milestone, the other kinds left alone with the gesture that ends them', async () => {
  const b = await bench()
  const [mine, later] = [await b.folder('do-marco', 'p2'), await b.folder('depois', 'p3')]
  await b.ana('resource', { add: { what: 'servidor', kind: 'processo', where: 'localhost:4100', undo: 'parar o serviço', until: 'p2' } })
  const asks = await b.ana('item', { ids: ['p2'], state: 'done' })
  assert.match(asks.text, /issues_clean/)
  const r = await b.ana('clean', { milestone: 'p2' })
  assert.match(r.text, /limpou 1 de 1/)
  assert.match(r.text, /Não toquei em 1 coisa .*\nu\d+ "servidor" \(processo, localhost:4100\): parar o serviço\n.*issues_resource \{"issue":"#1","ids":\["u\d+"\],"state":"clean"\}/)
  assert.deepEqual([there(mine.path), there(later.path)], [false, true])
  const gesture = JSON.parse(/issues_resource (\{.*\})/.exec(r.text)![1]!) as Record<string, unknown>
  assert.equal((await b.ana('resource', gesture)).isError ?? false, false)
  const nothing = await b.ana('clean', { milestone: 'p2' })
  assert.match(nothing.text, /nenhuma pasta nem arquivo/)
  assert.equal(nothing.isError ?? false, false)
})

test('a folder another open issue uses, paused or not, and one older than the issue', async () => {
  const old = join(box, 'antiga')
  await fs.mkdir(old)
  await new Promise((r) => setTimeout(r, 50))
  const b = await bench()
  const f = await b.folder('dividida')
  await b.verbs.get('create')!.run({ slotId: 'b1', state: b.slots[1]!, via: 'mcp', proven: true }, { title: 'B' })
  await b.bia('resource', { issue: 2, add: { what: 'dela', kind: 'pasta', where: slash(join(f.path, 'sub')), until: 'o fim' } })
  await b.bia('hibernate', { issue: 2, reason: 'espera' })
  const id = await b.use(old)
  const r = await b.ana('clean', { all: true })
  assert.match(r.text, /limpou 0 de 2/)
  assert.match(r.text, /Outra issue também usa este lugar: #2, de bia/)
  assert.deepEqual([data(r).results[f.id].code, data(r).results[id].code, data(r).acted], ['others', 'older', false])
  assert.deepEqual([there(f.path), there(old)], [true, true])
})
