// @ts-check
// Drives `api.synced` for a test (test/e2e/sync-homes.ts): every call of the API by request, what the listeners heard, and the
// reservation of a number as the API's own comment tells an extension to do it. Bytes cross the pipe as base64.

/** @typedef {import('../../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherDaemon} TetherDaemon */

/** @param {TetherDaemon} api */
export function activate(api) {
  const { synced } = api
  /** @type {{ paths?: string[] }[]} */
  let changes = []
  let sends = 0
  /** The block this machine is after, and the one it holds for good. */
  let wanted = 0
  let confirmed = 0
  /** @type {string[]} */
  const lost = []

  const block = (/** @type {number} */ n) => `blocks/${n}.json`
  const claim = async () => {
    for (;; wanted++) {
      try { await synced.write(block(wanted), JSON.stringify({ machine: await synced.machine(), v: 1 }), { was: null }); return } catch (e) {
        if (/** @type {{ code?: string }} */ (e).code !== 'changed') throw e
      }
    }
  }
  const look = async () => {
    if (!wanted || confirmed) return
    const holder = JSON.parse(await synced.readText(block(wanted))).machine
    if (holder !== await synced.machine()) { lost.push(`${wanted}:${holder}`); wanted++; await claim() } else if (await synced.isSent(block(wanted))) confirmed = wanted
  }

  return [
    synced.onDidChange((e) => { changes.push(e) }),
    synced.onDidSend(() => { sends++; void look().catch((e) => { lost.push(String(e)) }) }),
    api.requests.handle('call', async (/** @type {{ op: 'write' | 'appendLine' | 'rm' | 'readText' | 'readdir' | 'list' | 'isSent' | 'machine' | 'connected' | 'conflicts' | 'settle', args: any[] }} */ { op, args }) =>
      await /** @type {(...a: any[]) => Promise<unknown>} */ (synced[op])(...args) ?? null),
    api.requests.handle('write-bytes', async (/** @type {{ path: string, base64: string }} */ a) => await synced.write(a.path, new Uint8Array(Buffer.from(a.base64, 'base64')))),
    api.requests.handle('read-bytes', async (/** @type {{ path: string }} */ a) => Buffer.from(await synced.readBytes(a.path)).toString('base64')),
    api.requests.handle('read-lost', async (/** @type {{ id: string }} */ a) => Buffer.from(await synced.readLost(a.id)).toString('base64')),
    api.requests.handle('heard', () => { const out = { changes, sends }; changes = []; sends = 0; return out }),
    api.requests.handle('reserve', async (/** @type {{ from: number }} */ a) => { wanted = a.from; await claim(); return wanted }),
    api.requests.handle('reservation', () => ({ wanted, confirmed, lost })),
  ]
}
