// "Open beside" in an issue's channel menu: reveal the channel's pane when it is already open, otherwise open one to the right of the issue.
export interface BesideDoors {
  /** Whether a pane with this id exists (on any desk). */
  find: (paneId: string) => boolean
  reveal: (paneId: string) => void
  open: (pane: { id: string; title: string; channelId: string }, from: string) => void
  channels: () => ReadonlyArray<{ id: string; name: string; closed?: boolean }>
  paneId: (channel: string) => string
}

export function openChannelBeside(doors: BesideDoors, channel: string, from: string): void {
  const id = doors.paneId(channel)
  if (doors.find(id)) { doors.reveal(id); return }
  const room = doors.channels().find((c) => c.id === channel)
  if (!room || room.closed || !doors.find(from)) return
  doors.open({ id, title: `#${room.name}`, channelId: channel }, from)
}
