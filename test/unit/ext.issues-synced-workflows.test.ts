// The shared workflows that travel (extensions/issues/daemon/synced/workflows.ts) on two machines over the real api.synced: today's
// behaviour, what arrives, a change on both sides and its choice, a removal against a change, one name twice, cuts, and the files of
// today carried over. The tab of a workflow (renderer/workflow-pane.ts) is drawn over the fake DOM with the store behind it.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { doc, FNode } from './issues-pane-rig.ts'
import { machine, type Machine } from './synced-machine.ts'
import { GUGA, ANA, BIA, code } from './issues-store-kits.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { IssuesCtx } from '../../extensions/issues/daemon/ops.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { openSyncedWorkflows, type SyncedWorkflows } from '../../extensions/issues/daemon/synced/workflows.ts'
import { openWorkflows } from '../../extensions/issues/daemon/workflows.ts'
import type { Conflict } from '../../extensions/issues/conflict-rules.ts'
import { ARGS } from '../../extensions/issues/schema.ts'
import { WorkflowPane, type WorkflowHost } from '../../extensions/issues/renderer/workflow-pane.ts'
import { removeAll } from './temp-homes.ts'

const dirs: string[] = []
after(() => removeAll(dirs))
const temp = async (): Promise<string> => { const d = await mkdtemp(join(tmpdir(), 'tether-synced-wf-')); dirs.push(d); return d }

interface Side { m: Machine; w: SyncedWorkflows; events: object[]; logs: string[]; restart(): void }
function side(id: string, seed: number, hour: number): Side {
  const m = machine(id)
  let [n, t] = [seed, 0]
  const open = (): SyncedWorkflows => openSyncedWorkflows({ synced: m.synced, io: fsIo, random: () => (n++).toString(36).padStart(7, '0'), now: () => new Date(Date.UTC(2026, 11, 12, hour, t++)), log: (l) => self.logs.push(l), onChange: (e) => self.events.push(e) })
  const self: Side = { m, w: undefined as never, events: [], logs: [], restart() { self.w.dispose(); m.restart(); self.w = open() } }
  self.w = open()
  return self
}
/** `a` is the one that loses: `b` is on the remote first. */
function two(swap = false) {
  const [a, b] = [side(swap ? 'machine-b' : 'machine-a', 100, 12), side(swap ? 'machine-a' : 'machine-b', 500, 14)]
  const meet = async (): Promise<void> => { await a.m.arrive(b.m); await b.m.arrive(a.m) }
  return { a, b, meet }
}
const DEPLOY = { name: 'Deploy', line: 'como sobe', rules: ['testar', 'avisar'] }
const fileOf = async (s: Side, id: string) => JSON.parse(await s.m.synced.readText(`workflows/${id}.json`)) as Record<string, unknown>
const only = async (s: Side, id: string): Promise<Conflict> => { const all = await s.w.conflicts(id); assert.equal(all.length, 1); return all[0]! }
const choose = (s: Side, id: string, c: Conflict, choice: 'keep' | 'take') => s.w.choose(id, GUGA, { conflict: c.id, choice, shown: c.shown })
/** One workflow on both, changed on both, met: it waits on `a`. */
async function changedOnBoth(swap = false) {
  const r = two(swap)
  const { workflow: { id } } = await r.a.w.save(DEPLOY, ANA)
  await r.b.m.arrive(r.a.m)
  await r.a.w.save({ id, ...DEPLOY, rules: ['testar', 'medir'] }, ANA)
  await r.b.w.save({ id, ...DEPLOY, line: 'como sobe lá' }, BIA)
  await r.meet()
  return { ...r, id }
}
async function even(r: { a: Side; b: Side; meet(): Promise<void> }, id: string): Promise<void> {
  await r.meet()
  assert.equal(await r.a.m.synced.readText(`workflows/${id}.json`), await r.b.m.synced.readText(`workflows/${id}.json`))
  for (const s of [r.a, r.b]) assert.deepEqual([await s.m.synced.conflicts(), await s.w.conflicts(id)], [[], []])
}

