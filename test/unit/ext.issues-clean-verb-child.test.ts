// The removal's process, seen by the verb: one that dies midway, one that answers rubbish, one that goes silent, two calls at once, a slow one that ends
// in a notice; and that the packaged app carries it.
import assert from 'node:assert/strict'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createCleaner, quietTeller } from '../../extensions/issues/daemon/clean-run.ts'
import { bench, box, data, there, wrapped } from './issues-clean-rig.ts'

test('the child dies in the middle of the second: the first is clean, the others are not known, and asked again they go', async () => {
  const script = await wrapped('dies', `const u = fs.unlinkSync\nfs.unlinkSync = (p, ...a) => { if (String(p).includes('dois')) process.exit(7); return u(p, ...a) }`)
  const b = await bench({ script })
  const [one, two, three] = [await b.folder('um'), await b.folder('dois'), await b.folder('tres')]
  const r = await b.ana('clean', { all: true })
  assert.match(r.text, /limpou 1 de 3/)
  assert.deepEqual([one, two, three].map((f) => data(r).results[f!.id].result), ['removed', 'not-known', 'not-known'])
  assert.match(r.text, /"dois" .*segue em uso\. A limpeza parou antes de dizer/)
  assert.deepEqual(Object.values(await b.states()), ['clean', 'in-use', 'in-use'])
  assert.equal(there(two.path), false, 'half way, under the removing name')
  assert.equal(there(`${two.path}.tether-removing`), true)
  assert.ok(b.logs.some((l) => l.includes('terminou com 7')), b.logs.join('\n'))
  b.ctx.cleaner = createCleaner({ home: join(box, 'person'), tetherHome: b.ctx.cleaner!.tetherHome, log: (m) => b.logs.push(m) })
  const again = await b.ana('clean', { all: true })
  assert.match(again.text, /limpou 2 de 2/)
  assert.deepEqual([there(`${two.path}.tether-removing`), there(three.path)], [false, false])
})

test('rubbish and results of nobody are no answer', async () => {
  const script = join(box, 'rubbish.mjs')
  await fs.writeFile(script, `console.log('olá'); console.log('null'); console.log('{"result":{"id":"u4","path":"C:/outra","result":"removed"}}'); console.log('{"result":{"id":"u4","result":"sumiu"}}')`)
  const b = await bench({ script })
  const f = await b.folder('fica')
  const r = await b.ana('clean', { all: true })
  assert.equal(data(r).results[f.id].result, 'not-known')
  assert.equal(there(f.path), true)
})

test('a child silent past the limit, twice, is told each time and waited for: what it does afterwards counts', async () => {
  const silence = 'await new Promise((r) => setTimeout(r, 1600))'
  const script = await wrapped('silent', `${silence}\nconsole.log('')\n${silence}`)
  const b = await bench({ script, quietMs: 300 })
  const [one, two] = [await b.folder('um'), await b.folder('dois')]
  const r = await b.ana('clean', { all: true })
  assert.match(r.text, /limpou 2 de 2/)
  assert.deepEqual([one, two].map((f) => data(r).results[f.id].result), ['removed', 'removed'])
  assert.deepEqual([there(one.path), there(two.path)], [false, false])
  assert.ok(b.logs.filter((l) => l.includes('sem dar sinal; a espera continua')).length >= 2, b.logs.join('\n'))
})

test('a silence is told once it lasts, then sparsely, and anew after a word', () => {
  const told: number[] = []
  const heard = quietTeller((ms) => told.push(ms), 100, 1000)
  for (const ms of [50, 99, 120, 500, 1119, 1120, 1500]) heard(ms)
  assert.deepEqual(told, [120, 1120])
  for (const ms of [10, 90, 130, 900]) heard(ms)
  assert.deepEqual(told, [120, 1120, 130])
})

test('slow: the verb answers that it goes on, the same entry is refused meanwhile, another waits its turn, and the outcome is a notice', async () => {
  const script = await wrapped('slow', 'await new Promise((r) => setTimeout(r, 1500))')
  const b = await bench({ script, answerMs: 300 })
  const [one, two] = [await b.folder('um'), await b.folder('dois')]
  const r = await b.ana('clean', { ids: [one.id] })
  assert.match(r.text, /limpeza em andamento, 1 alvo: u\d+ "um"/)
  assert.deepEqual(data(r).running, [one.id])
  const twice = await b.ana('clean', { all: true })
  assert.deepEqual([twice.isError, data(twice).error], [true, 'bad-state'])
  assert.match(twice.text, /"um" já está sendo limpo; nada desta chamada foi feito/)
  const next = await b.ana('clean', { ids: [two.id] })
  assert.deepEqual(data(next).running, [two.id])
  for (let i = 0; i < 200 && b.told.length < 2; i++) await new Promise((res) => setTimeout(res, 50))
  assert.deepEqual(b.told.map((t) => t.slot), ['a1', 'a1'])
  assert.match(b.told[0]!.body, /^#1 "A": tether terminou a limpeza que você pediu: limpou 1 de 1 → issues_read/)
  assert.deepEqual([there(one.path), there(two.path)], [false, false])
  assert.deepEqual(Object.values(await b.states()), ['clean', 'clean'])
})

test('two calls at once for different entries: one child after the other, both clean', async () => {
  const b = await bench()
  const [one, two] = [await b.folder('um'), await b.folder('dois')]
  const rs = await Promise.all([b.ana('clean', { ids: [one.id] }), b.ana('clean', { ids: [two.id] })])
  for (const r of rs) assert.match(r.text, /limpou 1 de 1/)
})

test('the line is one at a time and has an end', async () => {
  const c = createCleaner({ home: box, tetherHome: box, log: () => {} })
  let running = 0, most = 0, open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const work = async (): Promise<void> => { most = Math.max(most, ++running); await gate; running-- }
  const no = (): never => { throw new Error('busy') }
  const all = Array.from({ length: 9 }, (_, i) => c.queue([`k${i}`], no, work))
  await assert.rejects(c.queue(['k9'], no, work), { code: 'too-many' })
  await assert.rejects(c.queue(['k3'], no, work), /busy/)
  open()
  await Promise.all(all)
  assert.equal(most, 1)
  await c.queue(['k3'], no, async () => {})
})

// The packaged tetherd runs the .ts of app.asar.unpacked with a plain node: what the child loads must be there too.
test('everything the child loads is shipped outside the asar', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const yml = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const unpack = yml.slice(yml.indexOf('asarUnpack:'))
  const packages = new Set<string>()
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    assert.ok(existsSync(file), file)
    assert.match(relative(root, file).replace(/\\/g, '/'), /^(src|extensions)\//)
    assert.doesNotMatch(file, /[\\/]test[\\/]|\.test\./)
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/^import (?!type\b)[^'"]*['"]([^'"]+)['"]/gm)) {
      if (m[1]!.startsWith('.')) visit(resolve(dirname(file), m[1]!)); else if (!m[1]!.startsWith('node:')) packages.add(m[1]!)
    }
    for (const m of src.matchAll(/requireNative\('([^']+)'\)/g)) packages.add(m[1]!)
  }
  visit(join(root, 'extensions/issues/clean/main.ts'))
  assert.ok(seen.size >= 5, [...seen].join('\n'))
  assert.deepEqual([...packages], ['koffi'])
  for (const p of ['src/**', 'extensions/**', 'node_modules/koffi/**']) assert.ok(unpack.includes(`- ${p}`), p)
})
