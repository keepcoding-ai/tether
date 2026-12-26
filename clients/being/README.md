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
  onReplaced: () => {},          // another client took this being: this one waits (see Replaced)
  onState: (state, reason) => {}, // 'refused': who answers did not prove to be the tether; the key was not sent
  onSlow: (call) => {},          // optional: a call still waits (see Calls)
})
await client.start()             // resolves when online
const found = await client.call('find', { query: 'create desk' })      // what the tether can do, by words
const whole = await client.call('describe', { id: 'desks.create' })    // one function: its input and its output
const result = await client.call('run', { id: 'desks.create', input: { name: 'Study' } })
client.stop()
```
Events come one at a time, in order; the cursor is saved after `onEvent` resolves. Delivery is at least once:
make the handler idempotent by `event.id`. A rejected handler is retried with the same event.
A cursor that could not be saved is told as `error` and tried again by itself; the events go on meanwhile.

The tools are always these three. `structuredContent` of `run` is `{ ok: true, output }`, or `{ ok: false, code, message }` with
`isError`. What a being does not reach answers as what does not exist.

## Calls

A call has no deadline: `call` waits as long as it takes, for the connection and for the answer, and a function that takes an
hour is answered after an hour. The option `callTimeoutMs` is accepted and ignored. What ends a call:

- its answer, or an HTTP error of the tether;
- its own connection falling (tetherd died, the socket was reset), or its session ending on the server;
- `stop()`, and being replaced (next section);
- your signal: `client.call(name, args, { signal })`. It ends the wait; an act already asked for goes on in the tether.

A call that was sent and will have no answer fails with `error.code === 'call-outcome-unknown'`: the act may have happened, and
the client did not and will not send it again. Look at what is there before repeating it. An error without that code came before
the call was sent, or is what the tether answered. The one resend is after a 404 or a 401, given before the request is looked at.

While there is no connection a call waits for one, also before `start()`. To see that a slow call is alive, give `onSlow`. It
is called after `slowMs` (30 s by default) and then every `slowMs`, for each request still waiting, `listTools` included, with
`{ id, method, name, waitedMs, state, events }`:

- `id`: a number, the same for the whole call; `method`: `tools/call` or `tools/list`; `name`: the tool (`find`, `describe`, `run`);
- `state`: `no-session` (not sent yet: it waits for the stream to be open) or `sent`; `events`: whether the event stream is open.

The arguments and the answer are never in it. Its timer ends with the call and does not hold the process; what it throws is
ignored.

A call's requests do not go by `fetch`, which gives up by itself after 300 s without headers or with a silent body. If your
program puts a deadline of its own around `call`, it brings back the risk of repeating an act that is still going on.

## When the stream falls

The events come on one long request, and it can fall, or go silent for `silenceMs` (45 s by default), with the tether alive. The
client then tries again, at growing intervals (`minDelayMs` to `maxDelayMs`) that go back to the first only when a stream brings
a frame or a comment, not when it merely opens. Each try reads the address and the key again, asks for the proof, and goes on
with the same session, from the cursor:

| What it finds | What happens | Calls already sent |
| --- | --- | --- |
| the session is there | its stream opens again | go on, and get their answers |
| no way to the server, no proof, a timeout, a 5xx | tries again; the session is kept | go on while their own connections do |
| 400, 401 or 404 for the session, another address or another key | a new session | `call-outcome-unknown`, once the server ends them |
| 409, or the replaced notice | gives way (next section) | `call-outcome-unknown` |

Events: what was published meanwhile arrives after the reopening, in order; a frame cut in the middle was not received, so it
comes again whole. The one hole is before the first cursor: if the very first stream of a being falls before any frame came,
there is nothing to go on from, and what was published in between is not sent.

A call made while there is no stream waits and is sent once, when the stream is open: before that the server at the address has
not proved itself, and the key goes with every call.

States: `offline` with the reason, `connecting`, and `online` when the stream is open. `offline` is about the events and new
calls; it does not say that a call already sent was lost: only the call itself tells that. `refused` takes the place of `offline`
when who answers at the address did not prove to be the tether.

## Replaced

A being has one connection: a client that connects takes it from the one that was there. The one replaced gets `onReplaced`, once
per replacement, and the state `replaced`. It keeps its cursor and, every `returnMs` (15 s by default, with some jitter), asks
for the connection only if nobody has it. While the other client is there, it waits quietly and `call` fails at once. When the
other is gone, it is `online` again and receives from its own cursor what it missed. So of two clients that run forever the
newest keeps the connection, and the older returns when that one stops.

`stop()` ends the wait. `returnMs: 0` makes a replaced client stop for good. With a tether that does not know how to give the
connection only if free, the client stays `replaced`: it only asks for the proof, so it returns if that tether is updated.

## Protocol

- `endpoint.json` `{ v: 1, url }` and the key file are read again at every reconnect. Route: `<url>/mcp/<beingId>`.
- Every request carries `Authorization: Bearer <key>`. The key is a secret: never log it.
- Before each connection, prove the server (next section); never follow a redirect.
- MCP Streamable HTTP, 2025-06-18: `initialize`, `mcp-session-id`, `notifications/initialized`, `tools/*`.
- GET `accept: text/event-stream` with `Last-Event-ID`; each SSE `id:` is the cursor, also on frames without data.
- Notifications: `notifications/tether/event`, `.../gap`, `.../replaced` (do not reconnect; ask only if free).
- A server comment every 20 s; 45 s of silence drops the stream. After a fall: the proof, a `ping` on the known session (200: it
  lives; 400, 401, 404: `initialize`; 409: replaced), then the GET on it. The `ping` comes first because the GET of a replaced
  session opens with 200 and only then brings the notice.
- Only if free: `initialize` with the header `tether-if-free: 1`. 409, with nothing of the other client touched, while one is
  there: its stream is open, a request of it is being answered, or either was so in the last 5 s. Send it only when the proof's
  answer has `ifFree: true`: an older tether ignores the header and replaces the other client.
- 409 on any other request: this session was replaced.

## Proof of the server

`endpoint.json` outlives a crash, and another program may then hold the port. So before every connection (the first and each
reconnect, after reading the address again), with no key in the request:

1. `POST <url>/mcp/<beingId>/proof`, `content-type: application/json`, body `{ "nonce": cn }`: 32 fresh random bytes in lowercase hex.
2. The answer is 200 `{ "nonce": sn, "proof": p }`, both 64 lowercase hex digits; other fields say what the tether knows (`ifFree`).
3. Expect `p = hex(HMAC-SHA256(k, m))`, where `k` is the raw 32 bytes of `sha256(key text, trimmed)` and `m` is
   `"tether-being-server\n" + beingId + "\n" + port + "\n" + cn + "\n" + sn`; `port` is the one you dialed, in decimal.
4. Compare in constant time. Only if equal send the key, to that same origin. Anything else (another status, a redirect, a
   timeout): do not send it, wait, read the address again. A 401 or 404 here is a tether too old to prove itself.

Dial `127.0.0.1` when the address says `localhost`: the tether does not listen on `::1`, and another program could, on the same
port.

Limits. Who can read `beings.json` has the digest and can pass for the server. The proof is of the moment it is made and
it does not encrypt.

## Reach

A being registered from the operating system account that runs tetherd (`tether beings add`) is born with total reach: every
desk and the tether itself, which is all the power the person has in it. `--isolated` registers one that reaches only its own
desks and the panes in them.

The record isolates a well-behaved being. It is no fence against one that wants to get around it: a program of the same account
can do whatever that account can. Real isolation asks for another operating system account.

## Lab bench
`node clients/being/bench.mjs --root <dir> --being "Lab One"` (from a tether tree with `app/dist` built) runs the app,
window hidden, and its tetherd on a home, preferences folder and pipe of their own, and prints the paths a client
needs: `<dir>/home/beings/endpoint.json` and `<dir>/home/beings/keys/being-lab-one.key`. Beings are kept across restarts.
`--being <Name>` registers an isolated being: its own desks and the panes in them. `--total <Name>` registers one that
reaches every desk and the tether itself, or makes an existing one so.
Ctrl+C stops it; if it is killed with no signal, the next start on the same `--root` stops what was left.
