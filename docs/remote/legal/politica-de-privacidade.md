# Política de privacidade do relay da Keep (rascunho)

> RASCUNHO para o dono do produto criticar. Não é parecer jurídico. A base legal e os prazos abaixo são hipóteses a confirmar com advogado. As perguntas que só o Guga ou um advogado respondem estão no fim.
>
> Corresponde ao texto de aceite do app, versão 1.

## 1. Quem é o responsável

[LACUNA: razão social, CNPJ e endereço da Keep como controladora.]

## 2. O que o relay trata

O relay guarda tudo na memória do processo e nada em disco. Se ele reinicia, esquece. O que ele enxerga e o que escreve:

| Dado | Quando | Onde fica |
|---|---|---|
| Endereço IP de casas e aparelhos | Ao conectar | Só na memória, enquanto a conexão e os contadores de limite precisam dele. Não vai para o log. |
| Horários das conexões e das mensagens | Sempre | Memória. No log só como horário de cada evento agregado. |
| Tamanho de cada mensagem | Sempre | Memória, para os limites. |
| Identificador da casa (64 dígitos hexadecimais) | Ao conectar | Memória. Não vai para o log. |
| Quais casas estão online e quantos aparelhos cada uma tem | Sempre | Memória. |
| Registro de banimento da casa | Quando há banimento | Memória, até 24 h depois do fim do banimento (automático). Lista do operador: arquivo do operador. |
| Bloco de rede com mais recusas (`/24` IPv4 ou `/48` IPv6) | A cada 60 s, na linha `relay.stats` | Log em stdout. Veja o ponto 7. |
| Contadores agregados (conexões, casas, violações, memória) | A cada 60 s | Log em stdout. |

O conteúdo das mensagens não é tratado pela Keep: o relay só vê quadros cifrados que ele não consegue abrir.

O seu tether guarda no seu computador qual versão destes termos você aceitou e quando. Isso não vai para o relay.

## 3. Para quê

- Passar as mensagens entre a casa e o aparelho.
- Proteger o serviço: limites por IP, banimento, achar a origem de um ataque.
- Manter o serviço funcionando (contadores de capacidade).

A Keep não usa esses dados para publicidade, perfil de uso ou venda.

## 4. Base legal (LGPD), provável, a confirmar

Hipóteses que um advogado precisa confirmar:

- Execução de contrato (art. 7, V), para passar as mensagens, já que você aceita os termos para usar o serviço.
- Legítimo interesse (art. 7, IX), para a segurança do serviço (limites, banimento, achar ataque), com teste de proporcionalidade a escrever.

O IP é dado pessoal. Os horários e tamanhos, ligados a um IP, também podem ser.

## 5. Por quanto tempo

- Memória do relay: enquanto a conexão existe, mais os prazos dos contadores (de minutos até 24 h no caso da memória de banimento).
- Logs em stdout do contêiner: 7 dias, sem IP e sem identificador de casa.

Detalhes em `retencao-e-banimento.md`.

## 6. Com quem se compartilha

O rascunho assume: com ninguém. O relay não manda dados a terceiros.

Pontos a confirmar:
- O VPS fica em qual provedor? Ele é operador de dados da Keep e vê o tráfego da máquina.
- O provedor do VPS e o proxy da frente (Caddy ou nginx) também veem o IP. [LACUNA: o proxy guarda log de acesso? O guia de hospedagem não cobre isso, e o log do proxy pode guardar IP.]
- Se a Keep pretende fornecer dados a autoridade mediante ordem judicial, o que ela consegue entregar (muito pouco: IP e horários, não conteúdo).

## 7. O que não ficou claro e precisa de decisão

A decisão do Guga foi "logs sem IP". O relay cumpre isso para IP exato. Mas a linha `relay.stats` escreve o bloco de rede com mais recusas (`/24` IPv4 ou `/48` IPv6, com contagem). Um `/24` não identifica uma pessoa sozinho, mas um `/48` IPv6 pode ser de uma assinante só. [LACUNA: aceitar isso no log por 7 dias, encurtar o prazo desse campo ou cortá-lo.]

## 8. Seus direitos

Pela LGPD você pode pedir: confirmação de que tratamos dados seus, acesso, correção, eliminação, informação sobre compartilhamento e revogação do consentimento (quando houver).

Na prática, o relay não consegue ligar um IP ou uma casa a uma pessoa pelos logs, porque não os grava. Para atender um pedido, a Keep precisaria que você informasse o identificador da casa. [LACUNA: o que a Keep responde a quem pede os seus dados, se não tem como achá-los? Escrever a resposta padrão.]

## 9. Contato

[LACUNA: e-mail do encarregado (DPO) ou canal de contato da Keep para direitos do titular e para contestar banimento.]

## 10. Segurança

Cifra de ponta a ponta entre casa e aparelho, só `wss://` na internet, limites contra abuso, relay sem disco. Resíduos conhecidos que a Keep não esconde: ritmo e tamanho das mensagens (quem observa a rede pode inferir atividade sem ler nada) e o número de aparelhos de cada casa.

Pendências de segurança antes de abrir a terceiros, segundo o guia de hospedagem: modelo formal do protocolo e manifesto de release assinado do app web.

## 11. Mudanças

Quando esta política mudar de forma que importe, a versão do aceite sobe e o app pede o aceite de novo.

## Perguntas para o Guga ou para o advogado

1. Quem é o controlador (razão social, CNPJ)? Há encarregado (DPO) nomeado?
2. As bases legais do ponto 4 servem? É preciso um relatório de impacto (RIPD)?
3. O bloco `/24` ou `/48` no log em stdout por 7 dias é aceitável?
4. Qual provedor de VPS, em qual país? Há transferência internacional de dados?
5. O proxy da frente (Caddy ou nginx) guarda log de acesso com IP? Qual prazo?
6. Qual a resposta padrão a pedido de acesso ou eliminação de dados?
7. Menores de idade: o serviço os admite?
8. Há backup de máquina do VPS que capture logs além dos 7 dias?
