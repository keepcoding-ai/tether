// The row of the issues and workflows in the screen "O que eu crio viaja" (../../sync/renderer/travel-feed.ts). They follow the one
// setting, and are carried at a start of the tether; the answers, and the summary of the end, are in the pad's own view
// (travel-view.ts), which the row opens.
import type { TravelRowView, TravelSource, TravelWait } from '../../sync/renderer/travel-feed.ts'
import { issueCount } from '../words.ts'
import { againWords, farOf, hasView, TRAVEL, whyStopped } from './travel-rules.ts'
import type { TravelWatch } from './travel-watch.ts'

export interface IssuesRowDeps {
  watch: Pick<TravelWatch, 'brief' | 'state' | 'need' | 'onDidChange'>
  /** How many issues this machine has. */
  count(): Promise<number>
  /** The pad's view of how they travel. */
  openTravel(): void
  openIssues(): void
  now(): number
}

export function issuesRow(d: IssuesRowDeps): TravelSource {
  const { watch } = d
  let total: number | undefined
  let looked = false
  const answer = { label: 'Responder', run: d.openTravel }

  function waitsOf(on: boolean): TravelWait[] {
    const e = watch.brief()!
    if (e.moving) return []
    if (e.waiting > 0) {
      const asked = watch.state()?.findings.filter((f) => !f.answer).map((f) => `finding:${f.id}`) ?? []
      return [{
        id: 'findings', kind: 'secret', tells: asked, open: d.openTravel, acts: [answer],
        name: e.waiting === 1 ? '1 texto parece um segredo' : `${e.waiting} textos parecem segredos`,
        text: e.record === 'new' ? TRAVEL.rest : 'As issues só são levadas depois das suas respostas.',
      }]
    }
    if (e.ready) return [{ id: 'ready', kind: 'secret', tells: ['ready'], open: d.openTravel, acts: [{ label: TRAVEL.review, run: d.openTravel }], name: 'Tudo respondido: falta levar', text: e.record === 'new' ? TRAVEL.restGo : 'As issues só são levadas quando você mandar.' }]
    if (e.stopped && e.stopped.code !== 'findings' && (on || e.record !== 'today')) return [{ id: 'stopped', kind: 'stopped', text: `Parou: ${whyStopped(e.stopped).replace(/[.\s]+$/, '')}. ${TRAVEL.safe} ${againWords(e.stopped, d.now())}` }]
    return []
  }

  return {
    kind: 'issues', count: issueCount,
    async look() {
      looked = true
      await watch.need()
      if (!watch.state()) throw new Error('O tether não respondeu como as issues estão.')
      if (watch.state()!.record !== 'none' && !watch.state()!.moving) total = await d.count().catch(() => total)
    },
    onDidChange: (l) => watch.onDidChange(() => {
      // What waits is told by its own names, which only the lists have.
      if (looked && (watch.brief()?.waiting ?? 0) > 0 && !watch.state()) void watch.need()
      l()
    }),
    view(on): TravelRowView | undefined {
      const e = watch.brief()
      if (!e) return undefined
      const waits = waitsOf(on)
      const open = hasView(e) ? { label: 'Ver', run: d.openTravel } : { label: 'Abrir', run: d.openIssues }
      const base = { state: on ? 'on' as const : 'off' as const, ...(total === undefined ? {} : { total }), waits, ...(waits.some((w) => w.open) ? {} : { open }) }
      if (e.moving) { const far = farOf(e); return { ...base, line: `${far.text}.`, checking: true, ...(e.done !== undefined && e.total ? { going: { done: Math.min(e.done, e.total), total: e.total } } : {}) } }
      if (waits.length > 0) return { ...base, line: e.record === 'new' ? 'Já viajam, menos o que espera aqui.' : 'Ainda não foram.' }
      if (e.record === 'new') return on ? base : { ...base, line: 'Já foram levadas e continuam na pasta que viaja: desligar não as traz de volta.' }
      return { ...base, line: on ? 'São levadas no próximo início do tether. Antes, ele procura segredos e pergunta a você.' : 'Ficam só nesta máquina.' }
    },
  }
}
