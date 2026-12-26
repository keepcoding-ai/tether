// The verbs of an effort's attachments: attach a file of this machine (copied in), rename one, detach one (it is kept apart,
// never deleted).
import { attachAny, detachFile, renameAttachment } from '../ops.ts'
import { authorOfCaller, EFFORT_PROP, ok, optString, wantString, type EffortVerbDef } from './common.ts'

const opt = <K extends string>(key: K, value: string | undefined): { [P in K]?: string } => (value === undefined ? {} : { [key]: value } as { [P in K]?: string })

export const attachVerb: EffortVerbDef = {
  name: 'attach',
  beings: true,
  houseEffect: 'The file is copied into the effort, for everyone in it.',
  houseTargets: ['effort', 'name'],
  needsProof: true,
  description: 'Attach a file to an effort: a file of this machine (`path`, absolute; it is copied in) or content held in memory (`content`, base64, with its `name`, up to 20 MB: a picture you only have in memory). `name`: the name it takes; a taken name gets " (2)". A secret\'s name (.env, keys, certificates, credentials) is refused.',
  help: 'Anexa um arquivo a um effort (cópia; --name para outro nome; --content para conteúdo em base64).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, path: { type: 'string' }, name: { type: 'string' }, content: { type: 'string' } }, required: ['effort'] },
  positional: ['effort', 'path'],
  async run(ctx, caller, args) {
    const r = await attachAny(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), { ...opt('path', optString(args, 'path')), ...opt('name', optString(args, 'name')), ...opt('content', optString(args, 'content')) })
    return ok(`Anexado como ${r.name}.`, r)
  },
}

export const renameAttachmentVerb: EffortVerbDef = {
  // A verb's name takes hyphens only: the MCP tool is `efforts_rename_attachment`, the CLI `tether efforts rename-attachment`.
  name: 'rename-attachment',
  beings: true,
  houseEffect: 'The file changes its name for everyone in the effort.',
  houseTargets: ['effort', 'from', 'to'],
  needsProof: true,
  description: 'Rename an attachment of an effort (`from` to `to`).',
  help: 'Renomeia um anexo de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, from: { type: 'string' }, to: { type: 'string' } }, required: ['effort', 'from', 'to'] },
  positional: ['effort', 'from', 'to'],
  async run(ctx, caller, args) {
    const r = await renameAttachment(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'from'), wantString(args, 'to'))
    return ok(`Anexo agora se chama ${r.name}.`, r)
  },
}

export const detachVerb: EffortVerbDef = {
  name: 'detach',
  beings: true,
  houseEffect: 'The file leaves the effort for everyone.',
  houseTargets: ['effort', 'name'],
  needsProof: true,
  description: 'Take an attachment out of an effort (`name`); the file is kept apart, never deleted.',
  help: 'Tira um anexo de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, name: { type: 'string' } }, required: ['effort', 'name'] },
  positional: ['effort', 'name'],
  async run(ctx, caller, args) {
    const name = wantString(args, 'name')
    await detachFile(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), name)
    return ok(`Anexo ${name} tirado.`, { name })
  },
}
