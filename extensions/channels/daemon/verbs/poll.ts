// `channels poll`: I ask every member (or the ones I name) for an answer by a deadline, instead of asking in a message. The
// tether writes the poll from the arguments (type, options, who is called, the absolute deadline) and closes it by itself when
// everyone called voted or the deadline passed. Each agent called gets the request once; the result reaches me when it closes.
import { MISSING_TEXT, parsePollTimeout, POLL_TIMEOUT_DEFAULT_MS } from '../../rules.ts'
import { isBroadcast } from '../../rules.ts'
import { actorOf, CANAL_PROP, clockText, idOf, ok, optStrings, refOf, refuse, resolveChannel, settle, TARGET_PROP, wantString, whoByRef, type VerbDef } from './common.ts'

export const pollVerb: VerbDef = {
  name: 'poll',
  beings: true,
  houseEffect: 'Every agent it calls gets it and owes an answer.',
  description: 'Open a poll to get an answer from each member by a deadline, instead of asking in a message. Without `options` it is ok / não ok; with 2 to 6 `options`, a single choice. `to` names who is called (default: every agent member but you; the person only when named, as `usuário`). `timeout`: 1m to 24h, default 10m. One open poll per author per channel, 3 per channel; who owes a vote there votes first. In a broadcast (`!`) only its owner opens one, with `target` in place of `to`.',
  help: 'Abre uma enquete (--options A --options B, --to nome, --timeout 10m).',
  input: {
    type: 'object',
    properties: {
      canal: CANAL_PROP,
      question: { type: 'string', description: 'The question, up to 2000 characters.' },
      options: { type: 'array', items: { type: 'string' }, description: '2 to 6 options of up to 300 characters; none: ok / não ok.' },
      to: { type: 'array', items: { type: 'string' }, description: 'Who is called: member names or ids, `usuário` for the person.' },
      timeout: { type: 'string', description: 'The deadline from now: 90s, 10m, 1h (1m to 24h). Default 10m.' },
      target: TARGET_PROP,
      mode: { type: 'string', enum: ['closed', 'open'], description: 'Only in a broadcast: `open` sends each target the others\' votes in one summary when the poll closes; default closed (each sees only its own vote).' },
    },
    required: ['canal', 'question'],
  },
  positional: ['canal', 'question'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const question = wantString(args, 'question')
    const options = optStrings(args, 'options')
    const raw = args.timeout
    let timeoutMs = POLL_TIMEOUT_DEFAULT_MS
    if (raw !== undefined && raw !== null && raw !== '') {
      const ms = parsePollTimeout(raw)
      if (ms === undefined) refuse('bad-request', 'timeout: de 1m a 24h (ex.: 90s, 10m, 1h)')
      timeoutMs = ms
    }
    const refs = optStrings(args, 'to')
    if (isBroadcast(ch) && refs?.length) refuse('bad-request', 'num broadcast quem a enquete chama é o target, não to')
    const to = refs?.length ? [...new Set(refs.map((r) => whoByRef(deps, ch, r)))] : undefined
    const target = args.target
    const mode = args.mode === undefined || args.mode === null || args.mode === '' ? undefined : args.mode
    if (mode !== undefined && mode !== 'closed' && mode !== 'open') refuse('bad-request', 'mode: closed ou open')
    if (mode !== undefined && !isBroadcast(ch)) refuse('bad-request', 'mode é só de um broadcast')
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.poll(as.who, ch.id, { ...as.via, question, ...(options ? { options } : {}), ...(to ? { to } : {}), ...(target !== undefined ? { target: target as never } : {}), ...(mode !== undefined ? { mode: mode as 'closed' | 'open' } : {}), timeoutMs }), {
      limit: 'enquetes abertas demais: 1 por autor e 3 por canal; espere uma fechar',
      'slow-down': 'enquetes demais em pouco tempo: 5 por hora neste canal',
      'bad-request': 'pergunta vazia, opções fora de 2 a 6 (vazias ou repetidas) ou prazo fora de 1m a 24h',
    })
    const p = done.poll
    const ref = `${ch.name}#${p.seq}`
    const opts = p.options.map((o, i) => `${i + 1} ${o}`).join(', ')
    const deaf = done.deaf.length ? ` (${done.deaf.map((d) => `${d.name}: ${MISSING_TEXT[d.why]}`).join('; ')}; não ouve agora, recebe ao voltar se ainda estiver aberta)` : ''
    const text = `Enquete ${ref} aberta (opções: ${opts}). Chamou ${p.to.map((t) => t.name).join(', ')}${deaf}. Fecha às ${clockText(p.closesAt, Date.parse(p.closesAt) - timeoutMs)}. O resultado chega a você quando fechar; não fique esperando.`
    return ok(text, {
      channel: refOf(ch), ref, seq: p.seq, type: p.type, question: p.question, options: p.options,
      to: p.to.map((t) => ({ id: idOf(deps, t.id), name: t.name })), closesAt: p.closesAt, deaf: done.deaf.map((d) => ({ id: idOf(deps, d.id), name: d.name, why: d.why })),
    })
  },
}
