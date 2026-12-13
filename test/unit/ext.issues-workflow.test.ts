// The workflow of an issue (workflow-rules.ts, daemon/workflows.ts, ops.ts, verbs.ts, read-view.ts): the rules r1, r2… copied
// from a shared model (never followed live), the owner's deviations (always with why), the shared files and their removal (a move,
// never a delete), who is told, and what a read says. The record is real, in a temporary home; slots and delivery are fakes.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier, type DeliveryPort } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { openWorkflows } from '../../extensions/issues/daemon/workflows.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ARGS, ItemsDoc, Wf } from '../../extensions/issues/schema.ts'
import { diffFromBase, parseRules, parseWf, wfText } from '../../extensions/issues/workflow-rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]
const ANA = { id: 'a1', name: 'ana' }
const BIA = { id: 'b1', name: 'bia' }
const GUGA = { id: 'user', name: 'Guga' }

function fakeDelivery() {
  const queue = new Map<string, { slot: string; body: string }>()
  let n = 0
  const receipt = (id: string, slotId: string): DeliveryReceipt => ({ id, slotId, state: 'queued', at: '' })
  const port: DeliveryPort = {
    async deliver(slotId, msg: DeliveryMessage) { const id = `r${++n}`; queue.set(id, { slot: slotId, body: msg.body }); return receipt(id, slotId) },
    pending: (slotId) => [...queue].filter(([, w]) => w.slot === slotId).map(([id]) => receipt(id, slotId)),
    cancel: (id) => queue.delete(id),
  }
  return { port, waiting: (slotId: string) => [...queue.values()].filter((w) => w.slot === slotId).map((w) => w.body) }
}

/** A real store and shared folder in `home`; `reads` counts the reads of files of the shared folder. */
async function bench() {
  const dir = await mkdtemp(join(tmpdir(), 'tether-issues-workflow-'))
  homes.push(dir)
  const reads = { workflows: 0 }
  const io: DaemonIo = { ...fsIo, tryReadText: (p) => { if (p.includes('workflows')) reads.workflows++; return fsIo.tryReadText(p) } }
  let n = 0
  const delivery = fakeDelivery()
  const notifier = createNotifier(delivery.port, () => {})
  const random = (): string => (n++).toString(36).padStart(7, 'a')
  const store = openIssuesStore({ io, home: dir, random })
  const ctx: ops.IssuesCtx = {
    store, notifier, slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort), workflows: openWorkflows({ io, home: dir, random }),
  }
  /** An issue of ana's. */
  const open = async (title: string, over: Partial<Parameters<typeof ops.createIssue>[2]> = {}) => (await ops.createIssue(ctx, ANA, { title, ...over })).summary
  const wf = (by: { id: string; name: string }, args: object) => ops.workflowOp(ctx, by, ARGS.workflow.parse(args))
  const doc = async (ref: string | number) => ops.readDocument(ctx, ref)
  const told = async (slotId: string) => { await notifier.settled(); return delivery.waiting(slotId) }
  return { ctx, home: dir, open, wf, doc, told, reads }
}

const DEPLOY = '# Deploy\nComo se faz um deploy aqui.\n- Rodar os testes antes\n- Avisar no canal\n- Conferir o log depois'
const verb = (name: string) => ISSUE_VERBS.find((v) => v.name === name)!

