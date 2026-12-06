// What the agent reads about the browser, where the vendored server (vendor/tether-browser/, sealed by its manifests) says it
// wrong or not at all (Tether Browser V2b). The server is written for any host; in the tether its tabs are panes the person sees,
// `localhost` opens with her permission, and two tools are not offered. The proxy (mcp-proxy.mjs) runs between the agent's CLI and
// the server and applies these rules to the server's answers, as pure functions of the JSON-RPC messages:
//   - `initialize`: the server's `instructions` (the CLI puts them in the agent's context) say whose browser this is, how the local
//     network works, why WebEvaluate / WebSavePdf answer "Tool not found", that the agent closes the tabs it opens (WebCloseTab;
//     the person reopens them from the closed history), and what to do with a failed call (its id,
//     WebDiagnose, `tether trace`, the debug mode);
//   - `tools/list`: the one description that is wrong here (WebNavigate: "addresses inside the machine ... are refused"),
//     WebResize replaced in place by the tether's (automatic page size by default, agent-resources.ts RESIZE_TOOL_DEF), and the
//     tether's own tools of the tabs' lifecycle added at the end (agent-resources.ts: WebClosedTabs, WebDeleteTab; the
//     transports answer the calls of all three themselves).
// Nothing else is touched. A message that is not JSON, or an answer in a shape that is not the expected, goes through as it came.

import { RESIZE_TOOL, RESIZE_TOOL_DEF, RESOURCE_TOOLS } from './agent-resources.ts'
import { LIFECYCLE_RULE } from '../../app/shared/resource-life.ts'
import { LEASE_RULE } from '../../app/shared/resource-lease.ts'

/** The sentence of WebNavigate's description that is false in the tether (vendored server, TOOL_TEXTS.navigate). */
export const NAVIGATE_OLD = 'Only public http(s) addresses are reachable; addresses inside the machine or its private network are refused.'
/** What is true in the tether: the address of this machine or its network is asked of the person, the first time. */
export const NAVIGATE_NEW = 'Public http(s) addresses open directly. localhost and addresses of the local network open only with the person\'s permission, which the tether asks of her the first time (she may allow it once or for good); if she refuses, the call fails with LOCAL_NETWORK_DENIED and you should ask her instead of trying another way.'

export interface McpTextsOptions {
  /** The server was started with `--allow-evaluate` (the setting `extensions.browser.evaluate`). */
  evaluate: boolean
}

/** What to do when a call fails: keep its id, look with WebDiagnose and `tether trace`, ask for the debug mode. */
export const FAILED_CALL = 'When a call fails, keep the call id that ends the first line of the error ("(call <id>, ..."), run WebDiagnose, and run `node "$TETHER_CLI" trace <id>` in your shell: it prints the whole timeline of that call from the logs. If that is not enough and the debug mode is off, ask the person to turn on "Modo de depuração" in the tether\'s Settings (Navegador > Depuração): it takes effect at once, with no restart, and the next failure is recorded step by step.'

/** The tabs the agent opens are its own to look after: close what someone will come back to, delete what nobody needs. */
export const OWN_TABS = `The tabs you open are yours to look after: when you finish what you opened a tab for, close it with WebCloseTab if you or the person will come back to it (WebClosedTabs lists your closed tabs, and the person reopens them from the tether's history), or delete it with WebDeleteTab if nobody needs it any more. Leave a tab open for the person only when she needs it, and say why in the conversation. A tab of yours closes after 30 minutes without use; when you need one longer (a long login, a page you watch), ask for a lease with WebLease and a reason, right after opening it or before it runs out. ${LEASE_RULE} ${LIFECYCLE_RULE}`

/** The server's `instructions`: whose browser this is, the local network, what is not offered and why, the tabs are the agent's to close, a failed call. */
export function serverInstructions(o: McpTextsOptions): string {
  return [
    'These tools drive browser tabs inside the tether (the app the person is working in), not the person\'s own Chrome. The tabs are panes she sees on her screen, in a Browser desk, each marked with your name; she can take a tab from you, pause it or close it. They start without her logins: when a site needs one, use WebAskUser to ask her to log in; never ask her for a password.',
    'localhost and addresses of the local network open only with the person\'s permission, which the tether asks of her the first time; if she refuses, the call fails with LOCAL_NETWORK_DENIED and you should ask her what to do.',
    o.evaluate
      ? 'WebSavePdf is not offered in the tether. A call to a tool that is not in your list fails with "Tool not found": that is because it does not exist here, not a mistake of yours.'
      : 'WebEvaluate (run JavaScript in the page) is off: the person has not turned on "extensions.browser.evaluate" in the tether\'s settings. WebSavePdf is never offered in the tether. A call to either fails with "Tool not found" because they are not offered here, not because of a mistake of yours; to read the page use WebSnapshot, WebRead, WebFind and WebScreenshot.',
    OWN_TABS,
    FAILED_CALL,
  ].join('\n\n')
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The answer to `initialize` with our instructions in place of the server's (it has none). Other shapes come back as given. */
export function patchInitializeResult(result: unknown, o: McpTextsOptions): unknown {
  if (!isObject(result)) return result
  return { ...result, instructions: serverInstructions(o) }
}

/**
 * The answer to `tools/list` with WebNavigate's description corrected (any tool without the old sentence is left alone) and the
 * lifecycle tools of agent-resources.ts at the end (once: a server that already lists one of them keeps its own).
 */
export function patchToolsListResult(result: unknown): unknown {
  if (!isObject(result) || !Array.isArray(result.tools)) return result
  const tools = result.tools.map(t => {
    if (isObject(t) && t.name === RESIZE_TOOL) return { ...RESIZE_TOOL_DEF }
    return isObject(t) && typeof t.description === 'string' && t.description.includes(NAVIGATE_OLD) ? { ...t, description: t.description.replace(NAVIGATE_OLD, NAVIGATE_NEW) } : t
  })
  const names = new Set(tools.map(t => (isObject(t) ? t.name : undefined)))
  // A list that is paged: the tools go once, on the last page.
  if (result.nextCursor === undefined) for (const t of RESOURCE_TOOLS) if (!names.has(t.name)) tools.push({ ...t })
  return { ...result, tools }
}

/** Follows one connection: which request id asked what, so the answer can be recognized. */
export class McpRewriter {
  private readonly asked = new Map<string | number, string>()
  private readonly opts: McpTextsOptions

  constructor(opts: McpTextsOptions) { this.opts = opts }

  /** A line from the agent's CLI to the server: noted, never changed. */
  fromClient(line: string): string {
    try {
      const m = JSON.parse(line) as unknown
      if (isObject(m) && typeof m.method === 'string' && (typeof m.id === 'string' || typeof m.id === 'number')) {
        if (this.asked.size > 1000) this.asked.clear()
        this.asked.set(m.id, m.method)
      }
    } catch { /* not JSON: the server will say so */ }
    return line
  }

  /** A line from the server to the CLI: the answers to `initialize` and `tools/list` are rewritten, the rest passes untouched. */
  fromServer(line: string): string {
    let m: unknown
    try { m = JSON.parse(line) } catch { return line }
    if (!isObject(m) || (typeof m.id !== 'string' && typeof m.id !== 'number') || !('result' in m)) return line
    const method = this.asked.get(m.id)
    if (method === undefined) return line
    this.asked.delete(m.id)
    if (method === 'initialize') return JSON.stringify({ ...m, result: patchInitializeResult(m.result, this.opts) })
    if (method === 'tools/list') return JSON.stringify({ ...m, result: patchToolsListResult(m.result) })
    return line
  }
}
