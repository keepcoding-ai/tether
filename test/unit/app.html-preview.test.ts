// The HTML preview (F5): what an isolated page may ask for (app/main/html-preview-policy.ts: requests, navigations, and what the
// person reads of them), and the pane's identity in the layout (app/shared/preview.ts). The files themselves are the handler's
// (app.local-page.test.ts); the real Electron is in test/e2e/app.html-preview*.test.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { consoleBlock, decideNavigation, decideRequest, EXTERNAL_GESTURE_MS, EXTERNAL_NO_GESTURE, EXTERNAL_RATE_MAX, EXTERNAL_RATE_WINDOW_MS, EXTERNAL_TOO_MANY, folderProblem, isBlock, isGestureInput, isLocalHost, isPreviewPartition, newExternalGate, pageProblem, passExternalGate, shownAddress } from '../../app/main/html-preview-policy.ts'
import { newLocalPageId } from '../../app/main/local-page/address.ts'
import { REFUSAL_TEXT, type Refusal } from '../../app/main/local-page/refusal.ts'
import { blockedLabel, pathKey, previewPartition, samePath, stripLabel } from '../../app/shared/html-preview.ts'
import { isSlotlessPanelId } from '../../app/shared/empty.ts'
import { isHtmlPath, isMarkdownPath, isPreviewablePath, newPreviewPanelId, previewKindOf, previewParams, previewTitle, withPreview } from '../../app/shared/preview.ts'

const ID = newLocalPageId()
const OTHER = newLocalPageId()
const url = (path: string, id = ID): string => `tether-file://${id}/${path}`

describe('which html files the preview opens', () => {
  test('extensions', () => {
    for (const p of ['a.html', 'A.HTM', 'x/y.xhtml', 'C:\\a b\\p.Html']) assert.equal(isHtmlPath(p), true, p)
    for (const p of ['a.md', 'a.htm.txt', 'html', 'a.html.bak', 'a.svg', '']) assert.equal(isHtmlPath(p), false, p)
    assert.equal(isPreviewablePath('r.md'), true)
    assert.equal(isPreviewablePath('r.html'), true)
    assert.equal(isPreviewablePath('r.ts'), false)
    assert.equal(isMarkdownPath('r.html'), false)
  })
})

describe('paths and partitions', () => {
  test('paths compare as Windows does', () => {
    assert.equal(samePath('D:/Pasta/X.html', 'd:\\pasta\\x.HTML'), true)
    assert.equal(pathKey('D:/A'), 'd:\\a')
    assert.equal(samePath('D:\\a', 'D:\\b'), false)
  })
  test('partition names are in memory and per pane', () => {
    const name = previewPartition('preview:0abc-1234', 2)
    assert.equal(name, 'htmlprev-preview-0abc-1234-2')
    assert.equal(isPreviewPartition(name), true)
    for (const bad of ['persist:htmlprev-a', 'htmlprev-', 'htmlprev-a b', 'other-a', 'htmlprev-../x', '', undefined, 3]) assert.equal(isPreviewPartition(bad), false, String(bad))
  })
  test('the strip counts what was refused', () => {
    assert.equal(blockedLabel(1), '1 recurso bloqueado')
    assert.equal(blockedLabel(3), '3 recursos bloqueados')
  })
})

