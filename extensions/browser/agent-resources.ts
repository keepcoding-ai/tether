// The agent's tools for the lifecycle of its tabs (app/shared/resource-life.ts), beside the vendored server's (which is sealed
// by its manifests and knows only WebCloseTab):
//   WebClosedTabs  its closed tabs (id, title, address, when): what it or the person may come back to; it opens one again
//                  with WebNewTab at the address;
//   WebDeleteTab   a tab it no longer needs, open (`tab`, the id WebTabs gives; default the active one) or closed (`closed`,
//                  an id of WebClosedTabs), goes to the person's reserve: out of the agent's sight, until she restores it or
//                  it expires.
// Both transports answer them before the server sees them (mcp-proxy.mjs over stdio, daemon.ts over HTTP): the call goes to
// the gatekeeper, `POST /tether/resources` with the agent's own key (gate.ts), so the owner is the key's slot and nothing else.
// The definitions join the server's list in mcp-texts.ts (`patchToolsListResult`).
import { request } from 'node:http'
import { LIFECYCLE_RULE } from '../../app/shared/resource-life.ts'

export const CLOSED_TABS_TOOL = 'WebClosedTabs'
export const DELETE_TAB_TOOL = 'WebDeleteTab'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The two tools as `tools/list` gives them. */
export const RESOURCE_TOOLS: readonly Json[] = [
  {
    name: CLOSED_TABS_TOOL,
    description: `List the tabs you closed (with WebCloseTab, or that the person closed): id, title, address and when. They are kept so you or the person can come back to them: open one again with WebNewTab at its address. Tabs you deleted are not here. ${LIFECYCLE_RULE}`,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: DELETE_TAB_TOOL,
    description: `Delete a tab you no longer need: an open one (\`tab\`, as WebTabs names it; default your active tab) is closed, or a closed one (\`closed\`, an id from WebClosedTabs) leaves your list. Either way it goes to the person's reserve: you can no longer see or open it, and she can restore it. Use WebCloseTab instead when you or the person will come back to the tab. ${LIFECYCLE_RULE}`,
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: 'Open tab id such as "t2". Default: the active tab.' },
        closed: { type: 'string', description: 'The id of one of your closed tabs (WebClosedTabs). Give this or `tab`, not both.' },
      },
    },
  },
]

/** The `tools/call` of one of these tools, or undefined. */
export function resourceCallOf(message: unknown): { id: string | number; name: string; args: Json } | undefined {
  if (!isObject(message) || message.method !== 'tools/call' || (typeof message.id !== 'string' && typeof message.id !== 'number')) return undefined
  const params = isObject(message.params) ? message.params : {}
  const name = params.name
  if (name !== CLOSED_TABS_TOOL && name !== DELETE_TAB_TOOL) return undefined
  return { id: message.id, name, args: isObject(params.arguments) ? params.arguments : {} }
}

/** The gatekeeper's request for a call; a string is the tool's own refusal (bad arguments). */
export function gateRequestOf(name: string, args: Json): Json | string {
  if (name === CLOSED_TABS_TOOL) return { op: 'closed' }
  const tab = args.tab, closed = args.closed
  if (tab !== undefined && typeof tab !== 'string') return '"tab" must be a tab id such as "t2"'
  if (closed !== undefined && typeof closed !== 'string') return '"closed" must be an id from WebClosedTabs'
  if (tab !== undefined && closed !== undefined) return 'give "tab" or "closed", not both'
  return { op: 'delete', ...(typeof tab === 'string' ? { tab } : {}), ...(typeof closed === 'string' ? { closed } : {}) }
}

/** The tool's text for the gatekeeper's answer. */
export function resultOf(name: string, answer: unknown): { text: string; isError: boolean } {
  const a = isObject(answer) ? answer : {}
  if (a.ok !== true) return { text: typeof a.why === 'string' ? a.why : 'the tether did not answer', isError: true }
  if (name === CLOSED_TABS_TOOL) {
    const list = Array.isArray(a.closed) ? a.closed.filter(isObject) : []
    const closed = list.map(c => ({ id: c.id, title: c.title, url: c.url, closedAt: typeof c.closedAt === 'number' ? new Date(c.closedAt).toISOString() : undefined, by: c.by }))
    return { text: JSON.stringify({ count: closed.length, closed }), isError: false }
  }
  return { text: 'Deleted: the tab went to the person\'s reserve. You can no longer see it or open it again.', isError: false }
}

export interface ResourceCallDeps {
  /** Reads a text file (the endpoint and the key); undefined when it cannot. */
  readText(path: string): Promise<string | undefined>
  endpointFile: string
  keyFile: string
  /** The gatekeeper's answer (tests replace the HTTP request). */
  post?(port: number, key: string, body: Json): Promise<unknown>
}

/** Posts to the gatekeeper on loopback with the agent's key. */
export function postToGate(port: number, key: string, body: Json, timeoutMs = 15_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request({
      host: '127.0.0.1', port, path: '/tether/resources', method: 'POST', timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-tether-key': key, host: `127.0.0.1:${port}` },
    }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', c => { text += c })
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(new Error(`the tether answered ${res.statusCode}`)); return }
        try { resolve(JSON.parse(text)) } catch { reject(new Error('the tether answered something that is not JSON')) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('the tether did not answer in time')))
    req.on('error', reject)
    req.end(data)
  })
}

/** Answers one call of these tools: the JSON-RPC response the client gets. Never throws. */
export async function answerResourceCall(call: { id: string | number; name: string; args: Json }, deps: ResourceCallDeps): Promise<Json> {
  const reply = (text: string, isError: boolean): Json => ({ jsonrpc: '2.0', id: call.id, result: { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) } })
  const body = gateRequestOf(call.name, call.args)
  if (typeof body === 'string') return reply(body, true)
  try {
    const endpoint = JSON.parse((await deps.readText(deps.endpointFile)) ?? 'null') as { port?: unknown } | null
    const key = (await deps.readText(deps.keyFile))?.trim()
    const port = endpoint?.port
    if (typeof port !== 'number' || !key) return reply('the tether\'s browser is not running: open the tether app', true)
    const r = resultOf(call.name, await (deps.post ?? postToGate)(port, key, body))
    return reply(r.text, r.isError)
  } catch (e) {
    return reply(`the tether did not answer (${e instanceof Error ? e.message : String(e)})`, true)
  }
}
