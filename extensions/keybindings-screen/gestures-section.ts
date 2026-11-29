// The "Gestos do mouse" section of the shortcuts screen: the gesture commands the extensions declare, the gesture each one has
// now, a capture area to record a click with its modifiers, and the way back to the default. Two commands with the same
// gesture on the same surface only get a warning (nothing is ever locked). The file is the host's to write.
import { escapeHtml } from '../../app/renderer/chord-pill.ts'
import { icon } from '../../app/renderer/icons.ts'
import { formatGesture, gestureLabel, gestureOfEvent, sameGesture, type GestureTable, type MouseGesture } from '../../app/renderer/mouse-gestures.ts'

export interface GesturesHost {
  table(): GestureTable
  /** Sets (or, with undefined, restores the default of) a command's gesture: in force at once, and the file is written. */
  set(command: string, gesture: MouseGesture | undefined): void
}

/** What the screen gives the section: its veil (the dialogs' layer), the toast and the focus back to the list. */
export interface GesturesShell { veil: HTMLElement; toast(html: string): void; focusList(): void }

export interface GesturesSnapshot {
  rows: { command: string; gesture: string | null; user: boolean; conflict: boolean }[]
  dialog: { command: string; gesture: string; conflict: string } | undefined
}

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const kbd = (g: MouseGesture): string => `<kbd class="gz">${escapeHtml(gestureLabel(g))}</kbd>`

export class GesturesSection {
  readonly element: HTMLElement
  private readonly body: HTMLElement
  private query = ''
  private dialogState: GesturesSnapshot['dialog']
  private readonly host: GesturesHost
  private readonly shell: GesturesShell

  constructor(host: GesturesHost, shell: GesturesShell) {
    this.host = host
    this.shell = shell
    this.element = document.createElement('section')
    this.element.className = 'kb-gest'
    this.element.dataset.keybindings = 'gestures'
    this.element.innerHTML = '<div class="kb-gest-h"><span class="kb-gest-t"></span><span class="kb-gest-s">Cliques do mouse que os painéis entendem; troque o gesto aqui.</span></div><div class="kb-gest-b"></div>'
    this.element.querySelector('.kb-gest-t')!.append(icon('cursor-click'), document.createTextNode('Gestos do mouse'))
    this.body = this.element.querySelector('.kb-gest-b')!
    this.body.addEventListener('click', ev => {
      const btn = (ev.target as HTMLElement).closest<HTMLElement>('button[data-a]')
      const tr = (ev.target as HTMLElement).closest<HTMLElement>('tr[data-gesture]')
      if (!btn || !tr) return
      const command = tr.dataset.gesture!
      if (btn.dataset.a === 'edit') this.openRecord(command)
      else if (btn.dataset.a === 'reset') {
        const title = this.host.table().all().find(c => c.command === command)?.title ?? command
        this.host.set(command, undefined)
        this.render()
        this.shell.toast(`<b>${escapeHtml(title)}</b> voltou ao padrão`)
      }
    })
    this.body.addEventListener('dblclick', ev => {
      const tr = (ev.target as HTMLElement).closest<HTMLElement>('tr[data-gesture]')
      if (tr && !(ev.target as HTMLElement).closest('button')) this.openRecord(tr.dataset.gesture!)
    })
  }

  /** How many gestures differ from their defaults (the screen's "alterados"). */
  userCount(): number { return this.host.table().all().filter(c => this.host.table().isUser(c.command)).length }

  /** The screen's search words narrow the rows; with none left the section hides. `hidden` is for the "gravar teclas" search. */
  setQuery(query: string, hidden: boolean): void {
    this.query = query
    this.element.hidden = hidden
    this.render()
  }

  render(): void {
    const table = this.host.table()
    const nq = norm(this.query).trim()
    const rows = table.all().filter(c => !nq || nq.split(/\s+/).every(w => norm(`${c.title} ${c.command} ${c.group} ${c.surface} ${(table.gestureOf(c.command) ? gestureLabel(table.gestureOf(c.command)!) : '')}`).includes(w)))
    this.element.classList.toggle('empty', rows.length === 0)
    if (!rows.length) { this.body.innerHTML = ''; return }
    const conflicts = table.conflicts()
    let html = '<table class="kbt kbg"><tbody>'
    for (const c of rows) {
      const g = table.gestureOf(c.command)
      const user = table.isUser(c.command)
      const conf = conflicts.find(x => x.commands.includes(c.command))
      const others = conf ? conf.commands.filter(id => id !== c.command).map(id => table.all().find(x => x.command === id)?.title ?? id) : []
      html += `<tr class="r gr${conf ? ' conflict' : ''}" data-gesture="${escapeHtml(c.command)}" role="row">`
        + `<td class="cmd"><div class="t"><span class="nm">${escapeHtml(c.title)}</span>${user ? ' <span class="selo user">você</span>' : ''}</div><span class="id">${escapeHtml(c.command)}</span></td>`
        + `<td class="key">${g ? kbd(g) : '<span class="none">sem gesto</span>'}${conf ? `<span class="warn" title="Também em: ${escapeHtml(others.join(', '))}">${icon('warning').outerHTML}</span>` : ''}</td>`
        + `<td class="grp dim">${escapeHtml(c.group)}</td>`
        + `<td class="act"><button type="button" class="ib" data-a="edit" title="Gravar gesto">${icon('pencil-simple').outerHTML}</button>${user ? `<button type="button" class="ib always" data-a="reset" title="Voltar ao padrão">${icon('arrow-counter-clockwise').outerHTML}</button>` : ''}</td></tr>`
    }
    this.body.innerHTML = `${html}</tbody></table>`
  }

