// A PDF opens in the HTML preview's pane (tether#13), never in the system's program: the decision (openFile), the words, and the
// one opening of the request filter it needs, Chromium's PDF viewer, closed to every page that is not itself a PDF.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { decidePdfViewer, decideRequest, folderProblem, pageProblem, type PdfViewerRequest } from '../../app/main/html-preview-policy.ts'
import { newLocalPageId } from '../../app/main/local-page/address.ts'
import { openFile, type OpenFileOptions } from '../../app/renderer/file-open.ts'
import type { FileTarget } from '../../app/shared/file-open.ts'
import { hasBinaryViewer, isHtmlPath, isPdfPath, isPreviewablePath } from '../../app/shared/preview.ts'

const ID = newLocalPageId()
const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'
const PDF = `tether-file://${ID}/doc.pdf`

describe('which files are a PDF', () => {
  test('by extension', () => {
    for (const p of ['a.pdf', 'C:\\a b\\R.PDF']) assert.equal(isPdfPath(p), true, p)
    for (const p of ['pdf', 'a.pdf.html', 'a.pdfx', '']) assert.equal(isPdfPath(p), false, p)
    assert.equal(isHtmlPath('a.pdf'), false)
    assert.equal(isPreviewablePath('a.pdf'), false, 'it is never a note with a preview')
    assert.deepEqual(['a.pdf', 'a.png', 'a.zip', 'a.html'].map(hasBinaryViewer), [true, true, false, false])
  })
})

describe('opening a PDF', () => {
  const globals = globalThis as { window?: unknown }
  afterEach(() => { delete globals.window })
  async function open(path: string, target: FileTarget, opts: Partial<OpenFileOptions> = {}): Promise<string[]> {
    const log: string[] = []
    globals.window = { tether: { inspectFile: async () => target, openFileExternal: async () => { log.push('system'); return { ok: true } } } }
    await openFile({ openText: () => { log.push('tab') }, notify: () => { log.push('notice') }, opened: () => {} }, path, { side: false, root: '', ...opts })
    return log
  }
  const binary = (size = 10): FileTarget => ({ kind: 'binary', size, runnable: false })
  test('in a tab, of any size, at a line and asked as source too', async () => {
    assert.deepEqual(await open('C:\\x\\a.pdf', binary()), ['tab'])
    assert.deepEqual(await open('C:\\x\\a.pdf', binary(60 * 1024 * 1024)), ['tab'])
    assert.deepEqual(await open('C:\\x\\a.pdf', binary(), { position: { line: 3 } }), ['tab'])
    assert.deepEqual(await open('C:\\x\\a.pdf', binary(), { source: true }), ['tab'])
  })
  test('gone or a folder: said; another binary: the system, as before', async () => {
    assert.deepEqual(await open('C:\\x\\a.pdf', { kind: 'missing' }), ['notice'])
    assert.deepEqual(await open('C:\\x\\a.pdf', { kind: 'folder' }), ['notice'])
    assert.deepEqual(await open('C:\\x\\a.zip', binary()), ['system'])
  })
})

describe('the PDF viewer in the request filter', () => {
  const may = (r: Partial<PdfViewerRequest>): boolean => decidePdfViewer({ url: `${VIEWER}index.html`, resourceType: 'subFrame', page: PDF, frame: PDF, ...r }, ID)
  test('a PDF page gets the viewer, and the viewer its own files', () => {
    assert.equal(may({}), true)
    assert.equal(may({ page: `tether-file://${ID}/A%20B.PDF#page=2` }), true)
    for (const url of [`${VIEWER}main.js`, 'chrome://resources/js/assert.js']) assert.equal(may({ url, resourceType: 'script', frame: `${VIEWER}index.html` }), true, url)
  })
  test('any other page gets nothing', () => {
    for (const page of ['', 'about:blank', `tether-file://${ID}/a.html`, `tether-file://${ID}/a.html?x=.pdf`, `tether-file://${ID}/a.html#.pdf`, `tether-file://${newLocalPageId()}/doc.pdf`, 'https://example.com/a.pdf']) {
      assert.equal(may({ page }), false, page)
      assert.equal(may({ page, url: `${VIEWER}main.js`, resourceType: 'script', frame: `${VIEWER}index.html` }), false, page)
    }
  })
  test('on a PDF page, only that document as a frame, and only it asks for the rest', () => {
    for (const url of [`${VIEWER}other.html`, `${VIEWER}index.html?x`, 'chrome://resources/x.html', 'chrome://settings/', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.html']) assert.equal(may({ url }), false, url)
    assert.equal(may({ resourceType: 'mainFrame' }), false)
    for (const frame of [undefined, PDF, 'https://example.com/']) assert.equal(may({ url: `${VIEWER}main.js`, resourceType: 'script', frame }), false, String(frame))
    for (const url of ['chrome://settings/x.js', 'file:///C:/x.js', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/x.js']) assert.equal(may({ url, resourceType: 'script', frame: `${VIEWER}index.html` }), false, url)
  })
  test('the general rule still refuses it', () => {
    assert.equal(decideRequest(`${VIEWER}index.html`, ID).allow, false)
    assert.equal(decideRequest('chrome://resources/js/assert.js', ID).allow, false)
  })
})

test('a PDF that does not open is told as a PDF, with the action its pane has', () => {
  for (const p of [folderProblem('home', 'C:\\Users\\x\\a.pdf'), folderProblem('drive-root', 'C:\\a.pdf'), folderProblem('network', '\\\\s\\d\\a.pdf'), pageProblem('hidden', 'C:\\x\\.a.pdf')]) {
    assert.match(p.text, /Use "Abrir no programa do sistema"\.$/)
    assert.ok(!/página|Ver código|navegador/.test(`${p.title} ${p.text}`), p.text)
  }
})
