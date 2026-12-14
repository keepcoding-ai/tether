// The tether:// link (app/shared/tether-url.ts): build, parse, refuse what is unsafe.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { askerOf, attachmentItem, attachmentName, channelUrl, isSyncNowUrl, boardUrl, issueUrl, linkBringsWindow, linkManner, noteUrl, parseTetherUrl, SYNC_NOW_URL, tabUrl, tetherUrlInArgv, workflowUrl } from '../../app/shared/tether-url.ts'
import { SYNC_LINK } from '../../src/cli/sync.ts'

describe('tether:// links', () => {
  test('tether://sync/now: the CLI\'s link, recognized by main and never a place for the renderer', () => {
    assert.equal(SYNC_NOW_URL, SYNC_LINK)
    assert.equal(isSyncNowUrl(SYNC_LINK), true)
    assert.equal(isSyncNowUrl('TETHER://SYNC/NOW/'), true)
    assert.equal(parseTetherUrl(SYNC_LINK), undefined)
    assert.equal(isSyncNowUrl('tether://sync/now?x=1'), false)
    assert.equal(isSyncNowUrl('tether://sync/now/more'), false)
    assert.equal(isSyncNowUrl('tether://sync'), false)
    assert.equal(isSyncNowUrl('https://sync/now'), false)
    assert.equal(tetherUrlInArgv(['electron', '.', SYNC_LINK]), SYNC_LINK)
  })

  test('a pane, round-trip', () => {
    assert.equal(tabUrl('1a2b3c4d'), 'tether://tab/1a2b3c4d')
    assert.deepEqual(parseTetherUrl(tabUrl('1a2b3c4d')), { kind: 'tab', id: '1a2b3c4d' })
    assert.deepEqual(parseTetherUrl(tabUrl('note-0abc-12xy')), { kind: 'tab', id: 'note-0abc-12xy' })
    assert.deepEqual(parseTetherUrl('TETHER://TAB/1a2b3c4d/'), { kind: 'tab', id: '1a2b3c4d' })
  })

  test('an attachment of an issue, round-trip by its name; a name that walks out of the folder names nothing', () => {
    const url = issueUrl('i_abc1234', attachmentItem('planta 1 ção.pdf'))
    assert.match(url, /^tether:\/\/issue\/i_abc1234\?attachment=/)
    assert.deepEqual(parseTetherUrl(url), { kind: 'issue', id: 'i_abc1234', item: 'file:planta 1 ção.pdf' })
    assert.equal(attachmentName('file:planta 1 ção.pdf'), 'planta 1 ção.pdf')
    assert.equal(attachmentName('p3'), undefined)
    for (const bad of ['../x', 'a/b', 'a\\b']) {
      const r = parseTetherUrl(`tether://issue/i_abc1234?attachment=${encodeURIComponent(bad)}`)
      assert.ok(r === undefined || (r.kind === 'issue' && r.item === undefined), bad)
    }
  })

  test('a note, round-trip with spaces and accents', () => {
    const p = String.raw`D:\atrium\.tether\notes\minha nota ção.md`
    assert.deepEqual(parseTetherUrl(noteUrl(p)), { kind: 'note', path: p })
    assert.deepEqual(parseTetherUrl(noteUrl('/home/u/n.md')), { kind: 'note', path: '/home/u/n.md' })
  })

  test('refused: other schemes, unknown places, unsafe ids and paths', () => {
    assert.equal(parseTetherUrl('https://tab/1a2b'), undefined)
    assert.equal(parseTetherUrl('tether://run/x'), undefined)
    assert.equal(parseTetherUrl('tether://tab/'), undefined)
    assert.equal(parseTetherUrl('tether://tab/..%2F..%2Fx'), undefined)
    assert.equal(parseTetherUrl('tether://tab/a b'), undefined)
    assert.equal(parseTetherUrl(noteUrl(String.raw`rel\a.md`)), undefined)
    assert.equal(parseTetherUrl(noteUrl(String.raw`\\host\share\a.md`)), undefined)
    assert.equal(parseTetherUrl(noteUrl('//host/share/a.md')), undefined)
    assert.equal(parseTetherUrl('tether://note'), undefined)
  })

  test('found among the arguments the OS passes', () => {
    assert.equal(tetherUrlInArgv(['electron.exe', 'main.cjs', 'tether://tab/1a2b3c4d']), 'tether://tab/1a2b3c4d')
    assert.equal(tetherUrlInArgv(['electron.exe', '--x']), undefined)
  })
})

