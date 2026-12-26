// What the "Extensões" screen asks and says when an extension from outside is installed, updated or taken out, as the app's own
// dialogs (app/shared/dialog.ts). The author's texts go in as plain text, one line each and cut. Pure, unit-tested.
import type { Host } from '../../extensions/types.ts'
import type { DialogChoice, DialogSection, DialogSpec } from '../shared/dialog.ts'
import { NAME_MAX, PATH_MAX, plainName, plainText, TEXT_MAX, VERSION_MAX, type AlsoOn, type ExtensionCard, type InspectResult, type Question, type Woken } from '../shared/extension-install.ts'
import { versionsText } from './extensions-list.ts'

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
const listed = ({ id, displayName }: Woken): string => `• ${plainName(displayName, id)} (${plainText(id, NAME_MAX)})`

/** Every one of them: there are no more than the catalog has. */
const alsoOnSections = (list: readonly AlsoOn[] = []): DialogSection[] => (list.length ? [{ title: 'Também liga:', lines: list.map(x => `${listed(x)}${x.off ? TURNED_OFF[x.off] : ''}`) }] : [])
const wakesSections = (list: readonly Woken[]): DialogSection[] => (list.length ? [{ title: 'Volta a rodar com ela:', lines: list.map(listed) }] : [])

/** What turning on one of the product sets loose; nothing when none from outside runs again with it. */
function wakesText(name: string, { length }: readonly Woken[]): string | undefined {
  if (!length) return undefined
  return `Ligar ${name} faz voltar a rodar ${length === 1 ? 'uma extensão de fora, que pode' : 'extensões de fora, que podem'} fazer neste computador tudo o que você pode.`
}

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

/** The extension of another machine she picks a folder for: what that machine's list said of it. */
export interface There { id: string; name: string; versions: readonly string[] }

/** What the list of the other machine said, beside what the folder is: information, never a guarantee. */
function thereSections(card: ExtensionCard, there: There | undefined): DialogSection[] {
  if (!there) return []
  const versions = versionsText(there.versions)
  if (card.id !== there.id) return [{ title: 'Na outra máquina', lines: [`Você escolheu a pasta para ${plainName(there.name, there.id)} (id ${there.id}). Esta pasta é de outra extensão.`] }]
  return versions ? [{ title: 'Na outra máquina', lines: [`Versão ${versions}, pelo que diz a lista que veio de lá.`] }] : []
}

/** The card she confirms. Cancelling is the first choice, the focus and Enter; nothing of it is ever remembered. */
export function installSituation(card: ExtensionCard, there?: There): DialogSpec {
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
      ...thereSections(card, there),
      ...(from ? [{ title: 'O que muda', lines: changesOf(card, from) }] : []),
      ...alsoOnSections(card.alsoOn),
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

/** The question before one is turned on (from outside, or of the product with one from outside that runs again), goes back or is taken out; the id of its yes is the act. */
export function questionSituation(displayName: string, q: Question): DialogSpec {
  const name = nameOf(displayName)
  const base = { situation: `extension-${q.act}`, tone: 'warn', defaultChoice: 'cancel', escChoice: 'cancel' } as const
  const cancel = (consequence: string): DialogChoice => ({ id: 'cancel', icon: 'x', label: 'Cancelar', consequence, tone: 'safe' })
  switch (q.act) {
    case 'turn-on': return {
      ...base, icon: 'puzzle-piece', title: `Ligar ${name}?`,
      message: q.outside ? 'Ligada, ela pode fazer neste computador tudo o que você pode.' : wakesText(name, q.wakes),
      sections: [...alsoOnSections(q.alsoOn), ...wakesSections(q.wakes)],
      choices: [cancel(q.outside ? 'Ela continua desligada.' : 'Nada muda.'), { id: q.act, icon: 'puzzle-piece', label: 'Ligar', consequence: 'Ela entra ao reiniciar.', tone: 'neutral', realEvent: true }],
    }
    case 'revert': {
      const version = versionOf(q.version)
      return {
        ...base, icon: 'arrow-u-up-left', title: `Voltar ${name} à versão ${version}?`,
        message: 'A versão de agora fica guardada.',
        choices: [
          cancel('Fica a versão que já está instalada.'),
          { id: q.act, icon: 'arrow-u-up-left', label: 'Voltar', consequence: `A versão ${version} entra ao reiniciar${q.turnsOn ? ', e a extensão volta a ficar ligada' : ''}.`, tone: 'neutral', realEvent: true },
        ],
      }
    }
    case 'remove': return {
      ...base, icon: 'trash', title: `Tirar ${name}?`,
      message: 'A pasta instalada vai para a Lixeira. As configurações dela ficam, e as guias dela guardam o lugar: instalando de novo, tudo volta.',
      choices: [cancel('Ela continua instalada.'), { id: q.act, icon: 'trash', label: 'Tirar', consequence: 'Se ela estiver rodando, para de vez ao reiniciar.', tone: 'destructive', realEvent: true }],
    }
  }
}

export const sameText = (r: Extract<InspectResult, { kind: 'same' }>): string => `Nada novo: ${nameOf(r.name)} ${versionOf(r.version)} já é a que está instalada (${plainText(r.source, PATH_MAX)}).`
