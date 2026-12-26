# being-client

The client of a "being": an agent living outside the tether that calls its tools and receives its events.
One file, `being-client.mjs`, Node 24, no dependencies. Copy it into your program.

```js
import { BeingClient, fileCursorStore } from './being-client.mjs'

const client = new BeingClient({
  endpointFile: `${home}/beings/endpoint.json`,
  keyFile: `${home}/beings/keys/being-ana.key`, // the file name is the being's id
  cursorStore: fileCursorStore('./ana.cursor'), // or any { load(), save(cursor) }
  onEvent: async (event) => {},  // { id, at, kind, origin, target?, from?, body?, data? }
  onGap: async (gap) => {},      // { asked, oldest, reason }: events were lost on the server
  onReplaced: () => {},          // another client took this being: this one stopped
  onState: (state, reason) => {}, // 'refused': who answers did not prove to be the tether; the key was not sent
})
await client.start()             // resolves when online
const tools = await client.listTools()
const result = await client.call('tool_name', { key: 'value' })
client.stop()
```
Events come one at a time, in order; the cursor is saved after `onEvent` resolves. Delivery is at least once:
make the handler idempotent by `event.id`. A rejected handler is retried with the same event.

## Away from the tether

The tether listens on `127.0.0.1` of its machine and nothing here changes that: no port of it is opened to the network. What
reaches it from elsewhere is a tunnel or proxy that you set up. Three options for that:

- `url`: the address, instead of `endpointFile` (give exactly one), with or without `/mcp/<beingId>`. No user, password or query
  in it. Gives up: finding the tether by itself when its port changes; you update the address.
- `serverPort`: the port the tether itself listens on (the one in `endpoint.json`), when the port you dial is another. Write it by
  hand; never take it from who answers. Gives up: the proof no longer covers the port you dial, so a program that takes that
  port and can reach the tether can relay the proof and get the key.
- `plainHttp: true`: allows `http:` to a host that is not loopback, refused by default (state `refused`, no request made). Gives
  up: whoever is on the way reads the key and everything else. Only for a container talking to its own host, or a link already
  ciphered by SSH or a VPN. `https:` needs nothing.

A container on the same machine (Docker Desktop, where this name leads to the host's `127.0.0.1`), the key file mounted read-only:

```js
new BeingClient({ url: 'http://host.docker.internal:47100', plainHttp: true, keyFile: '/run/secrets/being-ana.key', ... })
```

Another machine, by an SSH tunnel opened where the being runs: `ssh -N -L 127.0.0.1:9000:127.0.0.1:47100 user@tether-machine`

```js
new BeingClient({ url: 'http://127.0.0.1:9000', serverPort: 47100, keyFile: './being-ana.key', ... })
```

With the same port on both sides of the tunnel, leave `serverPort` out and the proof covers the port again.

## Protocol

- `endpoint.json` `{ v: 1, url }` and the key file are read again at every reconnect. Route: `<url>/mcp/<beingId>`.
- Every request carries `Authorization: Bearer <key>`. The key is a secret: never log it.
- Before each connection, prove the server (next section); never follow a redirect.
- MCP Streamable HTTP, 2025-06-18: `initialize`, `mcp-session-id`, `notifications/initialized`, `tools/*`.
- GET `accept: text/event-stream` with `Last-Event-ID`; each SSE `id:` is the cursor, also on frames without data.
- Notifications: `notifications/tether/event`, `.../gap`, `.../replaced` (do not reconnect).
- A server comment every 20 s; 45 s of silence drops the link. 404: new session. 401: retried.

## Proof of the server

`endpoint.json` outlives a crash, and another program may then hold the port. So before every connection (the first and each
reconnect, after reading the address again), with no key in the request:

1. `POST <url>/mcp/<beingId>/proof`, `content-type: application/json`, body `{ "nonce": cn }`: 32 fresh random bytes in lowercase hex.
2. The answer is 200 `{ "nonce": sn, "proof": p }`, both 64 lowercase hex digits.
3. Expect `p = hex(HMAC-SHA256(k, m))`, where `k` is the raw 32 bytes of `sha256(key text, trimmed)` and `m` is
   `"tether-being-server\n" + beingId + "\n" + port + "\n" + cn + "\n" + sn`; `port` is the one you dialed
   (or the configured `serverPort`), in decimal.
4. Compare in constant time. Only if equal send the key, to that same origin. Anything else (another status, a redirect, a
   timeout): do not send it, wait, read the address again. A 401 or 404 here is a tether too old to prove itself.

Dial `127.0.0.1` when the address says `localhost`: the tether does not listen on `::1`, and another program could, on the same
port. From a container, use a name that leads only to the host.

Limits. Who can read `beings.json` has the digest and can pass for the server. The port is in the proof, the host name is not: a
program at the same port of another address of that name can relay it. The proof is of the moment it is made and it does not
encrypt: beyond this machine, the link itself needs a cipher (TLS, SSH or a VPN).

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
