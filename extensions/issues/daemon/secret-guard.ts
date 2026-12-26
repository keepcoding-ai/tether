// Once the issues travel, what is written in one leaves this machine within a minute and the remote keeps every version: an act whose
// text carries what is surely a secret is refused before anything is written, whoever asks. The refusal says the field and the kind,
// never the text. Two doors: the arguments of every act (`refuseSecrets`, called where verbs, requests and the door read them) and the
// files that become attachments (`guarded`, over the store, so a file kept by `clean` goes through it too).
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { SYNCED_FILE_MAX } from '../../../src/core/storage/areas.ts'
import { IssueError } from '../rules.ts'
import { KIND_WORDS, secretsIn, SURE_KIND, type SecretKind } from '../../../app/shared/records/secret-rules.ts'
import type { IssuesStore } from './store.ts'
import { textIn } from '../../../src/daemon/records/scan.ts'
import { openScan } from './synced/migrate-scan.ts'

/** Acts that write nothing in an issue. `discuss` goes to an agent's pane and is kept nowhere. */
const READS: ReadonlySet<string> = new Set(['list', 'read', 'activity', 'link', 'path', 'conflicts', 'discuss', 'seen', 'vision-seen', 'vision-restore'])
/** Arguments that point at something instead of being written: the bytes and the path of an attachment are the store's to look at. */
const NOT_TEXT: ReadonlySet<string> = new Set(['issue', 'content', 'path', 'keep', 'filter', 'shown', 'conflict', 'fileId'])
const FIELD_WORDS: Readonly<Record<string, string>> = {
  title: 'o título', vision: 'a visão', description: 'a descrição', plan: 'o plano', outline: 'o plano', tags: 'a etiqueta', question: 'a pergunta', detail: 'o detalhe',
  suggestion: 'a sugestão', options: 'a opção', answer: 'a resposta', note: 'a nota', said: 'a fala', reason: 'o motivo', why: 'o porquê', text: 'o texto', name: 'o nome',
  line: 'a linha', passlist: 'a verificação', mark: 'a marca', where: 'o endereço', undo: 'como desfazer', what: 'o que é', left: 'o porquê de ficar',
}
const SHOWN = 3

const refusal = (found: readonly string[]): IssueError => new IssueError('secret-text',
  `${found.slice(0, SHOWN).join('; ')}${found.length > SHOWN ? `; e mais ${found.length - SHOWN}` : ''}. Nada foi gravado: as issues viajam entre as máquinas pelo repositório da sincronização, e ele guarda tudo o que recebe. Tire o segredo do texto e repita.`)

/** Every text of the arguments, with where it is: `add.text`, `deliverables[0].passlist[1]`. */
function* textsOf(value: unknown, path = '', key = ''): Generator<{ path: string; key: string; text: string }> {
  if (typeof value === 'string') yield { path, key, text: value }
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) yield* textsOf(v, `${path}[${i}]`, key)
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!NOT_TEXT.has(k)) yield* textsOf(v, path === '' ? k : `${path}.${k}`, k)
}

const sureIn = (text: string): SecretKind | undefined => secretsIn(text).find((f) => f.sure)?.kind

/** Throws `secret-text` when an argument of the act `name` carries a sure secret. */
export function refuseSecrets(name: string, args: unknown): void {
  if (READS.has(name)) return
  const found: string[] = []
  for (const { path, key, text } of textsOf(args)) {
    const kind = sureIn(text)
    if (kind) found.push(`${name}: ${FIELD_WORDS[key] ? `${FIELD_WORDS[key]} (${path})` : path} ${KIND_WORDS[kind]}`)
  }
  if (found.length > 0) throw refusal(found)
}

const scan = openScan({ answers: () => ({ allow: [], hide: [] }) })

/** The store, with no attachment entering it whose name or text carries a sure secret. One too big to travel stays here, and is not looked in. */
export function guarded<S extends IssuesStore>(store: S): S {
  const attach: IssuesStore['attach'] = async (id, who, o) => {
    const name = o.name ?? (o.sourcePath === undefined ? '' : basename(o.sourcePath))
    const named = sureIn(name)
    if (named) throw refusal([`attach: o nome do arquivo ${KIND_WORDS[named]}`])
    // What cannot be read here is refused by the store, in its own words.
    const bytes = o.bytes ?? (o.sourcePath === undefined ? undefined : await stat(o.sourcePath).then((s) => (s.isFile() && s.size <= SYNCED_FILE_MAX ? readFile(o.sourcePath!) : undefined)).catch(() => undefined))
    const text = bytes && textIn(bytes)?.text
    if (text) {
      const { findings } = await scan.texts([{ where: { issue: id, field: 'arquivo' }, text }])
      const kind = findings.map((f) => f.kind as SecretKind).find((k) => SURE_KIND[k])
      if (kind) throw refusal([`attach: o conteúdo do arquivo ${name} ${KIND_WORDS[kind]}`])
    }
    return store.attach(id, who, o)
  }
  return { ...store, attach }
}
