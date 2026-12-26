// The issues that travel, through the real daemon.ts (#84): what each start opens, the restart after it, the secrets that stop it and what
// she answers, two machines, and the refusal of a secret written afterwards. The waits and the tries are in ext.issues-travel-tries.
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { channelsReady } from '../../extensions/channels/daemon.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { issuesReady } from '../../extensions/issues/daemon.ts'
import { manifest, TRAVEL_KEY, TRAVEL_TITLE } from '../../extensions/sync/manifest.ts'
import { manifest as issues } from '../../extensions/issues/manifest.ts'
import { travelsOn } from '../../extensions/sync/travels.ts'
import { openWorkflows } from '../../extensions/issues/daemon/workflows.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { machine, type Machine } from './synced-machine.ts'
import { oldStore, printOf } from './issues-migrate-rig.ts'
import { ANA, GUGA } from './issues-store-kits.ts'
import { tether, type Tether } from './issues-daemon-rig.ts'

const TOKEN = `ghp_${'a1B2'.repeat(9)}`
const data = (r: { data?: unknown }): Record<string, any> => r.data as Record<string, any>
const there = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)
const local = (m: Machine, ...p: string[]): string => join(m.home, 'issues-local', ...p)
const titles = async (t: Tether): Promise<string[]> => ((await t.ask('list')).issues as { title: string }[]).map((s) => s.title).sort()

/** Two issues and a workflow in today's record. */
async function home(id: string, more: { answer?: string } = {}): Promise<Machine> {
  const m = machine(id)
  const s = await oldStore(m.home)
  await s.create({ title: 'Deploy', person: GUGA, plan: '- A\n- B', desk: 'desk1', ...(more.answer ? { description: more.answer } : {}) }, ANA)
  await s.create({ title: 'Tela', person: GUGA }, ANA)
  await s.dispose()
  const t = tether(m)
  await t.verb('workflow', { op: 'save', text: '# Obra\ncomo se faz\n- provar' })
  await t.stop()
  await writeFile(join(m.home, 'issues', 'clock.json'), '{"version":1,"since":"2026-01-01T00:00:00.000Z"}\n')
  return m
}

describe('off', () => {
  test('one setting for all she creates, of the sync: off by default, it says what travels today, that the others ask first, and what turning it off afterwards does', () => {
    const s = manifest.contributes!.settings![TRAVEL_KEY]!
    assert.deepEqual([s.default, s.title, TRAVEL_TITLE, issues.contributes!.settings], [false, TRAVEL_TITLE, 'O que eu crio viaja entre as minhas máquinas', undefined])
    assert.deepEqual([undefined, {}, { sync: { travel: 'sim' } }, { issues: { travel: true } }, { sync: { travel: true } }].map(travelsOn), [false, false, false, false, true])
    assert.match(s.description!, /Hoje viajam as issues e os workflows.*outros tipos.*pergunta a você antes da primeira ida/s)
    assert.match(s.description!, /repositório da sincronização.*inteiro nesta máquina.*próximo início.*desligar não traz/s)
  })

  for (const o of [{}, { unset: true }, { on: true, old: true }]) test(`today's record, and nothing of the new one is touched (${JSON.stringify(o)})`, async () => {
    const m = await home('machine-a')
    const t = tether(m, o)
    assert.deepEqual(await titles(t), ['Deploy', 'Tela'])
    await t.verb('ask', { issue: 1, question: `o token é ${TOKEN}` })
    assert.equal(await there(local(m)), false)
    assert.deepEqual(await m.synced.list(), [])
    assert.deepEqual([...new Set(t.touched.filter((p) => p.includes('issues-local')))].map((p) => p.split('/').at(-1)), o.old ? [] : ['migracao'])
    const s = await t.state()
    assert.deepEqual([s.record, s.moving, s.on, s.findings.length], ['today', false, o.old === true, 0])
    assert.equal(t.logs.filter((l) => /não tem a pasta sincronizada/.test(l)).length, o.old ? 1 : 0)
    assert.deepEqual(t.told(), [])
    t.on = true
    if (!('unset' in o)) assert.match((await t.state()).note!, /próximo início/)
    await assert.rejects(t.ask('migration-answer', { allow: ['x'] }), (e: Error & { code?: string }) => e.code === 'bad-state' && (o.old === true || e.message.includes(`Ligue "${TRAVEL_TITLE}"`)))
    await t.stop()
  })
})

