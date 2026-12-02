// The Browser desk's empty state (extensions/browser/empty-rules.ts): Enter opens her blank tab and then sends the text, untouched,
// to the bar's own `go`; an empty box is only the blank tab.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { submitFromEmptyDesk, type EmptyDeskDeps } from '../../extensions/browser/empty-rules.ts'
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

  test('the tab did not open: go is never called', async () => {
    const { deps, calls } = fake(null)
    const r = await submitFromEmptyDesk('example.com', deps)
    assert.deepEqual(calls, ['open'])
    assert.deepEqual(r, { kind: 'blank', tabId: undefined })
  })

  test('a refused address is reported to the caller', async () => {
    const { deps } = fake('tab1', 'bad-url')
    assert.deepEqual(await submitFromEmptyDesk('ftp://x', deps), { kind: 'went', tabId: 'tab1', outcome: 'bad-url' })
  })
})
