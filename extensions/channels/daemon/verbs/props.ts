// `channels props`: the caller's own small object in a channel it is in. Whose it is comes from the call's proven identity, never
// from an argument, so a call that proved none is refused (the other verbs run it marked).
import { PROPS_BYTES_MAX, propsBytes, propsSchema, type MemberProps } from '../../props.ts'
import { CANAL_PROP, ok, refOf, refuse, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

/** The object given in `set`; some clients send an object as its JSON text. */
function wantProps(raw: unknown): MemberProps {
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { refuse('bad-request', 'set: esperava um objeto JSON') }
  }
  const parsed = propsSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    refuse('bad-request', `set${issue.path.length ? `.${issue.path.join('.')}` : ''}: ${issue.path.length ? issue.message : 'esperava um objeto JSON'}`)
  }
  const bytes = propsBytes(parsed.data)
  if (bytes > PROPS_BYTES_MAX) refuse('props-too-large', `set tem ${bytes} bytes e o limite é ${PROPS_BYTES_MAX}: nada foi gravado`, { bytes, max: PROPS_BYTES_MAX })
  return parsed.data
}

export const propsVerb: VerbDef = {
  name: 'props',
  beings: true,
  description: `Your own small object in a channel you are in (a session id, for instance): only you read it, and it comes in the \`props\` attribute of the channel's messages to you. Without \`set\`, reads it; \`set\` replaces it whole (\`{}\` clears it). Flat JSON, at most ${PROPS_BYTES_MAX} bytes. It goes when you leave the channel. A message's \`props\` is from when it was queued: read here before relying on it.`,
  help: 'Lê ou grava (--set) o seu objeto JSON neste canal; só você o vê.',
  input: { type: 'object', properties: { canal: CANAL_PROP, set: { type: 'object', description: 'The whole new object: texts, numbers, booleans or null.' } }, required: ['canal'] },
  positional: ['canal'],
  async run(deps, caller, args) {
    if (!caller.proven) refuse('unproven', 'só quem prova quem é lê ou grava o próprio props: nada foi feito')
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: true })
    const next = args.set === undefined || args.set === null ? undefined : wantProps(args.set)
    const { store } = deps.channels
    const { props } = settle<{ ok: true; props: MemberProps }>(next ? await store.setProps(ch.id, caller.slotId, next) : await store.readProps(ch.id, caller.slotId))
    return ok(JSON.stringify(props), { channel: refOf(ch), props })
  },
}
