// `channels say`: I speak in a channel I am in. Every member hears it; `to` only marks whom it addresses (P8). It never waits for
// the delivery: the result says what became of the line for each member.
import { isAbsolute, resolve } from 'node:path'
import { ATTACH_MAX_PER_SAY, refusalText, type FileRefusal, type FileSource } from '../../attachments.ts'
import { isBroadcast, sayRefusal } from '../../rules.ts'
import { parseUploads, resolvedSources, sourcesInside } from '../files.ts'
import { CANAL_PROP, homeOf, isTotal, optFlag, paneFolders, ok, optInt, optString, optStrings, refOf, refuse, resolveChannel, settle, TARGET_PROP, wantString, whoByRef, whoRow, type VerbDef, type VerbDeps } from './common.ts'
import type { Channel, Line } from '../../rules.ts'
import type { LineReceipt, Refusal } from '../fanout.ts'

const FILE_REFUSALS: ReadonlySet<string> = new Set<FileRefusal>(['secret-file', 'too-large', 'is-folder', 'not-found', 'too-many', 'copy-failed'])

/** The names a line addresses (whoByRef: the person or a member); anything else is `unknown-member`. */
function addressees(deps: VerbDeps, ch: Channel, refs: readonly string[]): string[] {
  const out: string[] = []
  for (const ref of refs) {
    const name = deps.channels.nameOf(whoByRef(deps, ch, ref))
    if (!out.includes(name)) out.push(name)
  }
  return out
}

