# Termos de uso do relay da Keep (rascunho)

> RASCUNHO para o dono do produto criticar. Não é parecer jurídico. Nada aqui vale até um advogado revisar e o Guga aprovar. As perguntas que só ele ou um advogado respondem estão no fim.
>
> Corresponde ao texto de aceite do app, versão 1 (`KEEP_TERMS` em `extensions/remote/rules.ts`).

## 1. O que é o serviço

O relay da Keep é uma ponte na internet. O tether do seu computador (a "casa") e o seu celular ou navegador (o "aparelho") se ligam a ele. Ele passa as mensagens de um lado para o outro. Fica em `relay.tether.keepcoding.app`. O app web que o aparelho abre fica em `app.tether.keepcoding.app`.

A Regência remota vem desligada. Você liga quando quiser, pela tela de acesso remoto, e só depois de aceitar estes termos.

## 2. O que você precisa saber antes de aceitar

- O relay não lê o que passa por ele. As mensagens são cifradas de ponta a ponta entre o seu tether e o seu aparelho.
- O relay vê o seu endereço IP, os horários das conexões e das mensagens e o tamanho de cada mensagem. Também sabe quais casas estão online e quantos aparelhos cada uma tem ligados.
- A Keep publica o app web que roda no seu aparelho. Esse app faz parte da confiança: se ele fosse adulterado, o conteúdo poderia ser lido no aparelho. Por isso você confia na Keep, que hospeda o relay e o app web.
- Quem hospeda um relay pode derrubá-lo, atrasar ou recusar conexões. Não consegue ler nem inventar mensagens.

Se você prefere não confiar na Keep, use "Relay próprio" e hospede o seu. Nesse caso estes termos não valem.

## 3. O que você pode fazer

Usar o serviço para controlar o seu próprio tether, de aparelhos que você mesmo pareou.

## 4. O que você não pode fazer

- Tentar derrubar o relay, enchê-lo de conexões falsas ou contornar os limites dele.
- Tentar ler ou alterar o que é de outra pessoa, ou usar a casa de outra pessoa sem a permissão dela.
- Usar o serviço para algo ilegal.
- Revender ou repassar o acesso ao relay a terceiros.

## 5. Limites e suspensão

O relay tem limites de uso (conexões por endereço, mensagens por segundo, pareamentos por hora e outros). Passar deles gera recusa. Passar de repente e repetidamente gera banimento automático da casa: o primeiro dura 1 minuto e pode dobrar até 1 hora. A Keep também pode banir uma casa à mão. Como funciona, quem decide e como contestar está em `retencao-e-banimento.md`.

Uma casa banida aparece como casa offline. O relay não manda aviso de banimento.

## 6. Sem garantia de funcionamento

O serviço é oferecido como está. Pode ficar fora do ar, ser reiniciado (as conexões caem e voltam sozinhas) ou ser desligado. Quando o relay da Keep fica indisponível, a remota não liga por ele e o app avisa. O seu tether continua funcionando no computador.

[LACUNA: a Keep dá alguma meta de disponibilidade? O rascunho assume que não.]

## 7. Mudança de texto

Quando estes termos mudam, a versão sobe. Quem aceitou uma versão antiga vê o texto novo e é pedido que aceite de novo. Enquanto isso a remota segue ligada. O app guarda no seu computador qual versão você aceitou e quando.

## 8. Fim

Você sai quando quiser: desligue a remota ou troque para outro relay. Ao trocar de relay, os aparelhos pareados deixam de entrar e você pareia cada um de novo.

A Keep pode encerrar o serviço. [LACUNA: com que aviso prévio?]

## 9. Seus dados

Veja `politica-de-privacidade.md`.

## 10. Lei e foro

[LACUNA: lei brasileira e foro a definir com advogado.]

## Perguntas para o Guga ou para o advogado

1. A Keep é uma empresa (qual razão social e CNPJ) ou uma pessoa? Quem assina estes termos?
2. O serviço será gratuito? Haverá plano pago? Os termos mudam se houver cobrança.
3. Aceita-se uso por empresas (vários usuários, vários computadores) ou só uso pessoal?
4. Qual a limitação de responsabilidade aceitável? Isso é cláusula para advogado.
5. Existe idade mínima? O rascunho não diz nada.
6. Meta de disponibilidade e aviso prévio para encerrar o serviço.
7. Lei aplicável e foro.
8. A cláusula 4 "revender" é desejada ou excessiva?
