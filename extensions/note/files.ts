// Where the note's screen and the previews get their file: one seam, two implementations. On the PC (`pcFiles`) by path, over the
// extension's main half. Away from it (`afarFiles`) by the pane that shows the file on the PC (app/shared/afar-file.ts), over the
// note's requests in tetherd (daemon/notes.ts): a write names the version last read (`base`) and is refused over any other.
import { isOffline, type ExtDaemon } from '../../app/renderer/door/ext-requests.ts'
import type { NoteIo } from '../../app/renderer/note-panel.ts'
import { afarFilePane } from '../../app/shared/afar-file.ts'
import type { ImageRead, NoteWritten } from '../../app/shared/api.ts'
import type { UiIpc } from '../../app/shared/ext-ipc.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { NoteReadAnswer } from './daemon/notes.ts'
import type { NoteChannels } from './ipc.ts'

export interface NoteFiles {
  io: NoteIo
  readImage(path: string): Promise<ImageRead>
  /** `heard` gets each watched file that changed. */
  onChanged(heard: (path: string) => void): IDisposable
}

export function pcFiles(ipc: Pick<UiIpc<NoteChannels>, 'invoke' | 'send' | 'on'>, daemon: Pick<ExtDaemon, 'request'>): NoteFiles {
  // Tells tetherd, which tells the panes of that file from afar (items.changed; extensions/note/daemon.ts).
  const tell = (path: string): void => { daemon.request('saved', { path }).catch(() => { /* tetherd away or the daemon half off: nothing to tell */ }) }
  return {
    io: {
      read: path => ipc.invoke('read', path),
      write: (path, text) => ipc.invoke('write', path, text).then(r => {
        if (r.ok) tell(path)
        return r
      }),
      flush: (path, text) => ipc.send('flush', path, text),
      watch: path => ipc.send('watch', path),
      unwatch: path => ipc.send('unwatch', path),
    },
    readImage: path => ipc.invoke('readImage', path),
    // tetherd watches no file: what another program (an agent, git) wrote is heard here and told from here.
    onChanged: heard => ipc.on('changed', path => { tell(path); heard(path) }),
  }
}

/** Why a request about a file failed, for the person. tetherd's own message is never shown: it may name a path or a pane. */
export function afarFailure(e: unknown, act: 'read' | 'write'): string {
  if (isOffline(e)) return 'Sem conexão com o computador.'
  switch ((e as { code?: unknown } | null)?.code) {
    case 'no-pane': return 'Esta guia não está mais aberta no computador.'
    case 'no-file': return 'O arquivo não existe mais no computador.'
    case 'too-large': return act === 'read' ? 'O arquivo é grande demais para abrir longe do computador.' : 'O texto é grande demais para gravar longe do computador.'
    case 'conflict': return 'A nota mudou no computador.'
    case 'wrong-type': case 'read-only': return 'Este arquivo só abre no computador.'
    case undefined: return 'Sem conexão com o computador.'
    default: return act === 'read' ? 'O computador não conseguiu ler o arquivo.' : 'O computador não conseguiu gravar o arquivo.'
  }
}

export interface AfarFilesDeps {
  daemon: Pick<ExtDaemon, 'request' | 'onEvent' | 'onConnected'>
  /** The last text of a note that went away was not written: nobody else has it. */
  lost(address: string, text: string, why: string): void
  /** Calls `seen` when the page is shown again (what changed while it was away may not have been told). */
  onSeen(seen: () => void): IDisposable
}

