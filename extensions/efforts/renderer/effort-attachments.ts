// The effort's attachments (Anexos): the other files of its folder, one row each (icon or thumbnail, name, kind, size, pencil to
// rename in place, bin to take out: it goes to the hidden folder, nothing is deleted). A click on the name opens the file;
// "Adicionar anexo" asks the system's picker; files dragged onto the pane or pasted attach by the same road. All of it is the
// daemon's own requests (`attach`, `rename_attachment`, `detach`, `path`): the screen holds no file, only main's small thumbnails.
import { offers } from '../../../app/renderer/afar-offer.ts'
import type { AttachmentLook, PickedFile } from '../ipc.ts'
import { attachmentPathOf, attachRefusal, attachSummary, iconOf, renameTo, sizeLabel, typeLabel, usablePaths, type AttachmentItem } from './attachment-rules.ts'
import { ATTACH_MAX_BYTES, contentName, isImageType } from '../paste-rules.ts'
import { el, reconcile } from './dom.ts'
import type { EffortActs, EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
import type { Part } from './effort-work.ts'
import { glyph } from './glyphs.ts'

/** What the attachments ask of the system: the picker, a look at dropped files, thumbnails, the path of a dropped File. */
export interface AttachSystem {
  pick(): Promise<PickedFile[]>
  inspect(paths: string[]): Promise<PickedFile[]>
  look(paths: string[]): Promise<AttachmentLook[]>
  pathOf(file: File): string
}

export interface AttachmentsDeps {
  acts: EffortActs
  system: AttachSystem
  /** Opens a file of this machine in a tab (or the system's program). */
  open(path: string): void
}

export interface AttachmentsSnapshot {
  names: string[]
  kinds: string[]
  thumbs: string[]
  count: number
  note: string
  renaming: string | undefined
  folded: boolean
}

export interface Attachments {
  section: Section
  update(r: EffortRead): void
  /** Files dropped or pasted on the pane (File objects); true when there was something to attach. */
  take(files: readonly File[]): boolean
  snapshot(): AttachmentsSnapshot
  dispose(): void
}

/** The bytes of a File as base64 (through a data: URL, so a big picture does not blow the call stack). */
function base64Of(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.onload = () => { const s = String(r.result); resolve(s.slice(s.indexOf(',') + 1)) }
    r.readAsDataURL(f)
  })
}

/** Thumbnails kept in memory (small data: URLs); the oldest goes first. */
const THUMB_CACHE = 60

/** A name being written for an attachment, and the one it has. */
interface RenameValue { name: string; text: string }

const RENAME = 'attachment:'

