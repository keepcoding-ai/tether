// Updates in the window, with the pieces that already exist: the toast (a new version, a confirmed one), the corner card
// (required, blocked, refused, waiting, failed, reverted: it stays), and the connection icon's badge and popover. The buttons
// here are the only way an update starts. Main owns the view, the bell entry and the Windows notification
// (app/main/update-notice.ts).
import { askCarousel, type AskHandle } from './ask-card.ts'
import { isAfar } from './afar.ts'
import { icon } from './icons.ts'
import { showToast } from './toast.ts'
import { actionRequest, hasNewer, INSTALL_LINE, notesText, panelActions, progressText, startActions, updateNotices, type UpdateAction, type UpdateNotice, type UpdateView } from '../shared/update-notice.ts'

/** Runs what a button of an update asks; a refusal is said in a toast. */
function runUpdateAction(id: string): void {
  if (id === 'update.copy') { window.tether.writeClipboard(INSTALL_LINE); return }
  if (id === 'update.cancel') { void window.tether.updateCancel(); return }
  const request = actionRequest(id)
  if (!request) return
  void window.tether.updateApply(request.mode, request.rollback).then(reply => { if (!reply.ok) showToast({ text: reply.message }) })
}

export function setupUpdateNotice(): { paintBadge(): void } {
  let view: UpdateView | undefined
  /** The cards on screen or closed in this window, with what they said. */
  const cards = new Map<string, { handle: AskHandle; said: string }>()
  const closed = new Set<string>()
  /** The toasts already shown (or asked about) by this window. */
  const shown = new Set<string>()
  let notesCard: AskHandle | undefined
  let askCard: AskHandle | undefined

  const paintBadge = (): void => {
    const btn = document.getElementById('conn')!
    btn.querySelector('.conn-badge')?.remove()
    if (view && (hasNewer(view.kind) || view.progress)) btn.append(Object.assign(document.createElement('span'), { className: 'conn-badge' }))
  }

  const paintPopover = (): void => {
    const box = document.getElementById('conn-update')!
    const going = view && progressText(view)
    const newer = !!view && hasNewer(view.kind) && !!view.version
    box.hidden = !newer && !going
    if (box.hidden) { box.replaceChildren(); return }
    const dl = document.createElement('dl')
    const version = view!.progress?.version ?? view!.version
    dl.append(Object.assign(document.createElement('dt'), { textContent: 'app' }), Object.assign(document.createElement('dd'), { textContent: `${view!.current} → ${version}` }))
    const parts: HTMLElement[] = [dl]
    if (going) parts.push(Object.assign(document.createElement('div'), { className: 'conn-progress', textContent: going }))
    const button = (a: UpdateAction): HTMLButtonElement => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: a.label, className: a.primary ? 'primary' : '' })
      b.dataset.update = a.id
      b.addEventListener('click', ev => { ev.stopPropagation(); runUpdateAction(a.id) })
      return b
    }
    const actions = panelActions(view!)
    if (actions.length) {
      const row = Object.assign(document.createElement('div'), { className: 'conn-actions' })
      row.append(...actions.map(button))
      parts.push(row)
    }
    if (!view!.installable) {
      const line = Object.assign(document.createElement('code'), { className: 'conn-install', textContent: INSTALL_LINE })
      const copy = Object.assign(document.createElement('button'), { type: 'button', id: 'conn-copy' })
      copy.append(icon('copy'), 'Copiar linha de instalação')
      copy.addEventListener('click', ev => {
        ev.stopPropagation()
        window.tether.writeClipboard(INSTALL_LINE)
        copy.replaceChildren(icon('check'), 'Copiada: rode no PowerShell')
      })
      parts.push(line, copy)
    }
    box.replaceChildren(...parts)
  }

  const showNotes = (version: string, notes: readonly string[]): void => {
    notesCard?.dismiss()
    notesCard = askCarousel().add({ id: 'update-notes', kind: 'notice', title: `Novidades do Tether ${version}`, body: notesText(notes), ttlMs: null, ...(view?.installable ? { actions: startActions() } : {}) })
  }

  const showCard = (n: UpdateNotice): AskHandle =>
    askCarousel().add({ id: `update-${n.key}`, kind: 'notice', title: n.title, body: n.body, ttlMs: null, ...(n.actions.length ? { actions: n.actions } : {}) })

  /** `tether update apply|rollback`: the card the person confirms in. */
  const showAsk = async (ask: 'apply' | 'rollback'): Promise<void> => {
    const v = await window.tether.updateGet()
    apply(v)
    const rollback = ask === 'rollback'
    const target = rollback ? v.previous : hasNewer(v.kind) ? v.version : undefined
    askCard?.dismiss()
    if (!v.installable || !target) {
      const why = !v.installable ? 'Esta instalação não se atualiza sozinha.' : rollback ? 'Não há versão anterior nesta máquina para voltar.' : 'Não há versão nova para aplicar.'
      askCard = askCarousel().add({ id: 'update-ask', kind: 'notice', title: why, ttlMs: null })
      return
    }
    askCard = askCarousel().add({
      id: 'update-ask', kind: 'notice', ttlMs: null, actions: startActions(rollback),
      title: rollback ? `Voltar para o Tether ${target}?` : `Atualizar para o Tether ${target}?`,
      body: `Pedido pela linha de comando. Você está na ${v.current}. Nada muda sem o seu clique.`,
    })
  }

  const apply = (next: UpdateView): void => {
    view = next
    paintBadge()
    paintPopover()
    const due = updateNotices(next)
    for (const [key, card] of cards) if (!due.some(n => n.key === key)) { card.handle.dismiss(); cards.delete(key); closed.delete(key) }
    for (const n of due) {
      if (n.type === 'card') {
        const said = `${n.title}\n${n.body}`
        if (closed.has(n.key) || cards.get(n.key)?.said === said) continue
        cards.set(n.key, { handle: showCard(n), said })
        continue
      }
      if (shown.has(n.key)) continue
      shown.add(n.key)
      const { version, notes } = next
      const action = n.key.startsWith('available:') ? { action: { label: 'Ver novidades', run: () => showNotes(version!, notes) } } : {}
      if (isAfar()) continue // said once, on the PC it is about
      void window.tether.updateClaim(`toast:${n.key}`).then(first => { if (first) showToast({ text: n.title, ...action }) })
    }
  }

  askCarousel().onOutcome(answer => {
    if (!answer.id.startsWith('update-')) return
    const key = answer.id.slice('update-'.length)
    if (cards.has(key)) {
      closed.add(key)
      if (view && updateNotices(view).find(n => n.key === key)?.once) void window.tether.updateClose(key)
    }
    if (answer.outcome === 'answered' && answer.actionId) runUpdateAction(answer.actionId)
  })
  window.tether.onUpdate(apply)
  window.tether.onUpdateAsk(ask => { void showAsk(ask) })
  void window.tether.updateGet().then(v => { if (!view) apply(v) })
  void window.tether.updateAskPending().then(ask => { if (ask) void showAsk(ask) })
  return { paintBadge }
}
