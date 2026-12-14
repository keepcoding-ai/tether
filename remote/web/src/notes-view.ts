// The pocket app's note and preview screens (tether de bolso, M5 5b2), over `notes.read` and `notes.write`:
//   a note     its text in a plain box; "Salvar" sends it over the `base` it read (`notes.write`, an act with an actId). When
//              the file changed on the PC since, the house answers `conflict`: nothing is written, the box keeps what the
//              person typed, and the screen says so and offers to reload the PC's version. Never sent over by itself.
//              Without `items:write` the box only reads, and the screen says it.
//   a preview  read only: markdown through the channels' renderer (as the Direto), HTML inside an iframe sandboxed with no
//              permission at all (no scripts, an opaque origin, from a blob: URL, under the page's own CSP), an image from
//              its bytes (a blob: URL, revoked when it is replaced or the screen closes).
// `items.changed` of the pane reads it again; a note with unsaved edits is kept as typed and only told the file changed.
// Each screen exists only while it is open; nothing polls, nothing is kept on the device.
import { fromB64url } from '../../../src/remote/index.ts'
import { touches, type ItemChanged } from './items-rules.ts'
import { base, button, markdown, slot, type ThingDeps, type ThingScreen } from './items-view.ts'
import { isConflict, NOTES_TEXT as T, noteDocOf, noteRefusal, noteSaveOf, onNoteChanged, previewOf, writtenBaseOf, type NoteDoc } from './notes-rules.ts'
import { el } from './ui-lite.ts'

export function mountNote(place: HTMLElement, paneId: string, d: ThingDeps): ThingScreen {
  let doc: NoteDoc | undefined
  /** The text as the file holds it (read or last saved) and its base. */
  let held: { text: string; base: string } | undefined
  /** The file changed at the PC while the box held unsaved edits. */
  let away = false
  /** The last save met the conflict. */
  let conflict = false

  const load = async (): Promise<void> => {
    const r = await b.read('notes.read', { paneId })
    if (b.disposed()) return
    const next = r ? noteDocOf(r) : undefined
    if (next && next.kind === 'text') {
      doc = next
      held = { text: next.text, base: next.base }
      if (box.value !== next.text) box.value = next.text
      away = false
      conflict = false
    }
    paint()
    d.named()
  }
  const b = base(place, d, 'it-note-s', load, { words: noteRefusal, readOnly: { text: T.readOnly, shows: () => !d.canWrite() } })

  const head = slot('it-headp')
  const editor = el('section', 'it-sec it-editor')
  editor.hidden = true
  const box = el('textarea', 'it-box it-note-in')
  box.rows = 16
  box.spellcheck = false
  box.setAttribute('aria-label', T.editor)
  const dirtyMark = el('span', 'it-dim it-dirty', T.unsaved)
  dirtyMark.hidden = true
  const save = el('button', 'bl-btn it-save', T.save)
  save.type = 'button'
  const row = el('div', 'it-row')
  row.append(save, dirtyMark)
  const awayLine = el('p', 'it-warn it-away', T.changedAway)
  awayLine.hidden = true
  const conflictBox = el('div', 'it-conflict')
  conflictBox.setAttribute('role', 'alert')
  conflictBox.hidden = true
  conflictBox.append(el('p', 'it-qt', T.conflictTitle), el('p', '', T.conflict), button(T.reload, 'it-btn it-reload', () => { b.note(''); b.reload() }))
  editor.append(conflictBox, awayLine, box, row)
  b.root.append(head, editor)

  const dirty = (): boolean => held !== undefined && box.value !== held.text
  const paintDirty = (): void => { const v = !dirty(); if (dirtyMark.hidden !== v) dirtyMark.hidden = v }
  box.addEventListener('input', paintDirty)

  save.addEventListener('click', () => {
    if (!held || b.busy() || !d.canWrite()) return
    const body = noteSaveOf(paneId, held, box.value)
    if (body === 'nothing') { b.note(T.nothingChanged, 'ok'); return }
    if (body === 'too-large') { b.note(T.tooLarge); return }
    void b.act('notes.write', body).then(r => {
      if (b.disposed()) return
      if (r) {
        const next = writtenBaseOf(r)
        held = { text: body.text, base: next ?? held!.base }
        away = false
        conflict = false
        b.note(T.saved, 'ok')
        if (!next) b.reload()
      } else if (isConflict(b.refused() ?? {})) { conflict = true; b.note('') }  // the panel says it, with its way out
      paint()
    })
  })

  const paint = (): void => {
    const w = d.canWrite()
    if (doc) b.part(head, JSON.stringify([doc.title]), () => [el('h1', 'it-title', doc!.title || paneId)])
    editor.hidden = !doc
    if (box.readOnly !== !w) box.readOnly = !w
    save.hidden = !w
    awayLine.hidden = !away || conflict
    conflictBox.hidden = !conflict
    paintDirty()
  }

  b.root.append(el('p', 'it-dim it-loading', 'lendo…'))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'note', id: paneId,
    title: () => doc?.title || '',
    sub: () => (doc ? 'Nota' : ''),
    changed: (c: ItemChanged) => {
      if (!touches({ kind: 'note', id: paneId }, c)) return
      if (onNoteChanged(dirty()) === 'reload') b.reload()
      else { away = true; paint() }
    },
    caps: () => { b.root.querySelector<HTMLElement>('.it-ro')!.hidden = d.canWrite(); paint() },
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => b.dispose(),
  }
}

