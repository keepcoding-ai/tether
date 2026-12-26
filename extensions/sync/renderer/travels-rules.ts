// What the screen "O que eu crio viaja" says: each row's sentence, the words around them, what turning the setting off means, and the
// one quiet notice. Pure: no DOM, no clock.
import type { DialogSpec } from '../../../app/shared/dialog.ts'
import { TRAVEL_KIND_KEYS } from '../manifest.ts'
import type { TravelRowKind, TravelRowView, TravelWait } from './travel-feed.ts'

export const ROW: Readonly<Record<TravelRowKind, { title: string; /** "As suas notas" */ yours: string; icon: 'list-checks' | 'note-pencil' | 'columns' | 'chats-circle' }>> = {
  issues: { title: 'Issues e workflows', yours: 'as suas issues', icon: 'list-checks' },
  notes: { title: 'Minhas notas', yours: 'as suas notas', icon: 'note-pencil' },
  boards: { title: 'Quadros', yours: 'os seus quadros', icon: 'columns' },
  channels: { title: 'Canais', yours: 'os seus canais', icon: 'chats-circle' },
}

export const T = {
  title: 'O que eu crio viaja',
  about: 'O que você cria nesta máquina aparece nas suas outras máquinas, pelo repositório da sincronização.',
  offTitle: 'Está desligado',
  off: 'Nada novo é levado enquanto estiver assim.',
  onMeans: 'Ao ligar, as issues e os workflows são levados no próximo início do tether, e essa ida não tem volta. As notas e os quadros esperam você dizer “Levar”. Ligar aqui liga em todas as suas máquinas, na próxima sincronização de cada uma.',
  turnOn: 'Ligar', turnOff: 'Parar de levar…',
  link: 'Esta máquina ainda não está conectada à sincronização. Até você conectar, nada sai daqui.',
  connect: 'Conectar a um repositório…',
  carry: 'Levar', retry: 'Tentar de novo', less: 'Mostrar menos',
  scan: 'Antes de levar, o tether procura segredos nos textos e pergunta a você sobre cada um. Uma senha escrita com palavras comuns pode não ser reconhecida.',
  everywhere: 'O seu “Levar” vale para todas as suas máquinas: cada uma leva o que é dela a partir da próxima sincronização.',
  later: 'Fechar esta tela deixa para depois: o que espera o seu “Levar” fica como está.',
  reading: 'Olhando…',
  none: 'Nenhuma extensão ligada tem o que levar.',
  noAnswer: 'A sua resposta está guardada, mas o tether ainda não a viu. Tente de novo daqui a pouco.',
} as const

/** The kinds she says "levar" for, each with its setting. */
export const kindKey = (kind: TravelRowKind): string | undefined => (kind === 'issues' ? undefined : TRAVEL_KIND_KEYS[kind])

export const upper = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)
/** One sentence, whatever the words came with. */
export const sentence = (t: string): string => { const s = upper(t.trim()); return /[.!?…]$/.test(s) ? s : `${s}.` }

/** What waits for her, of what the row lists: the rest is tried again by itself, or is as she said. */
export const waitsForHer = (v: Pick<TravelRowView, 'waits'>): TravelWait[] => v.waits.filter((w) => (w.tells ?? []).length > 0)

export interface Line { text: string; tone: 'dim' | 'ok' | 'busy' | 'warn'; /** 0 to 1. */ part?: number }

