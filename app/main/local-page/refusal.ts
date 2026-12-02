// Why something of a local page was refused: a code for the program, and the text the person reads. The page itself never
// learns the reason (every refused path gets the same empty 404: handler.ts).

export const REFUSAL_TEXT = {
  address: 'endereço inválido',
  'other-folder': 'endereço de outra pasta',
  'bad-name': 'nome de arquivo ou pasta inválido',
  device: 'nome de dispositivo do sistema',
  hidden: 'nome iniciado por ponto',
  secret: 'arquivo de segredos (.env ou .keys)',
  'short-name': 'nome curto do Windows (com ~)',
  'not-absolute': 'o caminho da pasta precisa ser completo',
  network: 'caminho de rede ou de dispositivo',
  'drive-root': 'a raiz do disco não pode ser aberta',
  home: 'a pasta do usuário, ou uma pasta acima dela, não pode ser aberta',
  'not-folder': 'não é uma pasta',
  'not-found': 'não encontrado',
  'not-file': 'não é um arquivo',
  'link-outside': 'link para fora da pasta',
  'too-many-links': 'links demais no caminho',
  'hard-link': 'arquivo com mais de um nome no disco (hard link)',
  outside: 'fora da pasta da página',
  unverified: 'não foi possível confirmar onde o arquivo está',
  revoked: 'o acesso à pasta foi encerrado',
  aborted: 'pedido cancelado',
  method: 'método não permitido',
  range: 'trecho fora do arquivo',
  busy: 'arquivos demais abertos ao mesmo tempo',
  error: 'falha ao abrir o arquivo',
} as const

export type Refusal = keyof typeof REFUSAL_TEXT

export class Refused extends Error {
  readonly reason: Refusal
  constructor(reason: Refusal) {
    super(reason)
    this.name = 'Refused'
    this.reason = reason
  }
}