describe('tether:// note links into a pad', () => {
  const p = String.raw`D:\work\.tether\notes\todo.md`

  test('round-trip with the pad scope and the owning pane', () => {
    assert.equal(noteUrl(p), `tether://note?path=${encodeURIComponent(p)}`)
    assert.deepEqual(parseTetherUrl(noteUrl(p, { scope: 'panel', slot: '1a2b3c4d' })), { kind: 'note', path: p, pad: { scope: 'panel', slot: '1a2b3c4d' } })
    assert.deepEqual(parseTetherUrl(noteUrl(p, { scope: 'global' })), { kind: 'note', path: p, pad: { scope: 'global' } })
    assert.deepEqual(parseTetherUrl(noteUrl(p)), { kind: 'note', path: p })
  })

  test('the asking agent: a slot with no pad on a note, a slot on a channel', () => {
    assert.deepEqual(parseTetherUrl(noteUrl(p, undefined, '1a2b3c4d')), { kind: 'note', path: p, slot: '1a2b3c4d' })
    assert.deepEqual(parseTetherUrl(channelUrl('c_abc1234', '1a2b3c4d')), { kind: 'channel', id: 'c_abc1234', slot: '1a2b3c4d' })
    assert.deepEqual(parseTetherUrl(channelUrl('c_abc1234')), { kind: 'channel', id: 'c_abc1234' })
    assert.equal(channelUrl('c_abc1234'), 'tether://channel/c_abc1234')
  })

  test('refused: an unknown scope, an unsafe slot, an unsafe slot with no pad', () => {
    assert.equal(parseTetherUrl(`${noteUrl(p)}&pad=drawer`), undefined)
    assert.equal(parseTetherUrl(`${noteUrl(p)}&pad=panel&slot=..%2Fx`), undefined)
    assert.equal(parseTetherUrl(`${noteUrl(p)}&slot=..%2Fx`), undefined)
    assert.equal(parseTetherUrl('tether://channel/c_abc1234?slot=..%2Fx'), undefined)
  })
})