describe('on', () => {
  test('the first start carries all and opens the new record; asks made meanwhile wait; the original is not touched; the next start reads the same', async () => {
    const m = await home('machine-a')
    // With nobody to wait for, a new issue has its number at once.
    m.connected = false
    const before = await printOf(join(m.home, 'issues'))
    const t = tether(m, { on: true })
    // Asked while it is being carried.
    assert.deepEqual(await titles(t), ['Deploy', 'Tela'])
    const s = await t.state()
    assert.deepEqual([s.record, s.on, s.phase, s.counts!.old.issues, s.counts!.new!.issues, s.counts!.new!.workflows, s.stopped], ['new', true, 'done', 2, 2, 1, undefined])
    const made = await t.verb('create', { title: 'Nova', workflow: 'Obra' })
    assert.equal(data(made).number, 3, made.text)
    assert.match((await t.verb('ask', { issue: 1, question: 'Pode?' })).text, /q\d/)
    assert.equal((await (await t.door!).list()).total, 3)
    assert.equal(t.events.some((e) => e.name === 'issue' && e.payload.summary?.title === 'Nova'), true)
    assert.match(await readFile(local(m, 'clock.json'), 'utf8'), /2026-01-01/)
    await new Promise((r) => setTimeout(r, 450))
    await t.stop()
    assert.equal(await printOf(join(m.home, 'issues')), before)
    assert.equal(t.told().at(-1)!.record, 'new')

    const again = tether(m, { on: true })
    assert.deepEqual(await titles(again), ['Deploy', 'Nova', 'Tela'])
    assert.equal((await again.ask('read', { issue: 1 })).questions.length, 1)
    assert.equal((await again.ask('read', { issue: 3 })).wf.fromName[0], 'Obra')
    await again.stop()
    assert.equal(await printOf(join(m.home, 'issues')), before)
  })

  test('turned off after it was used, the new record stays the one in use and says so', async () => {
    const m = await home('machine-a')
    const t = tether(m, { on: true })
    await t.verb('create', { title: 'Nova' })
    await t.stop()
    const off = tether(m)
    assert.deepEqual(await titles(off), ['Deploy', 'Nova', 'Tela'])
    const s = await off.state()
    assert.deepEqual([s.record, s.on], ['new', false])
    assert.match(s.note!, /continua em uso/)
    await off.stop()
  })

  test('an empty home opens the new record, and the first issue is #1', async () => {
    const t = tether(machine('machine-a', { connected: false }), { on: true })
    assert.equal(data(await t.verb('create', { title: 'Primeira' })).number, 1)
    await t.stop()
  })

  test('cut after the first record: neither record answers, and the words say so; the next start ends it', async () => {
    const m = await home('machine-a')
    const t = tether(m, { on: true })
    // The parts go; no record does.
    const cut = ({ path }: { path: string }): void => { m.beforeWrite(cut); if (path.endsWith('registro.json')) throw new Error('caiu') }
    m.beforeWrite(cut)
    const s = await t.still()
    assert.deepEqual([s.record, s.phase], ['none', 'records'])
    assert.ok(Date.parse(s.stopped!.next!) > Date.now())
    const r = await t.verb('list')
    assert.equal(data(r).error, 'moving')
    assert.match(r.text, /estão sendo levadas.*tenta de novo sozinho em \d/)
    await assert.rejects(t.ask('create', { title: 'X' }), { code: 'moving' })
    await assert.rejects((await t.door!).list(), { code: 'moving' })
    await t.stop()
    // Off by now: what began is ended all the same.
    const again = tether(m)
    assert.deepEqual(await titles(again), ['Deploy', 'Tela'])
    assert.equal((await again.state()).record, 'new')
    await again.stop()
  })

  test('the extension ends with a carrying under way: no record is left open, and the next start is whole', async () => {
    const m = await home('machine-a')
    const t = tether(m, { on: true })
    const asked = t.ask('list').then(() => 'answered', (e: { code: string }) => e.code)
    await t.stop()
    assert.equal(await asked, 'moving')
    assert.equal(t.logs.some((l) => /está aberto/.test(l)), false)
    const again = tether(m, { on: true })
    assert.deepEqual(await titles(again), ['Deploy', 'Tela'])
    await again.stop()
  })
})

