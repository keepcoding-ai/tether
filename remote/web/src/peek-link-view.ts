// The question before a link of the terminal opens (RR6, B-3): the web's own box (sheet.ts openSheet: a sheet from the bottom
// on the phone, a dialog elsewhere) with the REAL host in the largest letters, the whole address, and a warning in the danger
// colour when the text over the link spells another host. Only "Abrir" opens; Esc, the veil and "Cancelar" are no.
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import type { LinkVerdict } from './peek-link-rules.ts'
import { openSheet } from './sheet.ts'
import { el } from './ui-lite.ts'

/** true only when the person pressed "Abrir". */
export async function confirmLink(tier: Tier, v: LinkVerdict): Promise<boolean> {
  const answer = await openSheet<'open'>(tier, 'Abrir este link?', (body, done) => {
    body.dataset.situation = 'peek.link'
    if (v.disguised || v.userinfo !== undefined) {
      const text = v.userinfo !== undefined
        ? (v.userinfo !== ''
          ? `O link traz "${v.userinfo}" antes do endereço para parecer outro site, mas leva a ${v.host}.`
          : `O link traz um nome antes do endereço para parecer outro site, mas leva a ${v.host}.`)
        : `O texto mostra "${v.disguised!.shown}", mas o link leva a outro endereço.`
      const warn = el('p', 'rr-link-warn', text)
      warn.setAttribute('role', 'alert')
      body.append(warn)
    }
    body.append(el('p', 'rr-ask-p', 'O link leva a'), el('b', 'rr-link-host', v.host), el('p', 'rr-link-full', v.address))
    const go = el('button', 'rr-ask-c')
    go.type = 'button'
    go.dataset.choice = 'open'
    go.dataset.tone = v.disguised || v.userinfo !== undefined ?'destructive' : 'neutral'
    go.append(el('span', 'rr-ask-cl', 'Abrir'), el('span', 'rr-ask-cc', `Abre ${v.host} no navegador deste aparelho.`))
    go.addEventListener('click', () => done('open'))
    const cancel = el('button', 'rr-ask-x', 'Cancelar')
    cancel.type = 'button'
    cancel.dataset.choice = 'cancel'
    cancel.addEventListener('click', () => done(undefined))
    body.append(go, cancel)
    // The safe way takes the keyboard first.
    return cancel
  })
  return answer === 'open'
}
