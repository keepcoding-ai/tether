// "Última resposta" (RR6 6.4, fio-spec 20): the text of an agent's last answer, read from afar. A reading, not an act: no
// biometrics, no actId. It opens in the web's box (a sheet on the phone, a dialog elsewhere: sheet.ts) and the text goes in
// as a TEXT NODE (`textContent`) into a block that keeps its line breaks: what the machine wrote is never markup here. The
// house already cut it at its ceiling and said so (`cut`); the sentence "…cortado" says it to the person.
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import type { Manager } from './manage.ts'
import { ANSWER_TEXT, answerView, type AnswerView } from './peek-rules.ts'
import { openSheet } from './sheet.ts'
import { el } from './ui-lite.ts'

export interface LastAnswerDeps {
  manager: Pick<Manager, 'read'>
  tier(): Tier
}

/** What the box shows for a reading: the text and its notes, or one sentence. Replaces what `host` held (the "Buscando…"). */
export function paintAnswer(host: HTMLElement, v: AnswerView): void {
  host.replaceChildren()
  if (v.kind !== 'text') {
    const p = el('p', 'rr-ans-s', v.text)
    p.dataset.kind = v.kind
    if (v.kind === 'error') p.setAttribute('role', 'alert')
    host.append(p)
    return
  }
  const pre = el('pre', 'rr-ans-t')
  pre.textContent = v.text
  pre.tabIndex = 0
  pre.setAttribute('aria-label', ANSWER_TEXT.title)
  host.append(pre)
  for (const n of v.notes) host.append(el('p', 'rr-ans-n', n))
  if (v.at) {
    const when = new Date(v.at)
    if (!Number.isNaN(when.getTime())) host.append(el('p', 'rr-ans-n', `Escrita em ${when.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.`))
  }
}

/** Opens the box for the agent of `slotId` and fills it when the machine answers. Resolves when the person closes it. */
export async function showLastAnswer(d: LastAnswerDeps, slotId: string, name: string): Promise<void> {
  await openSheet<true>(d.tier(), `${ANSWER_TEXT.title} de ${name}`, (body, done) => {
    const host = el('div', 'rr-ans')
    host.setAttribute('aria-live', 'polite')
    host.append(el('p', 'rr-ans-s', ANSWER_TEXT.loading))
    const close = el('button', 'rr-ask-x', ANSWER_TEXT.close)
    close.type = 'button'
    close.dataset.choice = 'cancel'
    close.addEventListener('click', () => done(undefined))
    body.append(host, close)
    void d.manager.read('peek.agent.last-answer', { slotId }).then(r => { paintAnswer(host, answerView(r)) })
    return close
  })
}