describe('secrets', () => {
  test('found before anything leaves: today\'s record goes on, she answers each, and with her go it goes on, the record changing under the asks', async () => {
    const m = await home('machine-a', { answer: `entre com ${TOKEN}` })
    const s0 = tether(m)
    await s0.verb('ask', { issue: 2, question: `e ${TOKEN}?` })
    await s0.stop()
    const t = tether(m, { on: true })
    const s = await t.still()
    assert.deepEqual([s.record, s.stopped!.code, s.waiting], ['today', 'findings', s.findings.length])
    assert.deepEqual(await m.synced.list(), [])
    assert.ok(s.findings.every((f) => f.number !== undefined && f.words === 'parece um token de acesso' && f.field !== ''), JSON.stringify(s.findings))
    assert.equal(JSON.stringify([s, t.told(), t.logs]).includes(TOKEN), false)
    // Today's record takes acts meanwhile, as today.
    await t.verb('create', { title: 'No meio' })
    let opened = 0
    const door = await t.door!
    door.onOpen!(() => { opened++ })

    await assert.rejects(t.ask('migration-answer', { allow: ['nada'] }), { code: 'bad-arg' })
    await assert.rejects(t.ask('migration', {}, 'cli'), { code: 'not-moderator' })
    const [first, ...others] = s.findings.map((f) => f.id)
    const half = await t.ask('migration-answer', { allow: [first] })
    assert.deepEqual([half.moving, half.waiting, half.findings[0].answer], [false, others.length, 'allow'])
    await assert.rejects(t.ask('migration-answer', { go: true }), (e: { code: string; message: string }) => e.code === 'bad-state' && /falta.* resposta/.test(e.message))
    const ready = await t.ask('migration-answer', { hide: others })
    assert.deepEqual([ready.moving, ready.waiting, ready.ready], [false, 0, true])
    assert.deepEqual(await m.synced.list(), [], 'the last answer sets nothing going')
    assert.equal((await t.ask('migration-answer', { go: true })).moving, true)
    assert.deepEqual(await titles(t), ['Deploy', 'No meio', 'Tela'])
    const end = await t.still()
    assert.deepEqual([end.record, end.findings], ['new', []])
    assert.ok(end.left.some((l) => l.reason === 'hidden'))
    assert.equal(opened, 1, 'who shows the issues hears that another record opened')
    assert.match(await readFile(join(m.home, 'issues', (await t.ask('list')).issues.find((x: any) => x.number === 1).id, 'ISSUE.md'), 'utf8'), new RegExp(TOKEN))
    await t.stop()
    const again = tether(m, { on: true })
    assert.equal((await again.still()).record, 'new')
    await again.stop()
  })

  test('written afterwards: refused by the field and the kind, the same words for the person, and nothing is written', async () => {
    const m = await home('machine-a')
    const t = tether(m, { on: true })
    await titles(t)
    await t.verb('ask', { issue: 1, question: 'Pode?' })
    const before = JSON.stringify([...await m.synced.list()])
    const file = join(m.home, 'nota.txt')
    await writeFile(file, `usuário e ${TOKEN}\n`)
    const base64 = (x: string): string => Buffer.from(x).toString('base64')
    const acts: [string, Record<string, unknown>, RegExp][] = [
      ['create', { title: `T ${TOKEN}` }, /create: o título \(title\) parece um token de acesso\. Nada foi gravado: .* Tire o segredo do texto e repita\.$/],
      ['create', { title: 'T', deliverables: [{ text: 'x', passlist: ['y', TOKEN] }] }, /a verificação \(deliverables\[0\]\.passlist\[1\]\)/],
      ['set', { issue: 1, vision: TOKEN }, /a visão/], ['plan', { issue: 1, outline: `- ${TOKEN}` }, /o plano/], ['item', { issue: 1, add: { section: 'plan', text: TOKEN } }, /o texto \(add\.text\)/],
      ['item', { issue: 1, ids: ['p1'], hold: { reason: TOKEN } }, /o motivo \(hold\.reason\)/], ['ask', { issue: 1, question: `postgres://u:s3nh4Forte@db/x` }, /a pergunta \(question\) parece uma senha dentro de um endereço/],
      ['resolve', { issue: 1, item: 'q3', answer: TOKEN }, /a resposta/], ['approve', { issue: 1, items: ['d1'], said: TOKEN }, /a fala/], ['return', { issue: 1, item: 'd1', note: TOKEN }, /a nota/],
      ['close', { issue: 1, note: TOKEN }, /a nota/], ['reopen', { issue: 1, note: TOKEN }, /a nota/], ['suspend', { issue: 1, reason: TOKEN }, /o motivo/], ['hibernate', { issue: 1, back: { phrase: TOKEN }, reason: 'r' }, /back\.phrase/],
      ['resume', { issue: 1, note: TOKEN }, /a nota/], ['block', { issue: 1, item: 'p1', text: TOKEN }, /o texto/], ['workflow', { op: 'save', text: `# N\nl\n- ${TOKEN}` }, /o texto/],
      ['resource', { issue: 1, add: { what: 'x', kind: 'db', where: `postgres://u:s3nh4Forte@db/x`, until: 'hoje' } }, /o endereço \(add\.where\)/],
      ['attach', { issue: 1, path: file }, /o conteúdo do arquivo nota\.txt parece um token/], ['attach', { issue: 1, name: 'a.txt', content: base64(TOKEN) }, /o conteúdo do arquivo a\.txt/],
      ['attach', { issue: 1, name: `${TOKEN}.txt`, content: base64('x') }, /o nome \(name\)/],
    ]
    for (const [name, args, words] of acts) {
      const r = await t.verb(name, args)
      assert.equal(data(r).error, 'secret-text', `${name}: ${r.text}`)
      assert.match(r.text, words)
      assert.equal(r.text.includes(TOKEN) || r.text.includes('s3nh4'), false, name)
      await assert.rejects(t.ask(name, args), (e: { code: string; message: string }) => e.code === 'secret-text' && words.test(e.message), name)
    }
    await assert.rejects((await t.door!).resolve({ issue: 1, item: 'q3', answer: TOKEN }), { code: 'secret-text' })
    assert.equal(JSON.stringify([...await m.synced.list()]), before)
    assert.equal(JSON.stringify([t.logs, t.events]).includes(TOKEN), false)
    // What only looks sure enough to be asked about passes, and so does a search.
    assert.notEqual(data(await t.verb('ask', { issue: 1, question: 'senha=abc12345 é exemplo?' })).error, 'secret-text')
    assert.equal(data(await t.verb('list', { text: TOKEN })).error, undefined)
    assert.equal(data(await t.verb('attach', { issue: 1, name: 'b.bin', content: Buffer.from([1, 0, 2]).toString('base64') })).error, undefined)
    await t.stop()
  })
})

