// Closing an issue with something still in use on the machine (renderer/close-refused.ts, through the issue's real pane and client): the
// window that answers, its words, the request to the owner, the conversation, and how it follows the document until it can close.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import type { Used } from '../../extensions/issues/schema.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import { USED_CLOSE } from '../../extensions/issues/words.ts'
import { doc, FNode, refusal, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { ISSUE_ID, Scene, stampOf } from './issues-screen-fixture.ts'

const body = new FNode('body')
Object.assign(doc, { body })
Object.assign(FNode.prototype, { showModal(this: { open: boolean }) { this.open = true }, close(this: { open: boolean }) { this.open = false } })
Object.defineProperty(FNode.prototype, 'isConnected', { get(this: FNode) { return body.contains(this) } })
afterEach(() => { body.replaceChildren() })

const at = stampOf(0)
const use = (n: number, text: string, more: Partial<Used> = {}): Used => ({
  id: `u${n}`, text, at: at.at, by: at.by, byName: at.byName, updated: at.at, updatedBy: at.by, updatedByName: at.byName,
  kind: 'process', where: 'localhost:5173', undo: 'parar.', until: { words: 'fechar a issue' }, state: 'in-use', ...more,
}) as Used
const THREE = [use(1, 'Cópia de trabalho', { kind: 'folder', where: 'C:/trabalho/busca' }), use(2, 'Banco de teste', { kind: 'docker', where: 'contêiner busca' }), use(3, 'Túnel', { kind: 'túnel', where: 'busca.exemplo.test' })]

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick() }
const win = (): FNode | null => body.querySelector('dialog')
const part = (name: string): FNode => win()!.querySelectorAll('button').find((b) => b.dataset.ur === name)!
const note = (): string | undefined => { const n = win()!.querySelector('.is-ur-n')!; return n.hidden ? undefined : n.textContent }

interface Rig extends ActsRig { frozen: { now: number }; use(used: Used[]): void; answer: { close: () => unknown; discuss: () => unknown } }
async function open(used: Used[], o: { visible?: boolean; channel?: string; host?: Partial<IssueHost> } = {}): Promise<Rig> {
  const scene = new Scene()
  if (o.channel) scene.issue.channel = o.channel
  scene.items = { ...scene.items, used }
  const frozen = { now: 0 }
  const r = await setupActs(scene, { visible: o.visible ?? true, host: { freeze: () => { frozen.now++; return { dispose: () => { frozen.now-- } } }, ...o.host } })
  const answer: Rig['answer'] = {
    close: () => { throw refusal('in-use', '#1 não fecha com coisas em uso na máquina.') },
    discuss: () => ({ agent: 'a1', name: 'ana', state: 'inside' }),
  }
  r.daemon.handler = (name) => (name === 'close' ? answer.close() : name === 'discuss' ? answer.discuss() : { acted: true })
  return Object.assign(r, {
    frozen, answer,
    // What the daemon says when the owner writes the list.
    use: (next: Used[]) => { r.daemon.emit(scene.act((d) => ({ doc: { ...d, rev: d.rev + 1, used: next }, changed: next, removed: [], activity: [] }) as never)) },
  })
}
async function press(r: ActsRig): Promise<void> {
  type Row = { id?: string; run(): void }
  const row = (r.pane.menuRows({ tab: false }) as unknown as Row[]).find((x) => x.id === 'issues.close')!
  row.run()
  await settle()
}
const closed = { acted: true, open: { questions: [], plan: [], deliverables: [] } }

describe('the refusal', () => {
  test('in-use opens the window, with no line in the header; Esc closes it and lets the surfaces go', async () => {
    const r = await open(THREE)
    await press(r)
    assert.equal(win()!.querySelector('h2')!.textContent, 'Ainda não dá para fechar: 3 em uso')
    assert.ok(win()!.textContent.includes('A issue continua aberta até ana limpar o que abriu.'))
    assert.deepEqual(win()!.querySelectorAll('li').map((l) => l.querySelectorAll('p').map((p) => p.textContent)), [
      ['Cópia de trabalho', 'C:\\trabalho\\busca · até fechar a issue'], ['Banco de teste', 'contêiner busca · até fechar a issue'], ['Túnel', 'busca.exemplo.test · até fechar a issue'],
    ])
    assert.deepEqual([part('go').textContent, part('talk').textContent, part('back').title], ['Pedir a ana que limpe', 'Conversar sobre isso', 'Voltar para a issue'])
    assert.equal(r.el.textContent.includes('não fecha com coisas'), false)
    assert.deepEqual([r.said, r.frozen.now, doc.activeElement === part('go')], [[], 1, true])
    win()!.fire('keydown', { key: 'Escape' })
    assert.deepEqual([win(), r.frozen.now], [null, 0])
    r.pane.dispose()
  })

  test('another code stays in the header line, and the window stays shut', async () => {
    const r = await open(THREE)
    r.answer.close = () => { throw refusal('bad-state', 'A issue está travada.') }
    await press(r)
    assert.equal(win(), null)
    assert.ok(r.el.textContent.includes('A issue está travada.'))
    r.pane.dispose()
  })

  test('a document that is behind is read again; with nothing in use there either, the daemon\'s words', async () => {
    const r = await open([])
    r.scene.items = { ...r.scene.items, rev: r.scene.items.rev + 1, used: [THREE[0]!] }
    await press(r)
    assert.equal(win()!.querySelector('h2')!.textContent, USED_CLOSE.title(1))
    r.pane.dispose()
    assert.equal(win(), null, 'the tab closed, and the window with it')
    const none = await open([])
    await press(none)
    assert.equal(win(), null)
    assert.ok(none.el.textContent.includes('não fecha com coisas em uso'))
    none.pane.dispose()
  })
})

