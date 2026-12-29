// The attachments of an issue (extensions/issues): a file copied in, content written in, a secret's name refused with cause and next
// step, a repeated name numbered, detach moving the file to attachments/.removed/ (never deleting), and `read` listing the folder.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { AttachSection, trackFileDrag, type AttachPorts } from '../../extensions/issues/renderer/attachments.ts'
import { Blocks, EditorSlot, type EditorOptions } from '../../extensions/issues/renderer/blocks.ts'
import { MAX_LOOSE, widestBlock } from '../../extensions/issues/renderer/menu-groups.ts'
import type { IssueAttachment, IssueDocument } from '../../extensions/issues/schema.ts'
import { FNode } from './issues-pane-rig.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-attach-'))
  homes.push(home)
  let n = 0
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: () => undefined, list: () => [] },
    channels: () => undefined, notifier: { tell: () => undefined },
  }
  const id = (await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'Marco' })).summary.id
  const src = join(home, 'relatorio.txt')
  await writeFile(src, 'conteúdo do relatório')
  return { home, ctx, id, src, dir: join(home, 'issues', id, 'attachments') }
}

describe('the attachments of an issue', () => {
  test('a file is copied in (the original stays), a repeated name is numbered, one entry and one event each', async () => {
    const { ctx, id, src, dir } = await bench()
    const seen: number[] = []
    ctx.store.onChange((e) => seen.push(e.rev))
    const a = await ops.attachAny(ctx, ANA, { issue: id, path: src })
    assert.equal(a.name, 'relatorio.txt')
    assert.equal(a.acted, true)
    assert.equal(a.entries.length, 1)
    assert.match(a.entries[0]!.text, /anexou relatorio\.txt/)
    const b = await ops.attachAny(ctx, GUGA, { issue: id, path: src })
    assert.equal(b.name, 'relatorio (2).txt')
    const c = await ops.attachAny(ctx, GUGA, { issue: id, path: src, name: 'outro.md' })
    assert.equal(c.name, 'outro.md')
    assert.deepEqual((await readdir(dir)).filter((f) => !f.startsWith('.')).sort(), ['outro.md', 'relatorio (2).txt', 'relatorio.txt'])
    assert.equal(await readFile(src, 'utf8'), 'conteúdo do relatório')
    assert.equal(seen.length, 3)
  })

  test('content in base64 is written in under its name', async () => {
    const { ctx, id, dir } = await bench()
    const r = await ops.attachAny(ctx, ANA, { issue: id, name: 'print.png', content: Buffer.from('bytes').toString('base64') })
    assert.equal(r.name, 'print.png')
    assert.equal(await readFile(join(dir, 'print.png'), 'utf8'), 'bytes')
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, content: 'YQ==' }), code('bad-arg', /name/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: '%%%' }), code('bad-content', /base64/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: '' }), code('empty-content'))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: 'YQ==', path: 'C:/x' }), code('bad-arg', /não os dois/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id }), code('bad-arg', /path/))
  })

  test('a secret\'s name is refused, by the file or by the name it would take, with the cause and the next step; nothing is written', async () => {
    const { ctx, id, home, dir } = await bench()
    const env = join(home, '.env')
    await writeFile(env, 'X=1')
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: env }), code('secret-file', /diga onde ele está/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: join(home, 'relatorio.txt'), name: 'id_rsa' }), code('secret-file'))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'prod.pem', content: 'YQ==' }), code('secret-file'))
    await assert.rejects(readdir(dir), { code: 'ENOENT' })
  })

  test('a path with no file is refused and leaves nothing in the activity', async () => {
    const { ctx, id } = await bench()
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: join(tmpdir(), 'nao-existe-aqui.txt') }), code('no-source', /confira o caminho/))
    assert.equal((await ops.readActivity(ctx, { issue: id })).filter((e) => e.act === 'attach').length, 0)
  })

  test('detach moves the file to attachments/.removed/ and never deletes; a repeated removal is numbered', async () => {
    const { ctx, id, src, dir } = await bench()
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    const r = await ops.detachFile(ctx, GUGA, { issue: id, name: 'relatorio.txt' })
    assert.match(r.entries[0]!.text, /tirou o anexo relatorio\.txt/)
    assert.deepEqual((await readdir(dir)).sort(), ['.by.json', '.removed'])
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    await ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' })
    assert.deepEqual((await readdir(join(dir, '.removed'))).sort(), ['.by.json', 'relatorio (2).txt', 'relatorio.txt'])
    assert.equal(await readFile(join(dir, '.removed', 'relatorio.txt'), 'utf8'), 'conteúdo do relatório')
    await assert.rejects(ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' }), code('no-attachment', /`read`/))
    await assert.rejects(ops.detachFile(ctx, ANA, { issue: id, name: '../x' }), code('bad-name'))
  })

  test('read lists the folder at read time: name, size, when and who; a file put there by hand has no author; the verbs and the request agree', async () => {
    const { ctx, id, src, dir } = await bench()
    assert.deepEqual((await ops.readDocument(ctx, id)).attachments, [])
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    await writeFile(join(dir, 'a-mao.txt'), 'abc')
    const list = (await ops.readDocument(ctx, id)).attachments!
    assert.deepEqual(list.map((a) => [a.name, a.size, a.by, a.byName]), [['a-mao.txt', 3, undefined, undefined], ['relatorio.txt', Buffer.byteLength('conteúdo do relatório'), 'a1', 'ana']])
    assert.match(list[1]!.at, /^\d{4}-\d{2}-\d{2}T/)
    const read = await ISSUE_VERBS.find((v) => v.name === 'read')!.run(ctx, ANA, { issue: id } as never)
    assert.match(read.text, /Anexos \(2\): a-mao\.txt \(.*\); relatorio\.txt \(.*por ana/)
    assert.equal((read.data as { attachments: unknown[] }).attachments.length, 2)
    const req = Object.fromEntries(ISSUE_REQUESTS)
    assert.equal(((await req.read!(ctx, GUGA, { issue: id })) as { attachments: unknown[] }).attachments.length, 2)
    await ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' })
    assert.deepEqual((await ops.readDocument(ctx, id)).attachments!.map((a) => a.name), ['a-mao.txt'])
  })

  test('the summary and the list carry nothing of the attachments', async () => {
    const { ctx, id, src } = await bench()
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    const { summary } = await ops.readDocument(ctx, id)
    assert.equal(JSON.stringify(summary).includes('attach'), false)
    assert.equal(JSON.stringify((await ops.listIssues(ctx, {})).issues).includes('relatorio'), false)
  })
})

