// #66: what the CLI does without tetherd (the store on disk, `open --here`, the pause's report file), run inside an agent's pane,
// acts on that pane only. The person's terminal, a shell pane and a pane of another home are as before. No tetherd runs here.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { onlyOwnSlot } from '../../src/cli/own-slot.ts'
import { slotMetaPath, slotPauseReportPath } from '../../src/core/paths.ts'
import { createSlot, writeSlotMeta } from '../../src/core/store-sync.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { newEntry } from '../../src/daemon/pause.ts'
import { writePauseFile } from '../../src/daemon/pause-sync.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.basics.ts'

const BIN = resolve(import.meta.dirname, '../../bin/tether.mjs')
const [ME, OTHER, SHELL, MY_SHELL] = ['aa000001', 'bb000002', 'cc000003', 'ee000005'] as const

describe('the CLI without tetherd, inside a pane', () => {
  let home: string
  let pipe: string
  const metaOf = (slotId: string, agent: string): SlotMeta => ({ v: 1, slotId, agent, cwd: home, args: [], createdAt: '2026-01-01T00:00:00.000Z' })

  const tether = (slot: string | undefined, ...args: string[]) => tetherIn(slot ? { TETHER_SLOT_ID: slot } : {}, ...args)
  function tetherIn(own: Record<string, string>, ...args: string[]): { status: number | null; out: string; err: string } {
    const env: Record<string, string> = { TETHER_HOME: home, TETHER_PIPE: pipe, ...own }
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) env[k] = v
    const r = spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    return { status: r.status, out: r.stdout, err: r.stderr }
  }

  before(() => {
    home = tempHome()
    pipe = uniquePipe(home) // nobody listens there
    for (const [id, agent] of [[ME, 'claude'], [OTHER, 'claude'], [SHELL, 'shell']] as const) createSlot(home, metaOf(id, agent))
    const now = new Date().toISOString()
    writePauseFile(home, { v: 1, id: 'b1', createdAt: now, state: 'pausing', entries: [newEntry(ME, 'claude', now), newEntry(OTHER, 'claude', now)] })
  })
  beforeEach(() => { for (const [id, agent] of [[ME, 'claude'], [OTHER, 'claude'], [SHELL, 'shell']] as const) writeSlotMeta(home, metaOf(id, agent)) })
  after(() => removeHome(home))

  test("stop, rm, rename, profile set and open on another's slot: refused, nothing written", () => {
    const before = readFileSync(slotMetaPath(home, OTHER), 'utf8')
    for (const args of [['stop', OTHER], ['rm', OTHER, '--yes'], ['rename', OTHER, 'x'], ['profile', 'set', OTHER, '--none'], ['open', OTHER, '--new'], ['open', OTHER, '--here', '--new']]) {
      const r = tether(ME, ...args)
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.out}${r.err}`)
      assert.match(r.err, /recusado.*própria guia; nada foi feito/, args.join(' '))
    }
    assert.equal(readFileSync(slotMetaPath(home, OTHER), 'utf8'), before)
  })

  test('a shell the agent created is the agent, not the person', () => {
    createSlot(home, { ...metaOf(MY_SHELL, 'shell'), creator: { kind: 'agent', ext: 'cli', slotId: ME } })
    for (const args of [['stop', OTHER], ['rename', OTHER, 'x'], ['open', OTHER, '--here', '--new'], ['pause', 'ack', 'x', '--slot', OTHER]]) {
      const r = tether(MY_SHELL, ...args)
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.out}${r.err}`)
      assert.match(r.err, /recusado/, args.join(' '))
    }
  })

  test('a background process of an agent of this home acts on no slot, whatever pane its environment names; of another home, it is the person', () => {
    const before = readFileSync(slotMetaPath(home, OTHER), 'utf8')
    const mark = process.platform === 'win32' ? home.toUpperCase() : home
    for (const own of [{}, { TETHER_SLOT_ID: OTHER }, { TETHER_SLOT_ID: SHELL }] as Record<string, string>[]) {
      for (const args of [['rename', OTHER, 'x'], ['stop', OTHER], ['pause', 'done', 'x', '--slot', OTHER]]) {
        const r = tetherIn({ TETHER_AGENT_PROCESS: mark, ...own }, ...args)
        assert.equal(r.status, 1, `${args.join(' ')}: ${r.out}${r.err}`)
        assert.match(r.err, /processo de fundo que um agente/, args.join(' '))
      }
    }
    assert.equal(readFileSync(slotMetaPath(home, OTHER), 'utf8'), before)
    assert.equal(tetherIn({ TETHER_AGENT_PROCESS: join(home, 'outra') }, 'rename', OTHER, 'livre').status, 0)
  })

  test('its own slot works, and so do the person\'s terminal, a shell pane and a pane of another home', () => {
    assert.equal(tether(ME, 'rename', ME, 'eu').status, 0)
    assert.match(readFileSync(slotMetaPath(home, ME), 'utf8'), /"eu"/)
    for (const [who, name] of [[undefined, 'pessoa'], [SHELL, 'terminal'], ['dd000004', 'de fora']] as const) {
      const r = tether(who, 'rename', OTHER, name)
      assert.equal(r.status, 0, r.err)
      assert.match(readFileSync(slotMetaPath(home, OTHER), 'utf8'), new RegExp(`"${name}"`))
    }
    assert.equal(tether(ME, 'stop', ME).status, 0)
  })

  test('pause ack, done and more --slot of another: refused and its report untouched; of its own: written', () => {
    for (const args of [['ack', 'x'], ['done', 'x'], ['more', '5', 'x']]) {
      const r = tether(ME, 'pause', ...args, '--slot', OTHER)
      assert.equal(r.status, 1, r.out + r.err)
      assert.match(r.err, /recusado/)
    }
    assert.equal(existsSync(slotPauseReportPath(home, OTHER)), false)
    assert.equal(tether(ME, 'pause', 'ack', 'parando').status, 0)
    assert.match(readFileSync(slotPauseReportPath(home, ME), 'utf8'), /parando/)
    assert.equal(tether(SHELL, 'pause', 'ack', 'x', '--slot', OTHER).status, 0, 'the person answers for a slot')
  })

  test('an id that is not one, in the environment, is no pane of this home', () => {
    onlyOwnSlot(home, { TETHER_SLOT_ID: join('..', 'x') }, OTHER)
    onlyOwnSlot(home, {}, OTHER)
    assert.throws(() => onlyOwnSlot(home, { TETHER_SLOT_ID: ME }, OTHER), /recusado/)
  })
})
