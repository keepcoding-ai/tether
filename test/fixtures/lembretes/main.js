// @ts-check
// App half: the only owner of the list, kept in the extension's state.
import { randomUUID } from 'node:crypto'
import { add, normalize, remove, restore } from './lib/reminders.js'

export function activate(api) {
  const ipc = api.ipc()
  const read = () => normalize(api.state.get('items'))
  const write = (list) => {
    api.state.update('items', list)
    return list
  }

  return [
    ipc.handle('list', read),
    ipc.handle('add', (text) => write(add(read(), text, randomUUID()))),
    ipc.handle('remove', (id) => write(remove(read(), id))),
    ipc.handle('restore', (item, index) => write(restore(read(), item, index))),
  ]
}