// ---- the section on the tab (a DOM with no layout: what is built, what is asked of the app) ------------------------------------

const NOW = Date.parse('2026-12-14T12:00:00')
const att = (name: string, day: number, by?: string): IssueAttachment => ({ name, size: 2048, at: `2026-12-${String(day).padStart(2, '0')}T10:00:00`, ...(by ? { by, byName: by } : {}) })

function section(opts: { folded?: boolean; mac?: boolean; blocks?: Blocks } = {}) {
  const opened: { path: string; how: string }[] = []
  const menus: string[] = []
  const said: (string | undefined)[] = []
  const state = { folded: opts.folded ?? false, toggles: 0 }
  const ports: AttachPorts = {
    issue: 'i1',
    client: { attach: async (_i: unknown, w: { path: string } | { name: string }) => ({ name: 'path' in w ? w.path.split('/').pop()! : w.name }) as never, detach: async () => ({}) as never, pathOf: async (_i: string, name?: string) => `/anexos/${name ?? ''}` } as never,
    pickFile: async () => '/tmp/novo.txt', pathOf: () => '', open: (path, how) => { opened.push({ path, how }) },
    mac: opts.mac ?? false, mark: (id, name) => { const e = new FNode('span'); e.className = 'aid-view'; e.dataset.by = id; e.append(new FNode('span')); e.title = name; return e as never }, markKey: (id) => id,
    openFolder: async () => ({ ok: true }), onMenu: (item) => { menus.push(item) },
    ...(opts.blocks ? { blocks: opts.blocks } : {}),
    strips: { make: () => document.createElement('span') as never, tab: () => {}, click: () => false } as never,
    say: (t) => { said.push(t) }, now: () => NOW,
    folded: () => state.folded, toggle: () => { state.toggles++; state.folded = !state.folded },
  }
  const sec = new AttachSection(ports)
  const el = sec.element as unknown as FNode
  const names = (): string[] => el.querySelectorAll('.is-at').map((r) => r.dataset.name!)
  const btn = (name: string): FNode => el.querySelectorAll('.is-at').find((r) => r.dataset.name === name)!.querySelector('[data-files]')!
  return { sec, el, names, btn, opened, menus, said, state }
}
const mouse = (init: object = {}) => ({ button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init })
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const many = (n: number): IssueAttachment[] => Array.from({ length: n }, (_, i) => att(`f${i + 1}.md`, i + 1))