describe('tether:// links: front, and what an agent opens quietly', () => {
  const p = String.raw`D:\work\.tether\notes\todo.md`
  test('front=1 round-trips on a note, a pad note and a channel; without it the link has no front', () => {
    assert.deepEqual(parseTetherUrl(noteUrl(p, undefined, '1a2b3c4d', true)), { kind: 'note', path: p, slot: '1a2b3c4d', front: true })
    assert.deepEqual(parseTetherUrl(noteUrl(p, { scope: 'desk', slot: '1a2b3c4d' }, undefined, true)), { kind: 'note', path: p, pad: { scope: 'desk', slot: '1a2b3c4d' }, front: true })
    assert.deepEqual(parseTetherUrl(channelUrl('c_abc1234', '1a2b3c4d', true)), { kind: 'channel', id: 'c_abc1234', slot: '1a2b3c4d', front: true })
    assert.deepEqual(parseTetherUrl(channelUrl('c_abc1234', undefined, true)), { kind: 'channel', id: 'c_abc1234', front: true })
    assert.deepEqual(parseTetherUrl(noteUrl(p, undefined, '1a2b3c4d')), { kind: 'note', path: p, slot: '1a2b3c4d' })
    assert.deepEqual(parseTetherUrl(`${noteUrl(p)}&front=0`), { kind: 'note', path: p })
  })
  test('linkManner: quiet only for an agent (a slot) that did not ask for the front', () => {
    assert.equal(linkManner('1a2b3c4d', false), 'quiet')
    assert.equal(linkManner('1a2b3c4d', undefined), 'quiet')
    assert.equal(linkManner('1a2b3c4d', true), 'front')
    assert.equal(linkManner(undefined, false), 'front')
    assert.equal(linkManner(undefined, true), 'front')
  })
  test('askerOf: the note\'s slot, the pad\'s own slot with a pad, the channel\'s; a tab has none', () => {
    assert.equal(askerOf(parseTetherUrl(noteUrl(p, undefined, 'a1'))!), 'a1')
    assert.equal(askerOf(parseTetherUrl(noteUrl(p, { scope: 'panel', slot: 'b2' }))!), 'b2')
    assert.equal(askerOf(parseTetherUrl(noteUrl(p, { scope: 'global' }))!), undefined)
    assert.equal(askerOf(parseTetherUrl(channelUrl('c_abc1234', 'c3'))!), 'c3')
    assert.equal(askerOf(parseTetherUrl(tabUrl('1a2b3c4d'))!), undefined)
  })
  test('linkBringsWindow (main process): not for an agent\'s link without front; yes with front, with no slot, for a tab or anything else', () => {
    assert.equal(linkBringsWindow(noteUrl(p, undefined, '1a2b3c4d')), false)
    assert.equal(linkBringsWindow(noteUrl(p, { scope: 'panel', slot: '1a2b3c4d' })), false)
    assert.equal(linkBringsWindow(channelUrl('c_abc1234', '1a2b3c4d')), false)
    assert.equal(linkBringsWindow(noteUrl(p, undefined, '1a2b3c4d', true)), true)
    assert.equal(linkBringsWindow(noteUrl(p, { scope: 'panel', slot: '1a2b3c4d' }, undefined, true)), true)
    assert.equal(linkBringsWindow(channelUrl('c_abc1234', '1a2b3c4d', true)), true)
    assert.equal(linkBringsWindow(noteUrl(p)), true)
    assert.equal(linkBringsWindow(noteUrl(p, { scope: 'global' })), true)
    assert.equal(linkBringsWindow(channelUrl('c_abc1234')), true)
    assert.equal(linkBringsWindow(tabUrl('1a2b3c4d')), true)
    assert.equal(linkBringsWindow('tether://nonsense'), true)
  })
  describe('issue links', () => {
    const id = 'i_ab12cd3'
    test('issueUrl: the plain address as ever, and the round trip with item, pad, slot and front', () => {
      assert.equal(issueUrl(id), 'tether://issue/i_ab12cd3')
      assert.equal(issueUrl(id, 'p3'), 'tether://issue/i_ab12cd3?item=p3')
      assert.deepEqual(parseTetherUrl(issueUrl(id)), { kind: 'issue', id })
      assert.deepEqual(parseTetherUrl(issueUrl(id, 'p3')), { kind: 'issue', id, item: 'p3' })
      assert.deepEqual(parseTetherUrl(issueUrl(id, 'd12', undefined, '1a2b3c4d', true)), { kind: 'issue', id, item: 'd12', slot: '1a2b3c4d', front: true })
      assert.deepEqual(parseTetherUrl(issueUrl(id, 'q1', { scope: 'panel', slot: 'b2' })), { kind: 'issue', id, item: 'q1', pad: { scope: 'panel', slot: 'b2' } })
      assert.deepEqual(parseTetherUrl(issueUrl(id, undefined, { scope: 'global' }, undefined, true)), { kind: 'issue', id, pad: { scope: 'global' }, front: true })
      assert.equal(issueUrl(id, 'y2', { scope: 'desk', slot: 'b2' }, 'ignored', true), 'tether://issue/i_ab12cd3?item=y2&pad=desk&slot=b2&front=1', 'with a pad the pad\'s slot is the one that goes')
    })
    test('every list letter of the contract is an item; anything else is no link', () => {
      for (const item of ['q1', 'p3', 'y10', 'd2']) assert.equal(parseTetherUrl(issueUrl(id, item))?.kind, 'issue', item)
      for (const item of ['', 'x1', 'p0', 'p01', 'P3', 'p', '3', 'p3 ', 'p3&slot=a', '../p3']) {
        assert.equal(parseTetherUrl(`tether://issue/${id}?item=${encodeURIComponent(item)}`), undefined, JSON.stringify(item))
      }
      assert.equal(parseTetherUrl(`tether://issue/${id}?item=`), undefined)
    })
    test('invalid id, pad or slot: not a link', () => {
      for (const bad of ['tether://issue/', 'tether://issue/12', 'tether://issue/I_AB12CD3', 'tether://issue/i_ab12cd', 'tether://issue/i_ab12cd34', 'tether://issue/i_ab12cd3/x', 'tether://issue/%E0%A4%A']) {
        assert.equal(parseTetherUrl(bad), undefined, bad)
      }
      assert.equal(parseTetherUrl(`tether://issue/${id}?pad=gaveta`), undefined)
      assert.equal(parseTetherUrl(`tether://issue/${id}?slot=a/b`), undefined)
      assert.equal(parseTetherUrl(`tether://issue/${id}?pad=desk&slot=..%2Fx`), undefined)
      assert.equal(parseTetherUrl(`tether://issue/${id}?front=0`)?.kind, 'issue')
      assert.equal('front' in parseTetherUrl(`tether://issue/${id}?front=0`)!, false)
      assert.deepEqual(parseTetherUrl(`tether://issue/${id}/?item=p3`), { kind: 'issue', id, item: 'p3' })
    })
    test('askerOf and linkBringsWindow follow the note\'s and the channel\'s rules', () => {
      assert.equal(askerOf(parseTetherUrl(issueUrl(id, 'p3', undefined, 'a1'))!), 'a1')
      assert.equal(askerOf(parseTetherUrl(issueUrl(id, 'p3', { scope: 'panel', slot: 'b2' }))!), 'b2')
      assert.equal(askerOf(parseTetherUrl(issueUrl(id, 'p3', { scope: 'global' }))!), undefined)
      assert.equal(askerOf(parseTetherUrl(issueUrl(id))!), undefined)
      assert.equal(linkBringsWindow(issueUrl(id, 'p3', undefined, '1a2b3c4d')), false)
      assert.equal(linkBringsWindow(issueUrl(id, 'p3', { scope: 'panel', slot: '1a2b3c4d' })), false)
      assert.equal(linkBringsWindow(issueUrl(id, 'p3', undefined, '1a2b3c4d', true)), true)
      assert.equal(linkBringsWindow(issueUrl(id, 'p3')), true)
    })
  })

  describe('board links', () => {
    const id = 'b_ab12cd3'
    test('boardUrl: the plain address, and the round trip with pad, slot and front', () => {
      assert.equal(boardUrl(id), 'tether://board/b_ab12cd3')
      assert.deepEqual(parseTetherUrl(boardUrl(id)), { kind: 'board', id })
      assert.deepEqual(parseTetherUrl(boardUrl(id, undefined, '1a2b3c4d', true)), { kind: 'board', id, slot: '1a2b3c4d', front: true })
      assert.deepEqual(parseTetherUrl(boardUrl(id, { scope: 'panel', slot: 'b2' })), { kind: 'board', id, pad: { scope: 'panel', slot: 'b2' } })
      assert.deepEqual(parseTetherUrl(boardUrl(id, { scope: 'global' }, undefined, true)), { kind: 'board', id, pad: { scope: 'global' }, front: true })
      assert.equal(boardUrl(id, { scope: 'desk', slot: 'b2' }, 'ignored', true), 'tether://board/b_ab12cd3?pad=desk&slot=b2&front=1')
    })
    test('refused: a malformed id, an unknown pad, an unsafe slot, an issue id', () => {
      for (const bad of ['tether://board/', 'tether://board/12', 'tether://board/B_AB12CD3', 'tether://board/b_ab12cd', 'tether://board/b_ab12cd34', 'tether://board/i_ab12cd3', 'tether://board/b_ab12cd3/x']) {
        assert.equal(parseTetherUrl(bad), undefined, bad)
      }
      assert.equal(parseTetherUrl(`tether://issue/${id}`), undefined, 'an issue link wants an issue id')
      assert.equal(parseTetherUrl(`tether://board/${id}?pad=gaveta`), undefined)
      assert.equal(parseTetherUrl(`tether://board/${id}?slot=a/b`), undefined)
      assert.equal('front' in parseTetherUrl(`tether://board/${id}?front=0`)!, false)
    })
    test('who asked, and whether the window comes forward', () => {
      assert.equal(askerOf(parseTetherUrl(boardUrl(id, undefined, 'a1'))!), 'a1')
      assert.equal(askerOf(parseTetherUrl(boardUrl(id, { scope: 'panel', slot: 'b2' }))!), 'b2')
      assert.equal(askerOf(parseTetherUrl(boardUrl(id))!), undefined)
      assert.equal(linkBringsWindow(boardUrl(id, undefined, '1a2b3c4d')), false)
      assert.equal(linkBringsWindow(boardUrl(id, undefined, '1a2b3c4d', true)), true)
      assert.equal(linkBringsWindow(boardUrl(id)), true)
    })
  })

  describe('workflow links', () => {
    const id = 'w_ab12cd3'
    test('workflowUrl: the plain address, and the round trip with slot and front', () => {
      assert.equal(workflowUrl(id), 'tether://workflow/w_ab12cd3')
      assert.deepEqual(parseTetherUrl(workflowUrl(id)), { kind: 'workflow', id })
      assert.deepEqual(parseTetherUrl(workflowUrl(id, '1a2b3c4d', true)), { kind: 'workflow', id, slot: '1a2b3c4d', front: true })
      assert.equal(workflowUrl(id, 'a1', true), 'tether://workflow/w_ab12cd3?slot=a1&front=1')
    })
    test('refused: a malformed id, another kind of id, an unsafe slot', () => {
      for (const bad of ['tether://workflow/', 'tether://workflow/12', 'tether://workflow/W_AB12CD3', 'tether://workflow/w_ab12cd', 'tether://workflow/w_ab12cd34', 'tether://workflow/i_ab12cd3', 'tether://workflow/w_ab12cd3/x']) {
        assert.equal(parseTetherUrl(bad), undefined, bad)
      }
      assert.equal(parseTetherUrl(`tether://issue/${id}`), undefined)
      assert.equal(parseTetherUrl(`tether://workflow/${id}?slot=a/b`), undefined)
    })
    test('who asked, and whether the window comes forward', () => {
      assert.equal(askerOf(parseTetherUrl(workflowUrl(id, 'a1'))!), 'a1')
      assert.equal(linkBringsWindow(workflowUrl(id, '1a2b3c4d')), false)
      assert.equal(linkBringsWindow(workflowUrl(id, '1a2b3c4d', true)), true)
      assert.equal(linkBringsWindow(workflowUrl(id)), true)
    })
  })

})