describe('the request to the owner', () => {
  test('its words: one, several, and more than the names it says', () => {
    assert.match(USED_CLOSE.request(['Túnel']), /ainda usa 1 coisa nesta máquina: Túnel\. Limpe/)
    assert.match(USED_CLOSE.request(['a', 'b', 'c']), /ainda usa 3 coisas nesta máquina: a, b, c\. Limpe/)
    assert.match(USED_CLOSE.request(['a', 'b', 'c', 'd', 'e', 'f', 'g']), /7 coisas nesta máquina: a, b, c, d, e e mais 2\. Limpe/)
  })

  test('it went: once, the button waits, then gives its place to the words', async () => {
    const r = await open(THREE)
    let go = (_: unknown): void => {}
    r.answer.discuss = () => new Promise((done) => { go = done })
    await press(r)
    part('go').fire('click')
    part('go').fire('click')
    assert.equal(part('go').disabled, true)
    assert.deepEqual(r.daemon.named('discuss').map((c) => c.args), [{ issue: ISSUE_ID, agent: 'a1', text: USED_CLOSE.request(THREE.map((u) => u.text)) }])
    go({ agent: 'a1', name: 'ana', state: 'inside' })
    await settle()
    assert.deepEqual([note(), part('go').hidden, part('talk').hidden], ['Pedido enviado. Quando ana limpar, feche de novo.', true, false])
    assert.equal(doc.activeElement, part('talk'))
    r.pane.dispose()
  })

  test('only written in the agent\'s box: it never says "enviado"', async () => {
    const r = await open(THREE)
    r.answer.discuss = () => ({ agent: 'a1', name: 'ana', state: 'typed', unsent: true })
    await press(r)
    part('go').fire('click')
    await settle()
    assert.equal(note(), 'Ficou escrito na caixa de ana, sem enviar: aperte Enter lá')
    r.pane.dispose()
  })

  test('it failed: the cause, and the button is back for another try', async () => {
    const r = await open(THREE)
    r.answer.discuss = () => { throw refusal('unknown-agent', 'ana não está rodando; abra a guia dele e tente de novo') }
    await press(r)
    part('go').fire('click')
    await settle()
    assert.match(note()!, /ana não está rodando/)
    assert.deepEqual([part('go').hidden, part('go').disabled, part('talk').hidden], [false, false, false])
    r.answer.discuss = () => ({ agent: 'a1', name: 'ana', state: 'inside' })
    part('go').fire('click')
    await settle()
    assert.match(note()!, /^Pedido enviado/)
    r.pane.dispose()
  })
})

describe('the conversation', () => {
  for (const visible of [true, false]) {
    test(`with a channel, ${visible ? 'from the tab' : 'from a pane nobody sees (the pad)'}: the window closes, the draft goes written`, async () => {
      const r = await open(THREE, { channel: 'c_1', visible, ...(visible ? {} : { host: { unseen: true } }) })
      await press(r)
      part('talk').fire('click')
      await settle()
      assert.equal(win(), null)
      const q = r.chan.quotes.at(-1)!
      assert.deepEqual([q.how, q.channel, (q.quote as { draft?: string }).draft], ['peek', 'c_1', 'Sobre o que falta limpar para fechar: '])
      assert.deepEqual([r.chan.created.length, r.menus.length], [0, 0])
      r.pane.dispose()
    })
  }

  test('with no channel: one is made on the click, with no menu, and the draft goes to it', async () => {
    const r = await open(THREE)
    await press(r)
    part('talk').fire('click')
    await settle()
    assert.deepEqual([r.chan.created.length, r.menus.length, r.daemon.named('channel').length], [1, 0, 1])
    const q = r.chan.quotes.at(-1)!
    assert.deepEqual([q.channel, (q.quote as { draft?: string }).draft], ['c_9', USED_CLOSE.draft])
    r.pane.dispose()
  })
})

describe('while it is open', () => {
  for (const visible of [true, false]) {
    test(`the list shrinks to none, then the button closes the issue (${visible ? 'the tab' : 'a pane nobody sees'})`, async () => {
      const r = await open(THREE, { visible })
      await press(r)
      const [a, b, c] = THREE.map((u) => ({ ...u, state: 'clean' as const, endedAt: at.at }))
      r.use([a!, b!, THREE[2]!])
      assert.equal(win()!.querySelector('h2')!.textContent, 'Ainda não dá para fechar: 1 em uso')
      assert.equal(win()!.querySelectorAll('li').length, 1)
      part('go').fire('click')
      await settle()
      r.use([a!, b!, c!])
      assert.equal(win()!.querySelector('h2')!.textContent, 'Tudo limpo. Já dá para fechar.')
      assert.deepEqual([part('go').textContent, part('go').hidden, note()], ['Fechar a issue', false, undefined])
      r.answer.close = () => { throw refusal('bad-state', 'travada') }
      part('go').fire('click')
      await settle()
      assert.match(note()!, /travada/, 'a failure shows where she is looking')
      r.answer.close = () => closed
      part('go').fire('click')
      await settle()
      assert.deepEqual([win(), r.said.at(-1)], [null, 'Issue fechada.'])
      r.pane.dispose()
    })
  }
})
