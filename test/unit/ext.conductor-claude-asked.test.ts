// The questions of AskUserQuestion on the conductor's card (extensions/conductor-claude/asked.ts), over the real captures and
// the hook's files in a temporary home: when they are attached, when not, and how an answer goes to the hook that waits.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { access, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, afterEach, beforeEach, describe, test } from 'node:test'
import { ASK_TIMING, answersFor } from '../../extensions/conductor-claude/asked.ts'
import { claudeConductor, openclaudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import type { AskedForm, ConductorContext, Detected } from '../../extensions/for-agents/conductor-api.ts'
import { slotAskAnswerPath, slotAskPath, slotsDir } from '../../src/core/paths.ts'
import { tempDirs } from './tmp.helpers.ts'

const homes = tempDirs('tether-asked-')
after(() => homes.cleanup())

const shot = (name: string): { cols: number; rows: number; screen: string[] } => JSON.parse(readFileSync(new URL(`../fixtures/claude-asks/${name}.json`, import.meta.url), 'utf8'))
const DEAD_PID = 2 ** 22 + 1

const color = { question: 'Color?', header: 'Color', options: [{ label: 'red', description: 'Red' }, { label: 'blue' }], multiSelect: false }
const size = { question: 'Size?', header: 'Size', options: [{ label: 'small' }, { label: 'large' }], multiSelect: false }
const extras = { question: 'Extras?', header: 'Extras', options: [{ label: 'salt' }, { label: 'pepper' }, { label: 'herbs' }], multiSelect: true }
const THREE = [color, size, extras]
const FRUIT = [{ question: 'Fruit?', header: 'Fruit', options: [{ label: 'apple' }, { label: 'pear' }], multiSelect: false }]

let home: string
let pane = 0
let id: string
const saved = { ...ASK_TIMING }
beforeEach(() => { home = homes.make(); mkdirSync(slotsDir(home)); id = `p${++pane}`; Object.assign(ASK_TIMING, { waitMs: 300, pollMs: 20, takenMs: 300, pendingMs: 30_000 }) })
afterEach(() => { Object.assign(ASK_TIMING, saved) })

const leave = (askId: string, questions: unknown, pid = process.pid, ts = '2026-12-22T10:00:00.000Z'): void =>
  writeFileSync(slotAskPath(home, id, askId), JSON.stringify({ id: askId, ts, pid, sessionId: 's', questions }))

function context(screen: string, kind = 'claude'): ConductorContext {
  const s = shot(screen)
  return {
    target: { paneId: id, type: 'terminal', slot: { slotId: id, kind } },
    home,
    screen: async () => ({ screen: s.screen, history: [], cols: s.cols, rows: s.rows, end: 0 }),
    io: {
      readdir: async (p: string) => (await readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory() })),
      tryReadText: (p: string) => readFile(p, 'utf8').catch(() => undefined),
      writeTextAtomic: async (p: string, t: string) => { await writeFile(`${p}.tmp`, t); await rename(`${p}.tmp`, p) },
      exists: (p: string) => access(p).then(() => true, () => false),
      rm: (p: string) => rm(p, { force: true }),
    },
    log: () => {},
  } as unknown as ConductorContext
}

const askOn = async (screen: string, kind?: string): Promise<AskedForm | undefined> => {
  const seen: Detected = await claudeConductor.detect!(context(screen, kind))
  return 'card' in seen ? seen.card.ask : undefined
}

describe('the questions on the card', () => {
  test('attached on every face of the form, with the screen\'s own title and options', async () => {
    leave('abc', THREE)
    for (const screen of ['s06-ask-3-perguntas', 's07-ask-depois-1', 's08-ask-extras-multi', 's09-ask-multi-marcado', 's10-ask-revisao']) {
      assert.deepEqual(await askOn(screen), { id: 'abc', questions: THREE }, screen)
    }
    const seen = await claudeConductor.detect!(context('s06-ask-3-perguntas'))
    assert.equal('card' in seen && seen.card.options[0]!.label, 'red')
  })

  test('one question alone', async () => {
    leave('abc', FRUIT)
    assert.equal((await askOn('s12-ask-texto-livre'))?.id, 'abc')
    assert.equal((await askOn('s13-ask-texto-digitado'))?.id, 'abc')
  })

  test('never on a permission or a plan, a dead hook, another agent or another pane', async () => {
    leave('abc', THREE)
    for (const screen of ['s02-bash-permissao', 's04-write-permissao', 's26-plano']) assert.equal(await askOn(screen), undefined, screen)
    assert.equal(await askOn('s06-ask-3-perguntas', 'openclaude'), undefined)
    assert.equal(openclaudeConductor.reply, undefined)
    leave('abc', THREE, DEAD_PID)
    assert.equal(await askOn('s06-ask-3-perguntas'), undefined)
  })

  test('two live files: the one with the screen\'s tabs; none matching, none', async () => {
    leave('abc', THREE)
    leave('def', FRUIT)
    assert.equal((await askOn('s06-ask-3-perguntas'))?.id, 'abc')
    assert.equal((await askOn('s12-ask-texto-livre'))?.id, 'def')
    leave('abc', [color])
    leave('def', [size])
    assert.equal(await askOn('s06-ask-3-perguntas'), undefined)
  })

  test('a file that comes after the screen is waited for, once per form on the screen', async () => {
    setTimeout(() => leave('abc', FRUIT), 80)
    assert.equal((await askOn('s12-ask-texto-livre'))?.id, 'abc')
    id = `p${++pane}`
    ASK_TIMING.waitMs = 200
    let from = Date.now()
    assert.equal(await askOn('s12-ask-texto-livre'), undefined)
    assert.ok(Date.now() - from >= 190)
    ASK_TIMING.waitMs = 5000
    from = Date.now()
    assert.equal(await askOn('s12-ask-texto-livre'), undefined)
    assert.ok(Date.now() - from < 2000, 'the later readings are not slow')
  })
})

