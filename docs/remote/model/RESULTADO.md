# Resultado do modelo formal (E-17)

ProVerif 2.05, binário oficial para Windows (`proverifbin2.05.tar.gz`), em 29/11, sobre os arquivos desta pasta. Comando de cada linha: `proverif -lib tether-remote <arquivo>.pv`. Abaixo, as linhas `RESULT` copiadas da saída, sem edição, com a leitura de cada uma. O que o arquivo prova e as abstrações estão no [README.md](./README.md).

Leitura das linhas: `is true` = provado para qualquer número de sessões; `is false` = há rastro de ataque (reconstruído: "A trace has been found"). Nas consultas de sanidade (`not event(...)`) o `false` é o esperado: mostra que o caminho honesto chega ao fim.

## Placar

| Arquivo | Tempo | Provadas | Ataques esperados | Sanidade | Ataque inesperado |
|---|---|---|---|---|---|
| `pairing.pv` | 178 s | 11 de 11 | — | 2 de 2 | nenhum |
| `pairing-sem-compromisso.pv` (mutante) | 52 s | — | 1 de 1 (G1) | — | — |
| `pairing-tela-vista.pv` (resíduo) | 30 s | 1 de 1 (G1) | 1 de 1 (G2) | — | — |
| `session.pv` | 875 s | 10 de 10 | — | 3 de 3 | nenhum |
| `admission-tls.pv` | 21 s | 6 de 6 | — | 2 de 2 | nenhum |
| `admission.pv` | 202 s | 4 de 6 | — | 2 de 2 | **2: as duas revogações no relay** (ver Achado) |

As quatro propriedades pedidas: (1) pareamento com o código curto e a pessoa no laço: sigilo das chaves e autenticação mútua, provadas em `pairing.pv`; (2) admissão por bilhete só de aparelho pareado, provada em `admission*.pv` (relay honesto) e, com o relay adversário, pela porta da casa em `session.pv`; (3) revogação e troca de `K_T`: provadas na casa (`session.pv`) e no relay com a perna casa↔relay sob WSS (`admission-tls.pv`); **sem o WSS, o relay deixa o bilhete velho entrar** (`admission.pv`); (4) sigilo do conteúdo diante do relay, provado em `pairing.pv` e `session.pv`.

## `pairing.pv`

```
RESULT Weak secret S is true.
RESULT inj-event(HouseRegisters(hH,kD,kA,t)) ==> inj-event(DeviceShowsSas(hH,kD,kA,t)) is true.
RESULT inj-event(DevicePaired(hH,kD,kA,t)) ==> inj-event(HouseConfirms(hH,kD,kA,t)) is true.
RESULT event(DevicePaired(hH,kD,kA,t)) ==> hH = pk(skH[]) is true.
RESULT inj-event(HousePaired(hH,kD,kA,t)) ==> inj-event(DevicePaired(hH,kD,kA,t)) is true.
RESULT not (event(DevicePairKeys(k1,k2)) && attacker(k1)) is true.
RESULT not (event(DevicePairKeys(k1,k2)) && attacker(k2)) is true.
RESULT not (event(HousePairKeys(k1,k2)) && attacker(k1)) is true.
RESULT not (event(HousePairKeys(k1,k2)) && attacker(k2)) is true.
RESULT not attacker(pairSecretD2H[]) is true.
RESULT not attacker(pairSecretH2D[]) is true.
A trace has been found.
RESULT not event(HousePaired(hH,kD,kA,t)) is false.
A trace has been found.
RESULT not event(DeviceGotReply(hH,x_2)) is false.
```

Leitura: `S` resiste a dicionário offline; G1 e G2 valem, injetivas; acordo mútuo no fim; chaves e conteúdo secretos. Tudo isso com o adversário tendo `R` em claro, assinaturas `house-hs` da `K_H` sobre qualquer coisa, e o poder de buscar offline um nome que acerte qualquer SAS-alvo.

## `pairing-sem-compromisso.pv` (mutante: a casa não confere o compromisso)

```
A trace has been found.
RESULT inj-event(HouseRegisters(hH,kD,kA,t)) ==> inj-event(DeviceShowsSas(hH,kD,kA,t)) is false.
RESULT (even event(HouseRegisters(hH,kD,kA,t)) ==> event(DeviceShowsSas(hH,kD,kA,t)) is false.)
```

Rastro (ProVerif, linhas cortadas em 260 caracteres):

