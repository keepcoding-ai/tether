// Conflicts as `conflicts` answers them, for the tests of the section "Duas versões": the daemon's words, whole.
import type { Conflict } from '../../extensions/issues/conflict-rules.ts'

const STANDING = { who: 'kai', when: '2026-12-12T11:10:00.000Z', machine: 'other' } as const
const WRITTEN = { who: 'ana', when: '2026-12-11T10:15:00.000Z', machine: 'this' } as const

export const conflict = (id: string, over: Partial<Conflict> = {}): Conflict => ({
  id, kind: 'question', item: 'q1', label: 'A pergunta q1', about: 'Posso publicar?', at: '2026-12-12T11:20:00.000Z', standing: STANDING, written: WRITTEN,
  fields: [{ label: 'Resposta', standing: 'Sim, pode', written: 'Só depois da prova' }], choices: ['keep', 'take'], shown: `${id}-1`, more: 0, ...over,
})
const LONG = 'O quadro abre de qualquer guia e guarda o que foi escrito, mesmo quando a janela fecha no meio. Quem abre de novo encontra tudo onde deixou, com o cursor na mesma linha.'
/** A long text, and what two machines made of its end. */
export const joinable = (id: string, over: Partial<Conflict> = {}): Conflict => {
  const [standing, written] = [`${LONG}\n\nNo celular é igual.`, `${LONG}\n\nNo celular só se lê.`]
  return conflict(id, { kind: 'description', label: 'A descrição', fields: [{ label: 'Descrição', standing, written }], choices: ['keep', 'take', 'join'], join: { standing, written }, ...over, item: undefined, about: undefined } as Partial<Conflict>)
}
export const removed = (id: string): Conflict => conflict(id, {
  kind: 'yours', item: 'y2', label: 'A tarefa y2', about: 'Assinar o contrato', standing: { ...STANDING, removed: 'Removida' }, fields: [{ label: 'Situação', standing: 'por fazer', written: 'feita' }],
})
export const problem = (id: string, side: 'standing' | 'written' = 'standing'): Conflict => conflict(id, {
  kind: 'deliverable', item: 'd1', label: 'A entrega d1', about: 'O PDF', fields: [], choices: side === 'standing' ? [] : ['keep'], problem: { side, kind: 'newer', why: 'foi escrita por um tether mais novo; atualize este' },
})