describe('the attachments section on the tab', () => {
  test('born open: the head says "Anexos" and the number alone; a row has the icon of its kind, the name, who and when, and no size in the line', () => {
    const t = section()
    t.sec.update([att('r.md', 12, 'ana'), att('z.zip', 13)])
    assert.equal(t.el.hidden, false)
    assert.equal(t.el.querySelector('.is-fh-t')!.textContent, 'Anexos')
    assert.equal(t.el.querySelector('.is-fh-n')!.textContent, '2')
    assert.equal(t.el.querySelector('.is-fh')!.getAttribute('aria-expanded'), 'true')
    const row = t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === 'r.md')!
    assert.ok(row.querySelector('.is-at-i'), 'the icon of its kind leads the row')
    assert.equal(row.querySelector('.is-at-by')!.querySelector('[data-by]')!.dataset.by, 'ana')
    assert.equal(row.querySelector('time')!.textContent, '12 dez')
    assert.equal(row.textContent.includes('KB'), false, 'the size is in the tip')
    assert.equal(t.btn('r.md').title.split('\n')[0], 'r.md · 2 KB')
    const byHand = t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === 'z.zip')!
    assert.equal(byHand.querySelector('.is-at-by')!.querySelector('[data-by]'), null, 'a file put by hand has no mark')
  })

  test('what the person chose stands: shut shows no rows', () => {
    const t = section({ folded: true })
    t.sec.update([att('r.md', 12)])
    assert.equal(t.names().length, 0)
    assert.equal(t.el.querySelector('.is-fh')!.getAttribute('aria-expanded'), 'false')
  })

  test('the newest first', () => {
    const t = section()
    t.sec.update([att('a.md', 3), att('b.md', 9), att('c.md', 5)])
    assert.deepEqual(t.names(), ['b.md', 'c.md', 'a.md'])
  })

  test('six show all; seven show five and "mais 2", which opens the list ("Só os mais recentes") and closes it again', () => {
    const six = section()
    six.sec.update(many(6))
    assert.equal(six.names().length, 6)
    assert.equal(six.el.querySelector('.is-at-more'), null)
    const t = section()
    t.sec.update(many(7))
    assert.deepEqual(t.names(), ['f7.md', 'f6.md', 'f5.md', 'f4.md', 'f3.md'])
    assert.equal(t.el.querySelector('.is-at-more')!.textContent, 'mais 2')
    t.el.querySelector('.is-at-more')!.fire('click', mouse())
    assert.equal(t.names().length, 7)
    assert.equal(t.el.querySelector('.is-at-more')!.textContent, 'Só os mais recentes')
    assert.equal(t.el.querySelector('.is-at-more')!.getAttribute('aria-expanded'), 'true')
    t.el.querySelector('.is-at-more')!.fire('click', mouse())
    assert.equal(t.names().length, 5)
    const eight = section()
    eight.sec.update(many(12))
    assert.equal(eight.el.querySelector('.is-at-more')!.textContent, 'mais 7')
  })

  test('a link to a hidden attachment opens the whole list before showing the row; to a shut section, opens it too', () => {
    const t = section()
    t.sec.update(many(8))
    assert.equal(t.names().includes('f1.md'), false)
    assert.equal(t.sec.reveal('f1.md'), true)
    assert.equal(t.names().includes('f1.md'), true)
    assert.equal(t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === 'f1.md')!.scrolled.length, 1)
    assert.equal(t.sec.reveal('nao-tem.md'), false)
    const shut = section({ folded: true })
    shut.sec.update(many(2))
    shut.sec.reveal('f1.md')
    assert.equal(shut.state.toggles, 1)
  })

  test('a file attached opens the shut section and its row is brought into view', async () => {
    const t = section({ folded: true })
    t.sec.update([att('velho.md', 1)])
    await t.sec.attachPaths(['/tmp/novo.txt'])
    assert.equal(t.state.toggles, 1)
    t.sec.update([att('velho.md', 1), att('novo.txt', 14)])
    const row = t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === 'novo.txt')!
    assert.deepEqual(row.scrolled.map((o) => o.block), ['nearest'])
    assert.equal(t.names()[0], 'novo.txt')
  })

  test('the clicks on a name, with a preview: click peeks, Ctrl opens in a tab, Ctrl+Alt peeks, Ctrl+Shift views, the middle button goes outside', async () => {
    const t = section()
    t.sec.update([att('r.md', 12)])
    const b = t.btn('r.md')
    for (const init of [mouse(), mouse({ ctrlKey: true }), mouse({ ctrlKey: true, altKey: true }), mouse({ ctrlKey: true, shiftKey: true })]) { b.fire('click', init); await flush() }
    b.fire('auxclick', mouse({ button: 1 }))
    await flush()
    assert.deepEqual(t.opened.map((o) => o.how), ['peek', 'open', 'peek', 'view', 'external'])
    assert.ok(t.opened.every((o) => o.path === '/anexos/r.md'))
    const none = b.fire('click', mouse({ shiftKey: true }))
    await flush()
    assert.equal(t.opened.length, 5, 'a Shift alone is no gesture of ours')
    assert.equal(none.defaultPrevented, false)
  })

  test('Cmd is the link key on a Mac', async () => {
    const t = section({ mac: true })
    t.sec.update([att('r.md', 12)])
    t.btn('r.md').fire('click', mouse({ metaKey: true }))
    await flush()
    assert.equal(t.opened[0]!.how, 'open')
    assert.match(t.btn('r.md').title, /Cmd\+clique: abrir em guia/)
  })

  test('with no preview every gesture asks the app for the plain open (which hands it to the system and refuses what would run)', async () => {
    const t = section()
    t.sec.update([att('dados.xlsx', 12)])
    const b = t.btn('dados.xlsx')
    b.fire('click', mouse()); await flush()
    b.fire('click', mouse({ ctrlKey: true, shiftKey: true })); await flush()
    b.fire('auxclick', mouse({ button: 1 })); await flush()
    assert.deepEqual(t.opened.map((o) => o.how), ['open', 'open', 'open'])
    assert.equal(b.title, 'dados.xlsx · 2 KB\nSem prévia no tether\nClique: abrir fora do tether')
  })

  test('the tip of a name with a preview: one line per gesture', () => {
    const t = section()
    t.sec.update([att('r.md', 12)])
    assert.deepEqual(t.btn('r.md').title.split('\n').slice(1), ['Clique: espiar', 'Ctrl+clique: abrir em guia', 'Ctrl+Shift+clique: visualizar', 'botão do meio: abrir fora do tether'])
  })

  test('the menu of the attachment: Abrir em guia, Espiar, Visualizar, Abrir fora do tether, Mostrar na pasta do sistema, Tirar da issue (and no discuss or link: they come from outside)', () => {
    const t = section()
    const rows = t.sec.rowsOf('r.md')
    assert.deepEqual(rows.map((r) => (r === 'sep' ? r : r.label)), ['Abrir em guia', 'Espiar', 'Visualizar', 'Abrir fora do tether', 'Mostrar na pasta do sistema', 'Tirar da issue'])
    assert.deepEqual(rows.map((r) => (r === 'sep' ? '' : r.hint ?? '')), ['Ctrl+clique', 'Clique', 'Ctrl+Shift+clique', 'botão do meio', '', ''])
    const zip = t.sec.rowsOf('a.zip')
    assert.deepEqual(zip.map((r) => (r === 'sep' ? r : r.label)), ['Abrir fora do tether', 'Mostrar na pasta do sistema', 'Tirar da issue'])
  })

  test('the menu rows ask the app for their own way', async () => {
    const t = section()
    for (const r of t.sec.rowsOf('r.md').slice(0, 4)) if (r !== 'sep') { r.run(); await flush() }
    assert.deepEqual(t.opened.map((o) => o.how), ['open', 'peek', 'view', 'external'])
  })
})

// ---- the mark and the block of an attachment (the real `Blocks` over the real section; the reader and the editor are fakes) ----

/** What `Blocks` asks of a node and the shared DOM does not have. */
class BNode extends FNode {
  moves = 0
  get parentElement(): FNode | null { return this.parent ?? null }
  prepend(n: FNode): void { this.insertBefore(n, this.nodes[0] ?? null) }
  override remove(): void { if (this.parent) this.moves++; super.remove() }
  override querySelector(s: string): FNode | null { return super.querySelector(s.replace(':scope > ', '')) }
}

