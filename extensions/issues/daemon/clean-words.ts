// What the cleaning says, in the words of whoever asked: why a folder or a file was not removed and the way out, for every code of the
// engine. A new code without words does not compile, and the test reads the codes from the engine's files.
import type { Facts } from '../clean/guards.ts'
import type { RecordOff } from '../clean/git.ts'
import type { RefusalCode, Result, Stage } from '../clean/remove.ts'
import type { Owned } from './clean-holders.ts'

export interface Reason { why: string; way: string }
const text = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '?' : String(v))
const day = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? new Date(v).toISOString().slice(0, 16).replace('T', ' ') : '?')
/** A path as the issue writes it. */
export const shown = (path: unknown): string => text(path).replace(/\\/g, '/')

const LEAVE = 'deixe para trás com issues_resource, state left e o porquê em left'
const NOT_YOURS = `não é coisa de uma issue; tire-a da lista com issues_resource e remove, ou ${LEAVE}`
const FIX_PATH = 'corrija o endereço com issues_resource, ids e where'
const LOOK_GIT = 'veja com git status'

/** Why each refusal, and what to do. */
export const REFUSAL_WORDS: Readonly<Record<RefusalCode, (f: Facts) => Reason>> = {
  relative: () => ({ why: 'o endereço não é um caminho absoluto e exato', way: FIX_PATH }),
  network: () => ({ why: 'o endereço é de rede, e o tether só remove o que está nesta máquina', way: LEAVE }),
  device: () => ({ why: 'o endereço é de um dispositivo, não de uma pasta nem de um arquivo', way: FIX_PATH }),
  'bad-name': () => ({ why: 'o endereço tem um nome que não é de pasta nem de arquivo', way: FIX_PATH }),
  'drive-root': () => ({ why: 'é a raiz de um disco inteiro', way: NOT_YOURS }),
  home: () => ({ why: 'é a pasta pessoal do usuário, ou uma acima dela', way: NOT_YOURS }),
  'home-folder': () => ({ why: 'é uma das pastas que toda conta tem (Documentos, Downloads, AppData e outras)', way: NOT_YOURS }),
  system: (f) => ({ why: `é do sistema (${shown(f.place)})`, way: NOT_YOURS }),
  'tether-home': () => ({ why: 'é a pasta do próprio tether', way: NOT_YOURS }),
  protected: (f) => ({ why: `há uma guia trabalhando em ${shown(f.place)}`, way: `se a guia é sua, saia dessa pasta e limpe de novo; se é de outro, ${LEAVE}` }),
  others: (f) => {
    const list = Array.isArray(f.others) ? f.others as { path?: unknown; whose?: unknown }[] : []
    return { why: `outra issue também usa este lugar: ${list.slice(0, 3).map((o) => `${text(o?.whose)} (${shown(o?.path)})`).join('; ') || '?'}`, way: `combine com o dono dela; se ela ainda precisa, ${LEAVE}` }
  },
  'through-link': (f) => ({ why: `o caminho passa por um link (${shown(f.link)}) e leva a outro lugar`, way: `${FIX_PATH}: o lugar de verdade, se foi você que o levantou` }),
  'git-internals': () => ({ why: 'fica dentro de uma pasta .git, que é o próprio repositório', way: NOT_YOURS }),
  older: (f) => ({ why: `já existia antes da issue (é de ${day(f.born)}, e a issue é de ${day(f.notBefore)}, em UTC)`, way: `não foi levantada para ela: tire-a da lista com issues_resource e remove, ou ${LEAVE}` }),
  'age-unknown': () => ({ why: 'o disco não diz quando ela nasceu, e não dá para saber se é da issue', way: LEAVE }),
  'git-changes': () => ({ why: 'tem mudanças que o git ainda não guardou', way: `${LOOK_GIT}, faça o commit do que vale e limpe de novo` }),
  'git-changes-inside': () => ({ why: 'fica dentro de um repositório e tem arquivos que o git não guardou nem ignora', way: `${LOOK_GIT}, guarde o que vale (commit ou keep); se nada vale, ${LEAVE}` }),
  'git-tracked-inside': () => ({ why: 'tem arquivos que fazem parte de um projeto no git', way: NOT_YOURS }),
  'git-unpushed': () => ({ why: 'é um repositório com commits que só existem nele', way: `guarde o que vale (keep anexa os arquivos mesmo assim); com commits só dele a pasta não sai, então ${LEAVE}` }),
  'git-stash': () => ({ why: 'o repositório tem trabalho guardado no stash', way: 'veja com git stash list, resolva cada um e limpe de novo' }),
  'git-detached': (f) => ({ why: `tem commits fora de qualquer ramo (${text(f.commit).slice(0, 10)})`, way: 'crie um ramo para eles (git branch) e limpe de novo' }),
  'git-locked': () => ({ why: 'o worktree foi trancado por alguém (git worktree lock)', way: `se foi você, destranque com git worktree unlock e limpe de novo; se não, ${LEAVE}` }),
  'git-worktrees': () => ({ why: 'outros worktrees dependem deste repositório', way: `devolva antes os worktrees dele (git worktree list), ou ${LEAVE}` }),
  'git-unreadable': () => ({ why: 'o git não respondeu sobre o que há nela, e não dá para saber se algo se perderia', way: `rode git status nela e veja o que ele diz; se não se resolver, ${LEAVE}` }),
  'wrong-kind': (f) => ({ why: f.is === 'file' ? 'está vinculado como pasta e é um arquivo' : f.is === 'folder' ? 'está vinculado como arquivo e é uma pasta' : 'não é pasta nem arquivo', way: 'tire-o da lista com issues_resource e remove, e vincule-o de novo com o kind certo' }),
  'both-names': (f) => ({ why: `uma limpeza anterior parou no meio (${shown(f.other)}) e alguém criou outra com o mesmo nome`, way: `veja de quem é a nova; se é sua, guarde o que vale e mude o nome dela, e limpe de novo; se não, ${LEAVE}` }),
}

