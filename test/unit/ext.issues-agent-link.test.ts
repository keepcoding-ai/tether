// The rule that turns an agent's badge into a link to its tab: link, person, gone agent; one focus per click, no bubbling.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FNode } from './issues-pane-rig.ts'
import { AGENT_GONE_TITLE, goToAgent, agentLinkKind, agentLinkTitle, linkAgent, type AgentLinkDeps } from '../../extensions/issues/renderer/agent-link.ts'
import { USER } from '../../extensions/issues/rules.ts'

const rig = (): { deps: AgentLinkDeps; focused: string[] } => {
  const focused: string[] = []
  const known: Record<string, { alive: boolean; placed?: false }> = {
    ana: { alive: true },
    bia: { alive: false },
    loose: { alive: true, placed: false },
    dead: { alive: false, placed: false },
  }
  return { focused, deps: { get: (s) => known[s], focus: (s) => { focused.push(s); return true } } }
}
const press = (box: FNode, type: string, init: object = {}): { stopped: number; ev: ReturnType<FNode['fire']> } => {
  let stopped = 0
  const ev = box.fire(type, { stopPropagation: () => { stopped++ }, ...init })
  return { stopped, ev }
}

describe('agentLinkKind', () => {
  test('an open agent is a link, also an ended one that still has its tab', () => {
    const { deps } = rig()
    assert.equal(agentLinkKind('ana', deps), 'link')
    assert.equal(agentLinkKind('bia', deps), 'link')
    assert.equal(agentLinkKind('loose', deps), 'link')
  })
  test('the person is never a link, an unknown or ended-with-no-pane agent is gone', () => {
    const { deps } = rig()
    assert.equal(agentLinkKind(USER, deps), 'person')
    assert.equal(agentLinkKind('nobody', deps), 'gone')
    assert.equal(agentLinkKind('dead', deps), 'gone')
  })
})

describe('linkAgent', () => {
  test('a link: pointer class, focusable, a title in Portuguese; the click focuses once and does not bubble', () => {
    const { deps, focused } = rig()
    const row = new FNode('div'); const box = new FNode('span'); row.append(box)
    let rowClicks = 0
    row.addEventListener('click', () => { rowClicks++ })
    assert.equal(linkAgent(box as unknown as HTMLElement, 'ana', 'Ana', deps), 'link')
    assert.equal(box.title, agentLinkTitle('Ana'))
    assert.equal(box.title, 'Ir para a guia de Ana')
    assert.ok(box.classList.contains('is-agent-link'))
    assert.equal(box.getAttribute('tabindex'), '0')
    assert.equal(box.getAttribute('role'), 'link')
    const { stopped } = press(box, 'click')
    assert.deepEqual(focused, ['ana'])
    assert.equal(stopped, 1)
    assert.equal(rowClicks, 1) // the fake bubbles on its own; the real stop is the call counted above
  })
  test('Enter and Space follow it, other keys do not', () => {
    const { deps, focused } = rig()
    const box = new FNode('span')
    linkAgent(box as unknown as HTMLElement, 'ana', 'Ana', deps)
    const enter = press(box, 'keydown', { key: 'Enter' })
    assert.equal(enter.ev.defaultPrevented, true)
    press(box, 'keydown', { key: ' ' })
    press(box, 'keydown', { key: 'a' })
    assert.deepEqual(focused, ['ana', 'ana'])
  })
  test('the person keeps her badge as it is', () => {
    const { deps, focused } = rig()
    const box = new FNode('span'); box.title = 'você'
    assert.equal(linkAgent(box as unknown as HTMLElement, USER, 'você', deps), 'person')
    assert.equal(box.title, 'você')
    assert.equal(box.getAttribute('tabindex'), null)
    assert.deepEqual(box.listening, {})
    press(box, 'click')
    assert.deepEqual(focused, [])
  })
  test('a gone agent: no link, the title says so', () => {
    const { deps, focused } = rig()
    const box = new FNode('span')
    assert.equal(linkAgent(box as unknown as HTMLElement, 'dead', 'Dina', deps), 'gone')
    assert.equal(box.title, AGENT_GONE_TITLE)
    assert.equal(box.title, 'não está mais aberto')
    assert.equal(box.getAttribute('tabindex'), null)
    assert.ok(!box.classList.contains('is-agent-link'))
    press(box, 'click')
    assert.deepEqual(focused, [])
  })
})

