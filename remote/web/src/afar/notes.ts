// The device's half of the family `notes` (src/remote/afar/notes.ts). An ask of it that got a line is answered here, by its key;
// ./house.ts is the one to read as a model. The note's screen already asks by the pane's id (extensions/note/files.ts): here
// each ask is the house's present line, and `items.changed` is the event the screen listens to.
import type { AfarOp } from '../../../../src/remote/afar/index.ts'
import type { OpName } from '../../../../src/remote/index.ts'
import type { AfarWire, AskBody, DeviceFamily } from './kinds.ts'

export function notesFamily(wire: AfarWire): DeviceFamily {
  // The notes' lines are the table's own, not of the screen's ranges.
  const line = (op: OpName) => (body: AskBody): Promise<Record<string, unknown>> => wire.call(op as AfarOp, body)
  return {
    ext: {
      'note/list': () => line('notes.list')({}),
      'note/read': ({ paneId }) => line('notes.read')({ paneId }),
      'note/write': ({ paneId, text, base }) => line('notes.write')({ paneId, text, base }),
    },
    events: {
      'items.changed': (b) => { if (b.kind === 'note' && typeof b.id === 'string') wire.emit({ t: 'ext-event', ext: 'note', name: 'note', payload: { id: b.id } }) },
    },
  }
}