```
out(c, ~M_2) with ~M_2 = R_3 at {11}
out(person_code, R_3) at {12} received at {54}
out(c, (~M_3,~M_4,~M_5,~M_6,~M_7)) with ~M_3 = tP1, ... ~M_7 = H((L_paircommit,exp(g,d_2),nD_5,(pk(skD_2),pk(skA_2),NAME))) at {67}
in(c, (tP1,V1,SUITE1,~M_1,a)) with ~M_1 = H((L_pairrv,R_3)) at {13}
out(c, (~M_8,~M_9,~M_10,~M_11)) with ~M_8 = tP2, ~M_9 = exp(g,h_2), ~M_10 = nH_4, ~M_11 = pk(skH) at {19}
in(c, (tP2,g,a_1,pk(a_2))) at {68}
out(c, (~M_12,~M_13,~M_14,~M_15)) with ~M_12 = tP3, ~M_13 = exp(g,d_2), ~M_14 = nD_5, ~M_15 = aenc(...) 
in(c, (tP3,g,a_3,aenc(kdf(~M_9,...),...,((pk(a_4),a_5,coll(~M_9,H((...tP3,g,a_3)),...
out(c, (~M_16,~M_17)) with ~M_16 = tP4, ...
event DeviceShowsSas(pk(a_2),pk(skD_2),pk(skA_2),...)
out(person_sas, sasf(exp(g,d_2),th4(...,pk(skD_2),pk(skA_2),NAME))) at {88} received at {37}
event HouseRegisters(pk(skH),pk(a_4),a_5,H((H((th4(...,pk(a_4),a_5,coll(exp(g,h_2),...,sasf(exp(g,d_2),...
```

Leitura: o intermediário manda ao aparelho um `P2` de casa falsa, recebe o `P3` do aparelho e calcula o SAS da perna do aparelho; só então monta o `P3` da perna da casa com um nome declarado achado por `coll` para aquele SAS. A pessoa digita na máquina o SAS que o aparelho dela mostra, e a casa grava o aparelho do adversário (`pk(a_4)`). É o ataque C-1 que o compromisso fecha; o modelo o vê assim que a conferência sai.

## `pairing-tela-vista.pv` (resíduo: quem vê a tela da máquina conhece `S`)

```
RESULT inj-event(HouseRegisters(hH,kD,kA,t)) ==> inj-event(DeviceShowsSas(hH,kD,kA,t)) is true.
A trace has been found.
RESULT event(DevicePaired(hH,kD,kA,t)) ==> hH = pk(skH[]) is false.
```

Leitura: como a 3.1 declara, com `S` visto o aparelho da pessoa pareia numa casa falsa (G2 cai: o rastro é o adversário fazendo papel de casa com a própria chave e calculando o `houseConfirm`), e G1 continua de pé (o adversário não entra na casa real). Rodado com um bilhete e um aparelho, para o rastro sair.

## `session.pv`

```
RESULT inj-event(DeviceEstablished(kH,kD,t)) ==> inj-event(HouseEstablished(kH,kD,t,ph_2)) is true.
RESULT event(DeviceEstablished(kH,kD,t)) ==> kH = pk(skH[]) is true.
RESULT inj-event(HouseEstablished(kH,kD,t,ph_2)) ==> inj-event(DeviceSentHS3(kH,kD,t)) || event(Stolen(kD)) is true.
RESULT not event(HouseEstablished(pk(skH[]),pk(skDrev[]),t,PH1)) is true.
RESULT not (event(DeviceSessKeys(k1,k2)) && attacker_p1(k1)) is true.
RESULT not (event(DeviceSessKeys(k1,k2)) && attacker_p1(k2)) is true.
RESULT not attacker_p1(sessSecretD2H[]) is true.
RESULT not attacker_p1(hcontent(pk(skDh[]))) is true.
RESULT not attacker_p1(pk(skDh[])) is true.
RESULT not attacker_p1(H((L_deviceid,pk(skDh[])))) is true.
A trace has been found.
RESULT not event(HouseEstablished(pk(skH[]),pk(skDh[]),t,PH1)) is false.
A trace has been found.
RESULT not event(DeviceGotReply(pk(skH[]),x_5)) is false.
A trace has been found.
RESULT not event(HouseEstablished(pk(skH[]),pk(skDrev[]),t,PH0)) is false.
```

