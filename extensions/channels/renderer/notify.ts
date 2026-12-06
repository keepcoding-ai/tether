// The desktop notification of a speech addressed to the person (channels): the wiring. A line (or a poll) for her, or a ❓ an
// agent put on a speech of hers, becomes a system notification when the window is out of focus or that channel's pane is not in
// front; the per-channel level and the coalescing are in notify-rules.ts. Cost: one listener per event kind for the whole app and
// one timer that exists only while a notification waits its window; nothing per channel, per agent or per pane at rest.
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { LineEvent, PollEvent } from '../daemon/fanout.ts'
import { reactionKey } from '../rules.ts'
import { channelPaneId } from '../manifest.ts'
import { firstLineOf } from '../mark-board.ts'
import type { Marks } from './marks.ts'
import { createCoalescer, isForPerson, isSpeechOfOthers, notifyRefusal, openNotice, readNotifyLevel, type Hit, type Toast } from './notify-rules.ts'
import { DEFAULT_MODERATOR_NAME } from './view-model.ts'

export interface NotifyDeps {
  nameOf(channelId: string): string
  /** Goes to a speech of a channel (the pane comes forward and shows it). */
  openSpeech(channelId: string, seq: number): boolean
  /** Shows a speech of a channel in the quick view, with no tab made; false when it could not. */
  peekSpeech(channelId: string, seq: number): boolean
}

const storage = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

export function createNotifier(ui: TetherUi, marks: Marks, deps: NotifyDeps): Disposable[] {
  const coalescer = createCoalescer(deps.nameOf)
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const moderator = (): string => ui.settings.get<string>('moderatorName') ?? DEFAULT_MODERATOR_NAME
  const windowFocused = (): boolean => document.hasFocus() && document.visibilityState === 'visible'
  const paneShown = (channelId: string): boolean => ui.panes.activeId() === channelPaneId(channelId)

  // The main shows the toast (the app's identity, the bell's mute) and, on a click, brings the window back before the renderer is told.
  const report = (line: string): void => { try { ui.osToast.report(line) } catch { /* the log is a courtesy */ } }
  const show = (t: Toast): void => {
    report(`notify: toast of #${deps.nameOf(t.channelId)} (${t.channelId}) seq ${t.seq} sent to the main ("${t.title}", ${t.count} speech${t.count > 1 ? 'es' : ''})`)
    try { ui.osToast.show({ title: t.title, body: t.body, target: { kind: 'channel', id: t.channelId, seq: t.seq } }) } catch (e) { console.error('channels notification', e) }
  }

  const arm = (): void => {
    if (timer || disposed) return
    const left = coalescer.nextIn(Date.now())
    if (left === undefined) return
    timer = setTimeout(() => {
      timer = undefined
      if (disposed) return
      for (const t of coalescer.due(Date.now())) show(t)
      arm()
    }, left + 20)
  }

  const hit = (h: Hit): void => {
    const t = coalescer.offer(h, Date.now())
    if (t) show(t)
    else { report(`notify: speech ${h.channelId} seq ${h.seq} waits for the channel's coalescing window`); arm() }
  }

  const hear = (ev: LineEvent | PollEvent): void => {
    const line = ev.line
    const level = readNotifyLevel(storage(), ev.channelId)
    const fromOthers = isSpeechOfOthers(line)
    const forPerson = isForPerson(line, moderator())
    // One line when a speech addressed to her does not pop up: the answer to "why no toast".
    const refusal = notifyRefusal({ level, forPerson, fromOthers, windowFocused: windowFocused(), paneShown: paneShown(ev.channelId) })
    if (refusal) { if (forPerson || (line.to ?? []).length > 0) report(`notify: speech ${ev.channelId} seq ${line.seq} from ${line.from.name} to [${(line.to ?? []).join(',')}] not notified: ${refusal} (moderator "${moderator()}")`); return }
    const text = line.kind === 'poll' && line.poll ? line.poll.question : line.body
    hit({ channelId: ev.channelId, who: line.from.name, seq: line.seq, snippet: firstLineOf(text) })
  }

  const asked = (channelId: string, asks: readonly { on: number; emoji: string; by: string }[]): void => {
    const level = readNotifyLevel(storage(), channelId)
    const refusal = notifyRefusal({ level, forPerson: true, fromOthers: true, windowFocused: windowFocused(), paneShown: paneShown(channelId) })
    if (refusal) { report(`notify: ❓ on a speech of hers in ${channelId} not notified: ${refusal}`); return }
    for (const a of asks) if (reactionKey(a.emoji) === reactionKey('❓')) hit({ channelId, who: a.by, seq: a.on, snippet: '❓ pergunta sobre a sua fala' })
  }

  return [
    ui.daemon.onEvent<LineEvent>('line', hear),
    ui.daemon.onEvent<PollEvent>('poll', ev => { if (ev.line.kind === 'poll') hear(ev) }),
    marks.onNewAsks(asked),
    // A channel with a tab comes forward there; one without opens in the quick view (a notification never makes a tab).
    ui.osToast.onOpen('channel', target => {
      const hasTab = ui.panes.find(channelPaneId(target.id)) !== undefined
      const ok = openNotice({ hasTab: () => hasTab, peekSpeech: deps.peekSpeech, openSpeech: deps.openSpeech }, target.id, target.seq)
      report(`notify: click on #${deps.nameOf(target.id)} seq ${target.seq}: ${hasTab ? 'tab found, brought forward' : 'no tab, quick view tried'} -> ${ok ? 'opened' : 'failed (target unknown to the channels)'}`)
      return ok
    }),
    { dispose: () => { disposed = true; if (timer) clearTimeout(timer); timer = undefined } },
  ]
}

