// The ⤢ "Espiar" of every pane's header (app/renderer/peek-header-rules.ts, drawn by tab-strip.ts): one rule for every type, and the
// three panes that carried a ⤢ of their own (browser tab, HTML preview, image preview) now use it without changing what they do.
// The behavior in the app (card over the desk, Esc, accordion, terminal alive) is the e2e's; this proves the rule and the wiring.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { escInContentCloses, HEADER_PEEK_OPTIONS, headerPeekOffered, menuPeekRun, PEEK_HEADER_ID } from '../../app/renderer/peek-header-rules.ts'
import { PEEK_ID } from '../../app/renderer/tab-menu-basics.ts'
import { presetPins, setMark, stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { paneRoute } from '../../app/renderer/peek-rules.ts'
import { paneLendPlan } from '../../app/renderer/pane-loan-rules.ts'

const src = (rel: string): string => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')

describe('header ⤢: which panes get it', () => {
  test('every live type that lends gets it: terminal, note, previews, browser, channel, boards, issues, system screens', () => {
    for (const typeId of ['terminal', 'note', 'md-preview', 'html-preview', 'image-preview', 'web', 'channel', 'process', 'boards', 'issues', 'efforts-workbench', 'regency', 'settings', 'keybindings', 'extensions', 'computer-replay']) {
      assert.equal(headerPeekOffered({ typeId, type: {} }), true, typeId)
    }
    assert.equal(headerPeekOffered({ typeId: 'issues', type: { peek: 'fresh' } }), true, 'a copy is still a quick view')
  })

  test('left out on purpose: a blank new tab, a disabled extension\'s stand-in, a type that never lends, an unknown pane', () => {
    assert.equal(headerPeekOffered({ typeId: 'empty', type: {} }), false)
    assert.equal(headerPeekOffered({ typeId: 'channel', type: {}, placeholder: true }), false)
    assert.equal(headerPeekOffered({ typeId: 'x', type: { peek: 'none' } }), false)
    assert.equal(headerPeekOffered({ typeId: undefined, type: undefined }), false)
  })

  test('the row is the tab menu\'s own "Espiar" (one id), and it lends the pane even in view, for any plan but none', () => {
    assert.equal(PEEK_HEADER_ID, PEEK_ID)
    assert.equal(HEADER_PEEK_OPTIONS.lendVisible, true)
    for (const decl of [{}, { peek: 'fresh' as const }, { lend: () => null, takeBack: () => {} }]) {
      assert.equal(paneRoute({ hasTab: true, inView: true, plan: paneLendPlan(decl), lendVisible: true }), 'lend')
    }
  })
})

describe('header ⤢: Esc', () => {
  test('Esc in the content closes the card for every pane but a terminal, whose Esc is the program\'s', () => {
    assert.equal(escInContentCloses(true, 'web'), true)
    assert.equal(escInContentCloses(true, 'note'), true)
    assert.equal(escInContentCloses(true, 'terminal'), false)
    assert.equal(escInContentCloses(false, 'web'), false, 'a card not opened from the header keeps the old rule')
  })
})

describe('header ⤢: wiring', () => {
  test('the strip draws the row for the active pane, as a pin, and redraws when the offer changes', () => {
    const s = src('app/renderer/tab-strip.ts')
    assert.match(s, /peek\?\.offered\(id\)/)
    assert.match(s, /id: PEEK_HEADER_ID[^\n]*pin: 'icon'/)
    assert.match(s, /host\.peek\?\.offered\(p\.id\)/, 'part of the bar\'s key')
    assert.match(s, /new Set\(\[PREVIEW_SIDE_ID, DETAILS_ID, PEEK_HEADER_ID\]\)/, 'the menu\'s own "Espiar" is not drawn twice')
  })

  test('the app gives the strip one host for every desk and pad', () => {
    const m = src('app/renderer/main.ts')
    assert.match(m, /peek: \{ offered: id => [^\n]*headerPeekOffered\([^\n]*open: id => peekPane\(id, \{ \.\.\.HEADER_PEEK_OPTIONS \}\)/)
  })

  test('the three panes that had a ⤢ of their own no longer build one', () => {
    for (const f of ['app/renderer/html-preview-panel.ts', 'app/renderer/image-preview-panel.ts', 'extensions/note/renderer.ts', 'extensions/browser/renderer.ts']) {
      assert.doesNotMatch(src(f), /pv-expand|br-web-expand|PREVIEW_QUICKVIEW_TITLE|host\.peek\(|expandBtn/, f)
    }
    assert.doesNotMatch(src('app/renderer/note.css'), /pv-expand/)
    assert.doesNotMatch(src('extensions/browser/browser.css'), /br-web-expand/)
  })

  test('the card reads the Esc rule when it opens a pane', () => {
    assert.match(src('app/renderer/peek.ts'), /this\.contentEsc = escInContentCloses\(opts\.lendVisible === true, this\.host\.paneFacts\(paneId\)\?\.typeId\)/)
  })
})

describe('menu "Espiar" (tab.peek): a ação abre o cartão', () => {
  test('a ação do menu pede o cartão com lendVisible e a rota vira lend para nota, terminal e canal (a guia do menu está à vista)', () => {
    for (const typeId of ['note', 'terminal', 'channel']) {
      let got: { id: string; opts: unknown } | undefined
      menuPeekRun((id, opts) => { got = { id, opts } }, 'p1')()
      assert.deepEqual(got, { id: 'p1', opts: { lendVisible: true } }, typeId)
      assert.equal(paneRoute({ hasTab: true, inView: true, plan: paneLendPlan({}), lendVisible: (got!.opts as { lendVisible: boolean }).lendVisible }), 'lend', typeId)
    }
  })

  test('main.ts liga as linhas tab.peek (guia e slot) a essa ação', () => {
    const main = src('app/renderer/main.ts')
    assert.match(main, /run: menuPeekRun\(peekPane, id\)/)
    assert.match(main, /menuPeekRun\(peekPane, slotId\)\(\)/)
    assert.doesNotMatch(main, /label: PEEK_LABEL, trail: [^\n]*run: \(\) => peekPane\(id\) \}/)
  })
})

describe('Espiar nasce fixado na barra', () => {
  test('as três linhas tab.peek (guia, grupo sanfonado, slot) declaram pin icon: o preset fixa nas barras de guia e de guia sanfonada', () => {
    const main = src('app/renderer/main.ts')
    const rows = main.split('\n').filter(l => l.includes('id: PEEK_ID, icon:'))
    assert.equal(rows.length, 3)
    for (const l of rows) assert.match(l, /label: PEEK_LABEL, pin: 'icon'/)
  })

  test('o preset fixa o Espiar enquanto a pessoa não escreveu pins, e desafixar é respeitado (a lista escrita vence o preset)', () => {
    const rows = [{ id: PEEK_ID, label: 'Espiar', pin: 'icon' as const }, { id: 'pane.copy-link', label: 'Copiar link', pin: 'icon' as const }]
    const preset = presetPins(rows)
    const empty: MenuStateDocInput = { version: 1 }
    assert.ok(stateFor(empty, 'tab', preset).pins.some(p => p.id === PEEK_ID), 'nunca mexeu: fixado')
    const unpinned = setMark(empty, 'tab', PEEK_ID, 'pin', preset)
    const after = stateFor(unpinned, 'tab', preset).pins.map(p => p.id)
    assert.ok(!after.includes(PEEK_ID), 'desafixou: continua desafixado')
    assert.deepEqual(after, ['pane.copy-link'], 'o resto do preset fica')
  })
})
