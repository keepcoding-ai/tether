// The Browser desk's empty state (extensions/browser/empty-rules.ts): Enter opens her blank tab and then sends the text, untouched,
// to the bar's own `go`; an empty box is only the blank tab.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_DESK_LOST, EMPTY_DESK_NOT_HELD, EMPTY_DESK_NOT_OPENED, emptyDeskNote, submitFromEmptyDesk, type EmptyDeskDeps } from '../../extensions/browser/empty-rules.ts'
import type { GoOutcome } from '../../extensions/browser/ipc.ts'

function fake(open: string | null = 'tab1', outcome: GoOutcome = 'ok'): { deps: EmptyDeskDeps; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    deps: {
      openBlank: async () => { calls.push('open'); return open ?? undefined },
      go: async (tabId, raw) => { calls.push(`go ${tabId} ${JSON.stringify(raw)}`); return outcome },
    },
  }
}

describe('browser empty desk: text to the same call as the bar', () => {
  test('a typed path: blank tab first, then go with the text exactly as typed', async () => {
    const { deps, calls } = fake()
    const raw = '  file:///C:/tmp/a b/page.html '
    const r = await submitFromEmptyDesk(raw, deps)
    assert.deepEqual(calls, ['open', `go tab1 ${JSON.stringify(raw)}`])
    assert.deepEqual(r, { kind: 'went', tabId: 'tab1', outcome: 'ok' })
  })

  test('localhost and a bare host go the same way: no reading here', async () => {
    for (const t of ['localhost:3000', 'example.com', String.raw`C:\pages\x.html`]) {
      const { deps, calls } = fake()
      await submitFromEmptyDesk(t, deps)
      assert.deepEqual(calls, ['open', `go tab1 ${JSON.stringify(t)}`])
    }
  })

  test('empty or blank box: only the blank tab', async () => {
    for (const t of ['', '   ']) {
      const { deps, calls } = fake()
      const r = await submitFromEmptyDesk(t, deps)
      assert.deepEqual(calls, ['open'])
      assert.deepEqual(r, { kind: 'blank', tabId: 'tab1' })
    }
  })

  test('the tab did not open: go is never called, and the typed text is told as not opened (never a silent blank)', async () => {
    const { deps, calls } = fake(null)
    const r = await submitFromEmptyDesk(String.raw`C:/atrium/workspace/guga/tether-issue-concept/prancheta.html`, deps)
    assert.deepEqual(calls, ['open'])
    assert.deepEqual(r, { kind: 'not-opened' })
    assert.equal(emptyDeskNote(r), EMPTY_DESK_NOT_OPENED)
    // An empty box with no tab is still just the blank tab that did not open: nothing was typed, nothing to say.
    assert.deepEqual(await submitFromEmptyDesk('  ', fake(null).deps), { kind: 'blank', tabId: undefined })
  })

  test('the box says why when the text did not open; an opened page or a refusal the new tab shows is not its word', async () => {
    const say = async (outcome: GoOutcome): Promise<string | undefined> => emptyDeskNote(await submitFromEmptyDesk('C:/x/page.html', fake('tab1', outcome).deps))
    assert.equal(await say('ok'), undefined)
    assert.equal(await say('bad-url'), undefined, 'the new tab keeps the refused text in its field, marked')
    assert.equal(await say('no-tab'), EMPTY_DESK_LOST)
    assert.equal(await say('not-held'), EMPTY_DESK_NOT_HELD)
    // The process went away between the two calls: the line answered nothing at all.
    assert.equal(emptyDeskNote({ kind: 'went', tabId: 'tab1', outcome: undefined as unknown as GoOutcome }), EMPTY_DESK_LOST)
    assert.equal(emptyDeskNote({ kind: 'blank', tabId: 'tab1' }), undefined)
  })

  test('a refused address is reported to the caller', async () => {
    const { deps } = fake('tab1', 'bad-url')
    assert.deepEqual(await submitFromEmptyDesk('ftp://x', deps), { kind: 'went', tabId: 'tab1', outcome: 'bad-url' })
  })
})