/** The row's own sentence. */
export function lineOf(v: TravelRowView, count: (n: number) => string, kind: TravelRowKind): Line {
  if (v.blocked !== undefined) return { text: v.blocked, tone: 'warn' }
  if (v.state === 'soon') return { text: v.line ?? 'Ainda não viaja.', tone: 'dim' }
  const waiting = waitsForHer(v).length + (v.more ?? 0)
  if (v.going && v.going.total > 0 && v.going.done < v.going.total) {
    return { text: v.line ?? `Levando: ${v.going.done} de ${count(v.going.total)}.`, tone: 'busy', part: v.going.done / v.going.total }
  }
  if (v.line !== undefined) return { text: v.line, tone: waiting > 0 ? 'warn' : v.checking ? 'busy' : 'dim' }
  if (v.state === 'off') return { text: 'Ficam só nesta máquina.', tone: 'dim' }
  if (v.state === 'ask') return { text: v.total === undefined ? 'Esperam o seu “Levar”.' : v.total === 0 ? 'Nada aqui por enquanto.' : `${upper(count(v.total))} nesta máquina.`, tone: 'dim' }
  if (v.checking) return { text: 'Conferindo o que mudou…', tone: 'busy' }
  const stopped = v.waits.filter((w) => w.kind === 'stopped').length
  if (waiting === 0 && stopped > 0) return { text: `${stopped === 1 ? '1 coisa ainda não foi' : `${stopped} coisas ainda não foram`}: o tether tenta de novo. O resto viaja.`, tone: 'warn' }
  if (waiting > 0) return { text: waiting === 1 ? '1 coisa espera você. O resto viaja.' : `${waiting} coisas esperam você. O resto viaja.`, tone: 'warn' }
  return { text: v.total === 0 ? 'Nada aqui por enquanto; o que você criar viaja.' : `${upper(ROW[kind].yours)} viajam${v.total === undefined ? '' : `: ${count(v.total)}`}.`, tone: 'ok' }
}

/** Before it is turned off: the two cases, and what stays where. */
export function offDialog(): DialogSpec {
  return {
    situation: 'sync.travels-off', tone: 'warn', icon: 'arrows-left-right', title: 'Parar de levar o que você cria?',
    sections: [
      { title: 'Em todas as suas máquinas', lines: ['Desligar aqui desliga em todas, na próxima sincronização de cada uma. Tudo fica em cada máquina como está.'] },
      { title: 'Issues e workflows', lines: ['As que já foram levadas não voltam para o lugar antigo: continuam na pasta que viaja, com tudo o que foi feito desde então.'] },
      { title: 'Notas e quadros', lines: ['O tether para de levar e de trazer. Nada sai da pasta de notas nem da lista de quadros.'] },
      { title: 'O que já foi enviado', lines: ['Continua no repositório da sincronização e nas suas outras máquinas.'] },
    ],
    choices: [{ id: 'off', icon: 'stop', label: 'Parar de levar', consequence: 'Nada é apagado. Você pode ligar de novo quando quiser.', tone: 'neutral' }],
    cancelLabel: 'Continuar levando',
  }
}

// ---- the notice --------------------------------------------------------------------------------

export interface Notice { /** What it tells of: never told again. */ keys: string[]; /** Absent: nothing new to say. */ text?: string }
const listed = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)!}`)

/** The one notice of all the rows: the kinds that wait for her first "levar" and the things that began to wait, but what was told. */
export function noticeOf(rows: readonly { kind: TravelRowKind; view: TravelRowView | undefined }[], told: ReadonlySet<string>): Notice {
  const asks = rows.filter((r) => r.view?.state === 'ask' && r.view.blocked === undefined && r.view.total !== 0 && !told.has(`ask:${r.kind}`))
  const waits = rows.flatMap((r) => (r.view ? waitsForHer(r.view) : []).map((w) => (w.tells ?? []).map((k) => `${r.kind}:${k}`).filter((k) => !told.has(k)))).filter((k) => k.length > 0)
  const keys = [...asks.map((r) => `ask:${r.kind}`), ...waits.flat()]
  if (keys.length === 0) return { keys }
  const n = waits.length
  const text = [
    ...(asks.length > 0 ? [`${upper(listed(asks.map((r) => ROW[r.kind].yours)))} já podem ir para as suas outras máquinas.`] : []),
    ...(n > 0 ? [`${n === 1 ? '1 coisa' : `${n} coisas`} do que viaja ${n === 1 ? 'espera' : 'esperam'} você.`] : []),
  ].join(' ')
  return { keys, text }
}
