// `ui.links.linkify` (app/renderer/linkify-dom.ts) with the extensions' bits (link-bits.ts), on a stand-in page: a token a provider
// finds and a URL a provider claims become that provider's slot, the rest of the text keeps its links (a pane's tether:// link, a
// path once the disk confirms it), a refused token is linkified as plain text, and `bits: false` or a `skip` range leaves them out.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { loadView, page } from './support/channel-dom.ts'
import type { createLinkify as CreateLinkify } from '../../app/renderer/linkify-dom.ts'
import type { createLinkBits as CreateLinkBits } from '../../app/renderer/link-bits.ts'
import type { LinkTarget } from '../../app/shared/links.ts'

type Frag = ReturnType<ReturnType<typeof CreateLinkify>>
interface Seen { kind: string; text: string; target?: string }

let createLinkify: typeof CreateLinkify
let createLinkBits: typeof CreateLinkBits
before(async () => {
  ;({ createLinkify } = await loadView<{ createLinkify: typeof CreateLinkify }>('app/renderer/linkify-dom.ts'))
  ;({ createLinkBits } = await loadView<{ createLinkBits: typeof CreateLinkBits }>('app/renderer/link-bits.ts'))
})

/** What a fragment shows, piece by piece: text, a link element (and its target), a bit's slot, a path waiting for the disk. */
const seen = (frag: Frag): Seen[] => seenIn(page.createElement('div'), frag)
const seenIn = (box: ReturnType<typeof page.createElement>, frag?: Frag): Seen[] => {
  if (frag) box.append(frag as never)
  return box.childNodes.map(n => {
    const e = n as unknown as { tagName?: string; className?: string; textContent: string; dataset?: Record<string, string> }
    if (!e.tagName) return { kind: 'text', text: e.textContent }
    if (e.tagName === 'A') return { kind: 'link', text: e.textContent, target: e.dataset!.target! }
    return { kind: e.className!, text: e.textContent }
  })
}

const issues = () => ({
  find: (text: string) => [...text.matchAll(/issue#\d+/g)].map(m => ({ start: m.index, end: m.index + m[0].length })),
  // issue#9 does not exist: the provider refuses it, and the text stays.
  draw: (token: string, slot: HTMLElement) => {
    if (token === 'issue#9' || !(token.startsWith('issue#') || token.startsWith('tether://issue/'))) return false
    slot.textContent = `[${token}]`
    return true
  },
})

const make = (withBits = true) => {
  const bits = createLinkBits()
  if (withBits) bits.provide(issues())
  return createLinkify({
    element: (target: LinkTarget, opts) => {
      const a = page.createElement('a')
      a.textContent = opts.text ?? ''
      a.dataset.target = target.kind === 'tether' ? target.url : target.kind === 'file' ? `file:${target.path}` : target.kind
      return a as unknown as HTMLAnchorElement
    },
    resolve: async candidate => ({ path: candidate, isDirectory: false }),
    channels: () => [],
    os: 'windows',
    bits,
  })
}

describe('linkify with the extensions\' bits', () => {
  test('a token and a claimed URL are bits; a pane link and a path stay links', async () => {
    const box = page.createElement('div')
    box.append(make()('veja issue#7, tether://issue/i_ab12cd3 e tether://tab/p1 em C:\\x\\a.md') as never)
    await new Promise(r => setImmediate(r))
    assert.deepEqual(seenIn(box), [
      { kind: 'text', text: 'veja ' },
      { kind: 'tether-link-bit', text: '[issue#7]' },
      { kind: 'text', text: ', ' },
      { kind: 'tether-link-bit', text: '[tether://issue/i_ab12cd3]' },
      { kind: 'text', text: ' e ' },
      { kind: 'link', text: 'tether://tab/p1', target: 'tether://tab/p1' },
      { kind: 'text', text: ' em ' },
      { kind: 'link', text: 'C:\\x\\a.md', target: 'file:C:\\x\\a.md' },
    ])
  })

  test('a token no provider draws stays text', () => {
    assert.deepEqual(seen(make()('a issue#9 b')), [{ kind: 'text', text: 'a ' }, { kind: 'text', text: 'issue#9' }, { kind: 'text', text: ' b' }])
  })

  test('without providers, or with bits: false, the text has only its links', () => {
    const plain = [{ kind: 'text', text: 'issue#7 ' }, { kind: 'link', text: 'tether://issue/i_ab12cd3', target: 'issue' }]
    assert.deepEqual(seen(make(false)('issue#7 tether://issue/i_ab12cd3')), plain)
    assert.deepEqual(seen(make()('issue#7 tether://issue/i_ab12cd3', { bits: false })), plain)
  })

  test('a skip range keeps its token and its link as text, in the pieces around a bit too', () => {
    const text = 'issue#7 issue#8 https://a.b issue#1'
    assert.deepEqual(seen(make()(text, { skip: [{ start: 8, end: 27 }] })), [
      { kind: 'tether-link-bit', text: '[issue#7]' },
      { kind: 'text', text: ' issue#8 https://a.b ' },
      { kind: 'tether-link-bit', text: '[issue#1]' },
    ])
  })
})
