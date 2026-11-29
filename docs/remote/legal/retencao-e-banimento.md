# Retenção e banimento no relay da Keep (rascunho)

> RASCUNHO para o dono do produto criticar. Não é parecer jurídico. Os fatos vêm de `remote/relay/SELF-HOST.md` e das decisões do Guga; o que é decisão ainda aberta está marcado como LACUNA. As perguntas que só ele ou um advogado respondem estão no fim.
>
> Corresponde ao texto de aceite do app, versão 1.

## 1. O que se guarda e por quanto tempo

O relay não grava nada em disco. O que existe:

| O quê | Onde | Por quanto tempo |
|---|---|---|
| IP, identificador da casa, bilhetes, provas | Memória do processo | Enquanto a conexão existe e os contadores precisam. Reiniciar o relay apaga tudo. |
| Contadores por IP (taxa, pareamentos que falharam) | Memória | Janelas de 1 a 60 minutos. A tabela guarda até 20 000 IPs e esquece o mais antigo. |
| Contas de casa (o que cada casa usou) | Memória | 1 hora sem uso, até 20 000. |
| Banimento automático | Memória | O banimento dura de 1 minuto a 1 hora. O relay lembra dele por mais 24 horas, só para o próximo ser mais longo. Guarda até 10 000 registros. |
| Banimento do operador | Arquivo de texto do operador | Até o operador tirar da lista. |
| Prefixos de IP recusados | Arquivo de texto do operador | Até o operador tirar da lista. |
| Logs | stdout do contêiner, uma linha JSON por evento | 7 dias (decisão do Guga), com rotação configurada. |

O que os logs trazem: horário de cada evento, tipo, contagens agregadas por segundo, contadores do processo a cada minuto e os 5 blocos de rede (`/24` IPv4 ou `/48` IPv6) com mais recusas.

O que os logs nunca trazem: endereço IP exato, identificador de casa, bilhete, prova, conteúdo.

[LACUNA: ver a pergunta 2 sobre o bloco de rede em `refusedTop`.]

O que fica fora do relay: o proxy da frente e o provedor do VPS. [LACUNA: o log de acesso do proxy ainda não está definido.]

## 2. Banimento automático

Funciona sozinho, sem pessoa decidindo.

- A casa é banida pelo identificador dela, não pelo IP.
- Só conta contra a casa o que a própria casa escreve (exceder limites de taxa, quadros de revogação e de controle, segurar o buffer sem ler).
- O excesso no sentido aparelho para casa é do aparelho, não da casa. Assim um aparelho roubado não consegue banir a casa.
- Excessos com menos de 1 segundo entre si contam como uma violação.
- 5 violações em 10 minutos banem.
- Primeiro banimento: 1 minuto. Cada novo banimento dentro de 24 h após o fim do anterior dobra a duração, até 1 hora.
- Reconectar não zera.
- Uma casa banida aparece como casa offline, sem mensagem de banimento.

## 3. Banimento do operador

Uma lista de identificadores de casa (e uma de prefixos de IP) que o operador edita e recarrega.

- Quem decide hoje: o operador do relay da Keep. [LACUNA: quem é essa pessoa ou equipe? Qual o critério por escrito?]
- O relay não escreve o identificador de casa no log e não há ferramenta no pacote que o liste. O identificador precisa vir de fora, em geral da própria pessoa dona da casa. Isso quer dizer que, para banir uma casa à mão, a Keep precisa ter recebido esse identificador de alguém.
- Banir por prefixo de IP atinge todo mundo daquele bloco. Em CGNAT móvel um `/24` pode ser de milhares de pessoas honestas. Regra do guia: usar o bloco mais estreito que pega o ataque e tirar da lista quando ele passar. [LACUNA: prazo máximo de um prefixo na lista.]

## 4. Quando a Keep pode banir

Proposta (a confirmar): abuso técnico do serviço (flood, tentativa de adivinhar código de pareamento, casas falsas em massa), uso para ilegalidade comprovada ou ordem de autoridade. Nunca por causa do conteúdo das mensagens, que o relay não vê.

## 5. Como contestar

Hoje não existe canal. Proposta:

1. A pessoa escreve ao canal de contato [LACUNA: e-mail ou formulário].
2. Informa o que viu (a casa aparece offline) e, se puder, o identificador da casa. Ela o acha no próprio tether. [LACUNA: o tether mostra esse identificador à pessoa? Conferir antes de prometer.]
3. A Keep responde em [LACUNA: prazo] dizendo se há banimento, por que e até quando.
4. Banimento automático acaba sozinho em até 1 hora. Não precisa contestar, mas a pessoa pode pedir para investigar se se repete.
5. Banimento do operador sai da lista se a Keep concordar, e vale na próxima recarga.

Limite honesto: como o relay não guarda quem é quem, a Keep só consegue ligar uma queixa a um banimento pelo identificador da casa ou pelo bloco de rede.

## 6. Mudança de política

Se estas regras mudarem de modo que afete a pessoa, a versão do aceite sobe e o app pede o aceite de novo.

## Perguntas para o Guga ou para o advogado

1. Quem decide um banimento do operador? Uma pessoa, duas?
2. O bloco `/24` ou `/48` em `refusedTop` pode ficar 7 dias no log? Ou o log de 7 dias não deve ter nem isso?
3. Qual o critério por escrito para banir, e qual o prazo máximo de um prefixo de IP na lista?
4. Qual o canal de contestação e o prazo de resposta?
5. Mostrar ao usuário um aviso de banimento exigiria mudar o relay (hoje a casa só parece offline). Vale mudar?
6. A retenção de 7 dias vale também para o log do proxy da frente?
7. Há obrigação legal de guardar logs de acesso por mais tempo (Marco Civil da Internet) para um serviço desse tipo? Isso contradiz os 7 dias?