describe('the text of a workflow', () => {
  test('rules are lines; a bullet or a number before is dropped; the title line is not a rule', () => {
    assert.deepEqual(parseRules('# x\n- um\n2. dois\n  três  \n\n'), ['um', 'dois', 'três'])
  })
  test('parseWf reads name, line and rules; wfText gives the same back', () => {
    const w = parseWf(DEPLOY)
    assert.deepEqual(w, { name: 'Deploy', line: 'Como se faz um deploy aqui.', rules: ['Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois'] })
    assert.deepEqual(parseWf(wfText(w)), w)
  })
  test('a text without name, or without rules, is refused with the way to write it', () => {
    assert.throws(() => parseWf('- só regra'), code('bad-workflow', /# nome/))
    assert.throws(() => parseWf('# X\nso a linha'), code('bad-workflow', /começando com "- "/))
  })
  test('the diff against the model counts rules added and taken', () => {
    assert.deepEqual(diffFromBase(['a', 'b', 'c'], ['a', 'c', 'd', 'e']), { more: 2, less: 1 })
    assert.deepEqual(diffFromBase(['a'], ['a']), { more: 0, less: 0 })
  })
})

describe('set: the rules of an issue', () => {
  test('ids come from the issue counter; a rule that stays keeps its id and a new one never reuses an old id', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb\nc' })
    assert.deepEqual((await doc(s.number)).workflow!.map((r) => `${r.id}=${r.text}`), ['r1=a', 'r2=b', 'r3=c'])
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nc\nd' })
    assert.deepEqual((await doc(s.number)).workflow!.map((r) => `${r.id}=${r.text}`), ['r1=a', 'r3=c', 'r4=d'], 'r2 left and is not reused')
  })
  test('the same rules again change nothing', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    const again = await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    assert.equal(again.act!.acted, false)
  })
  test('a rule too long, and a set without text, are refused naming the field', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'set', issue: s.number, text: 'x'.repeat(600) }), code('long-text', /regra/))
    await assert.rejects(wf(ANA, { op: 'set', issue: s.number }), code('bad-arg', /text/))
  })
  test('an issue file written before workflows still reads, with no rules', () => {
    const old = { version: 1, rev: 1, next: 2, updated: '2026-12-12T10:00:00.000Z', updatedBy: 'user', updatedByName: 'G', questions: [], plan: [], yours: [], deliverables: [] }
    const r = ItemsDoc.parse(old)
    assert.deepEqual([r.workflow, r.dev], [[], []])
  })
})

