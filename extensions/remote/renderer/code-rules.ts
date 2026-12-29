// "Código do autenticador" and "Como libera a edição" in "Aparelhos" (docs/remote/liberar-edicao.md): the words and states of
// the house's key, what each device may prove presence by, and what a change takes away, said before it is made. Pure:
// code-view.ts and devices-view.ts draw it; the daemon decides (code.*, device.ways). The key itself never comes through here.
import type { DeviceView } from '../rules.ts'
import { WAYS, type Way } from '../../../src/remote/ways.ts'
import type { ScreenStatus } from './devices-screen.ts'
import { untilWords } from './until-words.ts'

export type CodeStatus = NonNullable<ScreenStatus['code']>
type CodeState = CodeStatus['state']

export const CODE_TITLE = 'Código do autenticador'
export const WAY_WORDS: Record<Way, string> = { lock: 'PIN, digital ou rosto deste aparelho', code: CODE_TITLE }

/** "A", "A e B", "A, B e C". */
export const listWords = (names: readonly string[]): string => (names.length < 2 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`)
const nameOf = (d: { name: string }): string => d.name || 'Aparelho sem nome'
/** The devices of `onlyWay` that are still paired, by name; `st`: only those that stand so now. */
export const onlyWayNames = (s: ScreenStatus | undefined, st?: Standing): string[] =>
  (s?.devices ?? []).filter((d) => d.state !== 'revoked' && s?.code?.onlyWay.includes(d.id) && (!st || standing(d, d.ways ?? [], s.code.state) === st)).map(nameOf)
const some = (names: readonly string[], one: string, many: string): string => `${listWords(names)} ${names.length === 1 ? one : many}`

export interface CodeSection {
  state: CodeState
  text: string
  /** The dot's colour. */
  intent: 'ok' | 'warn' | 'off'
  /** What needs the person: a block, the devices that are locked, a key that waits. */
  notes: { tone: 'warn' | 'note'; text: string }[]
  acts: { id: 'code-new' | 'code-remove'; label: string; tip: string; main: boolean }[]
}

/** The section, from the status; nothing with a daemon of before, which does not know the code. */
export function codeSection(s: ScreenStatus | undefined, now: number): CodeSection | undefined {
  const c = s?.code
  if (!c) return undefined
  const names = onlyWayNames(s)
  const notes: CodeSection['notes'] = []
  if (c.blockedUntil !== undefined && c.blockedUntil > now) {
    notes.push({ tone: 'warn', text: `Parado ${untilWords(c.blockedUntil, now)}: chegaram códigos errados demais de longe. PIN, digital e rosto seguem valendo. Se não foi você, veja a lista de aparelhos. Uma chave nova libera na hora.` })
  }
  if (c.state === 'removed' && names.length > 0) notes.push({ tone: 'warn', text: `${some(names, 'está trancado', 'estão trancados')}, sem ler nem escrever, até você fazer uma chave nova ou mudar como ${names.length === 1 ? 'ele libera' : 'eles liberam'} a edição.` })
  const readers = c.state === 'none' ? onlyWayNames(s, 'reads') : []
  if (readers.length > 0) notes.push({ tone: 'note', text: `${some(readers, 'espera', 'esperam')} o código: por enquanto só ${readers.length === 1 ? 'lê' : 'leem'}.` })
  if (c.pendingUntil !== undefined && c.pendingUntil > now) notes.push({ tone: 'note', text: `Uma chave ainda não confirmada espera ${untilWords(c.pendingUntil, now)} e some sozinha. Para continuar, faça outra e apague no app a entrada que ficou.` })
  if (c.state === 'on') {
    const made = c.madeAt ? new Date(c.madeAt) : undefined
    const since = made && !Number.isNaN(made.getTime()) ? ` Chave feita em ${made.toLocaleDateString('pt-BR')}.` : ''
    return {
      state: 'on', intent: 'ok', text: `Ligado.${since}`, notes,
      acts: [
        { id: 'code-new', label: 'Trocar a chave…', tip: 'Mostra um QR novo; a chave de agora vale até você confirmar a nova', main: false },
        { id: 'code-remove', label: 'Remover…', tip: 'O código deixa de liberar a edição em todos os aparelhos', main: false },
      ],
    }
  }
  return {
    state: c.state, intent: c.state === 'removed' && names.length > 0 ? 'warn' : 'off', notes,
    text: `Desligado. Com ele, você libera a edição de longe com 6 números do Google Authenticator, ou de outro app igual. Serve para o aparelho que não tem PIN, digital nem rosto.`,
    acts: [{ id: 'code-new', label: c.state === 'removed' ? 'Fazer chave nova…' : 'Ligar o código…', tip: 'Mostra um QR para o app autenticador', main: true }],
  }
}

export interface AskWords { title: string; text: string; go: string }

/** Before `code.remove`: who stays locked, by name. */
export function removeAsk(s: ScreenStatus | undefined): AskWords {
  const names = onlyWayNames(s)
  return {
    title: 'Remover o código do autenticador?', go: 'Remover',
    text: names.length > 0
      ? `${some(names, 'fica trancado', 'ficam trancados')} na hora, sem ler nem escrever: o código é o único jeito que serve ${names.length === 1 ? 'nele' : 'neles'}. Para voltar, faça uma chave nova ou mude como ${names.length === 1 ? 'ele libera' : 'eles liberam'} a edição.`
      : 'O código para de liberar a edição em todos os aparelhos. Nenhum fica trancado por isso. Para voltar a usar, faça uma chave nova.',
  }
}

// ---------------------------------------------------------------- the sheet that makes the key

export const CODE_STEPS: readonly string[] = [
  'No celular, abra o Google Authenticator, ou outro app autenticador, e toque em adicionar.',
  'Escolha ler um QR code e aponte a câmera para este.',
  'Digite aqui os 6 números que o app mostrar na entrada Tether.',
]
export const KEY_WARNING = 'Este QR é a chave e aparece só desta vez. Não compartilhe a tela, não tire foto e não envie a ninguém.'

/** What confirming changes for who is there already. */
export function confirmNote(s: ScreenStatus | undefined): string | undefined {
  const names = onlyWayNames(s)
  if (s?.code?.state === 'on') return 'A chave de agora vale até você confirmar esta. Depois, apague a entrada antiga no app. O que foi aberto com ela tranca, e você libera de novo.'
  if (s?.code?.state === 'none' && names.length > 0) return `Depois de confirmar, ${some(names, 'pede', 'pedem')} o código até para ler.`
  return undefined
}

/** An answer of `code.confirm` that is not a yes. `over`: the key is gone, another is asked for. */
export function confirmFail(a: { why: 'wrong' | 'over'; triesLeft: number }): { over: boolean; text: string } {
  if (a.why === 'over') return { over: true, text: OVER_TEXT }
  return {
    over: false,
    text: `Esses não são os números de agora. Espere o app mostrar os próximos e digite. ${a.triesLeft === 1 ? 'Resta 1 tentativa.' : `Restam ${a.triesLeft} tentativas.`} Se continuar, confira se a hora do celular está no automático.`,
  }
}
export const OVER_TEXT = 'O tempo ou as tentativas acabaram, e este QR não vale mais. Gere outro e apague no app a entrada Tether que você acabou de ler.'
export const DONE_TEXT = '✓ Código do autenticador ligado. Para liberar um aparelho, espere o app mostrar os próximos números.'

/** "9:58" left, or nothing once it is over. */
export function leftText(expiresAt: number, now: number): string | undefined {
  const s = Math.ceil((expiresAt - now) / 1000)
  return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : undefined
}

// ---------------------------------------------------------------- how each device unlocks

type Device = Pick<DeviceView, 'name' | 'ways' | 'biometrics' | 'stale'>

/**
 * What a device can do from afar with these ways: write after a proof, only read (with no proof), or nothing at all: it had what to
 * prove presence with and lost it (the key of the code, or a credential that no longer serves), as the portal decides (house.ts).
 */
export type Standing = 'writes' | 'reads' | 'locked'
export function standing(d: Pick<Device, 'biometrics' | 'stale'>, ways: readonly Way[], code: CodeState): Standing {
  if ((ways.includes('lock') && d.biometrics) || (ways.includes('code') && code === 'on')) return 'writes'
  return (ways.includes('code') && code === 'removed') || staleLock(d, ways) ? 'locked' : 'reads'
}

/** The device's own lock is allowed and what it registered no longer serves. */
const staleLock = (d: Pick<Device, 'stale'>, ways: readonly Way[]): boolean => ways.includes('lock') && d.stale === true

export interface WayLine { way: Way; words: string; on: boolean; hint?: string }
export interface WaysSection { lines: WayLine[]; standing: Standing; text: string; summary: string }

const STANDING_TEXT: Record<Standing, string> = {
  writes: 'Lê e escreve depois de liberar a edição.',
  reads: 'Só leitura: vê a casa sem confirmar nada, e não escreve nem aprova.',
  locked: 'Trancado: não lê nem escreve até você fazer uma chave nova do código ou mudar aqui.',
}
const STALE_TEXT = 'Trancado: o que ele registrou não serve no endereço atual do app. Desconecte e adicione de novo, ou mude aqui.'

export function waysSection(d: Device, c: CodeStatus | undefined, now: number): WaysSection | undefined {
  if (!c || !d.ways) return undefined
  const ways = d.ways
  const st = standing(d, ways, c.state)
  const hint = (w: Way): string | undefined => {
    if (!ways.includes(w)) return undefined
    if (w === 'lock' && staleLock(d, ways)) return 'Não serve mais: foi registrado em outro endereço do app. Para registrar de novo, desconecte e adicione.'
    if (w === 'lock') return d.biometrics ? undefined : 'Ainda não serve: ele não registrou nenhum ao parear. Para registrar, desconecte e adicione de novo.'
    if (c.state !== 'on') return `Ainda não serve: falta a chave. Faça em “${CODE_TITLE}”, nesta tela.`
    return c.blockedUntil !== undefined && c.blockedUntil > now ? `Parado ${untilWords(c.blockedUntil, now)}, por códigos errados demais.` : undefined
  }
  return {
    standing: st, text: st === 'locked' && staleLock(d, ways) ? STALE_TEXT : STANDING_TEXT[st], summary: st === 'writes' ? 'lê e escreve' : st === 'reads' ? 'só leitura' : 'trancado',
    lines: WAYS.map((way) => { const h = hint(way); return { way, words: WAY_WORDS[way], on: ways.includes(way), ...(h ? { hint: h } : {}) } }),
  }
}

/** What `device.ways` receives after one switch, and the warning first when the device loses the writing, or its lock. */
export function waysAfterFlip(d: Device, way: Way, code: CodeState): { ways: Way[]; ask?: AskWords } {
  const before = d.ways ?? []
  const ways = WAYS.filter((w) => (w === way ? !before.includes(w) : before.includes(w)))
  const was = standing(d, before, code)
  const will = standing(d, ways, code)
  if (will === 'writes' || will === was) return { ways }
  const who = nameOf(d)
  if (will === 'locked' && staleLock(d, ways)) return { ways, ask: { title: `Trancar ${who}?`, text: 'O outro jeito não serve mais: foi registrado em outro endereço do app. Ele não lê nem escreve até você desconectar e adicionar de novo.', go: 'Trancar' } }
  if (will === 'locked') return { ways, ask: { title: `Trancar ${who}?`, text: 'O código fica como o único jeito, e não há chave feita. Ele não lê nem escreve até você fazer uma chave nova.', go: 'Trancar' } }
  return {
    ways,
    ask: was === 'locked'
      ? { title: `Deixar ${who} ler?`, text: 'Hoje ele está trancado. Sem esse jeito, ele passa a ver a casa sem confirmar nada. Continua sem escrever nem aprovar.', go: 'Deixar ler' }
      : { title: `Deixar ${who} só para leitura?`, text: `${ways.length > 0 ? 'O outro jeito marcado ainda não serve nele. ' : ''}Ele continua vendo a casa, sem confirmar nada, e deixa de escrever e de aprovar. O que ele tinha liberado para na hora.`, go: 'Deixar só leitura' },
  }
}
