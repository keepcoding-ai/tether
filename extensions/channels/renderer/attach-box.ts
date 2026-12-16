// The files of the speaking box before they are sent (slice A1): a chip per file above the box (a thumbnail for an image; an
// icon, the name and the size for the others; ✕ takes it out), the room's warning while there is one, and the reasons a file
// did not go in, in plain words (the texts of the approved preview, screen 10). A file comes by pasting (Ctrl+V of a print or
// of files copied in the system's explorer) or by the clip (the system's picker): the clip is the menu path of pasting.
// Memory: the renderer never holds a file, only main's small thumbnail; at most ATTACH_MAX_PER_SAY chips.
// Each chip that went in carries its number (its place in the speech) and a click on it cites it in the text at the caret; a
// paste cites what it brought by itself; taking a chip out tells the box which number went (file-refs.ts renumbers the text).
import { admit, APP_ATTACH_LIMITS, fileRef, kindOf, KIND_LABEL, refusalText, roomNote, screenshotName, sizeLabel, type AttachLimits, type FileRefusal, type FileSource } from '../attachments.ts'
import type { AttachInfo } from '../ipc.ts'
import type { WorkLog } from './channel-work.ts'
import { glyph, type GlyphName } from './glyphs.ts'

/** What the box needs of main and of the preload. */
export interface AttachDeps {
  inspect(paths: string[]): Promise<AttachInfo[]>
  pick(): Promise<AttachInfo[]>
  stageImage(name: string): Promise<AttachInfo | undefined>
  discard(paths: string[]): void
  /** The path on disk of a pasted File; '' when there is none (a print). */
  pathOf(file: File): string
  /** The ceilings the box counts by (absent: the app's). A host that sends from afar counts fewer and smaller files. */
  readonly limits?: AttachLimits
  /** Who reads the files, as the box warns it (absent: the channel's members, roomNote). */
  readonly room?: (n: number, max: number) => string
}

/** The clip's tooltip: the three ways in. */
export const CLIP_TITLE = 'Anexar arquivo · também: arraste para a guia ou cole com Ctrl+V'
export const SECRET_SMALL = 'Recusado: parece conter segredos'

/** What the box tells the text field: references to write at the caret, and the number of a file taken out. */
export interface AttachRefs {
  cite(refs: readonly string[]): void
  dropped(n: number): void
}

/** The tip of a chip that went in: what a click on it writes. */
export const CITE_TITLE = (ref: string): string => `Citar no texto: ${ref}`

/** What a test reads of the chips (`n` and `ref`: a chip that went in; a refused one has neither). */
export interface AttachSnapshot {
  chips: Array<{ name: string; size: number; label: string; thumb: boolean; bad: boolean; n?: number; ref?: string }>
  notes: string[]
  room: string
}

