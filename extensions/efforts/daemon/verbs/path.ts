// The verb that says where an effort's files are on this machine (the path is worked out now, never stored in the data).
import { pathOfEffort } from '../ops.ts'
import { EFFORT_PROP, ok, optString, wantString, type EffortVerbDef } from './common.ts'

export const pathVerb: EffortVerbDef = {
  name: 'path',
  beings: true,
  needsProof: false,
  description: "The absolute path, on this machine, of an effort's EFFORT.md, or of one of its attachments (`attachment`: its name). Worked out now; it is never stored.",
  help: 'Diz onde fica o EFFORT.md (ou um anexo) deste effort nesta máquina.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, attachment: { type: 'string' } }, required: ['effort'] },
  positional: ['effort', 'attachment'],
  async run(ctx, _caller, args) {
    const r = await pathOfEffort(ctx, wantString(args, 'effort'), optString(args, 'attachment'))
    return ok(r.path, r)
  },
}