describe('the data that may still come', () => {
  const pending = async (screen: string, kind?: string): Promise<true | undefined> => {
    const seen = await claudeConductor.detect!(context(screen, kind))
    return 'card' in seen ? seen.card.pending : undefined
  }

  test('on a form or a plan with no file, off with it', async () => {
    ASK_TIMING.waitMs = 40
    for (const screen of ['s12-ask-texto-livre', 's26-plano']) {
      id = `p${++pane}`
      assert.equal(await pending(screen), true, screen)
    }
    id = `p${++pane}`
    leave('abc', FRUIT)
    assert.equal(await pending('s12-ask-texto-livre'), undefined)
    id = `p${++pane}`
    writeFileSync(slotAskPath(home, id, 'new'), JSON.stringify({ id: 'new', ts: 't', pid: process.pid, plan: '# Plano' }))
    assert.equal(await pending('s26-plano'), undefined)
  })

  test('off after the window, counted from the first time the card showed', async () => {
    Object.assign(ASK_TIMING, { waitMs: 20, pendingMs: 300 })
    assert.equal(await pending('s12-ask-texto-livre'), true)
    await new Promise((r) => setTimeout(r, 320))
    assert.equal(await pending('s12-ask-texto-livre'), undefined)
    assert.equal(await pending('s12-ask-texto-livre'), undefined)
    assert.equal(await pending('s26-plano'), true, 'another card starts its own')
  })

  test('never for another agent nor on a permission', async () => {
    ASK_TIMING.waitMs = 20
    for (const screen of ['s12-ask-texto-livre', 's26-plano']) assert.equal(await pending(screen, 'openclaude'), undefined, screen)
    assert.equal(await pending('s02-bash-permissao'), undefined)
  })
})

describe('the answer to the questions', () => {
  const answers = [{ choices: [1] }, { choices: [], text: '  enorme\nmesmo ' }, { choices: [0, 2], text: 'alho' }]
  const refused = (code: string) => (e: { code?: string }) => e.code === code

  test('each question\'s words to the label, the labels and the text joined, or the text', () => {
    assert.deepEqual(answersFor({ id: 'a', questions: THREE }, answers), { 'Color?': 'blue', 'Size?': 'enorme\nmesmo', 'Extras?': 'salt, herbs, alho' })
  })

  test('refused: the count, two in a single choice, nothing, an index out, a long or a control text', () => {
    const form = { id: 'a', questions: THREE }
    const [one, two, three] = answers as [typeof answers[number], typeof answers[number], typeof answers[number]]
    for (const list of [
      [one, two], [{ choices: [0, 1] }, two, three], [{ choices: [0], text: 'x' }, two, three], [{ choices: [] }, two, three], [{ choices: [], text: '  ' }, two, three],
      [{ choices: [2] }, two, three], [{ choices: [0.5] }, two, three], [one, two, { choices: [0, 0] }], [one, two, { choices: [] }],
      [one, { choices: [], text: 'x'.repeat(2001) }, three], [one, { choices: [], text: 'a\x1b[1m' }, three], [one, { choices: [], text: 'a\rb' }, three],
    ]) assert.throws(() => answersFor(form, list), refused('bad-request'), JSON.stringify(list).slice(0, 80))
  })

  test('written for the hook, proven when the hook takes it', async () => {
    leave('abc', THREE)
    const file = slotAskAnswerPath(home, id, 'abc')
    let written = ''
    const hook = setInterval(() => {
      if (!existsSync(file)) return
      written = readFileSync(file, 'utf8')
      clearInterval(hook)
      void rm(file).then(() => rm(slotAskPath(home, id, 'abc')))
    }, 10)
    try {
      assert.deepEqual(await claudeConductor.reply!(context('s06-ask-3-perguntas'), 'abc', answers), { value: undefined, proven: true })
    } finally { clearInterval(hook) }
    assert.deepEqual(JSON.parse(written), { answers: { 'Color?': 'blue', 'Size?': 'enorme\nmesmo', 'Extras?': 'salt, herbs, alho' } })
  })

  test('not taken, or the question ended under it: unsent and the answer file removed', async () => {
    leave('abc', THREE)
    await assert.rejects(claudeConductor.reply!(context('s06-ask-3-perguntas'), 'abc', answers), refused('unsent'))
    assert.equal(existsSync(slotAskAnswerPath(home, id, 'abc')), false)
    setTimeout(() => void rm(slotAskPath(home, id, 'abc')), 60)
    await assert.rejects(claudeConductor.reply!(context('s06-ask-3-perguntas'), 'abc', answers), refused('unsent'))
    assert.equal(existsSync(slotAskAnswerPath(home, id, 'abc')), false)
  })

  test('not the live question, or the screen left it: changed, nothing written', async () => {
    leave('abc', THREE)
    await assert.rejects(claudeConductor.reply!(context('s06-ask-3-perguntas'), 'zzz', answers), refused('changed'))
    await assert.rejects(claudeConductor.reply!(context('s02-bash-permissao'), 'abc', answers), refused('changed'))
    assert.equal(existsSync(join(slotsDir(home), `${id}.ask.abc.answer.json`)), false)
  })
})