describe('as today', () => {
  for (const kind of ['today', 'synced'] as const) test(`${kind}: save creates and updates by name, a taken name is refused, one event per write, a removal leaves the lists`, async () => {
    const events: object[] = []
    const onChange = (e: object): void => { events.push(e) }
    const w = kind === 'today' ? openWorkflows({ io: fsIo, home: await temp(), onChange }) : openSyncedWorkflows({ synced: machine('m').synced, io: fsIo, onChange })
    const a = await w.save(DEPLOY, ANA)
    assert.equal(a.created, true)
    const b = await w.save({ name: 'DEPLÓY', line: '', rules: ['x'] }, BIA)
    assert.deepEqual([b.created, b.workflow.id, b.workflow.by], [false, a.workflow.id, 'bia'])
    const c = await w.save({ name: 'Café', line: '', rules: ['y'] }, ANA)
    await assert.rejects(w.save({ id: c.workflow.id, name: 'deploy', line: '', rules: ['y'] }, ANA), code('name-taken', /outro nome/))
    await assert.rejects(w.save({ id: 'w_zzzzzzz', name: 'novo', line: '', rules: ['y'] }, ANA), code('no-workflow'))
    assert.deepEqual((await w.list()).map((x) => x.name), ['Café', 'DEPLÓY'])
    assert.deepEqual((await w.get(`tether://workflow/${a.workflow.id}`)).rules, ['x'])
    assert.equal(events.length, 3)
    await w.remove('deploy', ANA)
    assert.deepEqual(events.at(-1), { workflow: a.workflow.id, removed: true })
    assert.deepEqual([(await w.list()).length, await w.exists(a.workflow.id), await w.exists(c.workflow.id)], [1, false, true])
    for (const ref of [a.workflow.id, 'deploy']) await assert.rejects(w.get(ref), code('no-workflow', /op list/))
    assert.equal((await w.save(DEPLOY, ANA)).created, true, 'the name is free again')
    assert.equal(events.length, 5)
  })
})

