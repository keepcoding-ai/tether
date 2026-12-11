// The sync passphrase's wizard step: a modal <dialog> with the core dialog's frame (dialog.ask: header, message, footer) and
// password fields. The passphrase lives only in the inputs' `value` while the person types: it is handed to `submit` once,
// and every field is emptied when the step closes. The step stays open while `submit` runs and shows its refusal in place
// (a wrong passphrase clears that field and gives it the focus again), so the person can try again without starting over.
// The page's native surfaces (browser tabs) are frozen while it is open; the keys typed in it never reach the workbench.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { icon } from '../../app/renderer/icons.ts'
import type { PassField, PassFormSpec } from './rules.ts'

export type PassValues = Partial<Record<PassField, string>>
/** What `submit` answers: done (the step closes) or a refusal shown in place, with the fields to empty. */
export type PassSubmit = { done: true } | { error: string; clear?: PassField[] }
/** How the step ended: done, cancelled (Esc or the cancel button), or one of the spec's side links. */
export type PassEnd = 'done' | 'cancel' | 'forgot' | 'back'

let seq = 0

export function openPassForm(ui: Pick<TetherUi, 'surfaces'>, spec: PassFormSpec, submit: (values: PassValues) => Promise<PassSubmit>): Promise<PassEnd> {
  const id = `sync-pass-${++seq}`
  const dlg = document.createElement('dialog')
  dlg.className = 'ask info sync-pass'
  dlg.dataset.dialog = `sync.passphrase.${spec.op}`
  dlg.setAttribute('aria-labelledby', `${id}-title`)

  const form = document.createElement('form')
  form.method = 'dialog'
  form.noValidate = true

  const header = document.createElement('header')
  const badge = document.createElement('span'); badge.className = 'badge'; badge.append(icon('lock-key'))
  const title = document.createElement('h2'); title.id = `${id}-title`; title.textContent = spec.title
  header.append(badge, title)

  const desc = document.createElement('div'); desc.className = 'desc'
  const msg = document.createElement('p'); msg.className = 'message'; msg.textContent = spec.message
  desc.append(msg)
  if (spec.warning) { const w = document.createElement('p'); w.className = 'sync-pass-warn'; w.textContent = spec.warning; desc.append(w) }

  const inputs = new Map<PassField, HTMLInputElement>()
  const fields = document.createElement('div'); fields.className = 'sync-pass-fields'
  for (const f of spec.fields) {
    const label = document.createElement('label'); label.className = 'sync-pass-field'
    const text = document.createElement('span'); text.textContent = f.label
    const input = document.createElement('input')
    input.type = 'password'
    input.name = f.id
    input.dataset.field = f.id
    input.spellcheck = false
    // No autofill and no saved-password offer: the browser of the app must not keep it.
    input.setAttribute('autocomplete', f.id === 'passphrase' ? 'off' : 'new-password')
    label.append(text, input)
    fields.append(label)
    inputs.set(f.id, input)
  }
  const show = document.createElement('label'); show.className = 'sync-pass-show'
  const showBox = document.createElement('input'); showBox.type = 'checkbox'
  showBox.addEventListener('change', () => { for (const i of inputs.values()) i.type = showBox.checked ? 'text' : 'password' })
  show.append(showBox, document.createTextNode('Mostrar a senha'))
  const error = document.createElement('p'); error.className = 'sync-pass-error'; error.setAttribute('role', 'alert'); error.hidden = true
  desc.append(fields, show, error)

  const foot = document.createElement('footer')
  for (const l of spec.links) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sync-pass-link'; b.dataset.link = l.id; b.textContent = l.label
    b.addEventListener('click', () => end(l.id))
    foot.append(b)
  }
  const spacer = document.createElement('span'); spacer.className = 'spacer'
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'cancel'; cancel.dataset.choice = 'cancel'; cancel.textContent = spec.cancel
  cancel.addEventListener('click', () => end('cancel'))
  const ok = document.createElement('button'); ok.type = 'submit'; ok.className = 'sync-pass-submit'; ok.dataset.choice = 'submit'; ok.textContent = spec.submit
  foot.append(spacer, cancel, ok)

  form.append(header, desc, foot)
  dlg.append(form)

  // The workbench's shortcuts never see what is typed here (Esc still closes: it is the dialog's own cancel).
  dlg.addEventListener('keydown', ev => { if (ev.key !== 'Escape') ev.stopPropagation() })

  let busy = false
  let resolve!: (e: PassEnd) => void
  const ended = new Promise<PassEnd>(r => { resolve = r })
  const freeze = ui.surfaces.freezeWhile('sync-passphrase')
  let closed = false
  function end(how: PassEnd): void {
    if (closed || (busy && how !== 'done')) return
    closed = true
    for (const i of inputs.values()) i.value = ''
    freeze.dispose()
    if (dlg.open) dlg.close()
    dlg.remove()
    resolve(how)
  }
  dlg.addEventListener('cancel', ev => { ev.preventDefault(); end('cancel') })

  form.addEventListener('submit', ev => {
    ev.preventDefault()
    if (busy) return
    const values: PassValues = {}
    for (const [k, i] of inputs) values[k] = i.value
    busy = true
    ok.disabled = true
    cancel.disabled = true
    dlg.setAttribute('aria-busy', 'true')
    error.hidden = true
    ok.textContent = 'Aguarde…'
    void submit(values).then(r => {
      busy = false
      ok.disabled = false
      cancel.disabled = false
      dlg.removeAttribute('aria-busy')
      ok.textContent = spec.submit
      if ('done' in r) { end('done'); return }
      error.textContent = r.error
      error.hidden = false
      for (const f of r.clear ?? []) { const i = inputs.get(f); if (i) i.value = '' }
      const first = (r.clear ?? []).map(f => inputs.get(f)).find(Boolean) ?? inputs.values().next().value
      first?.focus()
    }, () => {
      busy = false
      ok.disabled = false
      cancel.disabled = false
      ok.textContent = spec.submit
      error.textContent = 'Não consegui falar com o app; tente de novo.'
      error.hidden = false
    })
  })

  document.body.append(dlg)
  dlg.showModal()
  inputs.values().next().value?.focus()
  return ended
}