/** A refusal in words. What git says may have several reasons, of several repositories: each kind is said once. */
export function refusalWords(code: RefusalCode, facts: Facts): Reason {
  const repos = Array.isArray(facts.repos) ? facts.repos as ({ problem?: unknown } & Facts)[] : []
  const kinds = new Map<string, Reason>()
  for (const r of repos) {
    const p = text(r?.problem)
    if (!kinds.has(p) && Object.hasOwn(REFUSAL_WORDS, p)) kinds.set(p, REFUSAL_WORDS[p as RefusalCode](r))
  }
  if (kinds.size === 0) return Object.hasOwn(REFUSAL_WORDS, code) ? REFUSAL_WORDS[code](facts) : { why: `foi recusada (${text(code)})`, way: LEAVE }
  const all = [...kinds.values()]
  return { why: all.map((r) => r.why).join('; '), way: all.map((r) => r.way).join('; ') }
}

/** The record git still has of a worktree that was removed. With another folder in its place now, the command would take that one. */
export const recordWords = (r: RecordOff): string => `o git ainda guarda o registro do worktree ${shown(r.path)}${r.why === 'path-in-use' ? ', e já há outra pasta nesse lugar: deixe o registro como está' : `: rode git worktree remove "${shown(r.path)}" no repositório dele`}`

/** Where a failure was. */
export const STAGE_WORDS: Readonly<Record<Stage, string>> = {
  look: 'não consegui olhar o que há nela', rename: 'não consegui separá-la antes de remover', links: 'não consegui desfazer um link de dentro dela', remove: 'não consegui remover tudo',
}

type Failed = Extract<Result, { result: 'failed' }>
export function failureWords(r: Failed): Reason {
  const some = r.left.slice(0, 3).map((l) => shown(l.path)).join(', ')
  const rest = r.leftCount > 0 ? `; ${r.leftCount === 1 ? 'resistiu 1' : `resistiram ${r.leftCount}`} (${some}${r.leftCount > 3 ? '…' : ''}) e o que sobrou está em ${shown(r.at)}` : ''
  return { why: `${STAGE_WORDS[r.stage] ?? STAGE_WORDS.look} (${text(r.errno)})${rest}`, way: `limpe de novo, que ela continua de onde parou; se repetir, ${LEAVE}` }
}

export const proc = (o: Pick<Owned, 'name' | 'pid'>): string => `${o.name || 'processo'} (pid ${o.pid})`
const list = (os: readonly Owned[]): string => os.slice(0, 5).map(proc).join(', ') + (os.length > 5 ? ` e mais ${os.length - 5}` : '')

/** What could not be looked at, said when nobody was found. */
function blindWords(blind: number | 'all' | 'failed' | undefined): string {
  if (blind === 'all') return 'neste sistema não sei olhar quem é'
  if (blind === 'failed' || blind === undefined) return 'a procura de quem é falhou'
  return blind === 0 ? 'não achei quem é' : `não achei quem é, e ${blind === 1 ? '1 processo não pôde ser lido' : `${blind} processos não puderam ser lidos`}`
}

/** Who holds a target: `left` when another pane does, with the reason the entry keeps; else what the owner may do. */
export function heldWords(owned: readonly Owned[], blind: number | 'all' | 'failed' | undefined, owner: string): { left?: string; reason: Reason } {
  const others = owned.filter((o) => o.pane && o.pane.id !== owner)
  if (others.length > 0) {
    const by = [...new Map(others.map((o) => [o.pane!.id, o.pane!.name]))].map(([id, name]) => `${name}, com ${list(others.filter((o) => o.pane!.id === id))}`)
    const left = `em uso por outro agente: ${by.join('; ')}`
    return { left, reason: { why: left, way: 'o processo é dele e continua de pé' } }
  }
  const self = owned.filter((o) => o.pane?.self)
  const mine = owned.filter((o) => o.pane && !o.pane.self)
  const nobody = owned.filter((o) => !o.pane)
  if (owned.length === 0) return { reason: { why: `o sistema não a solta: alguém a usa, mas ${blindWords(blind)}`, way: `feche o que você abriu nela e limpe de novo; se não soltar, ${LEAVE}` } }
  const why = [
    ...(self.length > 0 ? [`a sua própria guia está nela, com ${list(self)}`] : []),
    ...(mine.length > 0 ? [`um processo seu a segura: ${list(mine)}`] : []),
    ...(nobody.length > 0 ? [`quem a segura é ${list(nobody)}, que não é de nenhuma guia`] : []),
  ]
  const way = [
    ...(self.length > 0 ? ['saia dessa pasta'] : []),
    ...(mine.length > 0 ? ['encerre o processo'] : []),
    ...(nobody.length > 0 ? [`se foi você que levantou ${proc(nobody[0]!)}, encerre-o`] : []),
  ]
  return { reason: { why: why.join('; '), way: `${way.join('; ')} e limpe de novo${nobody.length > 0 ? `; se não é seu, ${LEAVE}` : ''}` } }
}

export const NOT_KNOWN: Reason = { why: 'a limpeza parou antes de dizer o que houve com ela', way: 'limpe de novo, que ela continua de onde parou' }