export function mountPreview(place: HTMLElement, paneId: string, d: ThingDeps): ThingScreen {
  let doc: NoteDoc | undefined
  /** The blob: URL drawn now (an HTML page or an image), revoked when replaced or closed. */
  let url: string | undefined
  const drop = (): void => { if (url) { URL.revokeObjectURL(url); url = undefined } }

  const load = async (): Promise<void> => {
    const r = await b.read('notes.read', { paneId })
    if (b.disposed()) return
    const next = r ? noteDocOf(r) : undefined
    if (next) doc = next
    paint()
    d.named()
  }
  const b = base(place, d, 'it-preview-s', load, { words: noteRefusal, readOnly: false })
  const head = slot('it-headp')
  const view = slot('it-preview')
  b.root.append(head, view)

  const paint = (): void => {
    if (!doc) return
    b.part(head, JSON.stringify([doc.title]), () => [el('h1', 'it-title', doc!.title || paneId), el('p', 'it-dim', T.previewOnly)])
    b.part(view, `${doc.type}|${doc.base}`, () => {
      const p = previewOf(doc!)
      drop()
      if (p.show === 'markdown') return [markdown(p.text)]
      if (p.show === 'none') return [el('p', 'it-dim', p.why)]
      if (p.show === 'html') {
        const f = el('iframe', 'it-frame')
        // Every permission off: no scripts, no forms, no popups, an opaque origin (never the app's).
        f.setAttribute('sandbox', '')
        f.setAttribute('referrerpolicy', 'no-referrer')
        f.title = doc!.title || 'Prévia HTML'
        url = URL.createObjectURL(new Blob([p.html], { type: 'text/html;charset=utf-8' }))
        f.src = url
        return [f, el('p', 'it-dim', T.htmlNote)]
      }
      const img = el('img', 'it-img')
      img.alt = doc!.title || 'Prévia de imagem'
      img.decoding = 'async'
      url = URL.createObjectURL(new Blob([fromB64url(p.data) as BlobPart], { type: p.mime }))
      img.src = url
      return [img]
    })
  }

  b.root.append(el('p', 'it-dim it-loading', 'lendo…'))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'preview', id: paneId,
    title: () => doc?.title || '',
    sub: () => (doc ? 'Prévia' : ''),
    changed: (c: ItemChanged) => { if (touches({ kind: 'preview', id: paneId }, c)) b.reload() },
    caps: () => {},
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => { drop(); b.dispose() },
  }
}