function withBlocks(list: IssueAttachment[], texts: Record<string, string> = {}) {
  const born = document.createElement
  document.createElement = ((tag: string) => new BNode(tag)) as never
  after(() => { document.createElement = born })
  const root = new BNode('div')
  const doc = { attachments: list } as unknown as IssueDocument
  const state = { doc, texts, reads: [] as string[], saves: [] as string[], asked: 0, fileIds: [] as (string | undefined)[], code: '', painted: [] as string[], refuse: false, visible: true }
  const editors: { text: string; cursor: number; focused: number; live: boolean; options: EditorOptions }[] = []
  const slot = new EditorSlot()
  const blocks = new Blocks({
    issue: 'i1', root: root as never, doc: () => state.doc, slot, say: () => {}, visible: () => state.visible, attachImages: async () => [],
    client: {
      block: async (_i, item) => { state.reads.push(item); return state.texts[item] ?? '' },
      setBlock: async (_i, item, text, fileId) => { state.asked++; state.fileIds.push(fileId); if (state.code) throw Object.assign(new Error('recusado'), { code: state.code }); if (state.refuse) throw new Error('a issue não tem esse anexo'); state.saves.push(`${item}=${text}`); state.texts[item] = text; return { items: [] } as never },
    },
    reader: async () => ({ element: new BNode('iframe') as never, set: (t) => { state.painted.push(t) }, dispose: () => {} }),
    editor: async (_parent, options) => {
      const e = { text: options.text, cursor: 0, focused: 0, live: true, options }
      editors.push(e)
      return { text: () => e.text, cursor: () => e.cursor, insert: () => {}, replace: (t) => { e.text = t }, focus: () => { e.focused++ }, dispose: () => { e.live = false } }
    },
  })
  const t = section({ blocks })
  root.append(t.el)
  /** What the pane does when a reading arrives: the blocks first, then the list. */
  const arrive = (next: IssueAttachment[]): void => { state.doc = { attachments: next } as never; blocks.changed([], state.doc); t.sec.update(next) }
  arrive(list)
  const row = (name: string): FNode => t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === name)!
  const sign = (name: string): FNode | null => row(name).querySelector('.is-bs')
  const blk = (name: string): BNode | undefined => t.el.querySelectorAll('.is-blk').find((b) => b.dataset.block === `file:${name}`) as BNode | undefined
  /** The body as names, an open block as "[name]". */
  const order = (): string[] => t.el.querySelector('.is-fbd')!.children.map((n) => n.dataset.name ?? (n.dataset.block ? `[${n.dataset.block.slice(5)}]` : 'mais'))
  const write = async (name: string, text: string): Promise<void> => { blocks.write(`file:${name}`); await flush(); await flush(); const e = editors.at(-1)!; e.text = text; e.cursor = text.length }
  const gone = (): BNode[] => t.el.querySelectorAll('.is-blk').filter((b) => b.querySelector('.is-blk-gone') !== null) as BNode[]
  return { ...t, blocks, slot, gone, st: state, editors, arrive, row, sign, blk, order, write, fold: () => { t.el.querySelector('.is-fh')!.fire('click', mouse()); t.sec.refold() }, more: () => { t.el.querySelector('.is-at-more')!.fire('click', mouse()) } }
}
const blocked = (a: IssueAttachment, mark?: string): IssueAttachment => ({ ...a, block: true, ...(mark ? { mark } : {}) })

