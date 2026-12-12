// The form of "Suspender…" and "Hibernar…": the app's picker in steps, because the app has no text-form dialog. Step 1: the reason
// (typed, or none). Step 2: when it may come back, a menu that loops (an issue that must close, a date, a phrase) until "Pronto";
// everything is optional for the person. Esc in step 1 or in the menu cancels; Esc inside one condition goes back to the menu.
// No DOM, no requests: `PauseFlowHost` is what it needs.
import type { PickSpec } from '../../../app/renderer/ext-api.ts'
import type { PauseKind } from '../schema.ts'
import type { PauseAsk } from './client.ts'

export interface PauseFlowHost {
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The issues this one may wait for (open ones, not itself): id, title and a detail. */
  issues(): Promise<readonly { id: string; label: string; detail: string }[]>
}

const VERB: Record<PauseKind, string> = { suspended: 'Suspender', hibernated: 'Hibernar' }
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A day as the person types it (2026-12-20), or undefined when it is not a day. */
export const dayOf = (text: string): string | undefined => { const t = text.trim(); return DAY.test(t) && !Number.isNaN(Date.parse(t)) ? t : undefined }

type Back = NonNullable<PauseAsk['back']>
type Menu = 'done' | 'issue' | 'date' | 'phrase'

/** The words of what was said so far, for the menu's detail. */
export function backSummary(back: Back, titleOf: (id: string) => string | undefined): string {
  const parts = [
    ...(back.issue === undefined ? [] : [`quando "${titleOf(String(back.issue)) ?? back.issue}" fechar`]),
    ...(back.date === undefined ? [] : [`a partir de ${back.date}`]), ...(back.phrase === undefined ? [] : [back.phrase]),
  ]
  return parts.length === 0 ? 'nenhuma condição' : parts.join('; ')
}

/** What the person said, or undefined when she gave up (nothing is paused then). */
export async function askPause(host: PauseFlowHost, kind: PauseKind, issueTitle: string): Promise<PauseAsk | undefined> {
  const verb = VERB[kind]
  const none = Symbol('none')
  const reason = await host.pick<string | typeof none>({
    title: `${verb} a issue`, placeholder: 'Por quê? (opcional) Digite o motivo, ou escolha seguir sem ele', emptyText: 'Digite o motivo.',
    items: [{ value: none, label: 'Sem motivo', icon: 'pause', detail: issueTitle }],
    create: (q) => { const t = q.trim(); return t === '' ? undefined : { value: t, label: `Motivo: ${t}`, icon: 'pause' } },
  })
  if (reason === undefined) return undefined
  const back: Back = {}
  let titles = new Map<string, string>()
  for (;;) {
    const step = await host.pick<Menu>({
      title: `${verb}: quando volta? (opcional)`, placeholder: 'Escolha uma condição, ou "Pronto"',
      items: [
        { value: 'done', label: `Pronto: ${verb.toLowerCase()}`, icon: 'check', detail: backSummary(back, (id) => titles.get(id)) },
        { value: 'issue', label: 'Quando outra issue fechar…', icon: 'flag' },
        { value: 'date', label: 'A partir de uma data…', icon: 'clock' },
        { value: 'phrase', label: 'Com uma frase…', icon: 'chats-circle' },
      ],
    })
    if (step === undefined) return undefined
    if (step === 'done') break
    if (step === 'issue') {
      const rows = await host.issues()
      titles = new Map([...titles, ...rows.map((r) => [r.id, r.label] as [string, string])])
      const id = await host.pick<string>({
        title: 'Volta quando esta issue fechar', placeholder: 'Escolha a issue', emptyText: 'Nenhuma outra issue aberta.',
        items: rows.map((r) => ({ value: r.id, label: r.label, detail: r.detail, icon: 'flag' })),
      })
      if (id !== undefined) back.issue = id
    } else if (step === 'date') {
      const day = await host.pick<string>({
        title: 'Volta a partir de quando', placeholder: 'AAAA-MM-DD, como 2026-12-20', emptyText: 'Digite um dia como 2026-12-20.', items: [],
        create: (q) => { const d = dayOf(q); return d === undefined ? undefined : { value: d, label: `A partir de ${d}`, icon: 'clock' } },
      })
      if (day !== undefined) back.date = day
    } else {
      const phrase = await host.pick<string>({
        title: 'Volta quando… (uma frase)', placeholder: 'Ex.: quando o cliente responder', emptyText: 'Digite a frase.', items: [],
        create: (q) => { const t = q.trim(); return t === '' ? undefined : { value: t, label: `Frase: ${t}`, icon: 'chats-circle' } },
      })
      if (phrase !== undefined) back.phrase = phrase
    }
  }
  return { ...(typeof reason === 'string' ? { reason } : {}), ...(Object.keys(back).length > 0 ? { back } : {}) }
}
