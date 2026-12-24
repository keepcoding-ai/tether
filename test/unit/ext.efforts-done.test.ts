// The done efforts on the Workbench's screens (Kanban, List, Mural): the latest five, "Ver todos (N)" with "Últimos 7 dias" and
// "Arquivo" in blocks, "Reabrir", and nothing recent. The real extension runs on a stand-in page (support/workbench-dom.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { at, BenchHouse, loadWorkbench, page, settle, summary, type Bench } from './support/workbench-dom.ts'

let house: BenchHouse
before(loadWorkbench)
beforeEach(() => {
  page.body.replaceChildren()
  page.activeElement = null
  house = new BenchHouse()
})
afterEach(() => { house.end() })

const DAY = 86_400_000
const done = (id: string, daysAgo: number): object => ({ ...summary(id, 'done'), closedAt: new Date(Date.now() - daysAgo * DAY).toISOString() })
/** `recent` done within the week and `old` ones past it, besides one in progress. */
const open = async (recent: number, old: number, view = 'kanban'): Promise<Bench> => {
  house.efforts = [
    summary('e_doing'),
    ...Array.from({ length: recent }, (_, i) => done(`r${i}`, i * 0.5)),
    ...Array.from({ length: old }, (_, i) => done(`o${i}`, 8 + i)),
  ]
  house.start()
  const bench = await house.open({ wb: { view } })
  await settle()
  return bench
}

const SCREENS = [
  { view: 'kanban', box: '.ef-col[data-status="done"]', drawn: '.ef-card' },
  { view: 'list', box: '.ef-listwrap', drawn: 'tr.ef-row[data-status="done"]' },
  { view: 'mural', box: '.ef-mural', drawn: '.ef-mc[data-status="done"]' },
]

describe('workbench: the done efforts', () => {
  for (const s of SCREENS) {
    const read = (bench: Bench) => {
      const box = at(bench, `${s.box} .ef-done`)
      return {
        box,
        drawn: at(bench, s.box).querySelectorAll(s.drawn).length,
        link: box.querySelector('.ef-done-all')!,
        recent: box.querySelector('.ef-done-recent')!.querySelectorAll('.ef-dr').length,
        old: box.querySelector('.ef-done-old')!.querySelectorAll('.ef-dr').length,
        older: box.querySelector('.ef-done-older')!,
        none: box.querySelector('.ef-done-none')!,
      }
    }
    const click = async (bench: Bench, selector: string): Promise<void> => { at(bench, `${s.box} ${selector}`).click(); await settle() }

    test(`${s.view}: five shown, "Ver todos" opens the week and the archive in blocks, "Mostrar só 5" collapses`, async () => {
      const bench = await open(7, 25, s.view)
      assert.deepEqual([read(bench).drawn, read(bench).recent, read(bench).old, read(bench).link.textContent], [5, 0, 0, 'Ver todos (32)'])
      await click(bench, '.ef-done-all')
      let v = read(bench)
      assert.deepEqual([v.drawn, v.recent, v.old, v.link.textContent, v.older.textContent], [0, 7, 20, 'Mostrar só 5', 'Ver mais antigos (5)'])
      await click(bench, '.ef-done-older')
      v = read(bench)
      assert.deepEqual([v.old, v.older.hidden], [25, true])
      await click(bench, '.ef-done-all')
      assert.deepEqual([read(bench).drawn, read(bench).old], [5, 0])
    })

    test(`${s.view}: "Reabrir" on a row asks the daemon to reopen that effort`, async () => {
      const bench = await open(1, 1, s.view)
      await click(bench, '.ef-done-all')
      at(bench, `${s.box} .ef-done-old .ef-dr-re`).click()
      await settle()
      assert.deepEqual(house.last('reopen').args, { effort: 'o0' })
      assert.deepEqual(house.opened, [], 'reopening does not open it')
    })

    test(`${s.view}: nothing in the last seven days, but an archive`, async () => {
      const bench = await open(0, 3, s.view)
      const v = read(bench)
      assert.deepEqual([v.drawn, v.none.hidden, v.none.textContent, v.link.textContent], [0, false, 'Nada nos últimos 7 dias', 'Ver todos (3)'])
    })
  }

  test('five or fewer, all recent: no link', async () => {
    const bench = await open(5, 0)
    assert.equal(at(bench, '.ef-col[data-status="done"] .ef-done').hidden, true)
  })
})