describe('the mark and the block of an attachment on its row', () => {
  test('the mark comes right after the name, as text and never as HTML; without one there is nothing; a new one is drawn', () => {
    const t = section()
    t.sec.update([{ ...att('a.md', 3), mark: 'pronto' }, { ...att('b.md', 2), mark: '<b>x</b>' }, att('c.md', 1)])
    const row = (n: string): FNode => t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === n)!
    assert.deepEqual(row('a.md').children.slice(1, 3).map((c) => c.className), ['is-at-n', 'is-at-m'])
    assert.equal(row('a.md').querySelector('.is-at-m')!.textContent, 'pronto')
    // The row says it carries a mark: issues.css wraps it earlier than the others.
    assert.deepEqual(['a.md', 'c.md'].map((n) => row(n).classList.contains('has-m')), [true, false])
    assert.equal(row('b.md').querySelector('.is-at-m')!.textContent, '<b>x</b>')
    assert.equal(row('b.md').querySelector('.is-at-m')!.children.length, 0)
    assert.equal(row('c.md').querySelectorAll('.is-at-m').length, 0)
    t.sec.update([att('a.md', 3), { ...att('c.md', 1), mark: 'novo' }])
    assert.equal(row('a.md').querySelectorAll('.is-at-m').length, 0)
    assert.equal(row('c.md').querySelector('.is-at-m')!.textContent, 'novo')
  })

  test('the sign is there only with a block; it opens the text under the row and closes it', async () => {
    const t = withBlocks([blocked(att('a.md', 3)), att('b.md', 2)], { 'file:a.md': 'corpo' })
    assert.equal(t.sign('b.md') === null, true)
    assert.equal(t.sign('a.md')!.title, 'Abrir o trecho')
    t.sign('a.md')!.fire('click', mouse()); await flush()
    assert.deepEqual(t.order(), ['a.md', '[a.md]', 'b.md'])
    assert.deepEqual([t.sign('a.md')!.title, t.sign('a.md')!.getAttribute('aria-expanded')], ['Recolher o trecho', 'true'])
    assert.deepEqual([t.st.reads, t.st.painted], [['file:a.md'], ['corpo']])
    assert.equal(t.opened.length, 0, 'the sign is not a click on the name')
    t.sign('a.md')!.fire('click', mouse()); await flush()
    assert.deepEqual(t.order(), ['a.md', 'b.md'])
    t.arrive([att('a.md', 3), att('b.md', 2)])
    assert.equal(t.sign('a.md') === null, true, 'the block was taken out: so is the sign')
  })

  test('the chevron opens the text and the name opens the file; without a block it is no button; it follows the sign, the menu and the item', async () => {
    const t = withBlocks([blocked(att('a.md', 3)), att('b.md', 2)], { 'file:a.md': 'corpo' })
    const cell = (n: string): FNode => t.row(n).children[0]!
    assert.deepEqual([cell('a.md').tag, cell('b.md').tag, cell('b.md').querySelectorAll('.is-car').length], ['button', 'span', 0])
    assert.ok(['a.md', 'b.md'].every((n) => cell(n).className === 'is-atc' && 'line' in cell(n).dataset))
    assert.deepEqual([cell('a.md').getAttribute('aria-label'), cell('a.md').getAttribute('aria-expanded')], ['Trecho de a.md', 'false'])
    cell('a.md').fire('click', mouse()); await flush()
    assert.deepEqual([t.order(), cell('a.md').getAttribute('aria-expanded'), t.sign('a.md')!.getAttribute('aria-expanded'), t.opened.length], [['a.md', '[a.md]', 'b.md'], 'true', 'true', 0])
    t.sign('a.md')!.fire('click', mouse()); await flush()
    assert.deepEqual([t.order(), cell('a.md').getAttribute('aria-expanded')], [['a.md', 'b.md'], 'false'])
    t.arrive([att('a.md', 3), blocked(att('b.md', 2))])
    assert.deepEqual([cell('a.md').tag, cell('b.md').tag], ['span', 'button'])
  })

  test('closing by the chevron saves what is being written; what is refused stays open with its text', async () => {
    const t = withBlocks([blocked(att('a.md', 3))], { 'file:a.md': 'corpo' })
    const press = async (): Promise<void> => { t.row('a.md').children[0]!.fire('click', mouse()); await flush(); await flush() }
    const open = (): string | null => t.row('a.md').children[0]!.getAttribute('aria-expanded')
    await t.write('a.md', 'meu')
    t.st.refuse = true
    await press()
    assert.deepEqual([open(), t.blk('a.md') !== undefined, t.editors[0]!.live, t.editors[0]!.text], ['true', true, true, 'meu'])
    t.st.refuse = false
    await press()
    assert.deepEqual([open(), t.blk('a.md') === undefined, t.st.saves], ['false', true, ['file:a.md=meu']])
  })

  test('all at once: each text comes when its row is seen, and folding closes them; the folded section says the names', async () => {
    const eyes: { tell: (e: object[]) => void; rows: Set<unknown> }[] = []
    const had = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
    after(() => { Object.assign(globalThis, { IntersectionObserver: had }) })
    Object.assign(globalThis, { IntersectionObserver: class {
      readonly me: (typeof eyes)[number]
      constructor(tell: (e: object[]) => void) { this.me = { tell, rows: new Set() }; eyes.push(this.me) }
      observe(e: unknown): void { this.me.rows.add(e) }
      unobserve(e: unknown): void { this.me.rows.delete(e) }
      disconnect(): void { this.me.rows.clear() }
    } })
    const t = withBlocks([blocked(att('a.md', 3)), blocked(att('b.md', 2)), att('c.md', 1)], { 'file:a.md': 'A', 'file:b.md': 'B' })
    const all = t.el.querySelector('.is-all')!
    assert.deepEqual([t.sec.hasFolds(), t.sec.anyOpen(), all.title], [true, false, 'Expandir tudo em Anexos'])
    all.fire('click', mouse())
    assert.deepEqual([t.sec.anyOpen(), t.blocks.open, all.title], [true, [], 'Recolher tudo em Anexos'])
    eyes.at(-1)!.tell([{ isIntersecting: true, target: t.row('b.md') }]); await flush()
    assert.deepEqual(t.order(), ['a.md', 'b.md', '[b.md]', 'c.md'])
    all.fire('click', mouse()); await flush()
    assert.deepEqual([t.sec.anyOpen(), t.blocks.open, eyes.at(-1)!.rows.size], [false, [], 0])
    t.fold()
    assert.deepEqual([t.el.querySelector('.is-sl')!.hidden, t.el.querySelector('.is-sl')!.textContent, all.disabled], [false, 'a.md, b.md, c.md', true])
  })

  test('the sign slot is the strip\'s first place on every row: with a block the sign fills it, without one the row has no sign and no has-blk, so the css keeps the slot', () => {
    const t = withBlocks([blocked(att('a.md', 3)), att('b.md', 2)])
    const strip = (n: string): FNode => t.row(n).children[t.row(n).children.length - 1]!
    assert.equal(strip('a.md').children[0]!.className.includes('is-bs'), true)
    assert.equal(t.row('a.md').className.includes('has-blk'), true)
    assert.equal(strip('b.md').querySelectorAll('.is-bs').length, 0)
    assert.equal(t.row('b.md').className.includes('has-blk'), false)
    for (const n of ['a.md', 'b.md']) assert.equal(t.row(n).children[t.row(n).children.length - 2]!.className, 'is-at-by')
  })

  test('the menu has the rows of the block that an item has, in a block of their own; a first text is written and saved by the key of the file', async () => {
    const t = withBlocks([att('a.md', 3)])
    const labels = (): string[] => t.sec.rowsOf('a.md').map((r) => (r === 'sep' ? '|' : r.label))
    assert.deepEqual(labels().slice(-3), ['Tirar da issue', '|', 'Escrever um trecho'])
    assert.ok(widestBlock(t.sec.rowsOf('a.md')) <= MAX_LOOSE)
    await t.write('a.md', 'novo')
    assert.equal(t.blocks.editing, 'file:a.md')
    t.editors[0]!.options.onBlur(); await flush()
    assert.deepEqual(t.st.saves, ['file:a.md=novo'])
    t.arrive([blocked(att('a.md', 3))])
    assert.equal(t.row('a.md').querySelectorAll('.is-bs').length, 1)
    assert.deepEqual(labels().slice(-3), ['|', 'Recolher o trecho', 'Editar o trecho'])
    await t.blocks.close('file:a.md')
    assert.deepEqual(labels().slice(-2), ['Abrir o trecho', 'Editar o trecho'])
  })

  test('the list redraws around a block being written: another file, a new mark, hour and author, a new order; the block never moves', async () => {
    const t = withBlocks([blocked(att('a.md', 5)), blocked(att('b.md', 4)), att('c.md', 3)], { 'file:a.md': 'A', 'file:b.md': 'B' })
    t.blocks.show('file:a.md'); await flush()
    await t.write('b.md', 'B, pela metade')
    const el = t.blk('b.md')!
    const moves = el.moves
    t.arrive([att('novo.md', 9), blocked(att('a.md', 5)), blocked(att('b.md', 4), 'pronto'), att('c.md', 3)])
    assert.deepEqual(t.order(), ['novo.md', 'a.md', '[a.md]', 'b.md', '[b.md]', 'c.md'])
    assert.equal(t.row('b.md').querySelector('.is-at-m')!.textContent, 'pronto')
    t.arrive([blocked(att('b.md', 11, 'ana'), 'pronto'), att('novo.md', 9), att('c.md', 8), blocked(att('a.md', 5))])
    assert.deepEqual(t.order(), ['b.md', '[b.md]', 'novo.md', 'c.md', 'a.md', '[a.md]'])
    t.arrive([att('c.md', 12), blocked(att('a.md', 11)), blocked(att('b.md', 10))])
    assert.deepEqual(t.order(), ['c.md', 'a.md', '[a.md]', 'b.md', '[b.md]'])
    assert.equal(t.blk('b.md') === el && el.moves === moves, true, 'the same element, never taken out of the page')
    assert.equal(t.row('b.md').querySelectorAll('.is-bs').length, 1)
    assert.deepEqual([t.editors.length, t.editors[0]!.live, t.editors[0]!.text, t.editors[0]!.cursor, t.editors[0]!.focused], [1, true, 'B, pela metade', 14, 1])
  })

  test('folding the section, "mais N" and "Só os mais recentes" keep the row whose block is open, with what is being written', async () => {
    const t = withBlocks(many(9).map((a) => (a.name === 'f1.md' ? blocked(a) : a)), { 'file:f1.md': 'um' })
    t.more()
    await t.write('f1.md', 'um, pela metade')
    const el = t.blk('f1.md')!
    const moves = el.moves
    t.more()
    assert.deepEqual(t.order(), ['f9.md', 'f8.md', 'f7.md', 'f6.md', 'f5.md', 'f1.md', '[f1.md]', 'mais'])
    assert.equal(t.el.querySelector('.is-at-more')!.textContent, 'mais 3')
    t.fold()
    assert.equal(t.el.querySelector('.is-fbd')!.hidden, true)
    assert.deepEqual(t.order(), ['f1.md', '[f1.md]'])
    t.fold()
    assert.equal(t.el.querySelector('.is-fbd')!.hidden, false)
    assert.deepEqual(t.order(), ['f9.md', 'f8.md', 'f7.md', 'f6.md', 'f5.md', 'f1.md', '[f1.md]', 'mais'])
    assert.deepEqual([el.moves === moves, t.editors.length, t.editors[0]!.live, t.editors[0]!.text], [true, 1, true, 'um, pela metade'])
    await t.blocks.close('file:f1.md')
    assert.deepEqual(t.st.saves, ['file:f1.md=um, pela metade'])
  })

  test('the file is taken out: a block in reading closes; the one being written stays where it was, untouched, with the words over it and "Fechar"', async () => {
    const t = withBlocks([blocked(att('a.md', 5)), blocked(att('b.md', 4)), att('c.md', 3)], { 'file:a.md': 'A', 'file:b.md': 'B' })
    t.blocks.show('file:a.md'); await flush()
    await t.write('b.md', 'B, pela metade')
    const el = t.blk('b.md')!
    const moves = el.moves
    t.arrive([blocked(att('a.md', 5)), att('c.md', 3)])
    assert.deepEqual(t.order(), ['a.md', '[a.md]', '[b.md]', 'c.md'])
    assert.equal(el.querySelector('.is-blk-gone-t')!.textContent, 'b.md foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.')
    assert.equal(el.querySelector('.is-blk-shut')!.textContent, 'Fechar')
    t.arrive([att('novo.md', 9), att('c.md', 3)])
    assert.deepEqual(t.order(), ['novo.md', '[b.md]', 'c.md'], 'the reading of a.md closed with its file')
    t.fold(); t.fold()
    assert.deepEqual(t.order(), ['novo.md', '[b.md]', 'c.md'])
    assert.equal(t.blk('b.md') === el && el.moves === moves, true, 'the same element, never taken out of the page')
    assert.deepEqual([t.editors.length, t.editors[0]!.live, t.editors[0]!.text, t.editors[0]!.cursor, t.editors[0]!.focused], [1, true, 'B, pela metade', 14, 1])
  })

  test('the last file is taken out: the section stays while there is the text, and goes with "Fechar"; a name is text, never HTML', async () => {
    const name = '<b>x</b>.md'
    const t = withBlocks([blocked(att(name, 5))], { [`file:${name}`]: 'A' })
    await t.write(name, 'meu')
    t.arrive([])
    assert.equal(t.el.hidden, false)
    assert.deepEqual(t.order(), [`[${name}]`])
    assert.equal(t.gone()[0]!.querySelector('.is-blk-gone-t')!.children.length, 0)
    t.gone()[0]!.querySelector('.is-blk-shut')!.fire('click', mouse()); await flush()
    assert.deepEqual([t.order(), t.el.hidden, t.editors[0]!.live, t.blocks.editing, t.st.asked], [[], true, false, undefined, 0])
  })

  test('no setBlock once the file is out: not by the clock of typing (one already ticking too), leaving the field, folding, hiding, "Fechar" or the tab going', async (c) => {
    c.mock.timers.enable({ apis: ['setTimeout'] })
    const tick = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }
    const t = withBlocks([blocked(att('a.md', 5)), blocked(att('b.md', 4))], { 'file:a.md': 'A', 'file:b.md': 'B' })
    const start = async (n: string): Promise<(typeof t.editors)[number]> => { t.blocks.write(`file:${n}`); await tick(); const e = t.editors.at(-1)!; e.text = 'meu'; e.options.onChange(); return e }
    const a = await start('a.md')
    t.arrive([blocked(att('b.md', 4))])
    c.mock.timers.tick(5000); await tick()
    a.options.onChange(); c.mock.timers.tick(5000); await tick()
    a.options.onBlur(); await tick()
    t.blocks.setVisible(false); t.blocks.setVisible(true)
    await t.blocks.settle()
    assert.deepEqual([t.st.asked, a.live, a.text], [0, true, 'meu'])
    t.gone()[0]!.querySelector('.is-blk-shut')!.fire('click', mouse()); await tick()
    assert.deepEqual([t.st.asked, a.live], [0, false])
    const b = await start('b.md')
    t.arrive([])
    t.blocks.dispose(); await tick()
    c.mock.timers.tick(5000); await tick()
    assert.deepEqual([t.st.asked, b.live], [0, false])
  })

  test('the same name, another file (an identical copy: same size, time and author): it has its own row, sign and block, beside the text left behind', async () => {
    const first = { ...blocked(att('a.md', 5, 'ana')), id: 'um' }
    const t = withBlocks([att('z.md', 8), first], { 'file:a.md': 'A' })
    await t.write('a.md', 'meu')
    t.st.texts['file:a.md'] = 'do novo'
    t.arrive([att('z.md', 8), { ...first, id: 'dois' }])
    assert.deepEqual(t.names(), ['z.md', 'a.md'])
    assert.deepEqual(t.order(), ['z.md', '[a.md]', 'a.md'])
    assert.equal(t.sign('a.md')!.getAttribute('aria-expanded'), 'false')
    assert.deepEqual(t.blocks.open, [])
    await t.write('a.md', 'do novo, mais')
    assert.deepEqual(t.order(), ['z.md', '[a.md]', 'a.md', '[a.md]'])
    assert.deepEqual(t.editors.map((e) => [e.live, e.text]), [[true, 'meu'], [true, 'do novo, mais']])
    t.editors[0]!.options.onBlur(); t.editors[1]!.options.onBlur(); await flush()
    assert.deepEqual([t.st.saves, t.st.fileIds], [['file:a.md=do novo, mais'], ['dois']])
    // Closing the old one does not take the window's editor from the new one.
    t.gone()[0]!.querySelector('.is-blk-shut')!.fire('click', mouse()); await flush()
    assert.deepEqual([t.order(), t.editors.map((e) => e.live), t.slot.holder], [['z.md', 'a.md', '[a.md]'], [false, true], 'i1|file:a.md'])
  })

  test('an id that came or went is another file; with none on either side the name holds, whatever the size and the time', async () => {
    const base = blocked(att('a.md', 5))
    for (const [was, is, other] of [[undefined, 'x', true], ['x', undefined, true], ['x', 'x', false], [undefined, undefined, false]] as const) {
      const of = (id: string | undefined, more: object = {}): IssueAttachment => ({ ...base, ...(id === undefined ? {} : { id }), ...more })
      const t = withBlocks([of(was)], { 'file:a.md': 'A' })
      await t.write('a.md', 'meu')
      t.arrive([of(is, { size: 9, at: '2026-12-14T11:00:00' })])
      assert.deepEqual([t.gone().length, t.blocks.open.length], other ? [1, 0] : [0, 1], `${was} -> ${is}`)
    }
  })

  test('a reading on a file that is another one now closes', async () => {
    const t = withBlocks([{ ...blocked(att('a.md', 5)), id: 'um' }], { 'file:a.md': 'A' })
    t.blocks.show('file:a.md'); await flush()
    t.arrive([{ ...blocked(att('a.md', 5)), id: 'dois' }])
    assert.deepEqual([t.order(), t.gone().length], [['a.md'], 0])
  })

  test('the daemon refuses the write before the list says it: the text is left behind at once, and no more is sent', async () => {
    for (const code of ['other-file', 'no-attachment']) {
      const t = withBlocks([{ ...blocked(att('a.md', 5)), id: 'um' }], { 'file:a.md': 'A' })
      await t.write('a.md', 'meu')
      t.st.code = code
      t.editors[0]!.options.onBlur(); await flush()
      assert.deepEqual([t.gone().length, t.editors[0]!.live, t.editors[0]!.text, t.st.fileIds], [1, true, 'meu', ['um']])
      assert.equal(t.gone()[0]!.querySelector('.is-blk-note')!.hidden, true)
      t.editors[0]!.text = 'meu, mais'
      t.editors[0]!.options.onBlur(); await t.blocks.settle()
      t.arrive([])
      assert.deepEqual([t.st.asked, t.gone().length, t.editors[0]!.live], [1, 1, true])
    }
  })

  test('any other refusal says why and keeps the block tied to its file', async () => {
    const t = withBlocks([blocked(att('a.md', 5))], { 'file:a.md': 'A' })
    await t.write('a.md', 'meu')
    t.st.refuse = true
    t.editors[0]!.options.onBlur(); await flush()
    assert.deepEqual([t.gone().length, t.blocks.open, t.blk('a.md')!.querySelector('.is-blk-note')!.hidden], [0, ['file:a.md'], false])
  })

  test('someone else writes the block: in reading it is read again, painted only when it differs; in writing it is read for the editor, which keeps her text and stops saving by itself; out of sight it waits', async () => {
    const list = (): IssueAttachment[] => [blocked(att('a.md', 3))]
    const t = withBlocks(list(), { 'file:a.md': 'um' })
    t.blocks.show('file:a.md'); await flush()
    t.arrive(list()); await flush()
    assert.deepEqual([t.st.reads.length, t.st.painted], [2, ['um']], 'the same text is not painted again')
    t.st.texts['file:a.md'] = 'dois'
    t.arrive(list()); await flush()
    assert.deepEqual(t.st.painted, ['um', 'dois'])
    t.blocks.changed(['p1'], t.st.doc); await flush()
    assert.equal(t.st.reads.length, 3, 'a change with the same list of files asks for nothing')
    t.st.visible = false
    t.st.texts['file:a.md'] = 'três'
    t.arrive(list()); await flush()
    assert.equal(t.st.reads.length, 3)
    t.st.visible = true
    t.blocks.setVisible(true); await flush()
    assert.equal(t.st.painted.at(-1), 'três')
    await t.write('a.md', 'três, meu')
    t.st.texts['file:a.md'] = 'de outro'
    t.arrive(list()); await flush()
    assert.deepEqual([t.st.reads.length, t.editors[0]!.text], [5, 'três, meu'])
    assert.equal(t.blk('a.md')!.querySelector('.is-taken')?.querySelector('.is-tl')?.textContent, 'Alguém mudou o trecho enquanto você escrevia.')
  })

  test('a name with quotes, brackets, a backslash or an accent opens its own row and no other', async () => {
    const names = ['a"] .x[b="é.md', 'a\\b.md', "ç'].md", 'a.md']
    const t = withBlocks(names.map((n, i) => blocked(att(n, 9 - i))), Object.fromEntries(names.map((n) => [`file:${n}`, n])))
    for (const n of names) { t.sign(n)!.fire('click', mouse()); await flush() }
    assert.deepEqual(t.order(), names.flatMap((n) => [n, `[${n}]`]))
    assert.deepEqual(t.st.painted, names)
    await t.blocks.close(`file:${names[0]}`)
    assert.deepEqual(names.map((n) => t.sign(n)!.getAttribute('aria-expanded')), ['false', 'true', 'true', 'true'])
  })
})