export function afarFiles(deps: AfarFilesDeps): NoteFiles {
  const { daemon } = deps
  /** The version of each file as last read or written here, or on its way: a write goes after the one before it. */
  const versions = new Map<string, string | undefined | Promise<string | undefined>>()
  /** How many panes watch each address. */
  const watched = new Map<string, number>()

  const ask = async (address: string): Promise<NoteReadAnswer> => {
    await versions.get(address) // what was written here first is read back
    const before = versions.get(address)
    const answer = await daemon.request<NoteReadAnswer>('read', { paneId: afarFilePane(address) })
    // A write that left during the read has the newer version.
    if (versions.get(address) === before) versions.set(address, answer.base)
    return answer
  }

  const write = (address: string, text: string): Promise<NoteWritten> => {
    const known = versions.get(address)
    const sent = (async (): Promise<{ base: string | undefined; result: NoteWritten }> => {
      const base = await known
      try {
        const r = await daemon.request<{ base: string }>('write', { paneId: afarFilePane(address), text, base })
        return { base: r.base, result: { ok: true, mtimeMs: 0 } }
      } catch (e) {
        return { base, result: { ok: false, message: afarFailure(e, 'write') } }
      }
    })()
    const next = sent.then(r => { if (versions.get(address) === next) versions.set(address, r.base); return r.base })
    versions.set(address, next)
    return sent.then(r => r.result)
  }

  return {
    io: {
      // Never `missing`: a note whose file is gone would be an empty one to type in, and only the PC can create a file.
      read: async address => {
        try {
          const a = await ask(address)
          return a.kind === 'text' ? { ok: true, text: a.text, mtimeMs: 0 } : { ok: false, missing: false, message: afarFailure({ code: 'wrong-type' }, 'read') }
        } catch (e) { return { ok: false, missing: false, message: afarFailure(e, 'read') } }
      },
      write,
      flush: (address, text) => { void write(address, text).then(r => { if (!r.ok) deps.lost(address, text, r.message) }) },
      watch: address => { watched.set(address, (watched.get(address) ?? 0) + 1) },
      unwatch: address => { const n = (watched.get(address) ?? 0) - 1; if (n > 0) watched.set(address, n); else watched.delete(address) },
    },
    readImage: async address => {
      try {
        const a = await ask(address)
        if (a.kind !== 'image') return { ok: false, missing: false, message: afarFailure({ code: 'wrong-type' }, 'read') }
        return { ok: true, bytes: Uint8Array.from(atob(a.data.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), size: a.size }
      } catch (e) { return { ok: false, missing: false, message: afarFailure(e, 'read') } }
    },
    onChanged: heard => {
      const all = (): void => { for (const address of [...watched.keys()]) heard(address) }
      const subs = [
        daemon.onEvent<{ id: string }>('note', ({ id }) => { for (const address of [...watched.keys()]) if (afarFilePane(address) === id) heard(address) }),
        // What changed while there was no connection, or while the page was out of sight, was told to nobody.
        ...(daemon.onConnected ? [daemon.onConnected(all)] : []),
        deps.onSeen(all),
      ]
      return { dispose: () => { for (const s of subs) s.dispose() } }
    },
  }
}

/** What `keepOnLeaving` asks of an open note (app/renderer/note-panel.ts). */
interface LeavingNote { readonly dirty: boolean; save(): Promise<void>; flush(): void }

/**
 * A page away from the PC goes at any time: a tab closed, a phone that freezes what is out of sight. Out of sight, what is pending is
 * saved at once, with no pause waited; leaving with text not written yet asks first (the browser's own question); a page that goes
 * for good sends its last text.
 */
export function keepOnLeaving(at: { notes(): readonly LeavingNote[]; page: Pick<Window, 'addEventListener' | 'removeEventListener'>; doc: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> }): IDisposable {
  const saveAll = (): boolean => {
    const owing = at.notes().filter(n => n.dirty)
    for (const n of owing) void n.save()
    return owing.length > 0
  }
  const onHidden = (): void => { if (at.doc.hidden) saveAll() }
  const onLeaving = (ev: Event): void => { if (saveAll()) ev.preventDefault() }
  // A page kept to come back to (`persisted`) goes on saving when it does: a flush would count as written.
  const onGone = (ev: Event): void => { if (!(ev as PageTransitionEvent).persisted) for (const n of at.notes()) n.flush() }
  at.doc.addEventListener('visibilitychange', onHidden)
  at.page.addEventListener('beforeunload', onLeaving)
  at.page.addEventListener('pagehide', onGone)
  return {
    dispose: () => {
      at.doc.removeEventListener('visibilitychange', onHidden)
      at.page.removeEventListener('beforeunload', onLeaving)
      at.page.removeEventListener('pagehide', onGone)
    },
  }
}