Leitura: autenticação mútua injetiva casa↔aparelho no handshake de sessão, com o relay adversário e assinaturas da `K_H` sobre qualquer coisa nos rótulos `house-pair` e `key-cert`; depois da revogação o aparelho roubado não abre sessão, embora o adversário tenha a `K_D` dele; chaves, conteúdo (nos dois sentidos) e identidade do aparelho (`pub_D`, `deviceId`) secretos. `attacker_p1` é o conhecimento do adversário ao fim da última fase, que inclui o da fase 0. A sanidade mostra a sessão honesta na fase 1 e o roubado ainda entrando na fase 0, antes da revogação.

## `admission-tls.pv` (perna casa↔relay dentro do WSS)

```
RESULT event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,ph_10)) ==> event(HouseIssued(H((L_houseid,pk(skHA[]))),tid_20,kA,ph2)) is true.
RESULT event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,ph_10)) ==> event(HouseIssued(H((L_houseid,pk(skHB[]))),tid_20,kA,ph2)) is true.
RESULT inj-event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,ph_10)) ==> inj-event(DeviceProves(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10)) || event(Stolen(kA)) is true.
RESULT inj-event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,ph_10)) ==> inj-event(DeviceProves(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10)) || event(Stolen(kA)) is true.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHA[]))),tidRevA[],pk(skArevA[]),nR_10,PH1)) is true.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,pk(skArevB[]),nR_10,PH1)) is true.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,PH1)) is false.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,PH1)) is false.
```

Leitura: só bilhete emitido pela casa entra; a prova de posse é fresca e injetiva; depois da revogação por `H_DENY` (casa A) e da troca de `K_T` (casa B) o aparelho roubado não entra, mesmo com todo `key-cert` já emitido em claro, o da `K_T` velha incluído.

## `admission.pv` (perna casa↔relay só com o que o protocolo assina)

```
RESULT event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,ph_10)) ==> event(HouseIssued(H((L_houseid,pk(skHA[]))),tid_20,kA,ph2)) is true.
RESULT event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,ph_10)) ==> event(HouseIssued(H((L_houseid,pk(skHB[]))),tid_20,kA,ph2)) is true.
RESULT inj-event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,ph_10)) ==> inj-event(DeviceProves(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10)) || event(Stolen(kA)) is true.
RESULT inj-event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,ph_10)) ==> inj-event(DeviceProves(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10)) || event(Stolen(kA)) is true.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHA[]))),tidRevA[],pk(skArevA[]),nR_10,PH1)) is false.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,pk(skArevB[]),nR_10,PH1)) is false.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHB[]))),tid_20,kA,nR_10,PH1)) is false.
A trace has been found.
RESULT not event(RelayAdmits(H((L_houseid,pk(skHA[]))),tid_20,kA,nR_10,PH1)) is false.
```

### Achado: as duas revogações no relay dependem do TLS da perna da casa

**Rastro da troca de `K_T` (casa B)**, cortado em 260 caracteres:

```
out(c, (~M_10,((~M_11,~M_12,~M_13,~M_14,~M_15,~M_16),~M_17))) with ~M_10 = skArevB, ... ~M_13 = H((L_keyid,pk(skTB1))), ~M_14 = tidRevB, ...
in(c, (tRCHAL,a)) at {105}
out(c, (~M_22,~M_23,((~M_24,~M_25,~M_26),~M_27),((~M_28,~M_29,~M_30),~M_31),~M_32,~M_33)) with ~M_22 = tHAUTH, ~M_23 = pk(skHB), ...      [fase 0: o H_AUTH de B com o key-cert de K_TB1]
new r_9: bitstring creating r_15 at {297} in copy a_1
out(c, (~M_34,~M_35)) with ~M_34 = tRCHAL, ~M_35 = r_15 at {298} in copy a_1                                                            [fase 1: o relay desafia]
in(c, (tRCHAL,~M_35)) with ~M_35 = r_15 at {279}
out(c, (~M_40,~M_41,((~M_42,~M_43,~M_44),~M_45),((~M_46,~M_47,~M_48),~M_49),~M_50,~M_51)) with ~M_40 = tHAUTH, ~M_41 = pk(skHB), ...  [a casa B, já só com K_TB2, assina sig_R sobre r_15]
in(c, (tHAUTH,~M_1,((ROLE_R,~M_12,~M_26),~M_27),((ROLE_T,~M_12,~M_30),~M_31),~M_50,~M_51)) with ~M_1 = pk(skHB), ...                    [o relay recebe: sig_R novo (~M_50, ~M_51), key-cert de K_T velho (~M_30, ~M_31)]
event RelayHouseUp(H((L_houseid,pk(skHB))),pk(skTB1),PH1) at {309} in copy a_1
in(c, (tHDENY,a_2)) at {311} in copy a_1
out(c, (~M_53,~M_54)) with ~M_53 = tRHELLO, ~M_54 = nR_11 at {314} in copy a_1, a_3
in(c, (tDADMIT,~M_12,((TKT,~M_12,~M_13,~M_14,~M_15,AUD),~M_17),a_4,sign((L_relaypop,AUD,~M_12,~M_14,~M_54,a_4),~M_10))) with ... ~M_13 = H((L_keyid,pk(skTB1))), ~M_14 = tidRevB, ~M_15 = pk(skArevB),
event RelayAdmits(H((L_houseid,pk(skHB))),tidRevB,pk(skArevB),nR_11,PH1) at {323} in copy a_1, a_3 (goal)
```

