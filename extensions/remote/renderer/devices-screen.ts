// The words and states of the "Aparelhos" screen (proposal v3): the state first, in one coloured sentence; the devices
// ("N de até 32"); the server ("relay" in the code, "servidor" on screen) under "Avançado". Pure: devices-view.ts only draws
// what these say. Everything is a projection of what the daemon answers; nothing here decides what the daemon decides.
import { relayUrlAllowed } from '../../../src/remote/aud.ts'
import {
  acceptCurrent, codeGroups, DEVICES_MAX, KEEP_DOWN, KEEP_RELAY, KEEP_TERMS, KEEP_UNAVAILABLE, liveCount, modeOf, qrPayload, relayAud, remoteIcon, webUrlAllowed,
  type DeviceRow, type PairViewInput, type RemoteStatusInput,
} from '../rules.ts'

/** The status as the screen gets it: the app is also told the own server's whole address (to fill the field again). */
export type ScreenStatus = Omit<RemoteStatusInput, 'own'> & { own?: { relay?: string; relayUrl?: string; webUrl?: string } }

export type ScreenKind = 'unknown' | 'first' | 'off' | 'on' | 'down' | 'refused'

export interface ScreenState {
  kind: ScreenKind
  /** The sentence in bold and the one under it. */
  title: string
  text: string
  /** The dot's colour. */
  intent: 'ok' | 'warn' | 'bad' | 'off'
  /** The server in use (or the last one, while off): its host, or "Relay da Keep". */
  server?: string
  /** That server is the Keep's relay. */
  keep?: true
  /** Paired devices (revoked ones do not count). */
  paired: number
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** The Keep's relay by its name on screen, in place of its address. */
export const KEEP_NAME = 'Relay da Keep'
export const KEEP_LINE = 'O servidor que a Keep mantém: você não precisa configurar nada.'

/** The head of the screen, from the status: never chosen a server, off, on, on without reaching it, refused. */
export function screenState(s: ScreenStatus | undefined): ScreenState {
  if (!s) return { kind: 'unknown', title: 'Sem notícia do tether agora', text: 'O serviço do tether não respondeu. A tela tenta de novo sozinha.', intent: 'off', paired: 0 }
  const paired = s.devices.filter(d => d.state !== 'revoked').length
  const mode = modeOf(s as RemoteStatusInput)
  const keep = mode === 'keep' || (mode === 'off' && s.last === 'keep')
  const server = keep ? KEEP_NAME : s.relay ?? s.own?.relay
  const base = { paired, ...(server ? { server } : {}), ...(keep ? { keep: true as const } : {}) }
  if (!s.on) {
    // Never on with a server of its own (nor the Keep's): the first time, with the Keep's relay as the choice.
    if (mode === 'off' && s.last === undefined && !s.own?.relay) {
      return { ...base, kind: 'first', title: 'Use este tether pelo celular', text: 'O celular chega aqui por um servidor de ponte, que só repassa dados cifrados.', intent: 'off' }
    }
    return {
      ...base, kind: 'off', title: 'Acesso pelo celular desligado', intent: 'off',
      text: paired === 0 ? 'Nenhum aparelho alcança este tether.'
        : paired === 1 ? 'Seu aparelho continua pareado e volta sozinho quando você ligar.'
          : `Seus ${paired} aparelhos continuam pareados e voltam sozinhos quando você ligar.`,
    }
  }
  const icon = remoteIcon(s as RemoteStatusInput)
  if (s.portal.state === 'refused') {
    return { ...base, kind: 'refused', title: 'O acesso pelo celular não sobe', text: s.portal.reason ?? 'O serviço do acesso recusou subir.', intent: 'bad' }
  }
  if (icon.kind === 'trouble') {
    return {
      ...base, kind: 'down', title: 'Sem conexão com o servidor', intent: 'warn',
      text: `${keep ? `O ${KEEP_NAME}` : server ?? 'O servidor'} não responde agora. O tether tenta de novo sozinho.`,
    }
  }
  const n = liveCount(s as RemoteStatusInput)
  const live = n === 0 ? 'Nenhum aparelho conectado agora.' : n === 1 ? `${liveNames(s)[0] ?? 'Um aparelho'} conectado agora.` : `${plural(n, 'aparelho conectado', 'aparelhos conectados')} agora.`
  return { ...base, kind: 'on', title: 'Seu tether está acessível pelo celular', text: live, intent: 'ok' }
}

function liveNames(s: ScreenStatus): string[] {
  const ids = new Set((s.live ?? []).map(l => l.deviceId))
  return s.devices.filter(d => ids.has(d.id)).map(d => d.name || 'Aparelho sem nome')
}

/** "Seus aparelhos · 2 de até 32" (while off or without the server, the count alone). */
export function devicesTitle(paired: number, on: boolean): string {
  return on ? `Seus aparelhos · ${paired} de até ${DEVICES_MAX}` : `Seus aparelhos · ${paired}`
}

/** The second line of a device: "● conectado agora · pode tudo", "visto há 3 min · pode tudo", "nunca usado · pode 9 de 11". */
export function deviceLine(r: DeviceRow): string {
  const when = r.state === 'pending' ? 'concluindo o pareamento' : r.live ? 'conectado agora' : r.lastText.replace(/^último uso /, 'visto ')
  const can = canWords(r)
  return can ? `${when} · ${can}` : when
}

/** What a device may do, short: "pode tudo", "pode 9 de 11 coisas", "não pode nada"; nothing when the daemon did not say. */
export function canWords(r: Pick<DeviceRow, 'scopes'>): string | undefined {
  if (r.scopes.length === 0) return undefined
  const on = r.scopes.filter(x => x.on).length
  return on === r.scopes.length ? 'pode tudo' : on === 0 ? 'não pode nada' : `pode ${on} de ${r.scopes.length} coisas`
}

/** The confirmations of the screen: what is asked, what the red button says, and what happens. */
export function askOf(act: 'off' | 'revoke' | 'end' | 'server', name?: string): { title: string; text: string; go: string } {
  const who = name ?? 'este aparelho'
  switch (act) {
    case 'off': return { title: 'Desligar o acesso pelo celular?', text: 'Todos os aparelhos perdem a conexão agora. Eles continuam pareados e voltam quando você ligar de novo.', go: 'Desligar' }
    case 'revoke': return { title: `Desconectar ${who}?`, text: 'Ele perde o acesso na hora. Para voltar, será preciso adicioná-lo de novo.', go: 'Desconectar' }
    case 'end': return { title: `Encerrar a sessão de ${who}?`, text: 'Ele cai agora e pode se conectar de novo sozinho.', go: 'Encerrar sessão' }
    case 'server': return { title: 'Trocar de servidor?', text: 'Ao trocar de servidor, os aparelhos pareados deixam de entrar. Você vai adicionar cada um de novo.', go: 'Trocar de servidor' }
  }
}

/** The server form: what is typed (starts from what is in force, never empty when there is one). */
export interface ServerDraft { relayUrl: string; webUrl: string }

export function serverDraft(s: ScreenStatus | undefined): ServerDraft {
  return { relayUrl: s?.own?.relayUrl ?? '', webUrl: s?.own?.webUrl ?? '' }
}

export interface ServerPlan {
  /** Why it cannot go (the button stays and says it on click; the sentence is on screen). */
  error?: string
  /** Going ahead leaves the paired devices out: asked first. */
  voids: boolean
  args?: Record<string, unknown>
}

/** What "Testar e ligar" / "Salvar e ligar" sends, or why it cannot. */
export function serverPlan(s: ScreenStatus | undefined, d: ServerDraft): ServerPlan {
  const url = d.relayUrl.trim()
  const web = d.webUrl.trim()
  if (url === '') return { voids: false, error: 'Digite o endereço do servidor (wss://…).' }
  if (!relayUrlAllowed(url)) return { voids: false, error: 'Endereço do servidor inválido: wss://, ou ws:// só para localhost, sem usuário nem senha.' }
  if (web !== '' && !webUrlAllowed(web)) return { voids: false, error: 'Endereço da página do celular inválido: https://, ou http:// só para localhost, sem usuário, senha nem #.' }
  const paired = (s?.devices ?? []).filter(x => x.state !== 'revoked').length
  const voids = paired > 0 && s?.relay !== undefined && relayAud(url) !== s.relay
  return { voids, args: { relay: 'own', relayUrl: url, webUrl: web, ...(voids ? { confirmRelayChange: true } : {}) } }
}

/** The Keep's relay as the screen offers it: the text only while it is not accepted in its current version. */
export interface KeepPlan {
  terms?: string
  label: 'Aceitar e ligar' | 'Ligar'
  /** Going ahead leaves the paired devices out (they belong to another host): asked first. */
  voids: boolean
  args: Record<string, unknown>
}

/** What going on with the Keep's relay sends; nothing while it is withdrawn (`keepAvailable`: KEEP_RELAY.available). */
export function keepPlan(s: ScreenStatus | undefined, keepAvailable: boolean = KEEP_RELAY.available): KeepPlan | undefined {
  if (!s || !keepAvailable) return undefined
  // The daemon says the text in force; this screen's copy is the same build's.
  const terms = s.keepTerms ?? KEEP_TERMS
  const stale = !acceptCurrent(s.accepted, terms.version)
  const paired = s.devices.some(x => x.state !== 'revoked')
  const voids = paired && s.relay !== undefined && s.relay !== relayAud(KEEP_RELAY.relayUrl)
  return {
    ...(stale ? { terms: terms.text } : {}), label: stale ? 'Aceitar e ligar' : 'Ligar', voids,
    args: { relay: 'keep', ...(stale ? { accept: terms.version } : {}), ...(voids ? { confirmRelayChange: true } : {}) },
  }
}

/** Said when this screen is newer than the tetherd: the screen knows the Keep's relay is up, the old tetherd still refuses it. */
export const STALE_DAEMON_HINT = 'O tether foi atualizado, mas uma parte dele ainda é a antiga. Reinicie o tetherd para ligar o Relay da Keep.'
export const STALE_DAEMON_RESTART = 'Reiniciar o tetherd…'

/**
 * Whether `error` is an old tetherd refusing the Keep's relay as unavailable while this screen's code says it is up
 * (`keepAvailable`: KEEP_RELAY.available). The old tetherd sends no code for it (always `bad-request`), only the sentence
 * (KEEP_UNAVAILABLE on turning on, KEEP_DOWN when the portal refuses to start), so the sentence is what is matched.
 */
export function staleDaemonRefusal(error: string | undefined, keepAvailable: boolean = KEEP_RELAY.available): boolean {
  if (!keepAvailable || !error) return false
  return error.includes(KEEP_UNAVAILABLE) || error.includes(KEEP_DOWN)
}

/** The four ways of adding a device, from the open ticket: the link (QR, browser, copy) only when the page is known. */
export interface PairWays {
  link?: string
  /** Why there is no link: the tether does not know the address of the phone's page. */
  noLink?: string
  qrText?: string
  code: string
  codeText: string
}

export function pairWays(v: PairViewInput, webUrl: string | undefined): PairWays {
  const code = (v.code ?? '').replace(/\D/g, '')
  const link = v.qr && webUrl ? qrPayload(v.qr, webUrl) : undefined
  return {
    ...(link ? { link } : { noLink: 'O tether não sabe o endereço da página do celular: use o código, ou informe a página em Avançado.' }),
    ...(v.qr ? { qrText: qrPayload(v.qr, webUrl) } : {}),
    code, codeText: codeGroups(code).join(' '),
  }
}

/** Steps shown only once the device arrived and waits for the six digits (quadro 2b). */
export const ARRIVED_STEPS: readonly string[] = [
  'Confira o nome do aparelho e o que ele poderá fazer.',
  'Digite aqui os 6 números que aparecem no celular.',
]
