# Textos legais do relay público da Keep (rascunho)

> RASCUNHO para o Guga criticar com o sistema na mão. Não é parecer jurídico. Nada daqui deve ser publicado antes de revisão de advogado e aprovação do dono do produto.

## O que é cada arquivo

- `termos-de-uso.md`: o que o serviço é, o que a pessoa pode e não pode, limites, suspensão, fim.
- `politica-de-privacidade.md`: que dados o relay trata, para quê, base legal provável (LGPD, a confirmar), retenção, com quem se compartilha, direitos, contato.
- `retencao-e-banimento.md`: o que se guarda e por quanto tempo, como o banimento funciona, quem decide, como contestar.

## Versão do aceite a que correspondem

Versão 1 do `KEEP_TERMS` (`extensions/remote/rules.ts`). O texto que o app mostra hoje:

> O relay não lê o que passa por ele: tudo vai cifrado de ponta a ponta. Ele vê o seu endereço IP, os horários e os tamanhos das mensagens. Quem publica o app web que você abre no aparelho faz parte da confiança.

Regra do app: texto que muda ganha versão maior, e quem aceitou uma antiga é convidado a aceitar de novo. Se estes textos virarem o aceite de verdade, a versão sobe para 2 e o app precisa de um jeito de mostrar ou ligar a eles. Hoje o aceite é só a frase acima.

## Diferenças encontradas entre estes textos e o aceite do app

1. O aceite não diz que o relay vê quais casas estão online e quantos aparelhos cada uma tem ligados. Os rascunhos dizem (o guia de hospedagem confirma).
2. O aceite não diz quem é "quem publica o app web". Os rascunhos dizem que é a Keep. Só vale se o app web de fato for publicado pela Keep em `app.tether.keepcoding.app`.
3. O aceite não fala de logs, retenção, banimento nem limites. Os rascunhos falam.
4. O aceite diz "ele vê o seu endereço IP". Os rascunhos dizem que o IP vive só na memória e fora do log. Mas o `relay.stats` grava o bloco `/24` ou `/48` com mais recusas. A decisão do Guga ("7 dias, sem IP") e o código divergem de leve aí.
5. O aceite não menciona que o serviço pode ficar indisponível. O app já tem a frase `KEEP_DOWN` para isso, e `KEEP_RELAY.available` está `false` até a publicação.
6. O aceite é gravado só no computador da pessoa (auditoria `remote.accept`, `v:<versão>`). O relay não sabe quem aceitou. Os rascunhos dizem isso na política de privacidade.

## Lista única de lacunas e perguntas

Quem decide: Guga (G) ou advogado (A).

1. Razão social, CNPJ e endereço da Keep como controladora e quem assina os termos. (G)
2. Serviço gratuito ou pago; uso pessoal ou também empresarial. (G)
3. Limitação de responsabilidade, lei aplicável e foro. (A)
4. Meta de disponibilidade e aviso prévio para encerrar o serviço. (G)
5. Idade mínima e menores de idade. (A)
6. Bases legais da LGPD (execução de contrato e legítimo interesse) e se precisa de relatório de impacto. (A)
7. Encarregado (DPO) e canal de contato para direitos do titular e contestação de banimento. (G)
8. Resposta padrão a pedido de acesso ou eliminação, já que o relay não liga dados a pessoas. (A)
9. O bloco `/24` ou `/48` em `refusedTop` pode ficar 7 dias em log? (G e A)
10. Provedor do VPS, país, transferência internacional. (G)
11. O proxy da frente guarda log de acesso com IP? Por quanto tempo? Fica dentro dos 7 dias? (G)
12. Marco Civil da Internet exige guardar registros de acesso por mais tempo para este caso? (A)
13. Quem decide um banimento do operador e com qual critério por escrito; prazo máximo de um prefixo de IP na lista. (G)
14. Prazo de resposta de uma contestação; o tether mostra à pessoa o identificador da casa? (G, conferir no sistema)
15. Vale mudar o relay para avisar a pessoa de um banimento (hoje a casa só parece offline)? (G)
16. Como o aceite versão 2 aponta para estes textos: link na tela de aparelhos, texto mais longo ou ambos? (G)
17. Pendências técnicas ligadas à abertura a terceiros, vindas do guia de hospedagem: modelo formal do protocolo (E-17, obrigatória pela decisão do Guga) e manifesto de release assinado do app web. (G)