describe('the disk: only the preview\'s own address, and never a file: one', () => {
  test('file: is refused wherever it points, the page\'s own folder included', () => {
    for (const u of [
      'file:///C:/pages/demo/index.html', 'file:///C:/pages/demo/img/../a.png', 'file:///C:/pages/demo/../secret.txt', 'file:///C:/pages/demo/%2e%2e/secret.txt',
      'file:///C:/pages/demo/..%5Csecret.txt', 'file:///C:/Windows/win.ini', 'file:///etc/passwd', 'file://localhost/C:/pages/demo/a.png', 'FILE:///C:/x',
      // Network shares: the system would send credentials.
      'file://server/share/a.png', 'file:////server/share/a.png', 'file:///\\\\server\\share\\a.png', 'file://192.168.0.5/c$/x',
    ]) {
      assert.deepEqual(decideRequest(u, ID), { allow: false, reason: 'arquivo fora da prévia' }, u)
      assert.deepEqual(decideNavigation(u, ID), { kind: 'block', reason: 'arquivo fora da prévia' }, u)
    }
  })
  test('the own id is allowed; another one, a look-alike or none is not', () => {
    for (const u of [url('index.html'), url('img/a.png?v=1'), url('')]) {
      assert.equal(decideRequest(u, ID).allow, true, u)
      assert.deepEqual(decideNavigation(u, ID), { kind: 'allow' }, u)
    }
    const bad = [
      url('index.html', OTHER), url('x', `${ID}0`), url('x', ID.slice(0, -1)), url('x', `${ID}.evil`), url('x', `user@${ID}`), url('x', `${ID}:80`), url('x', `${OTHER}/${ID}`),
      url('x', ID.toUpperCase()), `tether-file:${ID}/x`, `tether-file:///${ID}/x`, 'tether-file://',
    ]
    for (const u of bad) {
      assert.equal(decideRequest(u, ID).allow, false, u)
      assert.equal(decideNavigation(u, ID).kind, 'block', u)
    }
    // A preview with no folder (yet, or any more) has no id.
    for (const u of [url('index.html'), 'tether-file:///x', 'tether-file:////x']) assert.equal(decideRequest(u, '').allow, false, u)
  })
})

