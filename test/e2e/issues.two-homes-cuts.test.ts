// The issues that travel (#84) when tetherd ends with no warning, while they are carried and while a cycle runs: the next start has all
// of it, once. The homes, the agents and the person are issues-homes.ts's; every cycle is the real CLI's.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { sleep } from '../unit/daemon.basics.ts'
import { type IssuesHome, place, sameOn, sharedAll, SLOW, until, type Json, type Said } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'

const noRepeats = (whole: Record<string, Said>): void => {
  for (const [id, { doc, activity, files }] of Object.entries(whole)) {
    const lines = activity.map(({ n: _n, ...e }) => JSON.stringify(e))
    assert.equal(new Set(lines).size, lines.length, `${id}: a line of the activity twice`)
    const ids = [...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables].map((i: Json) => i.id)
    assert.equal(new Set(ids).size, ids.length, `${id}: an item twice`)
    assert.equal(Object.keys(files).length, doc.attachments.length)
  }
}

/** More than any limit inside a step (120 s, the CLI's and `still`'s), so that the one that says more is heard first. */
const STEP_MS = 150_000
/**
 * One step, with the time it took in a line of its own, so that a run that is cancelled says where it was. The limit is for a request to
 * tetherd that is never answered: the client waits for it for ever, and so does an `until` whose condition asks one.
 */
async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
  const from = performance.now()
  const took = (): string => `${((performance.now() - from) / 1000).toFixed(1)} s`
  console.log(`${what}: began`)
  let timer: NodeJS.Timeout | undefined
  try {
    const out = await Promise.race([run(), new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error(`timeout (${STEP_MS} ms) in the step: ${what}`)) }, STEP_MS) })])
    console.log(`${what}: ${took()}`)
    return out
  } catch (e) {
    console.log(`${what}: failed after ${took()}`)
    throw e
  } finally { clearTimeout(timer) }
}

