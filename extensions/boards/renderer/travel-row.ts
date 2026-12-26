// The row of the boards in the screen "O que eu crio viaja" (../../sync/renderer/travel-feed.ts): the state tetherd keeps
// (daemon/travel.ts), asked when the screen or the notice asks, and then heard by its event; the acts are its requests.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TravelRowView, TravelSource, TravelWait } from '../../sync/renderer/travel-feed.ts'
import type { TravelState } from '../daemon/travel.ts'

export interface BoardsRowDeps {
  request<T>(name: string, args?: unknown): Promise<T>
  onState(l: (s: TravelState) => void): IDisposable
  /** The name of a board of this machine, as far as the window knows it. */
  nameOf(id: string): string | undefined
  /** Reads the names, when they were not read yet. */
  names(): Promise<unknown>
  open(id: string): void
}

const boards = (n: number): string => `${n} ${n === 1 ? 'quadro' : 'quadros'}`

export function boardsRow(d: BoardsRowDeps): TravelSource & IDisposable {
  let state: TravelState | undefined
  const listeners = new Set<() => void>()
  const take = (s: TravelState): void => { state = s; for (const l of [...listeners]) l() }
  const ask = async (name: string, args?: unknown): Promise<void> => {
    const s = await d.request<TravelState>(name, args)
    // The names come first: a row does not change its words a moment after it is read.
    if ((s.conflicts ?? []).length > 0) await d.names().catch(() => undefined)
    take(s)
  }
  const sub = d.onState(take)
  const called = (id: string, name = d.nameOf(id)): Pick<TravelWait, 'name' | 'open'> => ({ name: name ?? 'Um quadro', open: () => { d.open(id) } })

  function waitsOf(s: TravelState): TravelWait[] {
    const n = s.missing.length
    return [
      ...(n > 0 ? [{
        id: 'missing', kind: 'missing' as const, tells: s.missing.map((id) => `missing:${id}`),
        name: n === 1 ? '1 quadro não foi encontrado neste disco' : `${n} quadros não foram encontrados neste disco`,
        text: `Ninguém tirou ${n === 1 ? 'este quadro' : 'estes quadros'}: o arquivo sumiu daqui, e nas outras máquinas ele continua.`,
        acts: [{ label: 'Trazer de volta', run: () => ask('travel-restore', { ids: s.missing }) }],
      }] : []),
      ...s.conflicts.map((c): TravelWait => ({
        id: `versions ${c.id} ${c.beside}`, kind: 'versions', ...called(c.id), tells: [`versions:${c.id}:${c.beside}`],
        text: `Mudou em duas máquinas. A outra versão ficou guardada em um quadro à parte${d.nameOf(c.beside) === undefined ? '' : `: “${d.nameOf(c.beside)}”`}.`,
        acts: [{ label: 'Abrir a outra versão', run: () => { d.open(c.beside) } }, { label: 'Já vi', run: () => ask('travel-seen', { id: c.id, beside: c.beside }) }],
      })),
      ...s.held.map((h): TravelWait => {
        const canGo = h.findings.length > 0 && h.findings.every((f) => !f.sure)
        return {
          id: `held ${h.id}`, kind: 'secret', ...called(h.id, h.name), tells: h.findings.map((f) => `held:${f.id}`),
          text: canGo ? `Não foi: ${h.why}.` : `Fica nesta máquina: ${h.why}. Tire o segredo do texto e o quadro viaja.`,
          ...(canGo ? { acts: [{ label: 'Não é segredo, levar', run: async () => { for (const f of h.findings) await ask('travel-allow', { id: h.id, finding: f.id }) } }] } : {}),
        }
      }),
      ...s.stopped.map((x): TravelWait => ({ id: `stopped ${x.id}`, kind: 'stopped', ...called(x.id, x.name), text: `${x.why.replace(/[.\s]+$/, '')}. O tether tenta de novo.` })),
      ...(s.error === undefined ? [] : [{ id: 'error', kind: 'stopped' as const, text: `A ida dos quadros parou: ${s.error.replace(/[.\s]+$/, '')}. O tether tenta de novo.` }]),
    ]
  }

  return {
    kind: 'boards', count: boards,
    look: () => ask('travel'),
    onDidChange(l) { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
    view(on): TravelRowView | undefined {
      const s = state
      if (!s) return undefined
      // What tetherd says is of the settings as it last read them. One with no travel of boards answers the kind and nothing else.
      const kind = on ? s.kind : 'off'
      if (kind !== 'on') return { state: kind, ...(s.total === undefined ? {} : { total: s.total }), waits: [], ...(kind === 'ask' ? { will: 'Eles vão para o repositório da sincronização e aparecem nas suas outras máquinas.' } : {}) }
      const going = s.total - s.held.length - s.stopped.length
      const left = s.sending.length
      const waits = waitsOf(s)
      const arriving = s.waiting.length > 0 && waits.length === 0 && left === 0 ? { line: s.waiting.length === 1 ? '1 quadro ainda está chegando de outra máquina.' : `${s.waiting.length} quadros ainda estão chegando de outra máquina.` } : {}
      return { state: 'on', total: s.total, ...(left > 0 ? { going: { done: Math.max(0, going - left), total: Math.max(going, left) } } : {}), checking: s.running, waits, ...arriving }
    },
    dispose() { sub.dispose(); listeners.clear() },
  }
}
