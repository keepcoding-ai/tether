// The row of the notes in the screen "O que eu crio viaja" (../sync/renderer/travel-feed.ts): what tetherd says of them
// (travel-rules.ts NotesTravel), in her words, and what she can do about each. Pure: what it needs of the app comes in.
import type { TravelRowView, TravelSource, TravelWait } from '../sync/renderer/travel-feed.ts'
import { baseOf, type HeldNote, type NoteRef, type NotesTravel } from './travel-rules.ts'

export interface NotesRowDeps {
  state(): NotesTravel | undefined
  onDidChange(l: () => void): { dispose(): void }
  look(): Promise<void>
  /** One of the requests of the notes that travel; the answer becomes the state. Rejects with the words for her. */
  say(name: 'travel-held' | 'travel-gone', args: unknown): Promise<void>
  open(path: string): void
  /** The two versions side by side. */
  beside(note: string, other: string): void
  /** She confirms that the notes that are gone leave the other machines too. */
  sureRemoved(count: number): Promise<boolean>
}

const notes = (n: number): string => `${n} ${n === 1 ? 'nota' : 'notas'}`
/** Names of what is gone, said before "e mais". */
const NAMES = 5

export function notesRow(d: NotesRowDeps): TravelSource {
  const ref = (n: NoteRef): Pick<TravelWait, 'name' | 'open'> => ({ name: baseOf(n.name), open: () => { d.open(n.path) } })
  const held = (h: HeldNote): TravelWait => {
    const canGo = h.findings.length > 0 && h.findings.every((f) => !f.sure)
    const carry = { label: 'Não é segredo, levar', run: () => d.say('travel-held', { id: h.id, say: 'carry' }) }
    const stay = { label: 'Fica só aqui', run: () => d.say('travel-held', { id: h.id, say: 'stay' }) }
    if (!h.asks) return { id: `held ${h.id}`, kind: 'stays', ...ref(h), text: h.findings.length > 0 ? 'Fica só nesta máquina, como você disse.' : `Fica nesta máquina: ela ${h.why}.`, ...(canGo ? { acts: [{ ...carry, label: 'Levar' }] } : {}) }
    return {
      id: `held ${h.id}`, kind: 'secret', ...ref(h), tells: h.findings.map((f) => `held:${f.id}`),
      text: canGo ? `Não foi: ela ${h.why}.` : `Fica nesta máquina: ela ${h.why}. Tire o segredo e ela viaja.`,
      acts: canGo ? [carry, stay] : [stay],
    }
  }
  const gone = (g: NonNullable<NotesTravel['gone']>, folder: string): TravelWait => {
    const names = g.names.slice(0, NAMES).map(baseOf)
    const rest = g.count - names.length
    const one = g.count === 1
    return {
      id: 'gone', kind: 'missing', tells: [`gone:${g.why}:${g.count}`],
      name: `${notes(g.count)} ${one ? 'não está' : 'não estão'} mais na pasta`,
      text: `${g.why === 'folder' ? `Não encontrei a pasta “${folder}”. ` : ''}${one ? 'É' : 'São'} ${names.join(', ')}${rest > 0 ? ` e mais ${rest}` : ''}. Nas outras máquinas ${one ? 'ela continua' : 'elas continuam'} até você dizer.`,
      acts: [
        { label: 'Trazer de volta', run: () => d.say('travel-gone', { say: 'back' }) },
        { label: one ? 'Eu apaguei a nota…' : 'Eu apaguei as notas…', run: async () => { if (await d.sureRemoved(g.count)) await d.say('travel-gone', { say: 'removed' }) } },
      ],
    }
  }

  return {
    kind: 'notes', count: notes, look: d.look, onDidChange: d.onDidChange,
    view(on): TravelRowView | undefined {
      const t = d.state()
      if (!t) return undefined
      const total = t.total === undefined ? {} : { total: t.total }
      const blocked = t.elsewhere ? { blocked: `A sua pasta de notas é “${t.folder}”. Só a pasta padrão do tether viaja, e por isso estas notas ficam nesta máquina.` } : {}
      // What tetherd says is of the settings as it last read them.
      const state = on ? t.state : 'off'
      if (state !== 'on' || t.elsewhere) return { state, ...blocked, ...total, waits: [], ...(state === 'ask' ? { will: 'Elas vão para o repositório da sincronização e aparecem nas suas outras máquinas. Os arquivos continuam na mesma pasta; as notas dentro dos projetos não vão.' } : {}) }
      const waits: TravelWait[] = [
        ...(t.gone ? [gone(t.gone, t.folder)] : []),
        ...t.conflicts.map(({ note, other }): TravelWait => ({
          id: `versions ${note.id} ${other.id}`, kind: 'versions', ...ref(note), tells: [`versions:${note.id}:${other.id}`],
          text: `Mudou em duas máquinas. As duas versões estão na pasta: esta e “${baseOf(other.name)}”.`,
          acts: [{ label: 'Ver lado a lado', run: () => { d.beside(note.path, other.path) } }],
        })),
        ...t.held.filter((h) => h.asks).map(held),
        ...t.failed.map((f, n): TravelWait => ({ id: `failed ${f.name ?? n}`, kind: 'stopped', ...(f.name === undefined ? {} : { name: baseOf(f.name) }), text: `${f.why.replace(/[.\s]+$/, '')}. O tether tenta de novo.` })),
        ...t.held.filter((h) => !h.asks).map(held),
      ]
      const more = t.counts.held + t.counts.conflicts + t.counts.failed - t.held.length - t.conflicts.length - t.failed.length
      return { state, ...total, ...(t.sending ? { going: t.sending } : {}), waits, ...(more > 0 ? { more } : {}) }
    },
  }
}
