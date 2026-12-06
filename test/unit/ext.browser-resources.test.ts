// The agent's tools for the lifecycle of its tabs (extensions/browser/agent-resources.ts): which calls are the tether's own,
// what the gatekeeper is asked, what the agent reads back, and one round trip over loopback HTTP with the agent's key.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  answerResourceCall, CLOSED_TABS_TOOL, DELETE_TAB_TOOL, gateRequestOf, RESOURCE_TOOLS, resourceCallOf, resultOf,
} from '../../extensions/browser/agent-resources.ts'

const KEY = 'abcdefghABCDEFGH01234567_-xyz'
const call = (name: string, args: Record<string, unknown> = {}, id: number | string = 7) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

describe('browser lifecycle tools: the calls', () => {
  test('only tools/call of WebClosedTabs and WebDeleteTab are the tether\'s own', () => {
    assert.deepEqual(resourceCallOf(call(DELETE_TAB_TOOL, { tab: 't2' })), { id: 7, name: DELETE_TAB_TOOL, args: { tab: 't2' } })
    assert.deepEqual(resourceCallOf(call(CLOSED_TABS_TOOL)), { id: 7, name: CLOSED_TABS_TOOL, args: {} })
    assert.equal(resourceCallOf(call('WebCloseTab', { tab: 't2' })), undefined)
    assert.equal(resourceCallOf({ jsonrpc: '2.0', method: 'tools/call', params: { name: DELETE_TAB_TOOL } }), undefined, 'a notification has no id')
    assert.equal(resourceCallOf({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), undefined)
    assert.equal(resourceCallOf('junk'), undefined)
  })

  test('the gatekeeper\'s request; bad arguments are refused before it is asked', () => {
    assert.deepEqual(gateRequestOf(CLOSED_TABS_TOOL, {}), { op: 'closed' })
    assert.deepEqual(gateRequestOf(DELETE_TAB_TOOL, {}), { op: 'delete' })
    assert.deepEqual(gateRequestOf(DELETE_TAB_TOOL, { tab: 't3' }), { op: 'delete', tab: 't3' })
    assert.deepEqual(gateRequestOf(DELETE_TAB_TOOL, { closed: 'abc' }), { op: 'delete', closed: 'abc' })
    assert.equal(typeof gateRequestOf(DELETE_TAB_TOOL, { tab: 't3', closed: 'abc' }), 'string')
    assert.equal(typeof gateRequestOf(DELETE_TAB_TOOL, { tab: 3 }), 'string')
  })

  test('what the agent reads: its closed tabs, a deletion, a refusal', () => {
    const list = resultOf(CLOSED_TABS_TOOL, { ok: true, closed: [{ id: 'x1', title: 'Docs', url: 'https://d.test/', closedAt: 0, by: 'agent' }] })
    assert.equal(list.isError, false)
    assert.deepEqual(JSON.parse(list.text), { count: 1, closed: [{ id: 'x1', title: 'Docs', url: 'https://d.test/', closedAt: '1970-01-01T00:00:00.000Z', by: 'agent' }] })
    assert.match(resultOf(DELETE_TAB_TOOL, { ok: true }).text, /reserve/)
    assert.deepEqual(resultOf(DELETE_TAB_TOOL, { ok: false, why: 'no' }), { text: 'no', isError: true })
  })

  test('the descriptions say when to close and when to delete', () => {
    const del = RESOURCE_TOOLS.find(t => t.name === DELETE_TAB_TOOL)!
    assert.match(String(del.description), /Use WebCloseTab instead when you or the person will come back/)
    assert.match(String(del.description), /reserve/)
  })
})

describe('browser lifecycle tools: over loopback, with the agent\'s key', () => {
  test('the call reaches /tether/resources with the key and the Host the gate accepts; the answer is a tool result', async () => {
    const seen: { key?: string; host?: string; body?: unknown; path?: string }[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ key: req.headers['x-tether-key'] as string, host: req.headers.host, body: JSON.parse(body), path: req.url })
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, deleted: 'tab-1' }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    try {
      const files: Record<string, string> = { 'endpoint.json': JSON.stringify({ v: 1, port }), 'k.key': `${KEY}\n` }
      const reply = await answerResourceCall(resourceCallOf(call(DELETE_TAB_TOOL, { tab: 't2' }, 'r1'))!, { readText: async p => files[p], endpointFile: 'endpoint.json', keyFile: 'k.key' })
      assert.deepEqual(seen, [{ key: KEY, host: `127.0.0.1:${port}`, body: { op: 'delete', tab: 't2' }, path: '/tether/resources' }])
      assert.equal(reply.id, 'r1')
      const result = reply.result as { content: { text: string }[]; isError?: boolean }
      assert.equal(result.isError, undefined)
      assert.match(result.content[0]!.text, /reserve/)
      const down = await answerResourceCall(resourceCallOf(call(CLOSED_TABS_TOOL))!, { readText: async () => undefined, endpointFile: 'e', keyFile: 'k' })
      assert.equal((down.result as { isError?: boolean }).isError, true, 'no endpoint: the browser is not running')
    } finally { server.close() }
  })
})
