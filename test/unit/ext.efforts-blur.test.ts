// Clicking the × takes the focus from a field of the effort's pane, which begins to save it: what the real `PaneLeave` then
// does with the real pane (support/blur-rig.ts). The stand-in page fires no blur of its own: `blur()` is the click on the ×.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PaneWork } from '../../app/renderer/pane-work.ts'
import { LeaveRig } from './support/blur-rig.ts'
import { at, attachment, EFFORT, FakeDaemon, loadEffortPane, page, settle, type, type EffortModule } from './support/effort-dom.ts'

type Shell = InstanceType<EffortModule['EffortPaneShell']> & PaneWork

const SECRET = 'segredo-do-texto'

let mod: EffortModule
let daemon: FakeDaemon
const alive = new Set<Shell>()

before(async () => {
  mod = await loadEffortPane()
  Object.assign(window, { tether: { ext: { invoke: async () => [] }, pathForFile: () => '' } })
})
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  daemon = new FakeDaemon()
  daemon.now = { ...daemon.now, attachments: [attachment('a.png')] as never }
  page.body.replaceChildren()
  page.activeElement = null
})
afterEach(() => {
  for (const p of alive) p.dispose()
  alive.clear()
  mock.timers.reset()
})

const build = (): Shell => {
  const pane = new mod.EffortPaneShell({
    client: daemon.client, agents: () => [], agentState: () => undefined, desks: () => [], onDidChangeWorld: () => ({ dispose() {} }),
    mountChannel: () => undefined,
  }, new Set())
  alive.add(pane)
  page.body.append(pane.element)
  pane.init({ params: { effortId: EFFORT }, api: { id: `effort:${EFFORT}`, title: '', setTitle() {}, updateParameters() {} }, title: 'Obra' })
  return pane
}
const open = async (): Promise<{ pane: Shell; rig: LeaveRig<Shell> }> => {
  const pane = build()
  await settle()
  return { pane, rig: new LeaveRig(pane, p => { alive.delete(p); p.dispose(); p.element.remove() }) }
}
const labels = (pane: PaneWork): string[] => {
  const p = pane.pending()
  return p === 'unknown' ? ['unknown'] : p.map(i => i.label)
}

interface Field { name: string; verb: string; saving: string; unsaved: string; selector: string; open(p: Shell): void }
const prop = (key: string, label: string): Field => ({
  name: label, verb: 'set', saving: `${label}: sendo salvo`, unsaved: `${label}: não salvo`, selector: `[data-prop="${key}"] .ef-pr-input`,
  open: p => { at(p, `[data-prop="${key}"] .ef-pr-view`).click() },
})
const TITLE: Field = { name: 'title', verb: 'set', saving: 'título sendo salvo', unsaved: 'título não salvo', selector: '.ef-ep-title', open: () => {} }
const FIELDS: Field[] = [
  TITLE, prop('now', 'Agora'), prop('next', 'Próximo'), prop('link', 'Issue'),
  { name: 'attachment', verb: 'rename_attachment', saving: 'nome do anexo sendo salvo', unsaved: 'nome do anexo não salvo', selector: '.ef-at-input', open: p => { at(p, '.ef-at-row[data-name="a.png"] .ef-at-act').click() } },
]

/** She writes in the field and presses the ×, which takes the focus first. */
const leaveField = (pane: Shell, f: Field, text = SECRET): void => {
  f.open(pane)
  type(pane, f.selector, text).blur()
}
/** An act she asked for: "Concluir". */
const conclude = (pane: Shell): void => { at(pane, '.ef-ep-close').click() }
const ACT = 'mudança em andamento'

describe('effort: closing right after leaving a field', () => {
  for (const f of FIELDS) {
    test(`${f.name}: asks although the save is about to work`, async () => {
      const { pane, rig } = await open()
      leaveField(pane, f)
      await rig.close()
      assert.deepEqual([rig.asked, daemon.acts], [[[f.saving]], [f.verb]])
      daemon.last(f.verb).resolve()
      await rig.answer(false)
      assert.equal(rig.result?.stop?.reason, 'cancelled')
    })
  }

  test('an explicit send asks at once', async () => {
    const { pane, rig } = await open()
    conclude(pane)
    await rig.close()
    assert.deepEqual(rig.asked, [[ACT]])
  })
})
