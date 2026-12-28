# Liberar a edição: o contrato do código do autenticador

Um aparelho pareado prova que a pessoa está na frente dele por dois jeitos (`Way`): `lock`, a proteção do próprio aparelho
(WebAuthn), e `code`, o código de um app autenticador (TOTP, 6 dígitos, 30 s). Quem confere é sempre o PC. Este papel é para
quem faz as duas telas: **Aparelhos** (no PC) e **destravar** (no app web). O porquê de cada regra está no cabeçalho de
`src/remote/totp.ts`, `src/remote/ways.ts` e `src/remoted/codes.ts`.

As duas telas chegam juntas: com a chave feita, um computador novo sem proteção própria passa a nascer travado e só o
código o abre.

## Na tela Aparelhos (pedidos da extensão `remote`, só do app)

| Pedido | Argumentos | Resposta |
|---|---|---|
| `code.new` | — | `{ uri, expiresAt }`. `uri` é o `otpauth://` do QR e **é a chave**: vem só nesta resposta, para desenhar o QR e esquecer (sem log, sem estado guardado, sem área de transferência). `expiresAt` em ms: 10 min para confirmar |
| `code.confirm` | `{ code }` (texto; espaço e hífen valem) | `{ confirmed: true }` ou `{ confirmed: false, why, triesLeft }`; `why`: `wrong` (tente de novo) ou `over` (acabou o tempo ou as 5 tentativas: peça outra chave) |
| `code.remove` | — | `{ removed }` (`false`: não havia chave) |
| `device.ways` | `{ device, ways }`: o id inteiro e a lista completa, `[]`, `['lock']`, `['code']` ou `['lock','code']` | `{ device }`, a linha do aparelho já mudada |
| `remote.status` | — | ganha `code`: `{ state, madeAt?, expiresAt?, blockedUntil? }` |

- `code.state`: `none` (sem chave), `pending` (espera o primeiro código), `on`. `madeAt` é ISO; `expiresAt` e `blockedUntil`
  são ms. `blockedUntil`: códigos errados demais vindos de longe; a pessoa também recebe um aviso do sistema.
- Cada aparelho da lista ganha `ways`. O jeito `lock` só serve se `biometrics` for verdadeiro; o `code`, se `code.state` for `on`.
- `code.new` mata a chave anterior **na hora**, antes da confirmação, e trava o que os códigos dela abriram. Com uma chave em
  uso, a tela avisa antes. Só a tela (conexão) que pediu a chave a confirma; outra recebe `door-denied`.
- O código da confirmação já conta como usado: o primeiro destravar de longe espera o código seguinte.
- Recusas (`DoorError`, com a frase em português): `bad-request` (código que não são 6 números, jeito desconhecido, aparelho
  que não existe ou foi revogado) e `door-denied`.
- Aparelho novo: computador que digitou o código de pareamento nasce com os dois jeitos; celular, tablet e o resto, só `lock`.
  Aparelho de antes fica com `lock`.

**Aparelho sem nenhum jeito que sirva só lê, e lê sem destravar.** Isso vale para `ways: []` e também para um aparelho só de
`code` enquanto não há chave. A tela diz isso ao tirar o jeito ou a chave.

## Na tela de destravar (o fio)

`uv.ways` (0x000a, corpo vazio, responde travado): o que este aparelho pode usar agora.

```
{ lock: { state, retryAt? }, code: { state, retryAt? } }
state: 'ready' | 'absent' (permitido, mas nada registrado ou sem chave feita) | 'off' (a pessoa não permite)
retryAt: segundos Unix; antes disso nenhuma prova é olhada
```

Ofereça só o que está `ready`. Um PC de antes responde que não conhece a operação: trate como só `lock`. Nenhuma operação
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
