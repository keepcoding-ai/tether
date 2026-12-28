// `channels attachment`: the content of a file of a line, for beings through the registry of functions and `run`, over a real
// DoorHost, the extension's own `activate` and a real folder. Bia and Caio are in the channel; Davi is isolated and outside.
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { activate, channelsReady } from '../../extensions/channels/daemon.ts'
import type { Channels } from '../../extensions/channels/daemon/fanout.ts'
import { BYTES_PAGE_MAX, IMAGE_MAX_BYTES, imageTypeOf, readLineFile, TEXT_PAGE_CHARS } from '../../extensions/channels/daemon/read-file.ts'
import { USER, type LineFile } from '../../extensions/channels/rules.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { toolResultOf } from '../../src/daemon/door/mcp.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 0xab)])
const B64 = PNG.toString('base64')
interface Person { id: string; name: string }

describe('channels attachment', () => {
  const own = new DisposableStore()
  const logs: string[] = []
  let home: string, src: string, door: DoorHost, ch: Channels, id: string
  let ana: Person, bia: Person, caio: Person, davi: Person

  before(async () => {
    home = tempHome()
    src = join(home, 'src')
    mkdirSync(src)
    door = new DoorHost({ log: (m) => { logs.push(m) }, ask: true, beings: true })
    const pane = { slotId: 's1', kind: 'claude', name: 's1', cwd: home, status: 'running' } as SlotState
    door.attach({
      home, stateOf: (s: string) => (s === 's1' ? pane : undefined), list: () => [pane], meta: () => undefined, saveMeta: async () => {}, isAlive: () => false, paintedAt: () => 0,
      readScreen: () => ({ data: '', cols: 80, rows: 24, start: 0, end: 0, reset: false }), write: () => {}, start: async () => {},
      forget: async () => {}, seen: () => {}, signal: () => {}, broadcastState: () => {}, broadcast: () => {},
    } as unknown as SlotPort)
    const { registry } = door.beings!
    await registry.ready
    const api = {
      ...door.apiFor('channels', own), id: 'channels', home, log: (m: string) => { logs.push(m) },
      agents: { get: () => undefined, nameOf: (x: string) => x }, profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: () => undefined }, extensions: { isActive: () => false }, io: fsIo,
      context: { get: () => undefined, onDidChange: () => ({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }), onStarted: (l: () => void) => { l(); return { dispose() {} } },
    } as unknown as TetherDaemon
    for (const d of activate(api)) own.add(d)
    ch = await channelsReady()!
    const register = async (name: string): Promise<Person> => (await registry.add(name)).being
    ana = await register('Ana')
    await registry.setReach(ana.id, { desks: 'all', house: 'yes' })
    bia = await register('Bia'); caio = await register('Caio'); davi = await register('Davi')
    assert.ok((await ch.create(USER, { name: 'fotos' })).ok)
    id = ch.store.findOpen('fotos')!.id
    for (const p of [bia, caio]) assert.ok((await ch.join(USER, id, p.id)).ok)
  })
  after(async () => {
    own.dispose()
    await door.closing()
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  /** The person says a line with these files; its number and the paths of the copies. */
  const say = async (files: Record<string, string | Buffer>): Promise<{ seq: number; paths: string[] }> => {
    const sources = Object.entries(files).map(([name, content]) => { const path = join(src, name); writeFileSync(path, content); return { path } })
    const r = await ch.say(USER, id, { body: 'veja', files: sources })
    assert.ok(r.ok, JSON.stringify(r))
    return { seq: r.line.seq, paths: r.line.files!.map((f) => f.path) }
  }
  const run = (who: Person, input: Record<string, unknown>, fn = 'channels.attachment'): Promise<any> =>
    callFunctionTool(door.functions, beingFunctionCaller(who), 'run', { id: fn, input })
  const code = async (who: Person, input: Record<string, unknown>): Promise<string> => {
    const r = await run(who, input)
    assert.equal(r.isError, true, JSON.stringify(r))
    return r.structuredContent.code
  }
  const pane = async (via: 'mcp' | 'cli', args: Record<string, unknown>) =>
    door.verbs.run(door.verbs.find('channels', 'attachment')!, { slotId: 's1', state: door.apiFor('t', own).slots.get('s1')!, via, proven: true }, args)

  test('a member sees an image, by its bytes and not its name, and the base64 is only in the image block', async () => {
    const { seq } = await say({ 'foto.txt': PNG, 'falsa.png': 'só texto' })
    const r = await run(bia, { canal: 'fotos', seq, file: 1 })
    assert.deepEqual(r.content[1], { type: 'image', data: B64, mimeType: 'image/png' })
    assert.equal(r.content.length, 2)
    assert.ok(!JSON.stringify(r.structuredContent).includes(B64.slice(0, 40)) && !r.content[0].text.includes(B64.slice(0, 40)))
    assert.deepEqual(r.structuredContent.output.data.file, { n: 1, name: 'foto.txt', size: PNG.length, type: 'image/png' })
    assert.match(r.structuredContent.output.text, /^foto\.txt \(308 bytes, image\/png\)$/)
    assert.ok(!logs.some((l) => l.includes(B64.slice(0, 40))))
    const fake = await run(bia, { canal: 'fotos', seq, file: 'falsa.png' })
    assert.equal(fake.content.length, 1)
    assert.match(fake.structuredContent.output.text, /text\/plain.*\n\nsó texto$/)
  })

  test('a text comes in pages that split no character and add up to the whole', async () => {
    const whole = `\ufeffa${'😀é'.repeat(40_000)}fim`
    const { seq } = await say({ 'longo.md': whole })
    let got = '', from: number | undefined, pages = 0
    do {
      const { data, text } = (await run(caio, { canal: 'fotos', seq, ...(from !== undefined ? { from } : {}) })).structuredContent.output
      const page = text.slice(text.indexOf('\n\n') + 2) as string
      assert.ok(page.length <= TEXT_PAGE_CHARS && page.isWellFormed())
      assert.equal(data.cut, data.next !== undefined)
      assert.equal(data.content, undefined, 'the data does not repeat the text')
      got += page; from = data.next; pages++
    } while (from !== undefined)
    assert.equal(pages, 3)
    assert.equal(got, whole.slice(1))
    // Inside the first emoji (after the mark and the `a`): it goes on at the character after it.
    assert.equal((await run(caio, { canal: 'fotos', seq, from: 5 })).structuredContent.output.data.from, 8)
    assert.equal(await code(caio, { canal: 'fotos', seq, from: 9_999_999 }), 'bad-request')
  })

  test('who is outside gets the answer of a channel that does not exist; the person\'s power reads; a closed channel as in read', async () => {
    const { seq } = await say({ 'a.txt': 'oi' })
    for (const canal of ['fotos', id]) {
      const said = async (c: string): Promise<string> => JSON.stringify(await run(davi, { canal: c, seq })).replaceAll(c, 'X')
      assert.match(await said(canal), /unknown-channel/)
      assert.equal(await said(canal), await said(canal === id ? 'c_zzzzzzz' : 'inexistente'))
    }
    assert.match((await run(ana, { canal: 'fotos', seq })).structuredContent.output.text, /oi$/)
    // A line said before one joined is not shown to it, nor are its files.
    assert.ok((await ch.join(USER, id, davi.id)).ok)
    assert.equal(await code(davi, { canal: 'fotos', seq }), 'unknown-line')
    assert.ok((await ch.remove(USER, id, davi.id)).ok)
    assert.equal(await code(davi, { canal: 'fotos', seq }), 'unknown-channel')
    assert.ok((await ch.close(USER, id)).ok)
    try {
      for (const input of [{ canal: 'fotos' }, { canal: 'fotos', closed: true }, { canal: id }]) {
        assert.equal((await run(bia, { ...input, seq })).isError, (await run(bia, input, 'channels.read')).isError, JSON.stringify(input))
      }
    } finally { assert.ok((await ch.reopen(USER, id)).ok) }
  })

  test('which file: by number, by name, the only one; anything else is told, and other kinds give only what they are', async () => {
    const { seq } = await say({ 'x.pdf': '%PDF-1.4\nascii', 'y.bin': Buffer.from([1, 0, 2]), 'z.txt': Buffer.from([0x61, 0xe9, 0x62]) })
    assert.equal(await code(bia, { canal: 'fotos', seq }), 'bad-request')
    assert.equal(await code(bia, { canal: 'fotos', seq, file: 4 }), 'unknown-file')
    assert.equal(await code(bia, { canal: 'fotos', seq, file: 0 }), 'unknown-file')
    assert.equal(await code(bia, { canal: 'fotos', seq, file: '../z.txt' }), 'unknown-file')
    assert.equal(await code(bia, { canal: 'fotos', seq: seq + 50 }), 'unknown-line')
    for (const [file, type] of [['1', 'application/pdf'], ['y.bin', 'application/octet-stream'], [3, 'application/octet-stream']] as const) {
      const out = (await run(bia, { canal: 'fotos', seq, file })).structuredContent.output
      assert.deepEqual([out.data.kind, out.data.file.type], ['other', type])
      assert.match(out.text, /não é entregue/)
    }
    const plain = await ch.say(USER, id, { body: 'sem nada' })
    assert.ok(plain.ok)
    assert.equal(await code(bia, { canal: 'fotos', seq: plain.line.seq }), 'no-files')
  })

  test('with bytes, a being gets any file in pages that add up to it; a pane is refused', async () => {
    const whole = Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(BYTES_PAGE_MAX, 7)])
    const { seq } = await say({ 'cru.pdf': whole })
    const parts: Buffer[] = []
    let from: number | undefined
    do {
      const { data } = (await run(bia, { canal: 'fotos', seq, bytes: true, ...(from !== undefined ? { from } : {}) })).structuredContent.output
      assert.equal(data.kind, 'bytes')
      parts.push(Buffer.from(data.bytes, 'base64')); from = data.next
    } while (from !== undefined)
    assert.deepEqual([parts.length, Buffer.concat(parts).equals(whole)], [2, true])
    assert.equal(await code(bia, { canal: 'fotos', seq, bytes: true, from: whole.length + 1 }), 'bad-request')
    assert.equal((await pane('mcp', { canal: 'fotos', seq, bytes: true })).isError, true)
  })

  test('a missing file and one put in its place by a link are refused', async () => {
    const { seq, paths } = await say({ 'some.txt': 'x', 'troca.txt': 'y' })
    renameSync(paths[0]!, join(src, 'levado.txt'))
    assert.equal(await code(bia, { canal: 'fotos', seq, file: 1 }), 'not-found')
    writeFileSync(join(src, 'fora.txt'), 'de fora')
    renameSync(paths[1]!, join(src, 'velho.txt'))
    linkSync(join(src, 'fora.txt'), paths[1]!)
    assert.equal(await code(bia, { canal: 'fotos', seq, file: 2 }), 'not-in-channel')
  })

  test('the path of the record is not trusted', async () => {
    const dir = join(home, 'channels', 'c_x', 'files'), other = join(home, 'channels', 'c_y', 'files')
    mkdirSync(dir, { recursive: true }); mkdirSync(other, { recursive: true })
    for (const [d, n] of [[dir, 'ok.txt'], [other, 'dela.txt'], [dir, '.env'], [src, 'solto.txt']] as const) writeFileSync(join(d, n), 'conteúdo')
    mkdirSync(join(dir, 'sub')); writeFileSync(join(dir, 'sub', 'in.txt'), 'x')
    symlinkSync(other, join(dir, 'way'), 'junction')
    const read = async (path: string, name = 'ok.txt', from = dir): Promise<string> => {
      const r = await readLineFile(from, { name, path, size: 1, type: 'text/plain' } as LineFile)
      return r.ok ? r.content.kind : r.error
    }
    assert.equal(await read(join(dir, 'ok.txt')), 'text')
    for (const p of [join(other, 'dela.txt'), join(src, 'solto.txt'), join(dir, 'sub', 'in.txt'), join(dir, 'way', 'dela.txt'), `${dir}/../../c_y/files/dela.txt`, '\\\\host\\share\\ok.txt', 'ok.txt']) assert.equal(await read(p), 'outside', p)
    assert.equal(await read(join(dir, 'way')), 'outside')
    assert.equal(await read(join(dir, 'sub')), 'outside')
    assert.equal(await read(join(dir, '.env')), 'secret-file')
    assert.equal(await read(join(dir, 'ok.txt'), 'server.key'), 'secret-file')
    // The channel's own folder of files is a link to another's.
    mkdirSync(join(home, 'channels', 'c_z'))
    symlinkSync(other, join(home, 'channels', 'c_z', 'files'), 'junction')
    const linked = join(home, 'channels', 'c_z', 'files')
    assert.equal(await read(join(linked, 'dela.txt'), 'dela.txt', linked), 'outside')
  })

  test('an image over the ceiling is refused with the ceiling', async () => {
    const { seq } = await say({ 'grande.png': Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]) })
    const r = await run(bia, { canal: 'fotos', seq })
    assert.equal(r.structuredContent.code, 'too-large')
    assert.match(r.structuredContent.message, /limite é 5,0 MB/)
  })

  test('the four images by their first bytes', () => {
    assert.equal(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
    assert.equal(imageTypeOf(Buffer.from('GIF89a..')), 'image/gif')
    assert.equal(imageTypeOf(Buffer.from('RIFF1234WEBPVP8 ')), 'image/webp')
    assert.equal(imageTypeOf(Buffer.from('RIFF1234WAVEfmt ')), undefined)
    assert.equal(imageTypeOf(Buffer.alloc(0)), undefined)
  })

  test('a pane gets the image block as a tool, and no base64 on the command line, where --json has the text', async () => {
    assert.ok((await ch.join(USER, id, 's1')).ok)
    const { seq } = await say({ 'foto.png': PNG, 'nota.txt': 'linha' })
    const tool = toolResultOf(await pane('mcp', { canal: 'fotos', seq, file: 1 }), false) as any
    assert.deepEqual(tool.content.map((c: any) => c.type), ['text', 'text', 'image'])
    assert.equal(tool.content[2].data, B64)
    const line = await pane('cli', { canal: 'fotos', seq: String(seq), file: '1' })
    assert.equal(line.isError, undefined, line.text)
    assert.ok(!JSON.stringify(line).includes(B64.slice(0, 40)))
    assert.equal(((await pane('cli', { canal: 'fotos', seq, file: '2' })).data as any).content, 'linha')
    assert.equal(readFileSync(join(src, 'nota.txt'), 'utf8'), 'linha')
  })
})
