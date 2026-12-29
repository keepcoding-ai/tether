# Liberar a edição: o contrato do código do autenticador

Um aparelho pareado prova que a pessoa está na frente dele por dois jeitos (`Way`): `lock`, a proteção do próprio aparelho
(WebAuthn), e `code`, o código de um app autenticador (TOTP, 6 dígitos, 30 s). Quem confere é sempre o PC. Este papel é para
quem faz as duas telas: **Aparelhos** (no PC) e **destravar** (no app web). O porquê de cada regra está no cabeçalho de
`src/remote/totp.ts`, `src/remote/ways.ts` e `src/remoted/codes.ts`.

As duas telas chegam juntas: desde a primeira chave confirmada, um computador novo sem proteção própria nasce travado e só o
código o abre.

## Na tela Aparelhos (pedidos da extensão `remote`, só do app)

| Pedido | Argumentos | Resposta |
|---|---|---|
| `code.new` | — | `{ uri, expiresAt }`. `uri` é o `otpauth://` do QR e **é a chave**: vem só nesta resposta, para desenhar o QR e esquecer (sem log, sem estado guardado, sem área de transferência). `expiresAt` em ms: 10 min para confirmar |
| `code.confirm` | `{ code }` (texto; espaço e hífen valem) | `{ confirmed: true }` ou `{ confirmed: false, why, triesLeft }`; `why`: `wrong` (tente de novo) ou `over` (acabou o tempo ou as 5 tentativas: peça outra chave) |
| `code.remove` | — | `{ removed }` (`false`: não havia chave em uso). Desiste também da que esperava |
| `device.ways` | `{ device, ways }`: o id inteiro e a lista completa, `[]`, `['lock']`, `['code']` ou `['lock','code']` | `{ device }`, a linha do aparelho já mudada |
| `remote.status` | — | ganha `code`: `{ state, madeAt?, blockedUntil?, pendingUntil?, onlyWay }` |

- `code.state`: `none` (nunca houve chave confirmada), `removed` (houve e saiu, ou o arquivo dela não serve), `on`. `madeAt` é
  ISO; os outros tempos são ms.
- `pendingUntil`: uma chave nova espera o primeiro código até essa hora, seja qual for o `state`. `blockedUntil`: códigos
  errados demais vindos de longe. Revogar o aparelho que mais errou tira o bloqueio.
- A pessoa recebe um aviso do sistema quando uma chave passa a valer ou é removida, quando um aparelho ganha um jeito e quando
  o código é bloqueado (com o nome do aparelho). Nenhum agente faz estes pedidos: de um painel eles são recusados.
- `onlyWay`: ids inteiros dos aparelhos para os quais o código é o único jeito que serve hoje. Leia assim:

  | `state` | O que `onlyWay` quer dizer |
  |---|---|
  | `on` | **Tirar a chave trava esses aparelhos.** Avise com os nomes deles antes de `code.remove` |
  | `removed` | Já estão travados, sem ler, até uma chave nova ser confirmada ou os jeitos deles mudarem |
  | `none` | Hoje leem sem destravar. Ao confirmar a primeira chave passam a pedir o código para ler |

- Cada aparelho da lista ganha `ways`. O jeito `lock` só serve se `biometrics` for verdadeiro; o `code`, se `code.state` for `on`.
- `stale`: o aparelho registrou um desbloqueio que não serve no endereço atual do app. Com `lock` marcado e sem código que sirva,
  ele fica trancado, sem ler, até ser adicionado de novo ou os jeitos dele mudarem.
- A chave em uso vale até a nova ser confirmada: `code.new` não muda nada, e abandonar a tela também não (a que esperava some
  em 10 min, ao pedir outra, ou se o tether reiniciar). Confirmar troca as duas de uma vez: os códigos da antiga param e o que
  foi aberto por código trava. Só a tela (conexão) que pediu a chave a confirma; outra recebe `door-denied`.
