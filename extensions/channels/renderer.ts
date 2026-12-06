// The channels extension in the app. The channel's pane (reading) is here (U1a); the speaking box comes in its own slice (U1b);
// the commands, the picker and the menus are U2 (renderer/commands.ts, renderer/menus.ts); the marks (unread, "to you") and the
// top bar icon are U3 (renderer/marks.ts, renderer/status.ts).
import type { Disposable, TetherUi } from '../../app/renderer/ext-api.ts'
import { createChannelPanes } from './renderer/local-panes.ts'
import { createChannel, createCommands, createDirectory, joinAgent, starChannel, type Directory } from './renderer/commands.ts'
import { holds } from './renderer/holds.ts'
import { channelEmbeds } from './renderer/embed.ts'
import { createMarks } from './renderer/marks.ts'
import { createMenus } from './renderer/menus.ts'
import { createNotifier } from './renderer/notify.ts'
import { createStatus } from './renderer/status.ts'
import { failedDialog, refusalWords } from './renderer/texts.ts'

import { channelPaneId } from './manifest.ts'

export { manifest } from './manifest.ts'

export function activate(ui: TetherUi): Disposable[] {
  const raw = createDirectory(ui)
  // Every internal reader (commands, popover, panes, the feed) gets the list marked `linked` by the extensions that own the records;
  // `refresh()` answers marked too (a command picks from what it returns). The raw directory is never mutated.
  const directory: Directory = {
    ...raw,
    list: () => channelEmbeds.markLinked(raw.list()),
    refresh: async () => channelEmbeds.markLinked(await raw.refresh()),
  }
  // The marks hear the daemon's `line` before the panes do: a line seen the moment it comes never counts as unread.
  const marks = createMarks(ui, directory)
  const panes = createChannelPanes(ui, marks, directory.list)
  // `#name` of an existing channel is a link on every surface, and tether://channel/<id> opens it: the core asks this cache, never the daemon.
  const links = ui.links.provideChannels({
    list: () => directory.list().map(c => ({ id: c.id, name: c.name, ...(c.closed !== undefined ? { closed: true } : {}) })),
    open: (id, opts) => {
      const c = directory.list().find(x => x.id === id)
      if (!c) { void ui.dialogs.ask(failedDialog('Abrir canal', 'unknown-channel')).catch(() => undefined); return 'none' }
      // Already open anywhere: brought forward as always, unless the link is an agent's quiet one (it is only signed by the caller).
      // New with a desk (an agent's link): born there, behind.
      const exists = ui.panes.find(channelPaneId(c.id)) !== undefined
      if (exists && opts?.quiet) return 'revealed'
      if (!exists && opts?.deskId) return panes.openOn(c.id, opts.deskId, c.name) ? 'born' : 'none'
      panes.open(c.id, c.name)
      return exists ? 'revealed' : 'born'
    },
    paneOf: id => (ui.panes.find(channelPaneId(id)) ? channelPaneId(id) : undefined),
  })
  // Feed C: what the Regency reads of the channels (the directory, the marks as counts) and the channel's view it embeds.
  // The marks notify after each directory refresh too (their sync asks the directory), so one subscription covers both.
  const feed = channelEmbeds.publish({
    list: directory.list,
    marksOf: id => {
      const first = marks.firstCall(id)
      return { unread: marks.of(id).unread, toMe: marks.of(id).toMe, asks: marks.asksOf(id).length, owed: marks.owedOf(id).length, ...(first ? { first } : {}) }
    },
    onDidChange: marks.onDidChange,
    mount: (host, channelId, opts) => panes.mountEmbed(host, channelId, opts),
    openSpeech: (channel, seq) => panes.openSpeech(channel, seq),
    create: async name => {
      const r = await createChannel(ui, name)
      if (!('channel' in r)) return { refusal: refusalWords(r.code) }
      await directory.refresh().catch(() => {})
      return { ok: true, id: r.channel.id }
    },
    join: async (channelId, agent) => {
      const r = await joinAgent(ui, channelId, agent)
      if (!('ok' in r)) return { refusal: refusalWords(r.code) }
      await directory.refresh().catch(() => {})
      return { ok: true }
    },
    star: async (channelId, on) => {
      const r = await starChannel(ui, channelId, on)
      if (!('starred' in r)) return { refusal: refusalWords(r.code) }
      await directory.refresh().catch(() => {})
      return { ok: true }
    },
    openOn: (channelId, deskId) => {
      const name = directory.list().find(c => c.id === channelId)?.name
      return panes.openOn(channelId, deskId, name) ? { ok: true } : { refusal: 'Não foi possível abrir o canal nessa mesa.' }
    },
  })
  return [
    feed,
    links,
    ...directory.disposables, ...marks.disposables, ...panes.disposables,
    ...createStatus(ui, marks, directory.list),
    ...createNotifier(ui, marks, { nameOf: id => directory.list().find(c => c.id === id)?.name ?? id, openSpeech: (id, seq) => panes.openSpeech(id, seq), peekSpeech: (id, seq) => panes.peekSpeech(id, seq) }),
    ...createCommands(ui, { open: panes.open, directory }),
    ...createMenus(ui, directory, panes.open, panes.openAtDesk),
    ...holds(ui, directory.memberIds),
  ]
}