describe('who is told', () => {
  test('the person changing the rules tells the owner once, with the line "releia o workflow"; the owner changing them wakes nobody', async () => {
    const { open, wf, told } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a' })
    assert.deepEqual(await told('a1'), [], 'its own edit does not wake it')
    await wf(GUGA, { op: 'set', issue: s.number, text: 'a\nb' })
    const lines = await told('a1')
    assert.equal(lines.length, 1)
    assert.match(lines[0]!, /issue#1 "Deploy".*Guga mudou o workflow; releia o workflow/)
  })
  test('applying or saving from the issue by the person tells the owner too', async () => {
    const { open, wf, told } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(GUGA, { op: 'apply', issue: s.number, shared: 'deploy' })
    assert.equal((await told('a1')).length, 1)
    await wf(GUGA, { op: 'save', issue: s.number, name: 'Deploy 2' })
    const after = await told('a1')
    assert.ok(after.some((l) => /releia o workflow/.test(l)))
  })
})

describe('shared workflows', () => {
  test('save from text creates, then the same name (case and accents folded) updates; another id with the name is refused', async () => {
    const { wf } = await bench()
    const a = await wf(ANA, { op: 'save', text: DEPLOY })
    assert.equal(a.data.created, true)
    const b = await wf(ANA, { op: 'save', text: '# DEPLOY\nnova linha\n- só uma' })
    assert.equal(b.data.created, false)
    assert.equal((b.data.workflow as { id: string }).id, (a.data.workflow as { id: string }).id)
    await wf(ANA, { op: 'save', text: '# Café\n- x' })
    await assert.rejects(wf(ANA, { op: 'save', shared: (a.data.workflow as { id: string }).id, text: '# cafe\n- y' }), code('name-taken', /outro nome/))
  })
  test('list and read answer short lines, and read gives the text form and the link', async () => {
    const { wf } = await bench()
    const a = await wf(ANA, { op: 'save', text: DEPLOY })
    const list = await wf(ANA, { op: 'list' })
    assert.match(list.text!, /^Deploy \(w_\w+\) · Como se faz um deploy aqui\. · 3 regras$/)
    const read = await wf(ANA, { op: 'read', shared: 'deploy' })
    assert.match(read.text!, /^# Deploy\nComo se faz/)
    assert.match(read.text!, new RegExp(`tether://workflow/${(a.data.workflow as { id: string }).id}`))
    await assert.rejects(wf(ANA, { op: 'read', shared: 'nao existe' }), code('no-workflow', /op list/))
  })
  test('remove moves the file to .removed, never deletes; the issue keeps its rules and the read says the model is gone', async () => {
    const { open, wf, doc, ctx, home } = await bench()
    const s = await open('Deploy')
    const saved = await wf(ANA, { op: 'save', text: DEPLOY })
    const id = (saved.data.workflow as { id: string }).id
    await wf(ANA, { op: 'apply', issue: s.number, shared: id })
    await wf(ANA, { op: 'remove', shared: 'Deploy' })
    assert.equal(await fsIo.exists(join(home, 'issues', 'workflows', `${id}.json`)), false)
    const removed = await fsIo.readdir(join(home, 'issues', 'workflows', '.removed'))
    assert.equal(removed.length, 1)
    assert.equal((await wf(ANA, { op: 'list' })).text, '(nenhum workflow compartilhado)')
    const d = await doc(s.number)
    assert.equal(d.workflow!.length, 3)
    assert.match((await ops.readExtras(ctx, d.summary, d)).model!, /modelo Deploy, já apagado/)
  })
  test('one event per write: a save (create or update) emits one, a remove emits one with removed', async () => {
    const events: object[] = []
    const dir = await mkdtemp(join(tmpdir(), 'tether-issues-workflow-'))
    homes.push(dir)
    const w = openWorkflows({ io: fsIo, home: dir, onChange: (e) => { events.push(e) } })
    const a = await w.save({ name: 'Deploy', line: '', rules: ['x'] }, { id: 'u', name: 'ana' } as never)
    assert.deepEqual(events, [{ workflow: a.workflow.id }])
    await w.save({ id: a.workflow.id, name: 'Deploy', line: 'l', rules: ['y'] }, { id: 'u', name: 'ana' } as never)
    assert.equal(events.length, 2)
    await w.remove(a.workflow.id)
    assert.deepEqual(events.slice(2), [{ workflow: a.workflow.id, removed: true }])
    await w.list()
    await assert.rejects(w.get('nao existe'))
    assert.equal(events.length, 3, 'reads and refusals emit nothing')
  })
  test('nothing of the shared folder is read until a workflow op asks (creating and reading issues, none)', async () => {
    const { open, doc, reads } = await bench()
    const s = await open('Deploy')
    await doc(s.number)
    assert.equal(reads.workflows, 0)
  })
})

describe('apply with merge (Juntar)', () => {
  const OTHER = '# Revisão\n- Avisar no canal\n- Pedir revisão'
  test('adds only the missing rules, keeps the old ones, lists both origins and says how many it added', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'save', text: OTHER })
    await wf(ANA, { op: 'set', issue: s.number, text: 'minha regra' })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge: true })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'Revisão', merge: true })
    assert.equal(r.data.added, 1)
    const d = await doc(s.number)
    assert.deepEqual(d.workflow!.map((x) => x.text), ['minha regra', 'Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois', 'Pedir revisão'])
    assert.deepEqual(d.wf!.fromName, ['Deploy', 'Revisão'])
    assert.equal(d.wf!.from!.length, 2)
    assert.match((await ops.readExtras(ctx, d.summary, d)).model!, /^modelo Deploy e Revisão\. Mudou aqui: 1 a mais, 0 a menos$/)
    const text = (await verb('workflow').run(ctx, ANA, { op: 'apply', issue: s.number, shared: 'Revisão', merge: true } as never)).text
    assert.match(text, /já tem essas regras/)
  })
  test('the verb answer says how many were added', async () => {
    const { open, wf, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    const text = (await verb('workflow').run(ctx, ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge: true } as never)).text
    assert.match(text, /Juntou 3 regras/)
  })
  test('an issue that already has the rules answers so and changes nothing (rev kept)', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    const rev = (await doc(s.number)).rev
    for (const merge of [false, true]) {
      const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy', merge })
      assert.equal(r.act, undefined)
      assert.match(r.text!, /a issue já tem essas regras/)
    }
    assert.equal((await doc(s.number)).rev, rev)
  })
  test('merge outside apply is refused naming the cause', async () => {
    const { wf } = await bench()
    await assert.rejects(wf(ANA, { op: 'list', merge: true }), code('bad-arg', /merge só vale em apply/))
  })
  test('a file written with one string as origin still reads as a one-item list', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    const old = { from: 'w_xxxxxxx', fromName: 'Antigo', base: ['a'] }
    assert.equal(Wf.parse(old).from, 'w_xxxxxxx')
    const d = await doc(s.number)
    const words = (await ops.readExtras(ctx, d.summary, { wf: old as never, workflow: [{ text: 'a' }] })).model
    assert.match(words!, /^modelo Antigo, já apagado\. igual ao modelo$/)
  })
})