describe('two machines', () => {
  test('what one carried and does arrives at the other, both write, and the owner here is told once', async () => {
    const [a, b] = [await home('machine-a'), machine('machine-b')]
    const ta = tether(a, { on: true })
    await titles(ta)
    await a.sent()
    // The other starts with the setting on and nothing of its own.
    await b.arrive(a)
    const tb = tether(b, { on: true })
    assert.deepEqual(await titles(tb), ['Deploy', 'Tela'])
    assert.equal((await tb.ask('workflow', { op: 'list' })).data.workflows.length, 1)
    const id = (await tb.ask('list')).issues.find((s: any) => s.title === 'Deploy').id
    await tb.ask('ask', { issue: id, question: 'De lá?' })
    await b.sent()
    await a.arrive(b)
    for (let i = 0; i < 200 && (await ta.ask('read', { issue: id })).questions.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal((await ta.ask('read', { issue: id })).questions[0].text, 'De lá?')
    // A number of its own block.
    const made = await tb.verb('create', { title: 'Da outra' })
    assert.ok([0, 101].includes(data(made).number), made.text)
    await ta.stop(); await tb.stop()
    const again = tether(b, { on: true })
    assert.deepEqual(await titles(again), ['Da outra', 'Deploy', 'Tela'])
    await again.stop()
  })

  test('the second machine has issues of its own when the setting reaches it: both sets are in both, and today\'s record of each is whole', async () => {
    const [a, b] = [await home('machine-a'), machine('machine-b')]
    const s = await oldStore(b.home, { seed: 500 })
    await s.create({ title: 'Só da B', person: GUGA }, ANA)
    await s.dispose()
    const print = await printOf(join(b.home, 'issues'))
    const ta = tether(a, { on: true }); await titles(ta); await ta.stop()
    await b.arrive(a)
    const tb = tether(b, { on: true })
    assert.deepEqual(await titles(tb), ['Deploy', 'Só da B', 'Tela'])
    assert.deepEqual((await tb.state()).taken, [1])
    // Two issues are #1 now: the number alone says so.
    assert.equal(data(await tb.verb('read', { issue: 1 })).error, 'ambiguous')
    await tb.stop()
    assert.equal(await printOf(join(b.home, 'issues')), print)
    assert.ok((await readdir(join(b.folder, 'registros'))).length === 3)
  })
})

test('a file put in the folder by hand, and one whose note is from before the marks, are carried and take a mark and a block, with the author they had', async () => {
  const m = await home('machine-a')
  const s0 = tether(m)
  const id = (await s0.ask('list')).issues.find((s: any) => s.number === 1).id
  await s0.stop()
  const dir = join(m.home, 'issues', id, 'attachments')
  await mkdir(dir, { recursive: true })
  for (const name of ['a-mao.txt', 'velho.txt']) await writeFile(join(dir, name), 'abc')
  await writeFile(join(dir, '.by.json'), '{"velho.txt":{"by":"a9","byName":"bia"}}\n')
  const t = tether(m, { on: true })
  assert.equal((await t.still()).record, 'new')
  for (const name of ['a-mao.txt', 'velho.txt']) {
    await t.verb('attach', { issue: id, name, mark: 'ok' })
    await t.verb('block', { issue: id, item: `file:${name}`, text: `de ${name}` })
  }
  const files = async () => (await t.ask('read', { issue: id })).attachments.map((a: any) => [a.name, a.by, a.byName, a.mark, a.block, typeof a.id])
  assert.deepEqual(await files(), [['a-mao.txt', undefined, undefined, 'ok', true, 'string'], ['velho.txt', 'a9', 'bia', 'ok', true, 'string']])
  // Taken out and put again, it starts clean.
  await t.verb('detach', { issue: id, name: 'velho.txt' })
  await t.verb('attach', { issue: id, name: 'velho.txt', content: 'YWJj' })
  assert.deepEqual((await files())[1], ['velho.txt', 'a1', 'ana', undefined, undefined, 'string'])
  await t.stop()
})

test('the answers outlive a restart, ids only, and may still change; all answered and no go, a start carries nothing; a text that changed is asked again', async () => {
  const m = await home('machine-a', { answer: `entre com ${TOKEN}` })
  const s0 = tether(m)
  await s0.verb('ask', { issue: 2, question: `e ${TOKEN}?` })
  await s0.stop()
  const t = tether(m, { on: true })
  const all = (await t.still()).findings
  assert.ok(all.length > 1)
  const mine = all.find((f) => f.field === 'text')!
  const rest = all.filter((f) => f !== mine)
  await t.ask('migration-answer', { allow: [mine.id] })
  await Promise.all([t.ask('migration-answer', { hide: [mine.id] }), ...rest.slice(1).map((f) => t.ask('migration-answer', { hide: [f.id] }))])
  await t.stop()
  const kept = await readFile(join(m.home, 'issues-local', 'migracao', 'ditas.json'), 'utf8')
  assert.deepEqual(JSON.parse(kept), { v: 1, allow: [], hide: [mine.id, ...rest.slice(1).map((f) => f.id)] })

  const second = tether(m, { on: true })
  const s = await second.still()
  assert.deepEqual([s.record, s.waiting, s.ready, s.findings.length, s.findings.find((f) => f.id === mine.id)!.answer, s.findings.find((f) => !f.answer)!.id], ['today', 1, undefined, all.length, 'hide', rest[0]!.id])
  await second.ask('migration-answer', { allow: [rest[0]!.id] })
  await second.stop()
  const answered = tether(m, { on: true })
  const a = await answered.still()
  assert.deepEqual([a.record, a.waiting, a.ready, a.findings.length], ['today', 0, true, all.length])
  assert.deepEqual(await m.synced.list(), [])
  assert.equal((await answered.ask('migration-answer', { allow: [mine.id] })).findings.find((f: any) => f.id === mine.id).answer, 'allow')
  // Today's record is still in use: the question already answered gets another text, with its secret in it.
  await answered.verb('item', { issue: 2, ids: ['q1'], text: `agora ${TOKEN}, sim?` })
  await answered.stop()
  const third = tether(m, { on: true })
  const again = await third.still()
  assert.ok(again.findings.some((f) => f.item === 'q1' && f.id !== mine.id), JSON.stringify(again.findings))
  assert.equal((await third.ask('migration-answer', { hide: again.findings.map((f) => f.id), go: true })).moving, true)
  assert.equal((await third.still()).record, 'new')
  await third.stop()
})

describe('an older tether wrote in today\'s record afterwards', () => {
  test('what both changed waits for her, an issue and a workflow, and what she chooses stays chosen', async () => {
    const m = await home('machine-a')
    const t = tether(m, { on: true })
    const { issues } = await t.ask('list')
    const id = issues.find((s: any) => s.title === 'Deploy').id
    await t.ask('set', { issue: id, title: 'Deploy novo' })
    await t.ask('workflow', { op: 'save', text: '# Obra\ncomo se faz\n- medir' })
    const wf = (await t.ask('workflow', { op: 'list' })).data.workflows[0].id
    await t.stop()

    const old = await oldStore(m.home, { seed: 900, hour: 20 })
    await old.actOnIssue(id, ANA, ({ issue }, stamp) => ({ issue: { ...issue, title: 'Deploy antigo', updated: stamp.at, updatedBy: stamp.by, updatedByName: stamp.byName }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'edit', text: 'mudou o título' }] as never }))
    await old.create({ title: 'Do antigo', person: GUGA }, ANA)
    await old.dispose()
    await openWorkflows({ io: fsIo, home: m.home }).save({ id: wf, name: 'Obra', line: 'como se faz', rules: ['pintar'] }, ANA)

    const again = tether(m, { on: true })
    assert.deepEqual(await titles(again), ['Deploy novo', 'Do antigo', 'Tela'])
    assert.deepEqual([(await again.state()).late!.entered.length, (await again.state()).late!.changed, (await again.state()).late!.choices], [1, [id], 2])
    for (const [ref, words] of [[id, 'Deploy antigo'], [wf, 'pintar']] as const) {
      const { conflicts } = await again.ask('conflicts', { issue: ref })
      assert.equal(conflicts.length, 1, ref)
      assert.match(JSON.stringify(conflicts[0]), new RegExp(words))
      await again.ask('choose', { issue: ref, conflict: conflicts[0].id, shown: conflicts[0].shown, choice: 'take' })
      assert.deepEqual((await again.ask('conflicts', { issue: ref })).conflicts, [])
    }
    assert.deepEqual(await titles(again), ['Deploy antigo', 'Do antigo', 'Tela'])
    await again.stop()
    const last = tether(m, { on: true })
    assert.deepEqual(await titles(last), ['Deploy antigo', 'Do antigo', 'Tela'])
    for (const ref of [id, wf]) assert.deepEqual((await last.ask('conflicts', { issue: ref })).conflicts, [])
    assert.deepEqual((await last.ask('workflow', { op: 'read', shared: wf })).data.workflow.rules, ['pintar'])
    await last.stop()
  })
})