- O código da confirmação já conta como usado: o primeiro destravar de longe espera o código seguinte.
- Recusas (`DoorError`, com a frase em português): `bad-request` (código que não são 6 números, jeito desconhecido, aparelho
  que não existe ou foi revogado) e `door-denied`.
- Aparelho novo: computador que digitou o código de pareamento nasce com os dois jeitos; celular, tablet e o resto, só `lock`.
  Aparelho de antes fica com `lock`.

**Quem lê sem destravar.** Só o aparelho com `ways: []` (escolha da pessoa), o de `lock` sem nada registrado, como antes, e o
que espera o código numa casa que nunca teve chave. Tirar a chave nunca abre a leitura: quem só tem o código fica travado,
também ao reconectar e depois de reiniciar. Tirar o jeito `code` de um aparelho sem `lock` registrado o põe a ler sem
destravar: a tela diz isso antes.

## Na tela de destravar (o fio)

`uv.ways` (0x000a, corpo vazio, responde travado): o que este aparelho pode usar agora.

```
{ lock: { state, retryAt? }, code: { state, retryAt? } }
state: 'ready' | 'absent' (permitido, mas nada registrado ou sem chave feita) | 'off' (a pessoa não permite)
retryAt: segundos Unix; antes disso nenhuma prova é olhada
```

Ofereça só o que está `ready`. Travado e sem nenhum `ready`: a chave do código saiu no PC; diga à pessoa que faça outra ou
mude os jeitos deste aparelho lá. Um PC de antes responde que não conhece a operação: trate como só `lock`. Nenhuma operação
muda os jeitos.

O código vai no lugar da assinatura, no mesmo caminho do WebAuthn, e nunca viaja em si: vai um hash dele com o desafio.

```ts
const code = typedTotp(input)                                  // undefined: não são 6 números
// 1. uv.challenge { purpose: 'unlock' | 'elevate' } ou { purpose: 'act', op }  → uvCtr
const chal = await assertionChallenge(sessionId, uvCtr, ctx)   // o mesmo ctx do WebAuthn, calculado aqui
const uvProof = await codeProof(uvCtr, chal, code)
// 2. destravar ou abrir a janela: uv.assert {} com actId e uvProof; ato por ato: o próprio pedido, com o mesmo actId e corpo
```

Tudo de `src/remote/index.ts`. Os prazos são os do WebAuthn: destravar, a janela de 15 min e o desafio de 2 min. Um ato
`per-act` pede sempre um código novo, mesmo com a janela aberta; um código só vale uma vez na casa inteira, então dois atos
seguidos pedem dois códigos (até 30 s de espera entre eles).

| `status` | `error` | O que aconteceu |
|---|---|---|
| `presenceRequired` | `code-wrong` | Não é um código de agora, ou o desafio venceu. Conta como erro |
| `presenceRequired` | `code-used` | Já foi usado (ou é mais velho que um usado): espere o próximo. Não conta como erro |
| `presenceRequired` | `code-off` | A pessoa tirou o jeito, ou a chave saiu: leia `uv.ways` de novo |
| `limit` | `code-blocked` | Erros demais, deste aparelho ou da casa: `uv.ways` diz até quando |
| `limit` | — (em `uv.challenge`) | Este aparelho está bloqueado |
| `failed` | `failed` | O PC não conseguiu gravar; o código está gasto, use o próximo |

Limites: 5 provas erradas seguidas fecham as sessões do aparelho e o bloqueiam por 5 min (vale para os dois jeitos); 10 códigos
errados em 24 h, somando todos os aparelhos, param o código na casa por 1 h, e o dobro a cada repetição, até 24 h. O `lock`
segue valendo. Os dois sobrevivem a reiniciar. Uma chave nova zera a conta da casa.

Quando a pessoa tira um jeito que tinha aberto a sessão, o aparelho volta a travado: o próximo pedido responde `locked`, e
`session.info` diz a presença.
