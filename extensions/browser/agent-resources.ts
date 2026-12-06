// The agent's tools for the lifecycle of its tabs (app/shared/resource-life.ts), beside the vendored server's (which is sealed
// by its manifests and knows only WebCloseTab):
//   WebClosedTabs  its closed tabs (id, title, address, when): what it or the person may come back to; it opens one again
//                  with WebNewTab at the address;
//   WebDeleteTab   a tab it no longer needs, open (`tab`, the id WebTabs gives; default the active one) or closed (`closed`,
//                  an id of WebClosedTabs), goes to the person's reserve: out of the agent's sight, until she restores it or
//                  it expires.
//   WebLease       another lease on an open tab of the agent's (`tab`, default the active one): `minutes` from now, up to 8 h,
//                  with a `reason` (required); asked again to renew. Every lease is logged (app/shared/resource-lease.ts).
//   WebResize      replaces the server's (which refuses to resize a page it does not own): the visible tab defines the page
//                  size; the agent fixes one on its active tab to test a dimension, and `mode: "auto"` gives it back.
// The transports answer them before the server sees them (mcp-proxy.mjs over stdio, daemon.ts over HTTP): the call goes to
// the gatekeeper, `POST /tether/resources` with the agent's own key (gate.ts), so the owner is the key's slot and nothing else.
// The definitions join the server's list in mcp-texts.ts (`patchToolsListResult`).
import { request } from 'node:http'
import { LIFECYCLE_RULE } from '../../app/shared/resource-life.ts'
import { LEASE_POLICY, LEASE_RULE, parseSpan, spanText } from '../../app/shared/resource-lease.ts'

export const CLOSED_TABS_TOOL = 'WebClosedTabs'
export const DELETE_TAB_TOOL = 'WebDeleteTab'
export const RESIZE_TOOL = 'WebResize'
export const LEASE_TOOL = 'WebLease'
/** The sides a fixed size may have (the server's own limits for WebResize). */
export const RESIZE_MIN = 100
export const RESIZE_MAX = 4000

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
  {
    name: LEASE_TOOL,
    description: `Ask for another lease on an open tab of yours. By default a tab you open closes after 30 minutes without use (the tether reminds you a little before; with no answer it closes the tab, "prazo vencido"). Give \`minutes\` from now (up to ${spanText(LEASE_POLICY.tab.ceilingMs)}) and the \`reason\` you need it that long; ask again to renew. Every lease is logged for the person. ${LEASE_RULE}`,
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: 'Open tab id such as "t2". Default: the active tab.' },
        minutes: { type: 'number', description: `How long from now, in minutes (up to ${LEASE_POLICY.tab.ceilingMs / 60_000}).` },
        reason: { type: 'string', description: 'Why you need the tab that long (required).' },
      },
      required: ['minutes', 'reason'],
    },
  },
]

/**
 * WebResize as the tether offers it, in place of the server's definition (mcp-texts.ts patchToolsListResult): automatic by
 * default, fixed only to test a dimension.
 */
export const RESIZE_TOOL_DEF: Json = {
  name: RESIZE_TOOL,
  description: 'Size of your active tab\'s page. By default it is automatic: the page follows the tab the person sees, as a browser window\'s page follows the window, and keeps its last size while the tab is out of sight. Give width and height to fix the page at that size, only to test a dimension (a layout at a given width, for example); give mode "auto" to give the size back to the tab when you are done. When the person takes the tab, a fixed size ends and the tab is automatic again. Returns the size measured in the page and the mode.',
  inputSchema: {
    type: 'object',
    properties: {
      width: { type: 'integer', minimum: RESIZE_MIN, maximum: RESIZE_MAX, description: `Width in pixels to fix, ${RESIZE_MIN} to ${RESIZE_MAX} (with height).` },
      height: { type: 'integer', minimum: RESIZE_MIN, maximum: RESIZE_MAX, description: `Height in pixels to fix, ${RESIZE_MIN} to ${RESIZE_MAX} (with width).` },
      mode: { type: 'string', enum: ['auto'], description: '"auto": the page follows the tab again (give no width or height with it).' },
    },
  },
}

/** The `tools/call` of one of these tools, or undefined. */
export function resourceCallOf(message: unknown): { id: string | number; name: string; args: Json } | undefined {
  if (!isObject(message) || message.method !== 'tools/call' || (typeof message.id !== 'string' && typeof message.id !== 'number')) return undefined
  const params = isObject(message.params) ? message.params : {}
  const name = params.name
  if (name !== CLOSED_TABS_TOOL && name !== DELETE_TAB_TOOL && name !== RESIZE_TOOL && name !== LEASE_TOOL) return undefined
  return { id: message.id, name, args: isObject(params.arguments) ? params.arguments : {} }
}

/** The gatekeeper's request for a call; a string is the tool's own refusal (bad arguments). */
export function gateRequestOf(name: string, args: Json): Json | string {
  if (name === CLOSED_TABS_TOOL) return { op: 'closed' }
  if (name === RESIZE_TOOL) return resizeRequestOf(args)
  if (name === LEASE_TOOL) {
    const ms = parseSpan(args.minutes)
    if (ms === undefined) return 'give "minutes": how long from now, in minutes'
    if (typeof args.reason !== 'string' || !args.reason.trim()) return 'give the "reason" you need the tab that long'
    if (args.tab !== undefined && typeof args.tab !== 'string') return '"tab" must be a tab id such as "t2"'
    return { op: 'lease', minutes: ms / 60_000, reason: args.reason, ...(typeof args.tab === 'string' ? { tab: args.tab } : {}) }
  }
  const tab = args.tab, closed = args.closed
  if (tab !== undefined && typeof tab !== 'string') return '"tab" must be a tab id such as "t2"'
  if (closed !== undefined && typeof closed !== 'string') return '"closed" must be an id from WebClosedTabs'
  if (tab !== undefined && closed !== undefined) return 'give "tab" or "closed", not both'
  return { op: 'delete', ...(typeof tab === 'string' ? { tab } : {}), ...(typeof closed === 'string' ? { closed } : {}) }
}

/** WebResize's request: a size fixes, mode "auto" gives the size back to the tab; a string is the refusal. */
function resizeRequestOf(args: Json): Json | string {
  const { width, height, mode } = args
  const side = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= RESIZE_MIN && n <= RESIZE_MAX
  if (mode !== undefined) {
    if (mode !== 'auto') return 'mode can only be "auto"; to fix a size give width and height'
    if (width !== undefined || height !== undefined) return 'give mode "auto" or width and height, not both'
    return { op: 'resize', mode: 'auto' }
  }
  if (!side(width) || !side(height)) return `give width and height, integers from ${RESIZE_MIN} to ${RESIZE_MAX}, or mode "auto"`
  return { op: 'resize', width, height }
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
  if (name === RESIZE_TOOL) return { text: JSON.stringify({ mode: a.mode, width: a.width, height: a.height }), isError: false }
  if (name === LEASE_TOOL) return { text: JSON.stringify({ tab: a.tab, until: a.until, reason: a.reason, renewals: a.renewals }), isError: false }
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
