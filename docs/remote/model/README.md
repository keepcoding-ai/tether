# Modelo formal do protocolo da Regência remota (E-17)

Modelo simbólico em ProVerif do fio da Regência remota (`fio-spec` v1), exigido antes de abrir o relay a terceiros (E-17, `fio-spec` 10.2 S-12). Onde a spec e o código divergem, o modelo segue o código (`src/remote/`, `src/remoted/house.ts`, `extensions/remote/daemon/service.ts`); as divergências estão no fim.

O resultado de cada consulta, com a saída do ProVerif, está em [RESULTADO.md](./RESULTADO.md).

## Arquivos

| Arquivo | O que modela |
|---|---|
| `tether-remote.pvl` | Biblioteca: primitivas, rótulos e os processos de cada parte (pareamento, handshake de sessão, admissão). |
| `pairing.pv` | Pareamento pelo código digitado de 15 dígitos, com a pessoa no laço (spec 3.1 a 3.5). |
| `pairing-sem-compromisso.pv` | Mutante: a casa deixa de conferir o compromisso do `P1`. Deve achar o ataque G1. Prova que o modelo enxerga o papel do compromisso. |
| `pairing-tela-vista.pv` | Resíduo declarado na 3.1: quem vê a tela da máquina conhece `S`. Deve achar o ataque G2 (e só ele). |
| `session.pv` | Handshake de sessão de aparelho pareado (4.1 a 4.3) e revogação na casa (6.1). |
| `admission.pv` | Admissão num relay honesto (5.1 a 5.5), revogação por `H_DENY` e troca de `K_T` (6.1, E-6), com a perna casa↔relay protegida só pelo que o protocolo assina. |
| `admission-tls.pv` | O mesmo, com a perna casa↔relay dentro do WSS com o relay real (0.3 regra 4). |

## Modelo de ameaça

Dolev-Yao. O canal público `c` é o relay e toda a rede: o adversário lê, descarta, reordena, repete e forja qualquer quadro, e pode ser quantas casas e aparelhos próprios quiser. A pessoa é modelada por dois canais privados: o que ela lê numa tela e digita na outra (código máquina→aparelho; SAS aparelho→máquina). Ela digita só o que a tela à sua frente mostra.

Nas consultas de admissão (`admission*.pv`) o relay é honesto, porque a propriedade é sobre o que o relay deixa entrar; um relay desonesto deixa entrar qualquer um, e aí a porta é a casa, provada em `session.pv` com o relay como adversário.

## O que cada consulta prova

### `pairing.pv`

| Consulta | Propriedade |
|---|---|
| `weaksecret S` | Os 6 dígitos secretos do código não admitem ataque de dicionário offline: nada do que passa no fio permite testar um palpite de `S` (spec 3.2: `S` só entra no `houseConfirm`). O palpite online fica limitado a uma tentativa por código (3.4 passo 9), o que dá os 10^-6 da G2. |
| `HouseRegisters ==> DeviceShowsSas` (injetiva) | **G1.** A casa só grava no registro um aparelho cuja tela mostrou o SAS daquela mesma sessão (mesmas chaves, mesmo `TH6`). O adversário tem o poder de buscar offline um nome declarado que acerte qualquer SAS-alvo (ver abstrações); mesmo assim não pareia o aparelho dele. |
| `DevicePaired ==> HouseConfirms` (injetiva) e `DevicePaired ==> hH = pk(skH)` | **G2.** O aparelho só fica com uma casa que, de posse de `S`, confirmou esta sessão; e essa casa é a máquina real. |
| `HousePaired ==> DevicePaired` (injetiva) | Acordo mútuo no fim: a casa chega a `feito` só com o aparelho que concluiu a mesma sessão. |
| `DevicePairKeys/HousePairKeys && attacker(k)` | Sigilo de `k_d2h` e `k_h2d` da sessão que nasce do pareamento, dos dois lados. |
| `attacker(pairSecretD2H)`, `attacker(pairSecretH2D)` | Sigilo do conteúdo repassado nessa sessão diante do relay. |
| `event(HousePaired)`, `event(DeviceGotReply)` | Sanidade: esperado `false` (alcançável). Mostra que o caminho honesto vai até o fim; sem isso as provas acima poderiam ser vazias. |

### `session.pv`

