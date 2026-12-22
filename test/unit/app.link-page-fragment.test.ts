// A link to a web page with a `#`: the page opens in the preview on that fragment, from every surface (chat, note, terminal),
// while a code file's `#12` / `:12` still names a line. The real Electron preview is test/e2e's.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ILink, Terminal } from '@xterm/xterm'
import * as address from '../../app/main/local-page/address.ts'
import { TerminalLinkResolver } from '../../app/main/terminal-links-main.ts'
import { findNoteLinks, resolveMarkdownLink } from '../../app/renderer/note-md-links.ts'
import { type LinkTarget, linkTargetOfUrl } from '../../app/shared/links.ts'
import { classifyLink } from '../../app/shared/markdown-links.ts'
import { renderMarkdownSync } from '../../app/shared/markdown-render.ts'
import { previewParams, withPreview } from '../../app/shared/preview.ts'
import { candidateOnDisk, pathCandidates, pathTarget } from '../../app/shared/text-paths.ts'

const PAGE = 'C:\\w\\quadro.html'
const CODE = 'C:\\w\\foo.ts'
/** The main's resolver over a disk that holds the page and the code file only. */
const disk = (): TerminalLinkResolver => new TerminalLinkResolver({
  platform: 'win32',
  gitRoot: async () => undefined,
  stat: async path => {
    if (path !== PAGE && path !== CODE) throw new Error('ENOENT')
    return { isDirectory: () => false }
  },
})
const page = (fragment: string): LinkTarget => ({ kind: 'file', path: PAGE, isDirectory: false, fragment })
const atLine12: LinkTarget = { kind: 'file', path: CODE, isDirectory: false, position: { line: 12 } }

/** Chat (and every linkified text): candidate, then the disk, then the target. */
async function chat(text: string): Promise<LinkTarget[]> {
  const resolver = disk()
  const out: LinkTarget[] = []
  for (const c of pathCandidates(text, 'windows')) {
    const hit = await resolver.resolve(undefined, [candidateOnDisk(c.text)])
    if (hit) out.push(pathTarget(c.text, hit))
  }
  return out
}

/** The loose links of a note's text. */
async function note(text: string): Promise<unknown[]> {
  const resolver = disk()
  const found = await findNoteLinks(text, { baseDir: 'C:\\w', os: 'windows', channels: [], resolve: (dir, written) => resolver.resolve(dir, [written]) })
  return found.map(f => f.ref)
}

/** The terminal's provider over one printed line: what a Ctrl+click on each link opens. */
async function terminal(line: string): Promise<LinkTarget[]> {
  const resolver = disk()
  ;(globalThis as { window?: unknown }).window = { tether: { resolveTerminalLink: (cwd: string, c: string[]) => resolver.resolve(cwd, c) } }
  const { terminalLinkProvider } = await import('../../app/renderer/terminal-links.ts')
  const cols = 120
  const cells = [...line.padEnd(cols)].map(ch => ({ getWidth: () => 1, getChars: () => ch, isBold: () => 0, isInverse: () => 0, isStrikethrough: () => 0, isUnderline: () => 0, isDim: () => 0, isItalic: () => 0 }))
  const row = { isWrapped: false, getCell: (x: number) => cells[x], translateToString: (trim = false, from = 0, to = cols) => { const s = line.padEnd(cols).slice(from, to); return trim ? s.trimEnd() : s } }
  const term = { cols, element: undefined, buffer: { active: { length: 1, getLine: (y: number) => (y === 0 ? row : undefined) } } } as unknown as Terminal
  const opened: LinkTarget[] = []
  const provider = terminalLinkProvider(term, { openingCwd: () => 'C:\\w', open: t => opened.push(t) })
  const links = await new Promise<ILink[]>(done => provider.provideLinks(1, l => done(l ?? [])))
  for (const l of links) l.activate({ ctrlKey: true, metaKey: false } as MouseEvent, l.text)
  return opened
}

describe('chat: a web page with a fragment', () => {
  test('a file: address and a path, a numeric and a named scene', async () => {
    assert.deepEqual(await chat('veja file:///C:/w/quadro.html#16'), [page('16')])
    assert.deepEqual(await chat('veja C:\\w\\quadro.html#cena-2.'), [page('cena-2')])
    assert.deepEqual(await chat('(C:/w/quadro.html#L12)'), [page('L12')])
  })
  test('code keeps its line, and page.html:12 is still a line', async () => {
    assert.deepEqual(await chat('C:\\w\\foo.ts#12'), [atLine12])
    assert.deepEqual(await chat('C:\\w\\foo.ts:12'), [atLine12])
    assert.deepEqual(await chat('C:\\w\\quadro.html:12'), [{ kind: 'file', path: PAGE, isDirectory: false, position: { line: 12 } }])
  })
})