describe('between two machines', () => {
  test('the file: one each, sorted, with v; it arrives, the screens are told, a change and a removal travel, and a restart shows the same', async () => {
    const { a, b, meet } = two()
    const { workflow } = await a.w.save(DEPLOY, ANA)
    const { id } = workflow
    const text = await a.m.synced.readText(`workflows/${id}.json`)
    assert.deepEqual(Object.keys(JSON.parse(text) as object), ['id', 'line', 'maquina', 'name', 'rules', 'updated', 'updatedBy', 'updatedByName', 'updatedIn', 'v'])
    assert.equal(await b.w.fate(id), 'away')
    await meet()
    await b.w.list()
    assert.deepEqual(b.events, [{ workflow: id }])
    assert.deepEqual([(await b.w.get(id)).rules, (await b.w.get(id)).machine, (await a.w.get(id)).machine], [DEPLOY.rules, 'other', 'this'])
    await b.w.save({ id, ...DEPLOY, rules: ['só uma'] }, BIA)
    await meet()
    assert.deepEqual((await a.w.get('deploy')).rules, ['só uma'])
    a.restart()
    assert.deepEqual((await a.w.get('deploy')).rules, ['só uma'])
    await a.w.remove(id, ANA)
    await meet()
    assert.deepEqual([await b.w.list(), await b.w.fate(id)], [[], 'removed'])
    assert.deepEqual(b.events.at(-1), { workflow: id, removed: true })
    assert.deepEqual((await fileOf(b, id)).rules, ['só uma'], 'what it said is still there')
  })

  test('written over here after another machine wrote it: that version is kept; also when it came in the middle of the write', async () => {
    const { a, b } = two()
    const { workflow: { id } } = await a.w.save(DEPLOY, ANA)
    await b.m.arrive(a.m)
    await b.w.save({ id, ...DEPLOY, rules: ['de lá'] }, BIA)
    assert.deepEqual((await b.w.get(id)).before!.map((k) => k.said.replace(/ em .*?,/, ',')), ['bia gravou por cima da versão de Ana Júlia, que veio de outra máquina'])
    a.m.beforeWrite(async () => { await writeFile(join(a.m.folder, 'workflows', `${id}.json`), await b.m.synced.readText(`workflows/${id}.json`)) })
    await a.w.save({ id, ...DEPLOY, rules: ['de cá'] }, ANA)
    const w = await a.w.get(id)
    assert.deepEqual([w.rules, w.before!.length], [['de cá'], 2])
    const mine = w.before!.find((k) => k.byName === 'Ana Júlia')!
    assert.equal(mine.text, '# Deploy\ncomo sobe\n- de lá')
    assert.match(mine.said, /^Ana Júlia gravou por cima da versão de bia em /)
    await a.w.save({ id, ...DEPLOY, rules: ['de cá', 'e mais'] }, ANA)
    assert.equal((await a.w.get(id)).before!.length, 2, 'an edit over my own keeps nothing')
  })

  for (const swap of [false, true]) for (const choice of ['keep', 'take'] as const) test(`changed on both${swap ? ', the other order' : ''}: ${choice}`, async () => {
    const r = await changedOnBoth(swap)
    const { a, b, id } = r
    const x = await only(a, id)
    assert.deepEqual([x.kind, x.label, x.fields, x.choices, x.more], ['workflow', 'O workflow', [{ label: 'Para que serve', standing: 'como sobe lá', written: 'como sobe' }, { label: 'Regras', standing: '- testar\n- avisar', written: '- testar\n- medir' }], ['keep', 'take'], 0])
    assert.deepEqual([x.standing.who, x.standing.machine, x.written.who, x.written.machine], ['bia', 'other', 'Ana Júlia', 'this'])
    assert.deepEqual([(await a.w.list())[0]!.choices, (await b.w.list())[0]!.choices], [1, undefined])
    await assert.rejects(a.w.remove(id, GUGA), code('bad-state', /escolha antes/))
    await assert.rejects(a.w.choose(id, ANA, { conflict: x.id, choice, shown: x.shown }), code('not-moderator'))
    a.restart()
    assert.deepEqual(await only(a, id), x, 'a restart asks the same')
    await choose(a, id, x, choice)
    await assert.rejects(choose(a, id, x, choice), code('no-conflict'))
    await even(r, id)
    for (const s of [a, b]) {
      const w = await s.w.get(id)
      assert.deepEqual([w.line, w.rules, w.choices], choice === 'keep' ? ['como sobe lá', DEPLOY.rules, undefined] : ['como sobe', ['testar', 'medir'], undefined])
      const chosen = w.before!.filter((k) => k.about)
      assert.deepEqual(chosen.map((k) => k.text), [choice === 'keep' ? '# Deploy\ncomo sobe\n- testar\n- medir' : '# Deploy\ncomo sobe lá\n- testar\n- avisar'])
      assert.match(chosen[0]!.said, /^Guga escolheu entre duas versões; esta, de /)
    }
  })

  test('the folder changed after she looked: refused, nothing written, asked again', async () => {
    const { a, b, id } = await changedOnBoth()
    const x = await only(a, id)
    await b.w.save({ id, ...DEPLOY, line: 'terceira' }, BIA)
    await a.m.arrive(b.m)
    await assert.rejects(choose(a, id, x, 'take'), code('conflict-changed'))
    assert.equal((await only(a, id)).fields[0]!.standing, 'terceira')
  })

  test('the same change on both is settled by itself; so is a removal on both, and what only one said is kept', async () => {
    const { a, b, meet } = two()
    const { workflow: { id } } = await a.w.save(DEPLOY, ANA)
    await meet()
    for (const [s, who] of [[a, ANA], [b, BIA]] as const) await s.w.save({ id, ...DEPLOY, rules: ['igual'] }, who)
    await meet()
    assert.deepEqual([await a.w.conflicts(id), await a.m.synced.conflicts()], [[], []])
    await a.w.save({ id, ...DEPLOY, rules: ['só em a'] }, ANA)
    await a.w.remove(id, ANA)
    await b.w.remove(id, BIA)
    await meet()
    assert.deepEqual([await a.w.list(), await a.m.synced.conflicts()], [[], []])
    assert.equal(((await fileOf(a, id)).antes as { text: string }[]).filter((k) => k.text.includes('só em a')).length, 1)
  })

  for (const removedOn of ['a', 'b'] as const) for (const choice of ['keep', 'take'] as const) test(`removed on ${removedOn}, changed on the other: ${choice}`, async () => {
    const r = two()
    const { a, b, meet } = r
    const { workflow: { id } } = await a.w.save(DEPLOY, ANA)
    await meet()
    const change = { id, ...DEPLOY, rules: ['mudada'] }
    if (removedOn === 'a') { await a.w.remove(id, ANA); await b.w.save(change, BIA) } else { await a.w.save(change, ANA); await b.w.remove(id, BIA) }
    await meet()
    const x = await only(a, id)
    assert.deepEqual([x.standing.removed, x.written.removed], removedOn === 'a' ? [undefined, 'Removido'] : ['Removido', undefined])
    const [w] = await a.w.list()
    assert.deepEqual([w!.choices, w!.rules, w!.removedAway], [1, ['mudada'], removedOn === 'b' ? true : undefined], 'it stays in sight until she chooses')
    assert.equal(await a.w.fate(id), 'here')
    if (removedOn === 'b') await assert.rejects(a.w.save({ ...change, rules: ['z'] }, ANA), code('bad-state', /apagado em outra máquina/))
    await choose(a, id, x, choice)
    await even(r, id)
    const lives = (removedOn === 'b') === (choice === 'take')
    for (const s of [a, b]) {
      assert.deepEqual((await s.w.list()).map((l) => l.rules), lives ? [['mudada']] : [])
      assert.ok(JSON.stringify(await fileOf(s, id)).includes('mudada'), 'what was changed is in the file either way')
    }
  })

  test('cut before the write: asked again. Cut between the write and the settle: the next start settles it, once', async () => {
    for (const choice of ['keep', 'take'] as const) {
      const r = await changedOnBoth()
      const { a, id } = r
      const x = await only(a, id)
      a.m.failWrite()
      await assert.rejects(choose(a, id, x, choice), /injected/)
      a.restart()
      assert.deepEqual(await only(a, id), x)
      a.m.failWrite(2)
      await choose(a, id, x, choice)
      assert.match(a.logs.join('\n'), /ainda não saiu da lista/)
      assert.equal((await a.m.synced.conflicts()).length, 1)
      a.restart()
      assert.deepEqual([await a.w.conflicts(id), await a.m.synced.conflicts(), (await a.w.get(id)).before!.filter((k) => k.about).length], [[], [], 1])
      await even(r, id)
    }
  })

  test('one name, one from each machine: both stay, told apart in the list; by name it asks which, by id each can be changed', async () => {
    const { a, b, meet } = two()
    const mine = (await a.w.save(DEPLOY, ANA)).workflow.id
    const other = (await b.w.save({ ...DEPLOY, name: 'deploy' }, BIA)).workflow.id
    await meet()
    const ctx = { workflows: a.w, store: { useCounts: async () => new Map() } } as unknown as IssuesCtx
    const { data, text } = await ops.workflowOp(ctx, GUGA, ARGS.workflow.parse({ op: 'list' }))
    const line = (id: string): string => (data.workflows as { id: string; line: string }[]).find((w) => w.id === id)!.line
    assert.match(line(mine), /^feito nesta máquina, mudado por Ana Júlia em .* · como sobe$/)
    assert.match(line(other), /^feito em outra máquina, mudado por bia em .* · como sobe$/)
    assert.match(text!, /em outra máquina/)
    await assert.rejects(a.w.get('Deploy'), code('ambiguous', new RegExp(`${other}.*pelo id`)))
    await assert.rejects(a.w.save(DEPLOY, ANA), code('ambiguous'))
    assert.deepEqual((await a.w.save({ id: other, name: 'deploy', line: '', rules: ['nova'] }, ANA)).workflow.rules, ['nova'])
    await a.w.save({ id: mine, ...DEPLOY, name: 'Deploy daqui' }, ANA)
    assert.equal((await a.w.get('deploy')).id, other)
  })
})