| Consulta | Propriedade |
|---|---|
| `DeviceEstablished ==> HouseEstablished` (injetiva) e `==> kH = pk(skH)` | O aparelho autentica a casa presa: quem abriu o `HS_DONE` fez a mesma sessão (`TH5`) com a casa real. |
| `HouseEstablished ==> DeviceSentHS3 \|\| Stolen` (injetiva) | A casa autentica o aparelho: só manda `HS_DONE` a quem tem a `K_D` do registro, naquela sessão, salvo se a chave é a roubada. |
| `event(HouseEstablished(…, pk(skDrev), …, PH1))` | **Revogação.** Depois de revogado, o aparelho roubado não abre sessão, faça o adversário o que quiser com as chaves dele (`K_D` incluída). |
| `DeviceSessKeys && attacker(k)`, `attacker(sessSecretD2H)`, `attacker(hcontent(pk(skDh)))` | Sigilo das chaves de sessão e do conteúdo nos dois sentidos diante do relay. |
| `attacker(pk(skDh))`, `attacker(deviceId)` | A identidade do aparelho não chega ao relay (4.2 regra 4). |
| três `event(...)` | Sanidade (esperado `false`): sessão honesta na fase 1, conteúdo entregue, e o roubado ainda entra na fase 0 (antes da revogação). |

### `admission.pv` e `admission-tls.pv`

| Consulta | Propriedade |
|---|---|
| `RelayAdmits ==> HouseIssued` (casas A e B) | Só bilhete que a casa emitiu abre rota. |
| `RelayAdmits ==> DeviceProves \|\| Stolen` (injetiva) | O bilhete não é ao portador: cada admissão corresponde a uma prova de posse de `K_A` sobre aquele `n_R` fresco. |
| `event(RelayAdmits(hidA, tidRevA, …, PH1))` | **Revogação por `H_DENY`**: o bilhete do aparelho revogado da casa A não abre rota depois. |
| `event(RelayAdmits(hidB, _, pk(skArevB), …, PH1))` | **Troca de `K_T`**: o bilhete antigo do aparelho da casa B não abre rota depois. |
| dois `event(...)` | Sanidade (esperado `false`): bilhetes novos de B e vivos de A entram na fase 1. |

## Abstrações

- **Segredo fraco.** `S` (6 dígitos) é um nome privado livre testado com `weaksecret`, o tratamento de ataque de dicionário offline do ProVerif. Um único `S` para todos os bilhetes é conservador: todo material que poderia testar um palpite fica junto no mesmo valor. A parte pública `R` (9 dígitos) é dada ao adversário: o relay a recupera de `rv` por força bruta (3.2).
- **SAS curto.** No modelo simbólico um hash não colide, então um SAS ideal tornaria o compromisso inútil. Para não esconder isso, o adversário recebe a busca offline que 20 bits permitem: sabendo `Z` e `TH3` antes de fixar o `DeviceHello`, ele acha um nome declarado cujo SAS acerta qualquer alvo (`coll` na biblioteca, escrito como segunda regra da comparação da casa, `sasMatch`, para a saturação terminar). É o compromisso do `P1` que o obriga a fixar o nome antes de conhecer `e_H`; o mutante `pairing-sem-compromisso.pv` mostra o ataque quando a casa não confere. A busca só está modelada no campo `name` (o último que o adversário escolhe na perna da casa); a probabilidade de 4 295 / 2^32 por cerimônia da G1 é argumento computacional, fora do modelo.
- **Assinatura** ECDSA determinística no modelo, mas entrega mensagem e chave pública (recuperação de chave do ECDSA). O furo F-1 (reassinar até o SAS casar) não aparece porque nenhuma assinatura entra no `TH4`; o modelo não prova a aleatorização.
- **Separação de chaves por rótulo** (C-2.1): o adversário ganha assinaturas da `K_H` sobre qualquer coisa com os rótulos dos outros protocolos (`house-hs` em `pairing.pv`; `house-pair` e `key-cert` em `session.pv`).
- **Pareamento e sessão em modelos separados.** `session.pv` parte do registro já gravado (o que `pairing.pv` prova). A `K_D` só assina `device-pair` uma vez, no próprio pareamento, antes de existir no registro; o modo (`0x01`/`0x02`) e os rótulos separam os transcritos.
- **Revogação por fases.** A fase 0 é antes da revogação, a fase 1 depois; um handshake em curso na troca de fase morre, como na 4.2 regra 6. Um aparelho revogado só, com as chaves do adversário desde o início (o pior caso). A lista de negação tem uma entrada.
- **Tempo** fora: validade de bilhete e de certificado, `CLOCK_SKEW`, prazos e contadores (`PAIR_TTL`, `PAIR_SAS_TRIES`, `PAIR_LOCKOUT`, limites de taxa) não estão no modelo. Todo bilhete e certificado vale enquanto o modelo roda.
- **Uma versão e uma suíte**; o caminho do QR, o `key-rotate` da `K_H`, a renovação de bilhete e a prova de presença (WebAuthn) ficam fora. A camada de registro está reduzida a um ou dois registros por sentido, com a AAD da 4.5.
- **Encodagem** por tuplas injetivas, como o layout binário com tamanho fixo e `lp8`/`lp16` (2.1).