describe('the veil over the tab while files are dragged', () => {
  const files = (): object => ({ dataTransfer: { types: ['Files'], files: [{ name: 'a.txt' }] }, stopPropagation: () => {} })
  const text = (): object => ({ dataTransfer: { types: ['text/plain'], files: [] }, stopPropagation: () => {} })

  test('it comes on at the first dragenter, stays while a child is crossed, goes at the last leave, on drop and on giving up', () => {
    const pane = new FNode('div')
    const child = new FNode('div'); pane.append(child)
    const got: string[] = []
    const stop = trackFileDrag(pane as never, 'is-dropping', (f) => { got.push(...f.map((x) => x.name)) })
    pane.fire('dragenter', files())
    assert.equal(pane.classList.contains('is-dropping'), true)
    child.fire('dragenter', files())
    pane.fire('dragleave', files())
    assert.equal(pane.classList.contains('is-dropping'), true, 'leaving to a child does not take it away')
    child.fire('dragleave', files())
    assert.equal(pane.classList.contains('is-dropping'), false, 'leaving the tab does')
    pane.fire('dragenter', files())
    const d = child.fire('drop', files())
    assert.equal(pane.classList.contains('is-dropping'), false)
    assert.equal(d.defaultPrevented, true)
    assert.deepEqual(got, ['a.txt'])
    pane.fire('dragenter', files())
    pane.fire('dragleave', files())
    assert.equal(pane.classList.contains('is-dropping'), false, 'giving the drag up')
    stop()
  })

  test('a drag with no file (text, a tab) changes nothing; after a drop a stray leave does not leave it stuck', () => {
    const pane = new FNode('div')
    const stop = trackFileDrag(pane as never, 'is-dropping', () => {})
    const e = pane.fire('dragenter', text())
    assert.equal(pane.classList.contains('is-dropping'), false)
    assert.equal(e.defaultPrevented, false)
    pane.fire('dragenter', files()); pane.fire('drop', files()); pane.fire('dragleave', files())
    pane.fire('dragenter', files())
    assert.equal(pane.classList.contains('is-dropping'), true)
    pane.fire('dragleave', files())
    assert.equal(pane.classList.contains('is-dropping'), false)
    stop()
    assert.deepEqual(pane.listening, {})
  })
})