describe('with the other extensions, in the daemon host of tetherd', () => {
  const on = { extensions: { sync: { travel: true } } }
  const run = (home: string, settings: Record<string, unknown>): DaemonExtensionHost => {
    const host = new DaemonExtensionHost({ home, log: () => {}, extensions: daemonIndex.filter((e) => ['issues', 'channels', 'boards'].includes(e.manifest.id)), enabled: ['issues', 'boards'], settings: { get: () => settings } })
    host.activate()
    host.emitStarted()
    return host
  }

  test('the room of an issue goes by its name, the boards list through the door, and the channel hears of the question cited', async () => {
    const { home: dir } = machine('unused')
    const before = run(dir, {})
    const made = await (await channelsReady()!).create('user', { name: 'sala-da-obra' })
    assert.ok(made.ok)
    before.dispose()
    const s = await oldStore(dir)
    const { issue } = await s.create({ title: 'Com sala', person: GUGA, channel: made.channel.id }, ANA)
    await s.dispose()

    const host = run(dir, on)
    assert.deepEqual(host.failed, [])
    const door = await issuesReady()!
    const [summary] = (await door.list()).issues
    assert.deepEqual([summary!.title, summary!.channel, summary!.away], ['Com sala', made.channel.id, undefined])
    const folder = join(dir, 'sync', 'extensions', 'issues', 'registros', issue.id)
    const texts = await Promise.all((await readdir(folder, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => readFile(join(e.parentPath, e.name), 'utf8')))
    assert.ok(texts.some((t) => t.includes('sala-da-obra')))
    const heard: string[] = []
    door.onChange((e) => heard.push(e.id))
    await door.set({ issue: issue.id, tags: ['nova'] })
    assert.deepEqual(heard, [issue.id])
    host.dispose()
    assert.equal(issuesReady(), undefined)
    await new Promise((r) => setTimeout(r, 200))
  })
})
