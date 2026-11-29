// The verbs of an effort's attachments: attach a file of this machine (copied in), rename one, detach one (it is kept apart,
// never deleted).
import { attachFile, detachFile, renameAttachment } from '../ops.ts'
import { authorOfCaller, EFFORT_PROP, ok, optString, wantString, type EffortVerbDef } from './common.ts'

export const attachVerb: EffortVerbDef = {
  name: 'attach',
  description: 'Attach a file of this machine to an effort (`path`, absolute; it is copied in). `name`: the name it takes; a taken name gets " (2)". A secret\'s name (.env, keys, certificates, credentials) is refused.',
  help: 'Anexa um arquivo a um effort (cópia; --name para outro nome).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, path: { type: 'string' }, name: { type: 'string' } }, required: ['effort', 'path'] },
  positional: ['effort', 'path'],
  async run(ctx, caller, args) {
    const r = await attachFile(ctx, authorOfCaller(caller), wantString(args, 'effort'), wantString(args, 'path'), optString(args, 'name'))
    return ok(`Anexado como ${r.name}.`, r)
  },
}

export const renameAttachmentVerb: EffortVerbDef = {
  // A verb's name takes hyphens only: the MCP tool is `efforts_rename_attachment`, the CLI `tether efforts rename-attachment`.
  name: 'rename-attachment',
  description: 'Rename an attachment of an effort (`from` to `to`).',
  help: 'Renomeia um anexo de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, from: { type: 'string' }, to: { type: 'string' } }, required: ['effort', 'from', 'to'] },
  positional: ['effort', 'from', 'to'],
  async run(ctx, caller, args) {
    const r = await renameAttachment(ctx, authorOfCaller(caller), wantString(args, 'effort'), wantString(args, 'from'), wantString(args, 'to'))
    return ok(`Anexo agora se chama ${r.name}.`, r)
  },
}

export const detachVerb: EffortVerbDef = {
  name: 'detach',
  description: 'Take an attachment out of an effort (`name`); the file is kept apart, never deleted.',
  help: 'Tira um anexo de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, name: { type: 'string' } }, required: ['effort', 'name'] },
  positional: ['effort', 'name'],
  async run(ctx, caller, args) {
    const name = wantString(args, 'name')
    await detachFile(ctx, authorOfCaller(caller), wantString(args, 'effort'), name)
    return ok(`Anexo ${name} tirado.`, { name })
  },
}
