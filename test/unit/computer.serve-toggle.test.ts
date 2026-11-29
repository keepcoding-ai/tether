// The person's switch of computer use for one agent pane: the menu item and the palette pair (rules), the daemon request that
// writes the slot's own `ext.computer.serve`, and the emblem that follows the written `ext`. No screen, no window.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { wireControl } from '../../extensions/computer/daemon.ts'
import { computerOn, emblemPanes } from '../../extensions/computer/rules.ts'
import { SERVE_COMMAND_OFF, SERVE_COMMAND_ON, SERVE_MENU_LABEL, parseSetServe, serveCommandShown, serveFailedNotice, SERVE_FAILED_LINE, serveMenuItem, serveOn } from '../../extensions/computer/serve-toggle.ts'
import { REQUEST_SET_SERVE } from '../../extensions/computer/wire.ts'
import { agentPaneChanges, agentPaneOf } from '../../app/renderer/agent-panes.ts'

describe('computer serve toggle: rules', () => {
  test('the slot wins over the profile, a false too', () => {
    assert.equal(serveOn({}), false)
    assert.equal(serveOn({ profileExtensions: { computer: { serve: true } } }), true)
    assert.equal(serveOn({ ext: { computer: { serve: false } }, profileExtensions: { computer: { serve: true } } }), false)
    assert.equal(serveOn({ ext: { computer: { serve: true } } }), true)
  })

  test('menu item: checked when on, a click asks for the opposite', () => {
    assert.deepEqual(serveMenuItem({}), { label: SERVE_MENU_LABEL, checked: false, set: true })
    assert.deepEqual(serveMenuItem({ ext: { computer: { serve: true } } }), { label: 'Uso do computador', checked: true, set: false })
  })

  test('palette: one of the pair per pane', () => {
    assert.deepEqual([SERVE_COMMAND_ON, SERVE_COMMAND_OFF].map(id => serveCommandShown({}, id)), [true, false])
    assert.deepEqual([SERVE_COMMAND_ON, SERVE_COMMAND_OFF].map(id => serveCommandShown({ ext: { computer: { serve: true } } }, id)), [false, true])
  })

  test('the failure notice tells to restart the tether, once, with one button', () => {
    const d = serveFailedNotice()
    assert.equal(d.tone, 'info')
    assert.equal(d.message, 'Não deu para mudar o uso do computador desta guia. Reinicie o tether para usar isto.')
    assert.equal(d.message, SERVE_FAILED_LINE)
    assert.deepEqual(d.choices.map(c => c.label), ['Entendi'])
  })

  test('request arguments', () => {
    assert.deepEqual(parseSetServe({ slotId: 'a', on: true }), { slotId: 'a', on: true })
    assert.throws(() => parseSetServe({ on: true }), /slotId/)
    assert.throws(() => parseSetServe({ slotId: 'a', on: 'yes' }), /on:/)
    assert.throws(() => parseSetServe(undefined), /slotId/)
  })
})

describe('computer serve toggle: the daemon request and the emblem', () => {
  const handlersOf = (kinds: Record<string, string>, written: Array<[string, unknown]>) => {
    const handlers = new Map<string, (args: unknown, ctx: { client: string | undefined }) => unknown>()
    const api = {
      events: { emit: () => {} },
      requests: { handle: (n: string, fn: (a: unknown, c: { client: string | undefined }) => unknown) => { handlers.set(n, fn); return { dispose: () => {} } } },
      slots: {
        get: (id: string) => (kinds[id] ? { kind: kinds[id] } : undefined),
        setExt: async (id: string, ext: unknown) => { written.push([id, ext]); return {} },
      },
    }
    wireControl(api as never, { onState: () => ({ dispose: () => {} }), onAction: () => ({ dispose: () => {} }) } as never, {} as never)
    return handlers
  }

  test('writes the slot ext for an agent, refuses a shell and an unknown slot', async () => {
    const written: Array<[string, unknown]> = []
    const ask = handlersOf({ A: 'claude', S: 'shell' }, written).get(REQUEST_SET_SERVE)!
    assert.deepEqual(await ask({ slotId: 'A', on: true }, { client: 'app' }), { on: true })
    await ask({ slotId: 'A', on: false }, { client: 'app' })
    assert.deepEqual(written, [['A', { computer: { serve: true } }], ['A', { computer: { serve: false } }]])
    await assert.rejects(Promise.resolve().then(() => ask({ slotId: 'S', on: true }, { client: 'app' })), /agente/)
    await assert.rejects(Promise.resolve().then(() => ask({ slotId: 'Z', on: true }, { client: 'app' })), /desconhecida/)
    assert.equal(written.length, 2)
  })

  test('the written ext reaches the pane, changes it and flips the emblem', () => {
    const slot = { slotId: 'A', kind: 'claude', cwd: 'D:/w', status: 'running' } as never
    const place = { paneId: 'p1', isSystemDesk: false, inDrawer: false }
    const before = [agentPaneOf(slot, place)!]
    const after = [agentPaneOf({ ...(slot as object), ext: { computer: { serve: true } } } as never, place)!]
    assert.equal(agentPaneChanges(before, after).length, 1, 'the ext change is heard by onDidChange')
    const none = () => undefined
    assert.deepEqual([...emblemPanes(before, none)], [])
    assert.deepEqual([...emblemPanes(after, none)], ['p1'])
    assert.equal(computerOn(after[0]!.ext as Record<string, unknown>, undefined), true)
  })
})