## Fora do modelo

- Negação de serviço (inundar o relay, queimar bilhete de pareamento acertando `rv`, banir a casa).
- Canais laterais de tempo e de tamanho (a recusa uniforme em `FAIL_DELAY`, o enchimento da 2.4).
- Probabilidades (os 10^-6 da G1 e da G2 por cerimônia) e as quantidades (`PAIR_LOCKOUT`, tetos).
- Engenharia social contra a pessoa (alguém dita o SAS: E-14), XSS no PWA, o disco da máquina.
- Correção do TLS, do `crypto.subtle` e da validação de pontos (4.4), assumidos.

## Como rodar

ProVerif 2.05 (binário oficial para Windows, sem instalar: `proverifbin2.05.tar.gz` de https://bblanche.gitlabpages.inria.fr/proverif/, extraído numa pasta qualquer). Desta pasta:

```
proverif -lib tether-remote pairing.pv
proverif -lib tether-remote pairing-sem-compromisso.pv
proverif -lib tether-remote pairing-tela-vista.pv
proverif -lib tether-remote session.pv
proverif -lib tether-remote admission.pv
proverif -lib tether-remote admission-tls.pv
```

Cada linha `RESULT … is true.` é uma propriedade provada; `is false.` vem com o rastro do ataque. Nas consultas de sanidade, `false` é o esperado. Os dois arquivos de ataque esperado rodam com um bilhete e um aparelho e `set preciseActions = true`, para o ProVerif reconstruir o rastro; os demais, com sessões ilimitadas. Tempo nesta máquina: de 20 s (`admission-tls`) a 15 min (`session`).

## Divergências entre spec e código

Nenhuma muda o que o modelo prova. O modelo segue o código em todas.

1. **O aparelho não confere `sig_T`** do bilhete que chega no `PAIR_DONE`: confere só `houseId` e `pub_A` (código `DevicePairing.#onRecord`; é a 11 Q15, que corrige a 3.4 passo 13).
2. **Estado `pendente` do bilhete de pareamento não existe no código:** `HousePairing` vai de `open` direto a `revealed` ao receber o `P1` (3.2 lista `aberto → pendente → revelado`). Sem efeito: nada acontece entre os dois.
3. **`PAIR_LOCKOUT` conta menos que a E-16 diz:** a spec conta toda falha depois do `P3` decifrado; o código conta só quando a pessoa entrou no laço (um SAS digitado errado, ou SAS certo sem `PAIR_ACK`). Uma janela de SAS que vence sem nada digitado não conta. É limite de taxa, fora do modelo.
4. **Nada marca o aparelho expirado no registro.** A 5.5 diz que aparelho sem sessão por `ADMIT_TTL` é marcado expirado e a 4.2 regra 6 manda a casa recusá-lo; no código `House.#lookup` (`src/remoted/house.ts`) responde `expired: false` sempre, e não achei em `extensions/remote/` quem tire o aparelho de `active` por inatividade. O que corta o aparelho parado é só o vencimento do bilhete no relay honesto; com o relay adversário, um aparelho parado há mais de 30 dias que guardou as chaves ainda abre sessão na casa. O modelo não tem tempo, então isto não aparece nas consultas.
5. **Troca de `K_T` (E-6):** o código (`extensions/remote/daemon/service.ts`, `#denyFull`) revoga todos os aparelhos, grava só a `K_T` nova e reinicia o portal, que se apresenta ao relay com um certificado só. É o que `admission*.pv` modela na casa B. A 6.3 (rotina) mantém até duas `K_T`; o modelo usa uma (`nT = 1`).

## Achado do modelo

`admission.pv` acha ataque às duas revogações no relay (consultas de `H_DENY` e de troca de `K_T`) quando a perna casa↔relay é só o que o protocolo assina; `admission-tls.pv` prova as mesmas consultas com essa perna dentro do WSS com o relay real. A causa está na spec (5.1) e no código (`relayAuthBody`): **`sig_R` cobre `aud`, `houseId`, `r`, `c` e `ts`, mas não os `KeyCert_T` do `H_AUTH`, e o `H_DENY` não tem autenticação própria.** Quem está no caminho entre o portal e o relay, já depois do TLS (um proxy que termina o TLS na frente do relay, por exemplo), troca o certificado da `K_T` nova pelo da `K_T` velha (ainda dentro dos 90 dias) e o bilhete roubado volta a entrar; ou troca o `ticketId` negado. Rastro e leitura em [RESULTADO.md](./RESULTADO.md). Mesmo assim o aparelho revogado não abre sessão: a casa o recusa no handshake (`session.pv`). O que se perde é a barreira do relay (F-8: o revogado volta a saber se a máquina está ligada, e ocupa rotas).