describe('apply: a copy, not a link', () => {
  test('copies the rules with their origin; changing the shared one afterwards does not touch the issue', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    const saved = await wf(ANA, { op: 'save', text: DEPLOY })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'Deploy' })
    assert.equal(r.data.replaced, 0)
    const d = await doc(s.number)
    assert.deepEqual(d.workflow!.map((x) => x.text), ['Rodar os testes antes', 'Avisar no canal', 'Conferir o log depois'])
    assert.deepEqual(d.wf!.fromName, ['Deploy'])
    assert.deepEqual(d.wf!.from, [(saved.data.workflow as { id: string }).id])
    await wf(ANA, { op: 'save', text: '# Deploy\n- outra regra' })
    assert.equal((await doc(s.number)).workflow!.length, 3, 'the issue kept its copy')
  })
  test('on an issue that already has rules the answer says it replaced them', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'velha 1\nvelha 2' })
    await wf(ANA, { op: 'save', text: DEPLOY })
    const r = await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    assert.equal(r.data.replaced, 2)
    assert.match(r.act!.entries[0]!.text, /no lugar das 2 regras/)
  })
  test('the read says the model, and "Mudou aqui: N a mais, M a menos" from base against the rules now', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'save', text: DEPLOY })
    await wf(ANA, { op: 'apply', issue: s.number, shared: 'deploy' })
    await wf(ANA, { op: 'set', issue: s.number, text: 'Rodar os testes antes\nAvisar no canal\nPedir revisão\nFechar o chamado' })
    const d = await doc(s.number)
    const model = (await ops.readExtras(ctx, d.summary, d)).model
    assert.equal(model, 'modelo Deploy. Mudou aqui: 2 a mais, 1 a menos')
    const text = (await verb('read').run(ctx, ANA, { issue: s.number } as never)).text
    assert.match(text, /Workflow: 4 regras, 0 desvios · modelo Deploy\. Mudou aqui: 2 a mais, 1 a menos\n  r1 Rodar os testes antes/)
  })
  test('an unknown name is refused naming the cause and the next step', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'apply', issue: s.number, shared: 'fantasma' }), code('no-workflow', /fantasma.*op list/))
  })
})

describe('save from an issue', () => {
  test('the rules become a shared workflow and the issue follows it (from = the new id)', async () => {
    const { open, wf, doc } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a\nb' })
    const r = await wf(ANA, { op: 'save', issue: s.number, name: 'Meu fluxo', line: 'para o que eu faço' })
    assert.equal(r.data.created, true)
    const d = await doc(s.number)
    assert.deepEqual(d.wf!.from, [r.data.workflow])
    assert.deepEqual(d.wf!.base, ['a', 'b'])
    assert.equal((await wf(ANA, { op: 'read', shared: 'meu fluxo' })).text!.split('\n')[1], 'para o que eu faço')
  })
  test('an issue with no rules cannot be saved, and the refusal says what to do', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await assert.rejects(wf(ANA, { op: 'save', issue: s.number, name: 'x' }), code('bad-workflow', /op set/))
  })
})

