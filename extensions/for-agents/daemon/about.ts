// What a notice of for-agents is about and the verb that opens it (DeliveryMessage.about). A pane or a desk the addressee no
// longer reaches has no `open`: the call would only be refused.
import type { DeliveryAbout, DoorDesks } from '../../../src/daemon/door/types.ts'

export const aboutPane = (id: string, verb: 'read-screen' | 'last-answer' = 'read-screen'): DeliveryAbout =>
  ({ kind: 'pane', id, open: { ns: 'agents', verb, args: { guia: id } } })

export const aboutDesk = (id: string): DeliveryAbout => ({ kind: 'desk', id, open: { ns: 'agents', verb: 'list', args: { desk: id } } })

/** Several panes in one notice: the pane when it is only one, else the desk they are all in; panes of many desks are no one thing. */
export function aboutPanes(desks: Pick<DoorDesks, 'deskOf'>, panes: readonly string[]): { about?: DeliveryAbout } {
  if (panes.length === 1) return { about: aboutPane(panes[0]!) }
  const [desk, ...others] = new Set(panes.map((id) => desks.deskOf(id)?.id))
  return desk !== undefined && others.length === 0 ? { about: aboutDesk(desk) } : {}
}