describe('what cannot be read, and what is not here', () => {
  test('a broken file and one of a newer tether are shown as such, never written over, and hide nobody', async () => {
    const { a } = two()
    const good = (await a.w.save(DEPLOY, ANA)).workflow.id
    const put = async (id: string, text: string): Promise<void> => { const f = join(a.m.folder, 'workflows', `${id}.json`); await mkdir(dirname(f), { recursive: true }); await writeFile(f, text) }
    const newer = JSON.stringify({ ...await fileOf(a, good), id: 'w_newer00', name: 'Do futuro', v: 2, cor: 'azul' })
    await put('w_broken0', '{"v": 1')
    await put('w_newer00', newer)
    const list = await a.w.list()
    assert.deepEqual(list.map((w) => [w.id, w.problem?.kind]).sort(), [[good, undefined], ['w_broken0', 'unreadable'], ['w_newer00', 'newer']].sort())
    await assert.rejects(a.w.get('w_broken0'), code('broken-file', /JSON/))
    assert.deepEqual((await a.w.get('Do futuro')).rules, DEPLOY.rules)
    for (const id of ['w_broken0', 'w_newer00']) {
      await assert.rejects(a.w.save({ id, name: 'x', line: '', rules: ['y'] }, ANA), code('broken-file', /Nada foi gravado/))
      await assert.rejects(a.w.remove(id, ANA), code('broken-file'))
    }
    assert.equal(await readFile(join(a.m.folder, 'workflows', 'w_newer00.json'), 'utf8'), newer)
  })

  test('an issue whose workflow never came says so; one removed says "já apagado"', async () => {
    const { a, b, meet } = two()
    const { workflow } = await a.w.save(DEPLOY, ANA)
    const store = openIssuesStore({ io: fsIo, home: await temp() })
    const ctx = { store, workflows: a.w, slots: { get: () => undefined, list: () => [] }, channels: async () => undefined, notifier: { changed: () => {} } } as unknown as IssuesCtx
    const { issue } = await store.create({ title: 'x', person: GUGA, workflow: { rules: workflow.rules, wf: { from: [workflow.id], fromName: ['Deploy'], base: workflow.rules, by: 'a1', at: workflow.at } } }, ANA)
    const words = async (w: SyncedWorkflows) => { const c = { ...ctx, workflows: w }; const d = await ops.readDocument(c, issue.id); return [d.wf!.fromName, d.modelGone, (await ops.readExtras(c, d.summary, (await store.get(issue.id)).doc)).model] }
    assert.deepEqual(await words(a.w), [['Deploy'], undefined, 'modelo Deploy. igual ao modelo'])
    assert.deepEqual(await words(b.w), [['Deploy (ainda não chegou nesta máquina)'], undefined, 'modelo Deploy (ainda não chegou nesta máquina). igual ao modelo'])
    await assert.rejects(b.w.get(workflow.id), code('bad-state', /ainda não chegou/))
    await a.w.remove(workflow.id, ANA)
    await meet()
    assert.deepEqual(await words(b.w), [['Deploy'], true, 'modelo Deploy, já apagado. igual ao modelo'])
    await store.dispose()
  })
})