describe('deviations', () => {
  test('the owner records it with why; it is counted in the read and never changes the rules', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes\navisar' })
    const r = await wf(ANA, { op: 'deviate', issue: s.number, rule: 'r1', text: 'testei depois', why: 'o ambiente caiu' })
    assert.equal(r.act!.items[0]!.id, 'dev3')
    assert.match(r.act!.entries[0]!.text, /fez diferente de r1: "testei depois", porque: o ambiente caiu/)
    const d = await doc(s.number)
    assert.equal(d.workflow!.length, 2)
    assert.equal(d.dev!.length, 1)
    assert.match((await verb('read').run(ctx, ANA, { issue: s.number } as never)).text, /Workflow: 2 regras, 1 desvio/)
  })
  test('without why, for a rule that does not exist, or by who is not the owner: refused with the cause', async () => {
    const { open, wf } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes' })
    await assert.rejects(wf(ANA, { op: 'deviate', issue: s.number, text: 'x' }), code('bad-arg', /why/))
    await assert.rejects(wf(ANA, { op: 'deviate', issue: s.number, rule: 'r9', text: 'x', why: 'y' }), code('no-item', /r9.*r1/))
    await assert.rejects(wf(BIA, { op: 'deviate', issue: s.number, text: 'x', why: 'y' }), code('not-owner', /ana/))
    await assert.rejects(wf(GUGA, { op: 'deviate', issue: s.number, text: 'x', why: 'y' }), code('not-owner'))
  })
})

describe('block on a rule and on a deviation', () => {
  test('the verb block works on r1 and dev2 like on a plan item, and read of the item brings it', async () => {
    const { open, wf, doc, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'testar antes' })
    await wf(ANA, { op: 'deviate', issue: s.number, rule: 'r1', text: 'testei depois', why: 'caiu' })
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'r1', text: '## Como\npasso a passo' })
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'dev2', text: 'o log' })
    const d = await doc(s.number)
    assert.equal(d.workflow![0]!.block, true)
    assert.equal(d.dev![0]!.block, true)
    assert.equal(await ops.blockOf(ctx, d, 'r1'), '## Como\npasso a passo')
    const text = (await verb('read').run(ctx, ANA, { issue: s.number, item: 'r1' } as never)).text
    assert.match(text, /r1 \[bloco\] testar antes/)
    assert.match(text, /Bloco de r1:\n## Como/)
    await ops.setBlock(ctx, ANA, { issue: s.number, item: 'r1', text: '' })
    assert.equal((await doc(s.number)).workflow![0]!.block, undefined)
  })
  test('the verb item refuses an r id and points to workflow', async () => {
    const { open, wf, ctx } = await bench()
    const s = await open('Deploy')
    await wf(ANA, { op: 'set', issue: s.number, text: 'a' })
    await assert.rejects(ops.changeItems(ctx, ANA, { issue: s.number, ids: ['r1'], text: 'b' }), code('bad-arg', /verbo `workflow`/))
  })
})

describe('create with a workflow', () => {
  test('applies the shared one by name, in the same write as the creation', async () => {
    const { wf, open, doc } = await bench()
    await wf(ANA, { op: 'save', text: DEPLOY })
    const s = await open('Subir o site', { workflow: 'deploy' })
    const d = await doc(s.number)
    assert.equal(d.rev, 1)
    assert.equal(d.workflow!.length, 3)
    assert.deepEqual(d.wf!.fromName, ['Deploy'])
  })
  test('a name that is none refuses the creation and leaves no issue behind', async () => {
    const { open, ctx } = await bench()
    await assert.rejects(open('Subir', { workflow: 'fantasma' }), code('no-workflow'))
    assert.equal((await ops.listIssues(ctx, ARGS.list.parse({}))).total, 0)
  })
})
