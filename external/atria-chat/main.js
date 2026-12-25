// @ts-check
// The app side: talks to the sould and keeps the conversation, so the pad may close and reopen.
import { createChat } from './lib/chat.js'
import { watchOutbox } from './lib/outbox.js'

/**
 * @typedef {import('../../extensions/skills/library/tether-dev/references/api/tether-ext').TetherMain} TetherMain
 * @typedef {import('./lib/chat.js').Item} Item
 * @typedef {{ invoke: { list(): Item[], send(text: string): void }, events: { item(item: Item): void } }} Channels
 */

/** @param {TetherMain} api */
export function activate(api) {
  /** @type {import('../../extensions/skills/library/tether-dev/references/api/tether-ext').MainIpc<Channels>} */
  const ipc = api.ipc()
  const setting = (/** @type {string} */ key) => String(api.settings.get(key) ?? '')
  const chat = createChat({
    setting,
    lastSession: { get: () => api.state.get('session'), set: session => api.state.update('session', session) },
    emit: item => {
      try { ipc.send('item', item) } catch (err) { api.log(`item not sent: ${/** @type {Error} */ (err).message}`) } // the window may be going away
    },
  })
  const outbox = watchOutbox({
    path: () => setting('outbox'),
    onMessage: chat.unprompted,
    onError: err => api.log(`outbox: ${err.message}`),
  })
  return [
    ipc.handle('list', () => chat.list()),
    ipc.handle('send', text => chat.send(text)),
    outbox,
    chat,
  ]
}