export interface AttachBox {
  /** The chips, the notes and the room's warning, in that order, to go above the box's head. */
  readonly parts: HTMLElement[]
  /** What `say` carries: the files that went in. */
  sources(): FileSource[]
  count(): number
  /** Asks the picker and adds what was chosen. */
  pick(): Promise<void>
  /** A paste in the field: files or a print become chips (true: the paste was the box's, the default must not run). */
  paste(ev: ClipboardEvent): boolean
  /** Files dropped on the pane become chips by the same road as a paste (false: nothing dropped has a file on disk behind it). */
  drop(dt: DataTransfer): boolean
  /** Adds files main looked at (the picker's or the paste's). */
  add(infos: readonly AttachInfo[]): void
  /** The files that went in and are not on their way in a speech. */
  unsent(): readonly AttachInfo[]
  /** A speech leaves with the files there are: until `sent` or `unsend` they cannot be taken out (the ones added later can). */
  sending(): void
  /** The speech went: its chips go, its staged prints are deleted. */
  sent(): void
  /** The speech did not go: its files are as the others again. */
  unsend(): void
  /** The files of a draft, main's records as another box held them. */
  restore(files: readonly AttachInfo[]): void
  snapshot(): AttachSnapshot
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const KIND_GLYPH: Record<ReturnType<typeof kindOf>, GlyphName> = { image: 'file-image', pdf: 'file-pdf', code: 'file-code', other: 'file' }

interface Note { why: FileRefusal; lead: string; rest: string; name?: string }

export function createAttachBox(deps: AttachDeps, changed: () => void, work: WorkLog, refs?: AttachRefs): AttachBox {
  const limits = deps.limits ?? APP_ATTACH_LIMITS
  const chipsEl = el('div', 'ch-fchips')
  chipsEl.setAttribute('role', 'list')
  chipsEl.setAttribute('aria-label', 'Anexos da fala')
  const notesEl = el('div', 'ch-fnotes')
  notesEl.setAttribute('role', 'alert')
  const roomEl = el('div', 'ch-roomnote')
  let files: AttachInfo[] = []
  /** How many of them (the first ones) are on their way in a speech. */
  let leaving = 0
  /** Files refused by their name (a secret): shown as a red chip until ✕ or the next attaching. */
  let bad: AttachInfo[] = []
  let notes: Note[] = []

  const label = (f: AttachInfo): string => `${KIND_LABEL[kindOf(f.name)]} · ${sizeLabel(f.size)}`

  /** The reference of the n-th chip that went in (1-based). */
  const refOf = (f: AttachInfo, n: number): string => fileRef(n, f.name)

  const chip = (f: AttachInfo, refused: boolean, n = 0): HTMLElement => {
    const c = el('div', `ch-fchip${refused ? ' bad' : ''}`)
    c.setAttribute('role', 'listitem')
    c.dataset.name = f.name
    const th = el('span', `ch-fchip-th ch-fchip-${kindOf(f.name)}`)
    if (refused) th.append(glyph('key'))
    else if (f.thumb) { const img = el('img', ''); img.src = f.thumb; img.alt = ''; th.append(img) } else th.append(glyph(KIND_GLYPH[kindOf(f.name)]))
    const nm = el('span', 'ch-fchip-nm')
    const b = el('b', '', f.name)
    b.title = f.name
    nm.append(b, el('small', '', refused ? SECRET_SMALL : label(f)))
    // A chip that went in: its number on the thumbnail, and the thumbnail with the name is a button that cites it at the caret.
    let body: HTMLElement[] = [th, nm]
    if (!refused && n > 0) {
      const ref = refOf(f, n)
      c.dataset.n = String(n)
      const num = el('span', 'ch-fnum', String(n))
      num.setAttribute('aria-hidden', 'true')
      th.append(num)
      const cite = el('button', 'ch-fchip-cite')
      cite.type = 'button'
      cite.title = CITE_TITLE(ref)
      cite.setAttribute('aria-label', `${CITE_TITLE(ref)}, ${f.name}`)
      cite.append(th, nm)
      // mousedown would blur the field and lose its caret: the reference goes where the caret was.
      cite.addEventListener('mousedown', ev => ev.preventDefault())
      cite.addEventListener('click', () => refs?.cite([ref]))
      body = [cite]
    }
    const rm = el('button', 'ch-act ch-fchip-rm')
    rm.type = 'button'
    rm.title = refused ? 'Tirar' : 'Tirar anexo'
    rm.setAttribute('aria-label', `${refused ? 'Tirar' : 'Tirar anexo'} ${f.name}`)
    rm.append(glyph('x'))
    // Its staged file would be deleted while the daemon copies it.
    rm.disabled = !refused && n <= leaving
    rm.addEventListener('click', () => {
      let gone = 0
      if (refused) { bad = bad.filter(x => x !== f); notes = notes.filter(n => !(n.why === 'secret-file' && n.name === f.name)) } else {
        gone = files.indexOf(f) + 1
        files = files.filter(x => x !== f)
        if (f.staged) deps.discard([f.path])
      }
      paint()
      if (gone > 0) refs?.dropped(gone)
    })
    c.append(...body, rm)
    return c
  }

  const paint = (notify = true): void => {
    chipsEl.replaceChildren(...files.map((f, i) => chip(f, false, i + 1)), ...bad.map(f => chip(f, true)))
    chipsEl.hidden = files.length + bad.length === 0
    notesEl.replaceChildren(...notes.map(n => {
      const d = el('div', `ch-ferr${n.why === 'too-many' ? ' warn' : ''}`)
      d.append(el('b', '', n.lead), ` ${n.rest}`)
      return d
    }))
    notesEl.hidden = notes.length === 0
    const room = (deps.room ?? roomNote)(files.length, limits.files)
    roomEl.replaceChildren(...(room ? [glyph('lock'), el('span', '', room)] : []))
    roomEl.hidden = room === ''
    if (notify) changed()
  }

  /** Adds what main looked at; returns the files that went in. */
  const add = (infos: readonly AttachInfo[]): AttachInfo[] => {
    // A file already on the speech is not added twice.
    const fresh = infos.filter(i => !files.some(f => f.path.toLowerCase() === i.path.toLowerCase()))
    const r = admit(files.length, fresh, limits)
    bad = []
    notes = []
    for (const { file, why } of r.refused) {
      if (why === 'secret-file') bad.push(file)
      notes.push({ why, name: file.name, ...refusalText(why, file.name, { size: file.size, limits }) })
      if (file.staged) deps.discard([file.path])
    }
    if (r.over > 0) notes.push({ why: 'too-many', ...refusalText('too-many', '', { accepted: r.accepted.length, tried: r.tried, limits }) })
    files = [...files, ...r.accepted]
    // A staged print over the count is deleted with the rest that did not go in.
    const out = fresh.filter(i => i.staged && !files.includes(i) && !r.refused.some(x => x.file === i))
    if (out.length) deps.discard(out.map(i => i.path))
    paint()
    return r.accepted
  }

  /** A paste writes the references of what it brought at the caret by itself (the clip and a drop do not). */
  const pastedIn = (infos: readonly AttachInfo[]): void => {
    const got = add(infos)
    if (got.length) refs?.cite(got.map(f => refOf(f, files.indexOf(f) + 1)))
  }

  /** Files on their way to the box: in progress until they are in it. */
  const prepare = async <T>(coming: Promise<T>, take: (got: T) => void): Promise<void> => {
    const done = work.begin('attach', 'anexo sendo preparado')
    try { take(await coming) } finally { done() }
  }

  // The first paint tells nobody: the box that owns these parts is still being built.
  paint(false)
  return {
    parts: [chipsEl, notesEl, roomEl],
    sources: () => files.map(f => ({ path: f.path, name: f.name })),
    count: () => files.length,
    pick: () => prepare(deps.pick(), add),
    add(infos) { add(infos) },
    paste(ev) {
      const dt = ev.clipboardData
      if (!dt) return false
      const inClip = [...dt.files]
      if (inClip.length === 0) return false
      const paths = inClip.map(f => deps.pathOf(f)).filter(p => p !== '')
      if (paths.length > 0) { void prepare(deps.inspect(paths), pastedIn); return true }
      // A print (an image with no file behind it): main stages the clipboard's image. Text pasted with an image stays text.
      if (inClip.some(f => f.type.startsWith('image/')) && dt.getData('text/plain') === '') {
        void prepare(deps.stageImage(screenshotName(new Date())), i => { if (i) pastedIn([i]) })
        return true
      }
      return false
    },
    drop(dt) {
      const paths = [...dt.files].map(f => deps.pathOf(f)).filter(p => p !== '')
      if (paths.length === 0) return false
      void prepare(deps.inspect(paths), add)
      return true
    },
    unsent: () => files.slice(leaving),
    sending() {
      leaving = files.length
      paint()
    },
    sent() {
      const staged = files.slice(0, leaving).filter(f => f.staged).map(f => f.path)
      if (staged.length) deps.discard(staged)
      files = files.slice(leaving)
      leaving = 0
      bad = []
      notes = []
      paint()
    },
    unsend() {
      leaving = 0
      paint()
    },
    restore(next) {
      files = [...next]
      paint()
    },
    snapshot: () => ({
      chips: [...files.map((f, i) => ({ name: f.name, size: f.size, label: label(f), thumb: f.thumb !== undefined, bad: false, n: i + 1, ref: refOf(f, i + 1) })),
        ...bad.map(f => ({ name: f.name, size: f.size, label: SECRET_SMALL, thumb: false, bad: true }))],
      notes: notes.map(n => `${n.lead} ${n.rest}`),
      room: roomEl.hidden ? '' : roomEl.textContent ?? '',
    }),
  }
}