describe('the plan', () => {
  const plan = (askId: string, text: string, ts = '2026-12-22T10:00:00.000Z', pid = process.pid): void =>
    writeFileSync(slotAskPath(home, id, askId), JSON.stringify({ id: askId, ts, pid, sessionId: 's', plan: text }))
  const card = async (screen: string, kind?: string) => { const s = await claudeConductor.detect!(context(screen, kind)); assert.ok('card' in s); return s.card }
  const PT = ['Sim, e seguir no automático', 'Sim, e aprovar cada edição', 'Dizer o que mudar']
  const refused = (code: string) => (e: { code?: string }) => e.code === code

  test('said in Portuguese with the newest live plan of the hook, the screen\'s ids, and the option that asks for changes', async () => {
    plan('old', 'velho', '2026-12-22T09:00:00.000Z')
    plan('new', '# Plano')
    plan('dead', 'morto', '2026-12-22T11:00:00.000Z', DEAD_PID)
    for (const screen of ['s26-plano', 's54-plano-guia-nomeada', 's55-plano-opcao-3', 's56-plano-texto-digitado']) {
      const c = await card(screen)
      assert.deepEqual([c.said?.title, c.said?.text, c.ask], ['O plano está pronto: aprova?', '# Plano', { id: 'new', questions: [], changes: '3' }], screen)
      assert.deepEqual(c.said!.options.map((o) => o.id), c.options.map((o) => o.id))
      assert.deepEqual(c.said!.options.map((o) => o.label), screen === 's56-plano-texto-digitado' ? [...PT.slice(0, 2), 'use a palavra ola'] : PT)
    }
  })

  test('with no hook the screen\'s text stays and nothing is asked; a permission has no plan', async () => {
    const c = await card('s26-plano')
    assert.deepEqual([c.said?.text, c.ask], [c.text, undefined])
    plan('new', 'p')
    assert.equal((await card('s02-bash-permissao')).said, undefined)
    assert.equal((await card('s26-plano', 'openclaude')).ask, undefined)
  })

  test('the change asked goes to the hook, trimmed; another shape, an old plan or another screen is refused', async () => {
    plan('new', 'p')
    const file = slotAskAnswerPath(home, id, 'new')
    let written = ''
    const hook = setInterval(() => {
      if (!existsSync(file)) return
      written = readFileSync(file, 'utf8')
      clearInterval(hook)
      void rm(file).then(() => rm(slotAskPath(home, id, 'new')))
    }, 10)
    try {
      for (const list of [[{ choices: [0] }], [{ choices: [], text: '  ' }], [{ choices: [], text: 'a\tb' }], [{ choices: [], text: 'x'.repeat(2001) }], []]) {
        await assert.rejects(claudeConductor.reply!(context('s54-plano-guia-nomeada'), 'new', list), refused('bad-request'))
      }
      await assert.rejects(claudeConductor.reply!(context('s54-plano-guia-nomeada'), 'old', [{ choices: [], text: 'x' }]), refused('changed'))
      await assert.rejects(claudeConductor.reply!(context('s02-bash-permissao'), 'new', [{ choices: [], text: 'x' }]), refused('changed'))
      assert.deepEqual(await claudeConductor.reply!(context('s54-plano-guia-nomeada'), 'new', [{ choices: [], text: ' use ola\r\ne só ' }]), { value: undefined, proven: true })
    } finally { clearInterval(hook) }
    assert.deepEqual(JSON.parse(written), { changes: 'use ola\ne só' })
  })
})