describe('peek and menu, only where the caller gives them', () => {
  const full = (): { deps: AgentLinkDeps; log: string[] } => {
    const { deps, focused } = rig()
    const log = focused
    return { log, deps: { ...deps, peek: (s) => { log.push(`peek ${s}`) }, menu: (s, n, x, y) => { log.push(`menu ${s} ${n} ${x} ${y}`) } } }
  }
  const box = (deps: AgentLinkDeps, slot: string, tagName?: string): FNode => {
    const b = new FNode('span')
    if (tagName) Object.assign(b, { tagName })
    linkAgent(b as unknown as HTMLElement, slot, 'Ana', deps)
    return b
  }

  test('without them: no contextmenu listener, and Alt+click goes to the tab as before', () => {
    const { deps, focused } = rig()
    const b = box(deps, 'ana')
    assert.equal(b.listening['contextmenu'], undefined)
    press(b, 'click', { altKey: true })
    const loose = box(deps, 'loose')
    press(loose, 'click')
    assert.deepEqual(focused, ['ana', 'loose'])
  })
  test('Alt+click peeks; an agent with no pane peeks on the plain click', () => {
    const { deps, log } = full()
    press(box(deps, 'ana'), 'click', { altKey: true })
    press(box(deps, 'ana'), 'click')
    press(box(deps, 'loose'), 'click')
    assert.deepEqual(log, ['peek ana', 'ana', 'peek loose'])
  })
  test('right click opens the menu at the pointer, or under the badge for the menu key', () => {
    const { deps, log } = full()
    const b = box(deps, 'ana')
    const at = press(b, 'contextmenu', { clientX: 7, clientY: 9 })
    assert.equal(at.ev.defaultPrevented, true)
    assert.equal(at.stopped, 1)
    press(b, 'contextmenu', { clientX: 0, clientY: 0 })
    assert.deepEqual(log, ['menu ana Ana 7 9', 'menu ana Ana 0 20'])
  })
  test('a real button keeps its own role and tab stop, and Enter and Space do not fire twice', () => {
    const { deps, log } = full()
    const b = box(deps, 'ana', 'BUTTON')
    assert.equal(b.getAttribute('role'), null)
    assert.equal(b.getAttribute('tabindex'), null)
    for (const key of ['Enter', ' ']) {
      const k = press(b, 'keydown', { key })
      assert.equal(k.stopped, 1)
      assert.equal(k.ev.defaultPrevented, false)
    }
    assert.deepEqual(log, [])
  })
})

describe('waking', () => {
  test('a sleeping pane: the desk wakes once, and only then the tab comes forward', async () => {
    const order: string[] = []
    let release!: () => void
    const deps: AgentLinkDeps = {
      get: () => ({ alive: true }),
      focus: (s) => { order.push(`focus ${s}`); return true },
      sleepingDesk: () => 'd1',
      wake: (d) => new Promise<void>((r) => { order.push(`wake ${d}`); release = r }),
    }
    const box = new FNode('span')
    linkAgent(box as unknown as HTMLElement, 'ana', 'Ana', deps)
    press(box, 'click')
    assert.deepEqual(order, ['wake d1'])
    release()
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(order, ['wake d1', 'focus ana'])
  })
  test('an awake pane is not woken; a failed wake still tries the focus', async () => {
    const order: string[] = []
    const awake: AgentLinkDeps = { get: () => ({ alive: true }), focus: (s) => { order.push(`focus ${s}`); return true }, sleepingDesk: () => undefined, wake: async () => { order.push('wake') } }
    await goToAgent('ana', awake)
    assert.deepEqual(order, ['focus ana'])
    order.length = 0
    await goToAgent('ana', { ...awake, sleepingDesk: () => 'd1', wake: () => Promise.reject(new Error('no')) })
    assert.deepEqual(order, ['focus ana'])
  })
})