describe('tetherd ended with no warning', () => {
  const COUNT = 50
  const { root, home } = place()
  let remote: string
  let a: IssuesHome
  let b: IssuesHome
  let had: Record<string, Said>

  const records = (): number => { const dir = join(a.travels, 'registros'); return existsSync(dir) ? readdirSync(dir).filter((id) => existsSync(join(dir, id, 'registro.json'))).length : 0 }
  const parts = (): number => { const dir = join(a.travels, 'registros'); return existsSync(dir) ? readdirSync(dir).length : 0 }
  const copies = (): number => { const dir = join(a.home, 'issues-local', 'migracao', 'copia'); return existsSync(dir) ? readdirSync(dir).length : 0 }

  before(async () => {
    remote = bareRemote(root())
    a = home('a')
    await a.start()
    const ana = await a.agent('ana')
    await Promise.all(Array.from({ length: COUNT }, async (_, i) => {
      const { issue } = await a.verb(ana, 'create', { title: `Issue ${i}`, description: `corpo ${i}\r\nfim`, plan: 'Marco\n  Um\n  Dois', tags: [`t${i % 3}`], deliverables: [{ text: 'Peça', passlist: ['abre', 'fecha'] }] })
      await a.person('ask', { issue, question: `Qual a ${i}?` })
      await a.person('attach', { issue, name: 'nota.md', content: Buffer.from(`nota ${i}`).toString('base64') })
      if (i % 4 === 0) await a.person('block', { issue, item: 'file:nota.md', text: `# bloco ${i}` })
      if (i % 5 === 0) await a.person('close', { issue, note: 'feita' })
    }))
    had = await a.whole()
    assert.equal(Object.keys(had).length, COUNT)
    a.travel(true)
    await a.stop()
  }, SLOW)

  test('cut while they are copied, with only parts carried, and with some records carried: the next start ends it, the same and once', SLOW, async () => {
    const original = a.original()
    for (const [what, there] of [['copying', () => copies() > 0], ['parts and no record', () => parts() > 0], ['some records', () => records() > 0]] as const) {
      const client = await DaemonClient.connect({ home: a.home, pipe: a.pipe, client: 'test', env: a.env, startTimeoutMs: 60_000 })
      for (const end = Date.now() + 60_000; !there(); await new Promise((r) => { setImmediate(r) })) assert.ok(Date.now() < end, `never seen: ${what}`)
      await a.kill(client)
      const seen = { copies: copies(), parts: parts(), records: records() }
      console.log(`cut at ${what}: ${JSON.stringify(seen)}`)
      if (what === 'copying') assert.equal(seen.records, 0)
      if (what === 'parts and no record') assert.equal(seen.records, 0)
      if (what === 'some records') assert.ok(seen.records < COUNT, 'cut before the last record')
      assert.equal(existsSync(join(a.home, 'issues-local', 'migracao', 'marca.json')), false, 'it was not over')
    }
    await a.start()
    const s = await a.still()
    assert.deepEqual([s.record, s.phase, s.stopped], ['new', 'done', undefined])
    const now = await a.whole()
    assert.deepEqual(sharedAll(now), sharedAll(had))
    noRepeats(now)
    assert.deepEqual(a.original(), original)
  })

  // Thirteen runs of the CLI and five starts of tetherd: some 130 s on a free machine, and almost three times that on a loaded one. What
  // hangs is caught by the limit of its step, not by this one.
  test('cut in the middle of a cycle, on the side that sends and on the one that receives: every act is there, on both, once', { timeout: 600_000 }, async () => {
    b = home('b', true)
    await step('start b', () => b.start())
    await step('still b', () => b.still())
    await step('connect a', () => a.connect(remote))
    await step('connect b', () => b.connect(remote))
    await step('all of it on b', () => until('all of it on b', async () => (await b.all()).length === COUNT))
    const [one, two] = Object.keys(had) as [string, string]
    const asked: string[] = []
    /** A cycle of `m` with tetherd ended `wait` ms after it began. */
    async function cut(m: IssuesHome, wait: number): Promise<void> {
      const at = `cut ${m.name} at ${wait} ms`
      const cycle = m.cli(['sync', 'now', '--json'])
      await until('the cycle to begin', () => existsSync(join(m.home, 'sync.lock')), 30_000)
      await sleep(wait)
      const running = existsSync(join(m.home, 'sync.lock'))
      await step(`${at}, kill`, () => m.kill())
      const { code } = await step(`${at}, the end of its cycle`, () => cycle)
      console.log(`${at}: the cycle was ${running ? 'running' : 'over'} and ended with ${code}`)
      assert.ok(running, 'cut in the middle')
      await step(`${at}, start`, () => m.start())
      await step(`${at}, still`, () => m.still())
    }
    for (const [i, wait] of [300, 2500].entries()) {
      await step(`round ${i}, the acts`, async () => {
        for (const [m, issue] of [[a, one], [b, two], [a, two], [b, one]] as const) {
          const question = `Do ${m.name}, volta ${i}, na ${issue}?`
          asked.push(question)
          await m.person('ask', { issue, question })
        }
        await a.person('attach', { issue: one, name: `volta-${i}.txt`, content: Buffer.from(`volta ${i}`).toString('base64') })
      })
      await cut(a, wait)
      await step(`round ${i}, sync a`, () => a.sync())
      await cut(b, wait)
      await step(`round ${i}, sync b`, () => b.sync())
      await step(`round ${i}, sync a again`, () => a.sync())
    }
    await step('last sync b', () => b.sync())
    const wa = await step('sameOn', () => sameOn(a, b, 'both to say the same'))
    noRepeats(wa)
    const questions = [one, two].flatMap((id) => wa[id]!.doc.questions.map((q: Json) => q.text as string)).filter((q) => q.startsWith('Do '))
    assert.deepEqual(questions.sort(), asked.sort())
    assert.deepEqual(Object.keys(wa[one]!.files).sort(), ['nota.md', 'volta-0.txt', 'volta-1.txt'])
    await step('the choices', async () => { for (const id of [one, two]) assert.deepEqual([await a.choices(id), await b.choices(id)], [[], []]) })
    assert.equal(Object.keys(wa).length, COUNT)
  })
})