  /** The record dialog: a click (with its modifiers) in the capture area; the conflict is told, never blocked. */
  private openRecord(command: string): void {
    const table = this.host.table()
    const c = table.all().find(x => x.command === command)
    if (!c) return
    const v = this.shell.veil
    v.hidden = false
    let pending: MouseGesture | undefined
    const cur = table.gestureOf(command)
    v.innerHTML = `<div class="rec" role="dialog" aria-modal="true" aria-label="Gravar gesto">
      <h3><span class="i"></span><span class="nm">Gesto para «${escapeHtml(c.title)}»</span></h3>
      <p class="sub">${cur ? `Hoje: ${kbd(cur)} · o novo gesto substitui este.` : 'Este comando está sem gesto.'} Faça o clique desejado na área abaixo, segurando Ctrl, Alt ou Shift se quiser (o botão do meio também vale).</p>
      <div class="cap" data-gesture-capture tabindex="0"><span class="ph">Clique aqui com o gesto desejado…</span></div>
      <div class="msg warn conf" hidden></div>
      <div class="acts"><span class="hint"><span><kbd>Enter</kbd> confirma</span><span><kbd>Esc</kbd> cancela</span></span><span class="sp"></span><button type="button" class="btn cancel" data-x="c">Cancelar</button><button type="button" class="btn primary" data-x="ok" disabled>Atribuir</button></div>
    </div>`
    v.querySelector('h3 .i')!.replaceWith(icon('cursor-click'))
    const cap = v.querySelector<HTMLElement>('.cap')!, conf = v.querySelector<HTMLElement>('.conf')!, ok = v.querySelector<HTMLButtonElement>('[data-x=ok]')!
    const close = (): void => { v.hidden = true; v.innerHTML = ''; v.onkeydown = null; this.dialogState = undefined; this.shell.focusList() }
    const paint = (): void => {
      if (!pending) { this.dialogState = { command, gesture: '', conflict: '' }; return }
      cap.className = 'cap live'
      cap.innerHTML = kbd(pending)
      const others = table.all().filter(o => o.command !== command && o.surface === c.surface).filter(o => { const og = table.gestureOf(o.command); return og && sameGesture(og, pending!) })
      conf.hidden = others.length === 0
      conf.replaceChildren(icon('warning'))
      const span = document.createElement('span')
      span.innerHTML = others.length ? `<b>Já é o gesto de «${escapeHtml(others[0]!.title)}»</b>${others.length > 1 ? ` e mais ${others.length - 1}` : ''} neste mesmo lugar. Os dois ficam com ele; vale o primeiro da lista.` : ''
      conf.append(span)
      ok.disabled = false
      this.dialogState = { command, gesture: formatGesture(pending), conflict: conf.hidden ? '' : conf.textContent ?? '' }
    }
    const take = (ev: MouseEvent): void => {
      ev.preventDefault(); ev.stopPropagation()
      const g = gestureOfEvent(ev)
      if (g) { pending = g; paint() }
    }
    const commit = (): void => {
      if (!pending) return
      const g = pending
      close()
      this.host.set(command, g)
      this.render()
      this.shell.toast(`<b>${escapeHtml(c.title)}</b> agora é ${kbd(g)}`)
    }
    cap.addEventListener('click', take)
    cap.addEventListener('auxclick', take)
    cap.addEventListener('mousedown', ev => { if (ev.button === 1) ev.preventDefault() })
    cap.addEventListener('contextmenu', ev => ev.preventDefault())
    cap.addEventListener('keydown', ev => {
      ev.stopPropagation()
      if (ev.key === 'Escape') { ev.preventDefault(); close() }
      else if (ev.key === 'Enter' && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) { ev.preventDefault(); if (!ok.disabled) commit() }
    })
    v.querySelector<HTMLElement>('[data-x=c]')!.onclick = close
    ok.onclick = commit
    v.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Escape' && ev.target !== cap) close() }
    paint()
    cap.focus()
  }

  snapshot(): GesturesSnapshot {
    const table = this.host.table()
    const conflicts = table.conflicts()
    return {
      rows: table.all().map(c => { const g = table.gestureOf(c.command); return { command: c.command, gesture: g ? formatGesture(g) : null, user: table.isUser(c.command), conflict: conflicts.some(x => x.commands.includes(c.command)) } }),
      dialog: this.shell.veil.hidden ? undefined : this.dialogState,
    }
  }
}
