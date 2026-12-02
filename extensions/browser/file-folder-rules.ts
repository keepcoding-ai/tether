// The folder question, as pure rules (design "tether-browser-file", M2b step 2a): an agent asks to open a page of a folder of
// this computer (`Target.createTarget` with a `file:` address) and the person decides, folder by folder, the way she decides the
// local network (local-network-rules.ts). The folder is the REAL folder that holds the page (links resolved, local-page
// files.ts `openLocalRoot`), and the folders that never open (a drive's root, the person's folder and above, network paths,
// devices, refused names: local-page/path-rules.ts) are refused before anyone is asked. "Sempre para este perfil" is kept per
// profile and per real folder in <TETHER_HOME>/browser/file-folders.json. There is no setting that grants without asking, and
// none that gives the page the internet: a folder's page is always offline (file-session.ts).
import type { DialogSpec } from '../../app/shared/dialog.ts'
import { choiceOf as localChoiceOf, type LocalNetworkChoice } from './local-network-rules.ts'

export type FileFolderChoice = LocalNetworkChoice

export const FILE_FOLDER_SITUATION = 'browser.fileFolder'

/** The error codes the agent reads at the start of the refusal (the package turns them into its own codes in step 2b). */
export const FILE_FOLDER_DENIED = 'FILE_FOLDER_DENIED'
export const FILE_FOLDER_REFUSED = 'FILE_FOLDER_REFUSED'
export const FILE_NOT_FOUND = 'FILE_NOT_FOUND'
export const FILE_NEEDS_NEW_TAB = 'FILE_NEEDS_NEW_TAB'
export const FILE_NOT_A_PAGE = 'FILE_NOT_A_PAGE'

/** The person's answer as a choice; Esc, a closed dialog and anything unknown refuse. */
export const choiceOf = (raw: unknown): FileFolderChoice => localChoiceOf(raw)

/** What the renderer gets to ask: the real folder (the page's own name is not needed to decide). */
export interface FileFolderAsk {
  id: string
  agent: string
  /** The agent's profile name; undefined for an agent without a profile. */
  profile?: string
  folder: string
}

/** Control and direction characters (Cc, Cf: bidi marks and overrides, isolates, zero-width) dropped: a name cannot disguise itself or add a line. */
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu
export const plainText = (text: string): string => text.replace(INVISIBLE, '')

/** The question (tone of the local-network one): deny is the default and Esc; the two grants say how far they reach. */
export function fileFolderDialog(raw: FileFolderAsk): DialogSpec {
  const ask: FileFolderAsk = { ...raw, agent: plainText(raw.agent), folder: plainText(raw.folder), ...(raw.profile === undefined ? {} : { profile: plainText(raw.profile) }) }
  const who = ask.profile === undefined ? 'os agentes sem perfil' : `os agentes do perfil ${ask.profile}`
  const name = /[^\\/]+(?=[\\/]*$)/.exec(ask.folder)?.[0] ?? ask.folder
  return {
    situation: FILE_FOLDER_SITUATION,
    tone: 'warn',
    icon: 'shield-warning',
    title: `Permitir que ${ask.agent} abra páginas da pasta ${name}?`,
    message: 'A página poderá ler os arquivos desta pasta e das pastas dentro dela. Ela abre sem internet. Uma página pode induzir o agente a pedir isso: permita só se você esperava que ele abrisse esta pasta.',
    context: { icon: 'folder', name: ask.folder, lines: [ask.profile === undefined ? `${ask.agent}, sem perfil` : `${ask.agent}, perfil ${ask.profile}`] },
    choices: [
      { id: 'once', icon: 'folder', label: 'Só desta vez', consequence: `${ask.agent} abre esta página agora; depois que as guias da pasta fecharem, o Tether pergunta de novo.`, tone: 'neutral' },
      { id: 'always', icon: 'folder', label: 'Sempre para este perfil', consequence: `De agora em diante ${who} abrem páginas desta pasta sem perguntar.`, tone: 'neutral' },
      { id: 'deny', icon: 'shield-warning', label: 'Não permitir', consequence: `A página não abre e ${ask.agent} recebe a recusa.`, tone: 'safe' },
    ],
    defaultChoice: 'deny',
    escChoice: 'deny',
  }
}

/** The agent's refusal text: the code first (what the package will read in step 2b), then what to do. */
export function fileRefusalText(code: string, detail: string): string {
  switch (code) {
    case FILE_FOLDER_DENIED: return `${FILE_FOLDER_DENIED}: the person did not allow opening pages of the folder ${detail}; nothing was opened. Do not try other ways to reach it; ask the user.`
    case FILE_FOLDER_REFUSED: return `${FILE_FOLDER_REFUSED}: this folder never opens in the browser (${detail}). Ask the user to move the page to a folder of its own.`
    case FILE_NOT_FOUND: return `${FILE_NOT_FOUND}: ${detail}`
    case FILE_NOT_A_PAGE: return `${FILE_NOT_A_PAGE}: only pages (.html, .htm, .xhtml, .xht, .svg) of a folder of this computer open in the browser; ${detail} is not one.`
    default: return `${FILE_NEEDS_NEW_TAB}: ${detail}`
  }
}
