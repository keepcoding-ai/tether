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
import type { IssueAttachment } from '../../extensions/issues/schema.ts'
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
    assert.deepEqual((await readdir(join(dir, '.removed'))).sort(), ['relatorio (2).txt', 'relatorio.txt'])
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

function section(opts: { folded?: boolean; mac?: boolean } = {}) {
  const opened: { path: string; how: string }[] = []
  const menus: string[] = []
  const said: (string | undefined)[] = []
  const state = { folded: opts.folded ?? false, toggles: 0 }
  const ports: AttachPorts = {
    issue: 'i1',
    client: { attach: async (_i, w) => ({ name: 'path' in w ? w.path.split('/').pop()! : w.name }) as never, detach: async () => ({}) as never, pathOf: async (_i: string, name?: string) => `/anexos/${name ?? ''}` } as never,
    pickFile: async () => '/tmp/novo.txt', pathOf: () => '', open: (path, how) => { opened.push({ path, how }) },
    mac: opts.mac ?? false, mark: (id, name) => { const e = new FNode('span'); e.className = 'aid-view'; e.dataset.by = id; e.append(new FNode('span')); e.title = name; return e as never }, markKey: (id) => id,
    openFolder: async () => ({ ok: true }), onMenu: (item) => { menus.push(item) },
    strips: { make: () => new FNode('div') as never, tab: () => {}, click: () => false } as never,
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

  test('the menu of the attachment: Espiar, Abrir em guia, Visualizar, Abrir fora do tether, Abrir a pasta, Tirar da issue (and no discuss or link: they come from outside)', () => {
    const t = section()
    const rows = t.sec.rowsOf('r.md')
    assert.deepEqual(rows.map((r) => (r === 'sep' ? r : r.label)), ['Espiar', 'Abrir em guia', 'Visualizar', 'Abrir fora do tether', 'Abrir a pasta', 'Tirar da issue'])
    assert.deepEqual(rows.map((r) => (r === 'sep' ? '' : r.hint ?? '')), ['Clique', 'Ctrl+clique', 'Ctrl+Shift+clique', 'botão do meio', '', ''])
    const zip = t.sec.rowsOf('a.zip')
    assert.deepEqual(zip.map((r) => (r === 'sep' ? r : r.label)), ['Abrir fora do tether', 'Abrir a pasta', 'Tirar da issue'])
  })

  test('the menu rows ask the app for their own way', async () => {
    const t = section()
    for (const r of t.sec.rowsOf('r.md').slice(0, 4)) if (r !== 'sep') { r.run(); await flush() }
    assert.deepEqual(t.opened.map((o) => o.how), ['peek', 'open', 'view', 'external'])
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
