// What the "Extensões" screen asks and says when an extension from outside is installed, updated or taken out, as the app's own
// dialogs (app/shared/dialog.ts). The author's texts go in as plain text, one line each and cut. Pure, unit-tested.
import type { Host } from '../../extensions/types.ts'
import type { DialogSpec } from '../shared/dialog.ts'
import { NAME_MAX, PATH_MAX, plainName, plainText, TEXT_MAX, VERSION_MAX, type AlsoOn, type ExtensionCard, type InspectResult } from '../shared/extension-install.ts'

const ACCESS_LINES = 30
const PROBLEM_LINES = 200

const nameOf = (text: string): string => plainText(text, NAME_MAX)
const versionOf = (text: string): string => plainText(text, VERSION_MAX)

/** Where its code runs, for who does not know the parts of the tether. */
const WHERE: Readonly<Record<Host, string>> = {
  renderer: 'Na janela do Tether, junto das suas conversas e terminais',
  main: 'No app do Tether, com acesso aos seus arquivos e programas',
  daemon: 'No tetherd, o serviço que continua rodando com a janela fechada',
}
const ORDER: readonly Host[] = ['renderer', 'main', 'daemon']

const UNSIGNED = 'Sem assinatura: o Tether não sabe quem fez.'
const RISK = 'Ela poderá fazer neste computador tudo o que você pode. Instale só se confia em quem fez.'