test('importWorkflows: today\'s files and the removed ones, once; the original is not touched; what is there with other content stays', async () => {
  const home = await temp()
  const from = join(home, 'issues', 'workflows')
  const old = openWorkflows({ io: fsIo, home })
  const [x, y] = [(await old.save(DEPLOY, ANA)).workflow, (await old.save({ ...DEPLOY, name: 'Velho' }, BIA)).workflow]
  await old.remove(y.id)
  await writeFile(join(from, 'w_quebrad.json'), 'oi')
  const all = async (dir: string): Promise<string[]> => Promise.all((await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map(async (f) => `${f.name}:${await readFile(join(f.parentPath, f.name), 'utf8')}`))
  const before = await all(from)
  const { a } = two()
  a.m.failWrite(2)
  await assert.rejects(a.w.importWorkflows(from), /injected/)
  const r = await a.w.importWorkflows(from)
  assert.deepEqual([r.written.length, r.there.length, r.other, r.broken.length], [1, 1, [], 1])
  const { machine: _, ...got } = await a.w.get('Deploy')
  assert.deepEqual(got, x)
  assert.equal(await a.w.fate(y.id), 'removed')
  assert.equal((await a.w.importWorkflows(from)).there.length, 2)
  await a.w.save({ id: x.id, ...DEPLOY, rules: ['depois'] }, ANA)
  assert.deepEqual((await a.w.importWorkflows(from)).other, [x.id])
  assert.deepEqual((await a.w.get('Deploy')).rules, ['depois'])
  assert.deepEqual(await all(from), before)
})

describe('the tab of the workflow', () => {
  async function tab(s: Side, id: string) {
    const ctx = { workflows: s.w, slots: { get: () => undefined, list: () => [] }, channels: async () => ({ nameOf: () => 'Guga' }), store: { useCounts: async () => new Map() } } as unknown as IssuesCtx
    let asking = 0
    const ask = async (name: string, a: object): Promise<unknown> => {
      asking++
      try { return await ISSUE_REQUESTS.find(([n]) => n === name)![1](ctx, GUGA, a) } finally { asking-- }
    }
    /** Every request of the tab was answered, and what it did with the answers asked for nothing more. */
    const settle = async (): Promise<void> => { do await new Promise((r) => { setImmediate(r) }); while (asking > 0) }
    const client = {
      workflowRead: (shared: string) => ask('workflow', { op: 'read', shared }), conflicts: async (issue: string) => (await ask('conflicts', { issue }) as { conflicts: Conflict[] }).conflicts,
      choose: (issue: string, c: Conflict, choice: string) => ask('choose', { issue, conflict: c.id, shown: c.shown, choice }), onWorkflowsChanged: () => ({ dispose: () => {} }),
    }
    const pane = new WorkflowPane({ client, bar: () => ({ element: doc.createElement('div'), dispose: () => {} }) } as unknown as WorkflowHost, id)
    pane.init({ api: { id: `workflow:${id}` } } as never)
    await settle()
    const el = pane.element as unknown as FNode
    return { pane, el, press: async (act: string) => { el.querySelectorAll('[data-cx]').find((b) => b.dataset.cx === act)!.fire('click'); await settle() } }
  }

  test('two versions: the card is above the rules, her choice is made, and the one that went is under "Versões anteriores"', async () => {
    const { a, id } = await changedOnBoth()
    const { pane, el, press } = await tab(a, id)
    const card = el.querySelector('.is-cx')!
    for (const word of ['O workflow', 'Para que serve', 'como sobe lá', '- medir', 'Está valendo', 'Escrita nesta máquina']) assert.ok(card.textContent.includes(word), word)
    await press('take')
    assert.equal(el.querySelectorAll('.is-cx').length, 0)
    assert.match(el.querySelector('.is-cx-ok')!.textContent, /A outra ficou em “Versões anteriores”/)
    assert.deepEqual(pane.snapshot().rules, ['testar', 'medir'])
    const head = (): FNode => el.querySelectorAll('[data-sw]').find((b) => b.dataset.sw === 'before')!
    assert.deepEqual([el.querySelector('.sw-old')!.textContent, head().attrs.get('aria-expanded')], ['Versões anteriores2', 'false'], 'closed at first')
    head().fire('click')
    assert.equal(head().attrs.get('aria-expanded'), 'true')
    assert.match(el.querySelector('.sw-old')!.textContent, /Guga escolheu entre duas versões.*como sobe lá/s)
    pane.dispose()
  })

  test('nothing waits: no card and nothing kept; removed by her choice: gone, and where it is kept is said', async () => {
    const { a, b, meet } = two()
    const { workflow: { id } } = await a.w.save(DEPLOY, ANA)
    await meet()
    const calm = await tab(a, id)
    assert.deepEqual([calm.el.querySelectorAll('.is-cx').length, calm.el.querySelector('.sw-old') ?? null], [0, null])
    calm.pane.dispose()
    await a.w.save({ id, ...DEPLOY, rules: ['mudada'] }, ANA)
    await b.w.remove(id, BIA)
    await meet()
    const { pane, el, press } = await tab(a, id)
    assert.match(el.textContent, /Trazer de volta/)
    await press('keep')
    assert.equal(pane.snapshot().state, 'gone')
    assert.match(el.querySelector('.is-cx-ok')!.textContent, new RegExp(`workflows/${id}\\.json`))
    pane.dispose()
  })
})