describe('note (pad): a web page with a fragment', () => {
  test('loose paths and file: addresses', async () => {
    assert.deepEqual(await note('abra quadro.html#16'), [page('16')])
    assert.deepEqual(await note('abra ./quadro.html#cena'), [page('cena')])
    assert.deepEqual(await note('abra foo.ts#12'), [atLine12])
    assert.deepEqual(await note('abra foo.ts:12'), [atLine12])
  })
  test('markdown destinations', async () => {
    const resolver = disk()
    ;(globalThis as { window?: unknown }).window = { tether: { resolveTerminalLink: (cwd: string, c: string[]) => resolver.resolve(cwd, c) } }
    assert.deepEqual(await resolveMarkdownLink({ kind: 'path', value: 'quadro.html#16' }, 'C:\\w\\n.md'), page('16'))
    assert.deepEqual(await resolveMarkdownLink({ kind: 'url', value: 'file:///C:/w/quadro.html#16' }, 'C:\\w\\n.md'), { kind: 'file', path: PAGE, fragment: '16' })
  })
})

describe('note (read mode): a web page with a fragment', () => {
  test('relative and file: destinations are classified with the fragment, code with its line', () => {
    assert.deepEqual(classifyLink('quadro.html#16', 'C:\\w'), { kind: 'file', path: PAGE, fragment: '16' })
    assert.deepEqual(classifyLink('file:///C:/w/quadro.html#16', 'C:\\w'), { kind: 'file', path: PAGE, fragment: '16' })
    assert.deepEqual(classifyLink('foo.ts#12', 'C:\\w'), { kind: 'file', path: CODE, line: 12 })
  })
  test('a file: link to a page is rendered as a link, any other file: is not', () => {
    const render = (text: string): string => renderMarkdownSync(text, { noteDir: 'C:\\w' })
    assert.match(render('[q](file:///C:/w/quadro.html#16)'), /href="file:\/\/\/C:\/w\/quadro\.html#16"/)
    assert.doesNotMatch(render('[x](file:///C:/w/run.exe)'), /href=/)
  })
})

describe('terminal: a web page with a fragment', () => {
  test('printed paths', async () => {
    assert.deepEqual(await terminal('saved file:///C:/w/quadro.html#16'), [page('16')])
    assert.deepEqual(await terminal('saved ./quadro.html#cena-2'), [page('cena-2')])
    assert.deepEqual(await terminal('saved foo.ts#12'), [atLine12])
    assert.deepEqual(await terminal('saved foo.ts:12'), [atLine12])
  })
  test('OSC 8 hyperlinks: a local page only', () => {
    assert.deepEqual(linkTargetOfUrl('file:///C:/w/quadro.html#16'), { kind: 'file', path: PAGE, fragment: '16' })
    assert.deepEqual(linkTargetOfUrl('file://server/share/quadro.html'), { kind: 'ignore' })
    assert.deepEqual(linkTargetOfUrl('file:///%5C%5Cserver/quadro.html'), { kind: 'ignore' })
    assert.deepEqual(linkTargetOfUrl('file:///C:/w/foo.ts'), { kind: 'ignore' })
  })
})

describe('the hops to the preview', () => {
  test('the pane params keep the fragment', () => {
    const params = withPreview(undefined, { path: PAGE, kind: 'html', fragment: '16' })
    assert.equal(previewParams(params)?.fragment, '16')
  })
  test('the internal address carries it, already in the form a URL parser keeps', () => {
    const base = 'tether-file://fabc/quadro.html'
    assert.equal(address.withFragment(base, '16'), `${base}#16`)
    assert.equal(address.withFragment(base, undefined), base)
    const odd = address.withFragment(base, 'a b"<ç\'')
    assert.equal(odd, `${base}#a%20b%22%3C%C3%A7%27`)
    assert.equal(new URL(odd).href, odd)
    assert.deepEqual(address.parseAddress(odd, 'fabc'), ['quadro.html'])
  })
})