const counted = (n: number, one: string, many: string): string[] => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`])
const listFormat = new Intl.ListFormat('pt-BR', { type: 'conjunction' })

function addsText({ commands, keys, pads, panes }: ExtensionCard['adds']): string {
  const parts = [...counted(commands, 'comando', 'comandos'), ...counted(keys, 'tecla', 'teclas'), ...counted(pads, 'prancheta', 'pranchetas'), ...counted(panes, 'tipo de guia', 'tipos de guia')]
  return parts.length ? listFormat.format(parts) : 'Nenhum comando, tecla, prancheta ou guia'
}

/** At most `max` lines, saying how many were left out. */
const capped = (lines: string[], max: number): string[] => (lines.length <= max ? lines : [...lines.slice(0, max), `… e mais ${lines.length - max} que não cabem aqui`])
const accessLine = (text: string): string => `• ${plainText(text, TEXT_MAX)}`

const TURNED_OFF: Readonly<Record<NonNullable<AlsoOn['off']>, string>> = { person: ', que você desligou', fault: ', que o Tether desligou por falha' }
const alsoOnText = ({ id, displayName, off }: AlsoOn): string => `${plainName(displayName, id)} (${plainText(id, NAME_MAX)})${off ? TURNED_OFF[off] : ''}`
/** By the switch of one that is off; each is apart from the next, so a mark is of the one it follows alone. */
export const switchAlsoOn = (list: readonly AlsoOn[]): string => `Ligar também liga: ${list.map(alsoOnText).join('; ')}.`

/** What an update changes in where it runs and in what its author says it uses. */
function changesOf(card: ExtensionCard, from: NonNullable<ExtensionCard['from']>): string[] {
  const missing = (a: readonly string[], b: readonly string[]): string[] => a.filter(x => !b.includes(x))
  const hosts = (list: readonly string[]): string[] => ORDER.filter(h => list.includes(h)).map(h => WHERE[h])
  const lines = [
    ...hosts(missing(card.hosts, from.hosts)).map(t => `Passa a rodar: ${t}`),
    ...hosts(missing(from.hosts, card.hosts)).map(t => `Deixa de rodar: ${t}`),
  ]
  if (!from.access) lines.push('Não deu para ler o que a versão de antes dizia usar.')
  else {
    lines.push(...missing(card.access, from.access).map(t => `Agora diz que usa: ${plainText(t, TEXT_MAX)}`))
    lines.push(...missing(from.access, card.access).map(t => `Não diz mais que usa: ${plainText(t, TEXT_MAX)}`))
  }
  return lines.length ? capped(lines, ACCESS_LINES) : ['Nada em onde ela roda, nem no que o autor diz que ela usa.']
}

/** The card she confirms. Cancelling is the first choice, the focus and Enter; nothing of it is ever remembered. */
export function installSituation(card: ExtensionCard): DialogSpec {
  const name = plainName(card.displayName, card.id)
  const { from } = card
  return {
    situation: from ? 'extension-update' : 'extension-install',
    tone: 'warn',
    icon: 'puzzle-piece',
    title: from ? `Atualizar ${name}?` : `Instalar ${name}?`,
    message: UNSIGNED,
    context: {
      icon: 'puzzle-piece',
      name,
      lines: [from ? `Versão ${versionOf(from.version)} → ${versionOf(card.version)}` : `Versão ${versionOf(card.version)}`, `id ${card.id}`],
    },
    sections: [
      { title: 'Pasta de origem', lines: [plainText(card.source, PATH_MAX)] },
      ...(from ? [{ title: 'O que muda', lines: changesOf(card, from) }] : []),
      // Every one of them: there are no more than the catalog has.
      ...(card.alsoOn?.length ? [{ title: 'Também liga:', lines: card.alsoOn.map(x => `• ${alsoOnText(x)}`) }] : []),
      { title: 'Onde roda', lines: ORDER.filter(h => card.hosts.includes(h)).map(h => WHERE[h]) },
      { title: 'O que acrescenta', lines: [addsText(card.adds)] },
      { title: 'O autor diz que ela usa:', lines: capped(card.access.map(accessLine), ACCESS_LINES) },
    ],
    closing: RISK,
    choices: [
      { id: 'cancel', icon: 'x', label: 'Cancelar', consequence: from ? 'Fica a versão que já está instalada.' : 'Nada é instalado.', tone: 'safe' },
      { id: 'install', icon: 'puzzle-piece', label: 'Instalar', consequence: from ? 'A versão nova entra ao reiniciar. A de agora fica guardada.' : 'Ela fica ligada e entra ao reiniciar.', tone: 'neutral', realEvent: true },
    ],
    defaultChoice: 'cancel',
    escChoice: 'cancel',
  }
}

/** Everything that keeps a folder from being installed. There is nothing to choose. */
export function problemsSituation(r: Extract<InspectResult, { kind: 'problems' }>): DialogSpec {
  const name = nameOf(r.name ?? '')
  return {
    situation: 'extension-problems',
    tone: 'danger',
    icon: 'x-circle',
    title: name ? `${name} não pode ser instalada` : 'Esta pasta não pode ser instalada',
    message: 'O manifest.json tem problemas. Quem fez a extensão precisa corrigi-los.',
    sections: [
      { title: 'Pasta de origem', lines: [plainText(r.source, PATH_MAX)] },
      { title: r.problems.length === 1 ? 'O problema' : `Os ${r.problems.length} problemas`, lines: capped(r.problems.map(p => `${plainText(p.field, 120)}: ${plainText(p.cause, 300)}`), PROBLEM_LINES) },
    ],
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Nada foi instalado.', tone: 'neutral' }],
    escChoice: 'ok',
  }
}

export function removeSituation(displayName: string): DialogSpec {
  const name = nameOf(displayName)
  return {
    situation: 'extension-remove',
    tone: 'warn',
    icon: 'trash',
    title: `Tirar ${name}?`,
    message: 'A pasta instalada vai para a Lixeira. As configurações dela ficam, e as guias dela guardam o lugar: instalando de novo, tudo volta.',
    choices: [
      { id: 'cancel', icon: 'x', label: 'Cancelar', consequence: 'Ela continua instalada.', tone: 'safe' },
      { id: 'remove', icon: 'trash', label: 'Tirar', consequence: 'Se ela estiver rodando, para de vez ao reiniciar.', tone: 'destructive', realEvent: true },
    ],
    defaultChoice: 'cancel',
    escChoice: 'cancel',
  }
}

export const sameText = (r: Extract<InspectResult, { kind: 'same' }>): string => `Nada novo: ${nameOf(r.name)} ${versionOf(r.version)} já é a que está instalada (${plainText(r.source, PATH_MAX)}).`