describe('what the person reads', () => {
  test('a rule counts as a block; what the page merely did not get does not', () => {
    const reasons = Object.keys(REFUSAL_TEXT) as Refusal[]
    assert.deepEqual(reasons.filter(r => !isBlock(r)).sort(), ['aborted', 'method', 'not-found', 'range'])
  })
  test('an external link leaves only right after the person\'s press, once per press, a few times a minute', () => {
    const gate = newExternalGate()
    assert.equal(passExternalGate(gate, 1000), EXTERNAL_NO_GESTURE, 'no press yet')
    for (const type of ['mouseMove', 'mouseWheel', 'mouseUp', 'keyUp', 'char']) assert.equal(isGestureInput(type), false, type)
    for (const type of ['mouseDown', 'keyDown', 'rawKeyDown', 'touchStart', 'gestureTap']) assert.equal(isGestureInput(type), true, type)
    gate.lastGesture = 1000
    assert.equal(passExternalGate(gate, 1000 + EXTERNAL_GESTURE_MS + 1), EXTERNAL_NO_GESTURE, 'too late after the press')
    assert.equal(passExternalGate(gate, 1000 + EXTERNAL_GESTURE_MS), undefined, 'in time')
    assert.equal(passExternalGate(gate, 1000 + EXTERNAL_GESTURE_MS), EXTERNAL_NO_GESTURE, 'the press is used up: 30 window.open give 1')
    let now = 1000 + EXTERNAL_GESTURE_MS + EXTERNAL_RATE_WINDOW_MS // the open above is out of the window
    for (let i = 0; i < EXTERNAL_RATE_MAX; i++) { gate.lastGesture = now += 10; assert.equal(passExternalGate(gate, now), undefined, `open ${i}`) }
    gate.lastGesture = now += 10
    assert.equal(passExternalGate(gate, now), EXTERNAL_TOO_MANY, 'past the rate, even with a press')
    gate.lastGesture = now += EXTERNAL_RATE_WINDOW_MS
    assert.equal(passExternalGate(gate, now), undefined, 'the window moved on')
  })
  test('no internal id is ever shown', () => {
    assert.equal(shownAddress(url('sub/.env'), ID), 'sub/.env')
    assert.equal(shownAddress(url('a%C3%A7%C3%A3o/.x'), ID), 'ação/.x')
    assert.equal(shownAddress(url('bad%zz'), ID), 'bad%zz')
    assert.equal(shownAddress('https://localhost/x', ID), 'https://localhost/x')
    const tricky = [
      url('x', OTHER), `blob:tether-file://${ID}/123`, `view-source:${url('x', OTHER)}`, `https://localhost/?from=${ID}`, `https://localhost/?from=${encodeURIComponent(url('x'))}`,
      url(`${ID}/x`), url(encodeURIComponent(url('x', OTHER))), `TETHER-FILE://${OTHER}/x`,
    ]
    for (const u of tricky) {
      const shown = shownAddress(u, ID)
      assert.ok(!shown.includes(ID) && !shown.includes(OTHER) && !/tether-file:/i.test(shown), shown)
    }
    assert.equal(shownAddress(`https://localhost/${'x'.repeat(500)}`, ID).length, 300)
  })
  test('what Chromium refused before any request is read from its log', () => {
    const csp = (url: string, what = 'Loading the image'): string => `${what} '${url}' violates the following Content Security Policy directive: "img-src 'self' blob: data: https:". The action has been blocked.`
    assert.deepEqual(consoleBlock('Not allowed to load local resource: file:///C:/x/out.png', ID), { url: 'file:///C:/x/out.png', reason: 'arquivo fora da prévia' })
    assert.deepEqual(consoleBlock(csp('http://example.com/p.png'), ID), { url: 'http://example.com/p.png', reason: 'sem criptografia (use https)' })
    assert.deepEqual(consoleBlock(csp('ws://example.com/s', 'Connecting to'), ID), { url: 'ws://example.com/s', reason: 'sem criptografia (use https)' })
    assert.deepEqual(consoleBlock(csp('wss://example.com/s', 'Connecting to'), ID), { url: 'wss://example.com/s', reason: 'WebSocket não permitido' })
    assert.deepEqual(consoleBlock(csp('https://localhost/x', 'Loading the script'), ID), { url: 'https://localhost/x', reason: 'endereço da máquina ou da rede local' })
    assert.deepEqual(consoleBlock(csp(url('a.svg'), 'Refused to load plugin data from'), ID), { url: url('a.svg'), reason: 'não permitido na prévia' })
    for (const m of ['hello', 'Fetch API cannot load http://x/. Refused to connect because it violates the document\'s Content Security Policy.', "Uncaught Error: 'x'"]) assert.equal(consoleBlock(m, ID), undefined, m)
  })
  test('a folder that does not open says why, in plain words, and where to go', () => {
    const path = 'C:\\x\\a.html'
    for (const [reason, word] of [['drive-root', /raiz do disco/], ['home', /pasta de usuário/], ['network', /pasta de rede/], ['unverified', /não conseguiu confirmar/], ['device', /dispositivo/]] as const) {
      const p = folderProblem(reason, path)
      assert.equal(p.kind, 'refused')
      assert.match(p.text, word)
      assert.match(p.text, /"Abrir no navegador" ou "Ver código"/)
      assert.ok(!/koffi|handle|junction/i.test(p.text), p.text)
    }
    assert.deepEqual(folderProblem('not-found', path), { kind: 'missing', title: 'Arquivo não encontrado', text: path })
  })
  test('the strip counts main\'s refusals and, apart, what only the page\'s console said', () => {
    assert.equal(stripLabel(0, 0), '')
    assert.equal(stripLabel(1, 0), '1 recurso bloqueado')
    assert.equal(stripLabel(51, 0), '51 recursos bloqueados', 'the real count, past the listed ones')
    assert.equal(stripLabel(0, 1), '1 aviso da página')
    assert.equal(stripLabel(2, 60), '2 recursos bloqueados · 60 avisos da página')
  })
  test('a missing page is told apart from a refused one', () => {
    assert.deepEqual(pageProblem('not-found', 'C:\\x\\a.html'), { kind: 'missing', title: 'Arquivo não encontrado', text: 'C:\\x\\a.html' })
    assert.equal(pageProblem('hard-link', 'C:\\x\\a.html').kind, 'refused')
    assert.match(pageProblem('hidden', 'C:\\x\\.a.html').text, /nome iniciado por ponto/)
  })
})