export function createAttachments(deps: AttachmentsDeps): Attachments {
  const { work } = deps.acts
  /** The whole of one gesture, from the files picked to the last one attached: it goes on after the pane is gone. */
  const attaching = (all: () => Promise<void>): void => { void work.run('attach', 'anexos sendo guardados', all) }
  const section = createSection('ef-place-attachments', 'Anexos', 'os outros arquivos da pasta')
  const list = el('div', 'ef-at-list')
  const drop = el('div', 'ef-at-drop')
  const add = el('button', 'ef-btn ef-at-add')
  add.type = 'button'
  add.append(glyph('upload-simple'), document.createTextNode('Adicionar anexo'))
  drop.append(add, el('span', 'ef-mut ef-at-hint', 'ou arraste arquivos para cá, ou cole'))
  const note = el('p', 'ef-at-note')
  note.hidden = true
  note.setAttribute('role', 'status')
  // Away from the PC the files are listed; taking one in, out or open is of the machine that has them.
  const files = offers('efforts.attach')
  section.body.append(list, ...(files ? [drop] : []), note)

  let cur: EffortRead | undefined
  let items: AttachmentItem[] = []
  let effortFile: string | undefined
  let disposed = false
  const thumbs = new Map<string, string>()
  const asked = new Set<string>()

  const say = (words: string | undefined): void => { note.hidden = words === undefined; note.textContent = words ?? '' }

  const fileOf = async (): Promise<string | undefined> => {
    if (!cur || !files) return undefined
    if (effortFile && effortFile.includes(cur.effort.id)) return effortFile
    try { effortFile = ((await deps.acts.request('path', { effort: cur.effort.id })) as { path: string }).path } catch { effortFile = undefined }
    return effortFile
  }

  /** Thumbnails of the images that have none yet: one `look` for the batch, asked once per file and version. */
  const looks = async (): Promise<void> => {
    const base = await fileOf()
    if (!base || disposed) return
    const wanted = items.filter(i => typeLabel(i.name) === 'imagem' && !thumbs.has(`${i.name}|${i.modified}`) && !asked.has(`${i.name}|${i.modified}`))
    if (wanted.length === 0) return
    for (const i of wanted) asked.add(`${i.name}|${i.modified}`)
    const byPath = new Map(wanted.map(i => [attachmentPathOf(base, i.name), i]))
    let got: AttachmentLook[] = []
    try { got = await deps.system.look([...byPath.keys()]) } catch { return }
    if (disposed) return
    for (const l of got) {
      const i = byPath.get(l.path)
      if (!i || !l.thumb) continue
      thumbs.set(`${i.name}|${i.modified}`, l.thumb)
      while (thumbs.size > THUMB_CACHE) thumbs.delete(thumbs.keys().next().value as string)
    }
    paint()
  }

  const attachAll = async (picked: readonly { path: string; name: string; isDirectory: boolean; missing: boolean }[]): Promise<void> => {
    if (!cur) return
    const effort = cur.effort.id
    const refused: string[] = []
    let done = 0
    for (const f of picked) {
      if (f.isDirectory) { refused.push(`${f.name}: uma pasta não é anexada.`); continue }
      if (f.missing) { refused.push(`${f.name}: não achei o arquivo.`); continue }
      try { await deps.acts.request('attach', { effort, path: f.path }); done++ } catch (e) { refused.push(`${f.name}: ${attachRefusal(e as { code?: string; message?: string })}`) }
    }
    say(attachSummary(done, refused))
  }

  add.addEventListener('click', () => {
    attaching(async () => {
      let picked: PickedFile[] = []
      try { picked = await deps.system.pick() } catch { say('Não foi possível abrir o seletor de arquivos.'); return }
      if (picked.length > 0) await attachAll(picked)
    })
  })

  /** Images with no file behind them (a print pasted, one dragged out of a browser): their bytes go to the daemon as content. */
  const attachContents = async (files: readonly File[]): Promise<void> => {
    if (!cur) return
    const effort = cur.effort.id
    const refused: string[] = []
    let done = 0
    for (const f of files) {
      const name = contentName(f, new Date())
      if (f.size > ATTACH_MAX_BYTES) { refused.push(`${name}: passa do limite de ${sizeLabel(ATTACH_MAX_BYTES)} por arquivo.`); continue }
      try { await deps.acts.request('attach', { effort, name, content: await base64Of(f) }); done++ } catch (e) { refused.push(`${name}: ${attachRefusal(e as { code?: string; message?: string })}`) }
    }
    say(attachSummary(done, refused))
  }

  const take = (files: readonly File[]): boolean => {
    if (!offers('efforts.attach')) return false
    const withPath: File[] = []
    const pasted: File[] = []
    const lost: File[] = []
    for (const f of files) {
      if (deps.system.pathOf(f) !== '') withPath.push(f)
      else if (isImageType(f.type)) pasted.push(f)
      else lost.push(f)
    }
    const paths = usablePaths(withPath.map(f => deps.system.pathOf(f)))
    if (paths.length > 0) attaching(async () => { await attachAll(await deps.system.inspect(paths)) })
    if (pasted.length > 0) attaching(() => attachContents(pasted))
    if (lost.length > 0 && paths.length === 0 && pasted.length === 0) say('Esse arquivo não tem lugar no disco: salve-o e anexe o arquivo. (Só imagens coladas ou arrastadas entram sem arquivo.)')
    return files.length > 0
  }

  // The section is the drop target; the pane's root takes the paste.
  let over = 0
  const isFiles = (dt: DataTransfer | null): boolean => dt !== null && Array.from(dt.types).includes('Files')
  section.element.addEventListener('dragenter', ev => { if (isFiles(ev.dataTransfer)) { over++; section.element.classList.add('dropping') } })
  section.element.addEventListener('dragover', ev => { if (isFiles(ev.dataTransfer)) ev.preventDefault() })
  section.element.addEventListener('dragleave', () => { over = Math.max(0, over - 1); if (over === 0) section.element.classList.remove('dropping') })
  section.element.addEventListener('drop', ev => {
    over = 0
    section.element.classList.remove('dropping')
    if (!isFiles(ev.dataTransfer)) return
    ev.preventDefault()
    take(Array.from(ev.dataTransfer?.files ?? []))
  })
  const onPaste = (ev: ClipboardEvent): void => {
    const files = Array.from(ev.clipboardData?.files ?? [])
    if (files.length === 0) return
    if (take(files)) ev.preventDefault()
  }
  deps.acts.root.addEventListener('paste', onPaste)

  const open = async (name: string): Promise<void> => {
    if (!cur) return
    try {
      const r = await deps.acts.request('path', { effort: cur.effort.id, attachment: name }) as { path: string }
      deps.open(r.path)
    } catch (e) { say(attachRefusal(e as { code?: string; message?: string })) }
  }

  const buildRow = (i: AttachmentItem): HTMLElement => {
    const row = el('div', 'ef-at-row')
    row.dataset.name = i.name
    const thumb = thumbs.get(`${i.name}|${i.modified}`)
    const lead = el('span', 'ef-at-lead')
    if (thumb) { const img = el('img', 'ef-at-thumb'); img.src = thumb; img.alt = ''; lead.append(img) } else lead.append(glyph(iconOf(i.name)))
    const nm = el('button', 'ef-at-name', i.name)
    nm.type = 'button'
    nm.title = `Abrir ${i.name}`
    nm.addEventListener('click', () => { void open(i.name) })
    const kind = el('span', 'ef-at-kind', typeLabel(i.name))
    const size = el('span', 'ef-at-size', sizeLabel(i.size))
    const rename = el('button', 'ef-at-act')
    rename.type = 'button'
    rename.title = 'Renomear'
    rename.setAttribute('aria-label', `Renomear ${i.name}`)
    rename.append(glyph('pencil-simple'))
    const out = el('button', 'ef-at-act ef-at-out')
    out.type = 'button'
    out.title = 'Tirar (vai para a pasta escondida; nada é apagado)'
    out.setAttribute('aria-label', `Tirar ${i.name}`)
    out.append(glyph('trash'))
    out.addEventListener('click', () => { if (cur) void work.run('change', 'mudança em andamento', () => deps.acts.act('detach', { effort: cur!.effort.id, name: i.name })) })
    /** The name becomes a field; undefined when it is one already. */
    const start = (text: string): HTMLInputElement | undefined => {
      if (renames.has(i.name)) return undefined
      const input = el('input', 'ef-input ef-at-input')
      input.type = 'text'
      input.value = text
      input.setAttribute('aria-label', `Novo nome de ${i.name}`)
      nm.replaceWith(input)
      renames.set(i.name, input)
      row.dataset.sig = RENAMING
      let cancelled = false
      const finish = (): void => {
        if (work.blurOff || renames.get(i.name) !== input) return
        renames.delete(i.name)
        const text = input.value
        const to = cancelled ? undefined : renameTo(text, i.name)
        if (input.isConnected) input.replaceWith(nm)
        if (to !== undefined && cur) void save(i.name, text, to)
      }
      input.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); input.blur() }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelled = true; input.blur() }
      })
      input.addEventListener('blur', finish)
      return input
    }
    starts.set(row, start)
    rename.addEventListener('click', () => {
      const input = start(i.name)
      if (!input) return
      input.focus()
      const dot = i.name.lastIndexOf('.')
      input.setSelectionRange(0, dot > 0 ? dot : i.name.length)
    })
    if (!files) { nm.disabled = true; nm.title = 'O arquivo abre no computador' }
    row.append(lead, nm, kind, size, ...(files ? [rename, out] : []))
    return row
  }

  // ---- renaming: one field per row, by the attachment's name. A row with one is never rebuilt.
  const RENAMING = 'renaming'
  const starts = new WeakMap<HTMLElement, (text: string) => HTMLInputElement | undefined>()
  const renames = new Map<string, HTMLInputElement>()
  /** A name is never in an id: each one that was renamed here has a number instead. */
  const numbers = new Map<string, number>()
  const partOf = (name: string, text: string): Part[] => {
    if (renameTo(text, name) === undefined) return []
    if (!numbers.has(name)) numbers.set(name, numbers.size + 1)
    return [{ field: `${RENAME}${numbers.get(name)}`, label: 'nome do anexo não salvo', text: `${name} → ${text}`, value: { name, text } satisfies RenameValue }]
  }
  const startRename = (name: string, text: string): boolean => {
    const row = (Array.from(list.children) as HTMLElement[]).find(r => r.dataset.name === name)
    return row !== undefined && starts.get(row)?.(text) !== undefined
  }
  const save = async (name: string, text: string, to: string): Promise<void> => {
    if (!cur) return
    const effort = cur.effort.id
    await work.saveField('rename', 'nome do anexo sendo salvo', async () => {
      try { await deps.acts.request('rename_attachment', { effort, from: name, to }) } catch (e) {
        say(attachRefusal(e as { code?: string; message?: string }))
        if (!disposed && !startRename(name, text)) for (const p of partOf(name, text)) work.keep(p)
      }
    })
  }
  work.add({
    parts: () => [...renames].flatMap(([name, input]) => partOf(name, input.value)),
    put: part => {
      if (!part.field.startsWith(RENAME)) return false
      const { name, text } = part.value as RenameValue
      const open = renames.get(name)
      if (!open) return startRename(name, text)
      if (renameTo(open.value, name) !== undefined) return false
      open.value = text
      return true
    },
  })

  function paint(): void {
    section.setCount(items.length)
    const names = new Set(items.map(i => i.name))
    for (const [name, input] of renames) {
      if (names.has(name)) continue
      renames.delete(name)
      for (const p of partOf(name, input.value)) work.keep(p)
    }
    // A row that only changes place loses the focus on the way: that is not the person leaving the field.
    const focused = [...renames.values()].find(input => input === document.activeElement)
    const resume = work.leaving()
    try {
      reconcile(list, items, i => i.name, i => (renames.has(i.name) ? RENAMING : `${i.size}|${i.modified}|${thumbs.has(`${i.name}|${i.modified}`) ? 't' : ''}`), buildRow)
      if (focused && focused !== document.activeElement) focused.focus({ preventScroll: true })
    } finally { resume() }
    list.hidden = items.length === 0
  }

  return {
    section,
    update(r) {
      const changed = cur?.effort.id !== r.effort.id
      cur = r
      if (changed) { effortFile = undefined; thumbs.clear(); asked.clear() }
      items = (r.attachments as AttachmentItem[]) ?? []
      paint()
      void looks()
    },
    take,
    snapshot() {
      return {
        names: items.map(i => i.name),
        kinds: items.map(i => typeLabel(i.name)),
        thumbs: items.filter(i => thumbs.has(`${i.name}|${i.modified}`)).map(i => i.name),
        count: items.length,
        note: note.hidden ? '' : (note.textContent ?? ''),
        renaming: [...renames.keys()].at(-1),
        folded: !section.isOpen(),
      }
    },
    dispose() { disposed = true; deps.acts.root.removeEventListener('paste', onPaste) },
  }
}
