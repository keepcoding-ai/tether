// agentName: the one rule of which name an agent is shown by; AgentNames: the registry of last names (learn, persist, reload, cap).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { agentName, AgentNames, type AgentNamesIo } from '../../src/core/agent-names.ts'

function memIo(): AgentNamesIo & { files: Map<string, string>; writes: number } {
  const files = new Map<string, string>()
  const io = {
    files,
    writes: 0,
    tryReadText: async (p: string) => files.get(p),
    writeTextAtomic: async (p: string, t: string) => { await Promise.resolve(); io.writes++; files.set(p, t) },
  }
  return io
}

describe('agentName', () => {
  test('current wins, then last seen, then the code', () => {
    assert.equal(agentName('s1', 'Ana', 'Antiga'), 'Ana')
    assert.equal(agentName('s1', undefined, 'Antiga'), 'Antiga')
    assert.equal(agentName('s1'), 's1')
  })
  test('an empty text counts as absent', () => {
    assert.equal(agentName('s1', '', 'Antiga'), 'Antiga')
    assert.equal(agentName('s1', '', ''), 's1')
  })
})

describe('AgentNames', () => {
  test('learns, answers by the rule and takes a rename', async () => {
    const io = memIo()
    const n = new AgentNames('/h/agent-names.json', io)
    n.learn('s1', 'Ana', 1)
    assert.equal(n.nameOf('s1'), 'Ana')
    assert.equal(n.nameOf('s1', 'Bia'), 'Bia')
    assert.equal(n.nameOf('s2'), 's2')
    n.learn('s1', 'Carla', 2)
    assert.equal(n.lastSeen('s1'), 'Carla')
    await n.idle()
  })

  test('persists and reloads; a name seen in memory wins over the file', async () => {
    const io = memIo()
    const a = new AgentNames('/h/agent-names.json', io)
    a.learn('s1', 'Ana', 1)
    a.learn('s2', 'Bia', 2)
    await a.idle()
    const b = new AgentNames('/h/agent-names.json', io)
    b.learn('s2', 'Nova', 3)
    await b.load()
    assert.equal(b.lastSeen('s1'), 'Ana')
    assert.equal(b.lastSeen('s2'), 'Nova')
  })

  test('same name again writes nothing; a burst coalesces into few writes', async () => {
    const io = memIo()
    const n = new AgentNames('/h/a.json', io)
    n.learn('s1', 'Ana', 1)
    await n.idle()
    const base = io.writes
    n.learn('s1', 'Ana', 2)
    await n.idle()
    assert.equal(io.writes, base)
    for (let i = 0; i < 50; i++) n.learn(`x${i}`, `N${i}`, i)
    await n.idle()
    assert.ok(io.writes - base <= 2, `writes: ${io.writes - base}`)
    assert.equal(JSON.parse(io.files.get('/h/a.json') ?? '{}').names.x49.name, 'N49')
  })

  test('the cap drops the oldest', async () => {
    const io = memIo()
    const n = new AgentNames('/h/a.json', io, () => {}, 3)
    for (let i = 1; i <= 5; i++) n.learn(`s${i}`, `N${i}`, i)
    await n.idle()
    assert.deepEqual(Object.keys(n.snapshot()), ['s3', 's4', 's5'])
    const m = new AgentNames('/h/a.json', io, () => {}, 3)
    await m.load()
    assert.deepEqual(Object.keys(m.snapshot()), ['s3', 's4', 's5'])
  })

  test('an unreadable file is ignored', async () => {
    const io = memIo()
    io.files.set('/h/a.json', '{nope')
    const n = new AgentNames('/h/a.json', io)
    await n.load()
    assert.deepEqual(n.snapshot(), {})
  })
})
