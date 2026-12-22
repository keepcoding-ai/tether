// What a link's quick view shows, by kind of target (app/renderer/link-preview-rules.ts), pure: which targets have a preview,
// what the facts of the app change, and the card's size for each gesture.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { linkPreviewOf, opensInQuickViewFirst, previewSizeOf, type LinkPreviewFacts, type PlainFollow } from '../../app/renderer/link-preview-rules.ts'
import type { LinkTarget } from '../../app/shared/links.ts'

const all: LinkPreviewFacts = { paneLive: id => id === 'abc123', channels: true, tetherBrowser: true }
const none: LinkPreviewFacts = { paneLive: () => false, channels: false, tetherBrowser: false }

describe('link preview', () => {
  test('a pane link: the pane, only while the app has it live', () => {
    assert.deepEqual(linkPreviewOf({ kind: 'tether', url: 'tether://tab/abc123' }, all), { kind: 'pane', paneId: 'abc123' })
    assert.equal(linkPreviewOf({ kind: 'tether', url: 'tether://tab/zzz999' }, all), undefined)
  })
  test('a file: its pane, at the place the link names; a folder has none', () => {
    assert.deepEqual(linkPreviewOf({ kind: 'file', path: 'C:/a/b.ts' }, none), { kind: 'file', path: 'C:/a/b.ts' })
    assert.deepEqual(linkPreviewOf({ kind: 'file', path: 'C:/a/b.ts', position: { line: 3, column: 2 } }, none), { kind: 'file', path: 'C:/a/b.ts', position: { line: 3, column: 2 } })
    assert.equal(linkPreviewOf({ kind: 'file', path: 'C:/a', isDirectory: true }, all), undefined)
  })
  test('a note link: the file of the note', () => {
    assert.deepEqual(linkPreviewOf({ kind: 'tether', url: 'tether://note?path=C%3A%2Fa%2Fb.md' }, none), { kind: 'file', path: 'C:/a/b.md' })
  })
  test('a channel, by id or by its tether:// link: only with the channels extension on', () => {
    assert.deepEqual(linkPreviewOf({ kind: 'channel', id: 'c1' }, all), { kind: 'channel', channelId: 'c1' })
    assert.deepEqual(linkPreviewOf({ kind: 'tether', url: 'tether://channel/c1' }, all), { kind: 'channel', channelId: 'c1' })
    assert.equal(linkPreviewOf({ kind: 'channel', id: 'c1' }, none), undefined)
    assert.equal(linkPreviewOf({ kind: 'tether', url: 'tether://channel/c1' }, none), undefined)
  })
  test('an address: only with the tether browser publishing its quick view, and only http(s)', () => {
    assert.deepEqual(linkPreviewOf({ kind: 'external', url: 'https://a.b/c' }, all), { kind: 'url', url: 'https://a.b/c' })
    assert.deepEqual(linkPreviewOf({ kind: 'external', url: 'http://localhost:9/' }, all), { kind: 'url', url: 'http://localhost:9/' })
    assert.equal(linkPreviewOf({ kind: 'external', url: 'https://a.b/c' }, none), undefined)
    assert.equal(linkPreviewOf({ kind: 'external', url: 'mailto:a@b.c' }, all), undefined)
  })
  test('what is not followed has none', () => {
    assert.equal(linkPreviewOf({ kind: 'anchor', id: 'x' }, all), undefined)
    assert.equal(linkPreviewOf({ kind: 'ignore' }, all), undefined)
    assert.equal(linkPreviewOf({ kind: 'tether', url: 'tether://nowhere' }, all), undefined)
  })
})

describe('a followed link: the quick view first', () => {
  const first = (target: LinkTarget, follow: Partial<PlainFollow> = {}, hasTab = false, ended = false): boolean =>
    opensInQuickViewFirst(target, { how: 'open', ...follow }, linkPreviewOf(target, all), { hasTab, ended })
  const url: LinkTarget = { kind: 'external', url: 'https://a.b/c' }
  const file: LinkTarget = { kind: 'file', path: 'C:/a/b.ts' }
  test('the plain open gesture on a target with a preview and no tab', () => {
    for (const t of [url, file, { kind: 'channel', id: 'c1' }, { kind: 'speech', channel: 'c1', seq: 3 }, { kind: 'agent', id: 'abc123' }, { kind: 'tether', url: 'tether://note?path=C%3A%2Fa%2Fb.md' }] as LinkTarget[]) assert.equal(first(t), true, JSON.stringify(t))
  })
  test('a target with no preview opens directly', () => {
    for (const t of [{ kind: 'file', path: 'C:/a', isDirectory: true }, { kind: 'issue', id: '12' }, { kind: 'board', id: 'b1' }, { kind: 'workflow', id: 'w1' }, { kind: 'tether', url: 'tether://nowhere' }] as LinkTarget[]) assert.equal(first(t), false, JSON.stringify(t))
  })
  test('a tab that already exists is revealed; a pane with nothing to show is left to the usual way', () => {
    assert.equal(first(file, {}, true), false)
    assert.equal(first({ kind: 'agent', id: 'abc123' }, {}, false, true), false)
  })
  test("another gesture, the app's own navigation, a row that names a place and her own star keep their way", () => {
    for (const follow of [{ how: 'peek' }, { how: 'view' }, { how: 'external' }, { navigation: true }, { side: true }, { thisDesk: true }, { asTab: true }, { starredFollow: true }] as Partial<PlainFollow>[]) {
      assert.equal(first(url, follow), false, JSON.stringify(follow))
    }
  })
  test("an agent's link (it names who asked, or a pad) keeps its own placement", () => {
    assert.equal(first({ kind: 'tether', url: 'tether://note?path=C%3A%2Fa%2Fb.md&slot=abc123' }), false)
    assert.equal(first({ kind: 'tether', url: 'tether://channel/c1?slot=abc123' }), false)
  })
})

describe('the card size of a gesture', () => {
  test('Espiar is the small docked card, Visualizar the large one; the rest is no preview', () => {
    assert.equal(previewSizeOf('peek'), 'docked')
    assert.equal(previewSizeOf('view'), 'large')
    assert.equal(previewSizeOf('open'), undefined)
    assert.equal(previewSizeOf('external'), undefined)
  })
})