describe('web access: https for sub-resources, never this machine, top-level only inside the folder', () => {
  test('sub-resources', () => {
    const ok = (u: string): boolean => decideRequest(u, ID).allow
    for (const u of ['https://cdn.jsdelivr.net/npm/x/y.js', 'https://fonts.googleapis.com/css2?family=Inter', 'wss://example.com/socket', 'data:image/png;base64,AAAA', 'blob:null/1234', 'about:blank']) assert.equal(ok(u), true, u)
    for (const u of ['http://example.com/x.js', 'ws://example.com/s', 'ftp://example.com/x', 'chrome-extension://abc/x.js', 'devtools://devtools/bundled/x', 'view-source:https://example.com', 'javascript:alert(1)', 'not a url', 'filesystem:https://example.com/temporary/x']) assert.equal(ok(u), false, u)
  })
  test('this machine and its network are not reachable even over https', () => {
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '10.0.0.5', '192.168.1.20', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[::]', '[fd12:3456::1]', '[fe80::1]', 'printer.local', 'db.internal', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:192.168.0.1]', '2130706433']) {
      assert.equal(decideRequest(`https://${host}/x`, ID).allow, false, host)
    }
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '[2606:4700::1111]', 'cdn.jsdelivr.net']) assert.equal(decideRequest(`https://${host}/x`, ID).allow, true, host)
    assert.equal(isLocalHost('LOCALHOST.'), true)
    assert.equal(isLocalHost(''), true)
  })
  test('navigation: inside the folder moves the page; the web leaves for the browser; the rest is dropped', () => {
    assert.deepEqual(decideNavigation(url('other.html'), ID), { kind: 'allow' })
    assert.deepEqual(decideNavigation(url('sub/p.html'), ID), { kind: 'allow' })
    assert.equal(decideNavigation('file:///C:/pages/secret.html', ID).kind, 'block')
    assert.equal(decideNavigation('file://server/share/a.html', ID).kind, 'block')
    assert.deepEqual(decideNavigation('https://example.com/a?b=1#c', ID), { kind: 'external', url: 'https://example.com/a?b=1#c' })
    assert.deepEqual(decideNavigation('http://example.com/', ID), { kind: 'external', url: 'http://example.com/' })
    assert.deepEqual(decideNavigation('https://localhost:8080/', ID), { kind: 'external', url: 'https://localhost:8080/' }, 'the browser is the person\'s choice, not the page\'s')
    for (const u of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'ftp://x/y', 'chrome://settings', 'mailto:a@b.c', 'tel:123', 'zzz']) assert.equal(decideNavigation(u, ID).kind, 'block', u)
    assert.deepEqual(decideNavigation('about:blank', ID), { kind: 'allow' })
  })
})

describe('the pane in the layout', () => {
  test('params carry the kind and the scroll; markdown params are as before', () => {
    assert.deepEqual(previewParams({ preview: { path: 'D:\\a\\x.html', kind: 'html', scroll: { x: 0, y: 340 } } }), { path: 'D:\\a\\x.html', kind: 'html', scroll: { x: 0, y: 340 } })
    assert.deepEqual(previewParams({ preview: { path: 'D:\\a\\x.md', line: 4 } }), { path: 'D:\\a\\x.md', line: 4 })
    assert.deepEqual(previewParams({ preview: { path: 'x.html', kind: 'evil', scroll: { x: -1, y: 2 } } }), { path: 'x.html' }, 'unknown kind and a negative scroll are dropped')
    assert.equal(previewKindOf({ preview: { path: 'x.html', kind: 'html' } }), 'html')
    assert.equal(previewKindOf({ preview: { path: 'x.md' } }), 'md')
    assert.equal(previewKindOf(undefined), 'md')
    const params = withPreview({ other: 1 }, { path: 'D:\\a\\x.html', kind: 'html', scroll: { x: 3, y: 4 } })
    assert.deepEqual(params, { other: 1, preview: { path: 'D:\\a\\x.html', kind: 'html', scroll: { x: 3, y: 4 } } })
    assert.deepEqual(previewParams(params), { path: 'D:\\a\\x.html', kind: 'html', scroll: { x: 3, y: 4 } })
  })
  test('the tab says "Prévia: nome.html"; an html preview is never pruned as an orphan', () => {
    assert.equal(previewTitle('D:\\a\\demo.html'), 'Prévia: demo.html')
    assert.equal(isSlotlessPanelId(newPreviewPanelId()), true)
  })
})