**Rastro do `H_DENY` (casa A)**: o mesmo caminho até `R_AUTH_OK` (com o `key-cert` da própria `K_TA`, que continua válida), e então:

```
event RelayHouseUp(H((L_houseid,pk(skHA))),pk(skTA),PH1) at {309} in copy a_1
in(c, (tHDENY,a_2)) at {311} in copy a_1                       [o relay recebe um ticketId qualquer do adversário no lugar de tidRevA]
in(c, (tDADMIT,~M_4,((TKT,~M_4,~M_5,~M_6,~M_7,AUD),~M_9),a_4,sign((L_relaypop,AUD,~M_4,~M_6,~M_54,a_4),~M_2))) with ... ~M_6 = tidRevA, ~M_7 = pk(skArevA), ...
event RelayAdmits(H((L_houseid,pk(skHA))),tidRevA,pk(skArevA),nR_11,PH1) at {323} in copy a_1, a_3 (goal)
```

**Leitura: defeito do protocolo, não do modelo, mas só explorável depois do TLS.**

- `sig_R = Sign(K_R, LBL("relay-auth") ‖ lp8(aud) ‖ houseId ‖ r ‖ c ‖ u64(ts))` (spec 5.1; código `relayAuthBody` em `src/remote/keys.ts`, chamado por `buildHouseAuth` e `verifyHouseAuth` em `src/remote/admission.ts`) **não cobre os `KeyCert_T` nem o `KeyCert_R` do `H_AUTH`**. Cada certificado vale sozinho, assinado pela `K_H`, até o seu `notAfter` (90 dias para `K_T`). Quem está no caminho troca o certificado da `K_T` nova pelo da velha, que viu antes, e o relay registra a velha: o bilhete do aparelho revogado volta a entrar.
- `H_DENY` (e `H_PAIR_LISTEN`, `H_PAIR_CANCEL`, `ROUTE_*`) não tem autenticação própria: vale por estar no socket que fez o `H_AUTH`. Quem está no caminho troca ou descarta a entrada.
- Com o WSS fim a fim entre o portal e o relay real, nada disso é possível (`admission-tls.pv`, tudo `true`). O caminho realista é **um proxy que termina o TLS na frente do relay** (CDN, balanceador, um Traefik em outra máquina) e fala com o relay em claro ou é ele mesmo hostil; ou o TLS da casa aceitar o certificado errado.
- O dano é limitado pela porta da casa: o aparelho revogado continua sem abrir sessão (`session.pv`, revogação `true` com o relay adversário). Volta o que o relay existia para fechar: o revogado sabe de novo se a máquina está ligada (F-8), ocupa rotas e handshakes, e o adversário pode negar ao relay bilhetes vivos de aparelhos bons (trocar o certificado novo pelo velho também derruba os bilhetes novos).
- Conserto possível, não aplicado (fica para a regente): pôr no corpo de `relay-auth` o hash dos certificados apresentados, por exemplo `H(KeyCert_R ‖ nT ‖ KeyCert_T×nT)`, e autenticar os quadros de controle da casa depois do `H_AUTH` (ou exigir no SELF-HOST que o TLS termine no próprio relay).

## Divergências entre spec e código

Estão no [README.md](./README.md#divergências-entre-spec-e-código). Nenhuma altera estas consultas.