describe('the attachments section: news', () => {
  const ids = (...names: string[]): Set<string> => new Set(names.map((n) => `file:${n}`))
  const row = (t: ReturnType<typeof section>, name: string): FNode => t.el.querySelectorAll('.is-at').find((r) => r.dataset.name === name)!

  test('a row with news rings; one that gains it later flashes once, and the flash ends by itself', () => {
    const t = section()
    t.sec.update([att('a.md', 12, 'ana'), att('b.md', 13, 'ana')])
    assert.equal(t.sec.setNews(ids('a.md')), true)
    t.sec.refold()
    assert.ok(row(t, 'a.md').classList.contains('news'))
    assert.equal(row(t, 'a.md').classList.contains('flash'), false, 'the first news is the baseline: no flash')
    assert.equal(t.sec.setNews(ids('a.md', 'b.md')), true)
    t.sec.refold()
    assert.ok(row(t, 'b.md').classList.contains('news') && row(t, 'b.md').classList.contains('flash'))
    assert.equal(row(t, 'a.md').classList.contains('flash'), false)
    // Seen in the same flush: the ring goes, the flash stays until its animation ends.
    t.sec.setNews(ids('a.md'))
    t.sec.refold()
    assert.equal(row(t, 'b.md').classList.contains('news'), false)
    row(t, 'b.md').fire('animationend', { animationName: 'is-flash' })
    t.sec.refold()
    assert.equal(row(t, 'b.md').classList.contains('flash'), false)
  })

  test('news that came before the list that has the file (tab behind) flashes once when drawn, even if seen in the same flush', () => {
    const t = section()
    t.sec.update([att('a.md', 12, 'ana')])
    t.sec.setNews(ids())
    t.sec.setNews(ids('b.md'))
    t.sec.update([att('a.md', 12, 'ana'), att('b.md', 13, 'ana')])
    assert.ok(row(t, 'b.md').classList.contains('flash'))
    t.sec.setNews(ids())
    t.sec.refold()
    assert.equal(row(t, 'b.md').classList.contains('news'), false)
  })

  test('a ringed row that changed again flashes again, even when its line reads the same', () => {
    const t = section()
    t.sec.update([att('a.md', 12, 'ana')])
    t.sec.setNews(ids('a.md'))
    t.sec.refold()
    assert.equal(t.sec.setNews(ids('a.md'), ids('a.md')), true)
    t.sec.refold()
    assert.ok(row(t, 'a.md').classList.contains('news') && row(t, 'a.md').classList.contains('flash'))
    row(t, 'a.md').fire('animationend', { animationName: 'is-flash' })
    assert.equal(t.sec.setNews(ids('a.md'), new Set()), false)
    t.sec.refold()
    assert.equal(row(t, 'a.md').classList.contains('flash'), false)
  })

  test('folded, the head says the news; on show the ids are the rows drawn', () => {
    const t = section({ folded: true })
    t.sec.update([att('a.md', 12, 'ana'), att('b.md', 13, 'ana')])
    t.sec.setNews(ids('a.md', 'b.md'))
    t.sec.refold()
    assert.equal(t.el.querySelector('.is-news')!.textContent, '2 novidades')
    assert.deepEqual(t.sec.shown(), [])
    t.state.folded = false
    t.sec.refold()
    assert.equal(t.el.querySelector('.is-news') ?? undefined, undefined)
    assert.deepEqual(t.sec.shown().sort(), ['file:a.md', 'file:b.md'])
  })
})