export const sayVerb: VerbDef = {
  name: 'say',
  beings: true,
  houseEffect: 'Every agent in the room gets it and may stop what it does to read it; a broadcast may also wake sleeping ones.',
  description: 'Speak in a channel you are in. Every member hears it; `to` (a list of member names or ids, or `usuário` for the person) only marks whom it addresses; `reply` is the seq of the line it answers; `files` attaches files by path (at most 10, 20 MB each; no folders, no secrets such as .env or keys): they are copied into the channel and every member gets their paths in the `anexos:` line; `uploads` (beings only) attaches content you hand over instead of a path, `{ name, base64 }` each, after the `files` and under the same limits, both counted together; `[imagem N]` (an image) or `[anexo N]` (any other file) in `text` cites the N-th of `files`. Returns at once with what became of the line for each member (`inside`, `typed`, `queued`, `away`). A muted member does not speak (`muted`). In a broadcast (`!`) its owner names `target` (who it reaches; `quick` asks for a one-line answer; `mode: "open"` sends each one the others\' replies in one summary when the round closes) and anyone else speaks only with `reply` = the owner\'s message that asked it.',
  help: 'Fala num canal em que você está (--to A --to usuário, --reply N, --files caminho).',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, text: { type: 'string' }, to: { type: 'array', items: { type: 'string' } }, reply: { type: 'integer' }, target: TARGET_PROP, quick: { type: 'boolean' }, mode: { type: 'string', enum: ['closed', 'open'] }, files: { type: 'array', items: { type: 'string' }, description: 'Paths of the files to attach (absolute, or relative to the agent\'s folder; to a being, to its home).' },
      uploads: {
        type: 'array',
        description: 'Beings only: files handed over by content, for what you read yourself; the tether reads no disk for them.',
        items: { type: 'object', properties: { name: { type: 'string', description: 'A file name, with no folder.' }, base64: { type: 'string', description: 'The whole content in base64.' } }, required: ['name', 'base64'] },
      },
    },
    required: ['canal'],
  },
  positional: ['canal', 'text'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const paths = optStrings(args, 'files') ?? []
    const text = optString(args, 'text') ?? ''
    const sent = args.uploads ?? undefined
    if (sent !== undefined && !caller.being) refuse('bad-request', 'uploads: só para um ser. O seu arquivo está em disco: anexe-o pelo caminho, em files')
    const attached = paths.length + (Array.isArray(sent) ? sent.length : 0)
    if (text.trim() === '' && attached === 0 && (sent === undefined || Array.isArray(sent))) refuse('bad-request', 'text: texto obrigatório (ou files)')
    const refs = optStrings(args, 'to')
    const reply = optInt(args, 'reply')
    // Who may speak comes first, so a stranger learns `not-member` and not something about the members. A broadcast has its own
    // rule (rules.ts `broadcastSayRefusal`), which the fan-out asks: its targets are no members.
    const cast = isBroadcast(ch)
    if (!cast) {
      const refusal = sayRefusal(caller.slotId, ch)
      if (refusal) settle({ ok: false, error: refusal })
    }
    const target = args.target
    const quick = optFlag(args, 'quick')
    const mode = optString(args, 'mode')
    if (mode !== undefined && mode !== 'closed' && mode !== 'open') refuse('bad-request', 'mode: closed ou open')
    if (!cast && (target !== undefined || quick || mode !== undefined)) refuse('bad-request', 'target, quick e mode são só de um broadcast')
    const to = refs?.length && !cast ? addressees(deps, ch, refs) : undefined
    // The same check and copy as the person's: the daemon's, never the caller's word. A relative path is the agent's own folder's; a being's, its home's.
    if (attached > ATTACH_MAX_PER_SAY) refuse('too-many', refusalText('too-many', '', { accepted: 0, tried: attached }).rest)
    const uploads = sent === undefined ? undefined : parseUploads(sent)
    if (uploads && !uploads.ok) {
      if (uploads.error === 'bad-request') refuse('bad-request', uploads.why)
      const why = refusalText(uploads.error, uploads.file, uploads.size !== undefined ? { size: uploads.size } : {})
      refuse(uploads.error, `${why.lead} ${why.rest}`)
    }
    const home = paths.length > 0 ? await homeOf(deps, caller) : undefined
    const cwd = deps.api.slots.get(caller.slotId)?.cwd || home
    let files: FileSource[] = paths.map((p) => ({ path: isAbsolute(p) ? p : cwd ? resolve(cwd, p) : p }))
    if (files.some((f) => !isAbsolute(f.path))) refuse('bad-request', 'files: use caminhos absolutos')
    // A being attaches what the account opens when it has the person's power, else only what is in the folder of a pane it reaches
    // or in its home.
    if (caller.being && files.length > 0) {
      if (isTotal(deps, caller)) files = await resolvedSources(files)
      else {
        const got = await sourcesInside([...paneFolders(deps, caller), ...(home !== undefined ? [home] : [])], files)
        if (!got.ok) { const why = refusalText(got.error, got.file, { home }); refuse(got.error, `${why.lead} ${why.rest}`) }
        files = got.files
      }
    }
    // After the reach of the paths: what was handed over names no path.
    if (uploads?.ok) files = [...files, ...uploads.files]
    const r = await deps.channels.say(caller.slotId, ch.id, { body: text, ...(to ? { to } : {}), ...(target !== undefined ? { target: target as never } : {}), ...(quick ? { quick } : {}), ...(mode !== undefined ? { mode: mode as 'closed' | 'open' } : {}), ...(reply !== undefined ? { replyTo: reply } : {}), ...(files.length ? { files } : {}) })
    const why = !r.ok && r.file !== undefined && FILE_REFUSALS.has(r.error) ? refusalText(r.error as FileRefusal, r.file) : undefined
    const done = settle<{ ok: true; line: Line; receipts: Record<string, LineReceipt> }>(r, why && !r.ok ? { [r.error as Refusal]: `${why.lead} ${why.rest}` } : undefined)
    const delivered = Object.entries(done.receipts).map(([id, state]) => ({ ...whoRow(deps, id), state }))
    return ok(`Falou em #${ch.name} (${done.line.seq}).`, { channel: refOf(ch), ref: `${ch.name}#${done.line.seq}`, seq: done.line.seq, delivered, ...(done.line.files?.length ? { files: done.line.files.map((f) => f.path) } : {}) })
  },
}
