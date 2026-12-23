// The update notice in the window, with the pieces that already exist: the toast (a new version, once), the corner card
// (required, blocked or refused: it stays), and the connection icon's badge and popover lines. Main owns the view, the bell
// entry and the Windows notification (app/main/update-notice.ts).
import { askCarousel, type AskHandle } from './ask-card.ts'
import { icon } from './icons.ts'
import { showToast } from './toast.ts'
import { hasNewer, INSTALL_LINE, notesText, updateNotices, type UpdateNotice, type UpdateView } from '../shared/update-notice.ts'

const COPY_ACTION = 'update.copy'

export function setupUpdateNotice(): { paintBadge(): void } {
  let view: UpdateView | undefined
  const cards = new Map<string, AskHandle>()
  /** The notices already shown (or asked about) by this window. */
  const shown = new Set<string>()
  let notesCard: AskHandle | undefined

  const paintBadge = (): void => {
    const btn = document.getElementById('conn')!
    btn.querySelector('.conn-badge')?.remove()
    if (view && hasNewer(view.kind)) btn.append(Object.assign(document.createElement('span'), { className: 'conn-badge' }))
  }

  const paintPopover = (): void => {
    const box = document.getElementById('conn-update')!
    const newer = !!view && hasNewer(view.kind) && !!view.version
    box.hidden = !newer
    if (!newer) { box.replaceChildren(); return }
    const dl = document.createElement('dl')
    dl.append(Object.assign(document.createElement('dt'), { textContent: 'app' }), Object.assign(document.createElement('dd'), { textContent: `${view!.current} → ${view!.version}` }))
    const line = Object.assign(document.createElement('code'), { className: 'conn-install', textContent: INSTALL_LINE })
    const copy = Object.assign(document.createElement('button'), { type: 'button', id: 'conn-copy' })
    copy.append(icon('copy'), 'Copiar linha de instalação')
    copy.addEventListener('click', ev => {
      ev.stopPropagation()
      window.tether.writeClipboard(INSTALL_LINE)
      copy.replaceChildren(icon('check'), 'Copiada: rode no PowerShell')
    })
    box.replaceChildren(dl, line, copy)
  }

  const showNotes = (version: string, notes: readonly string[]): void => {
    notesCard?.dismiss()
    notesCard = askCarousel().add({ id: 'update-notes', kind: 'notice', title: `Novidades do Tether ${version}`, body: notesText(notes), ttlMs: null })
  }

  const showCard = (n: UpdateNotice): void => {
    const id = `update-${n.key}`
    const item = { id, kind: 'notice' as const, title: n.title, body: n.body, ttlMs: null }
    cards.set(n.key, askCarousel().add(n.key.startsWith('security:') ? item : { ...item, actions: [{ id: COPY_ACTION, label: 'Copiar linha de instalação' }] }))
  }

  const apply = (next: UpdateView): void => {
    view = next
    paintBadge()
    paintPopover()
    const due = updateNotices(next)
    for (const [key, handle] of cards) if (!due.some(n => n.key === key)) { handle.dismiss(); cards.delete(key); shown.delete(key) }
    for (const n of due) {
      if (shown.has(n.key)) continue
      shown.add(n.key)
      if (n.type === 'card') { showCard(n); continue }
      const { version, notes } = next
      void window.tether.updateClaim(`toast:${n.key}`).then(first => {
        if (first) showToast({ text: n.title, action: { label: 'Ver novidades', run: () => showNotes(version!, notes) } })
      })
    }
  }

  askCarousel().onOutcome(answer => {
    if (answer.outcome === 'answered' && answer.actionId === COPY_ACTION) window.tether.writeClipboard(INSTALL_LINE)
  })
  window.tether.onUpdate(apply)
  void window.tether.updateGet().then(v => { if (!view) apply(v) })
  return { paintBadge }
}
