# being-client

The client of a "being": an agent living outside the tether that calls its tools and receives its events.
One file, `being-client.mjs`, Node 24, no dependencies. Copy it into your program.

```js
import { BeingClient, fileCursorStore } from './being-client.mjs'

const client = new BeingClient({
  endpointFile: `${home}/beings/endpoint.json`,
  keyFile: `${home}/beings/keys/being-ana.key`, // the file name is the being's id
  cursorStore: fileCursorStore('./ana.cursor'), // or any { load(), save(cursor) }
  onEvent: async (event) => {},  // { id, at, kind, origin, target?, open?, from?, body?, data? }
  onGap: async (gap) => {},      // { asked, oldest, reason }: events were lost on the server
  onReplaced: () => {},          // another client took this being: this one stopped
  onState: (state, reason) => {},
})
await client.start()             // resolves when online
const found = await client.call('find', { query: 'create desk' })      // what the tether can do, by words
const whole = await client.call('describe', { id: 'desks.create' })    // one function: its input and its output
const result = await client.call('run', { id: 'desks.create', input: { name: 'Study' } })
client.stop()
```
Events come one at a time, in order; the cursor is saved after `onEvent` resolves. Delivery is at least once:
make the handler idempotent by `event.id`. A rejected handler is retried with the same event.

The tools are always these three. `structuredContent` of `run` is `{ ok: true, output }`, or `{ ok: false, code, message }` with
`isError`. What a being does not reach answers as what does not exist.

## Protocol

- `endpoint.json` `{ v: 1, url }` and the key file are read again at every reconnect. Route: `<url>/mcp/<beingId>`.
- Every request carries `Authorization: Bearer <key>`. The key is a secret: never log it.
- MCP Streamable HTTP, 2025-06-18: `initialize`, `mcp-session-id`, `notifications/initialized`, `tools/*`.
- GET `accept: text/event-stream` with `Last-Event-ID`; each SSE `id:` is the cursor, also on frames without data.
- Notifications: `notifications/tether/event`, `.../gap`, `.../replaced` (do not reconnect).
- A server comment every 20 s; 45 s of silence drops the link. 404: new session. 401: retried.

## Reach

A being registered from the operating system account that runs tetherd (`tether beings add`) is born with total reach: every
desk and the tether itself, which is all the power the person has in it. `--isolated` registers one that reaches only its own
desks and the panes in them.

The record isolates a well-behaved being. It is no fence against one that wants to get around it: a program of the same account
can do whatever that account can. Real isolation asks for another operating system account or a container.

## Lab bench
`node clients/being/bench.mjs --root <dir> --being "Lab One"` (from a tether tree with `app/dist` built) runs the app,
window hidden, and its tetherd on a home, preferences folder and pipe of their own, and prints the paths a client
needs: `<dir>/home/beings/endpoint.json` and `<dir>/home/beings/keys/being-lab-one.key`. Beings are kept across restarts.
`--being <Name>` registers an isolated being: its own desks and the panes in them. `--total <Name>` registers one that
reaches every desk and the tether itself, or makes an existing one so.
Ctrl+C stops it; if it is killed with no signal, the next start on the same `--root` stops what was left.
