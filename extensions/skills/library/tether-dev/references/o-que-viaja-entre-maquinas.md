# O que viaja entre máquinas

Leia antes de guardar qualquer dado que a pessoa perderia se formatasse o computador, e antes de mudar de lugar um dado que já existe. **Regra e presente são coisas diferentes aqui.** As seções 1 a 9 dizem como o dado deve ser guardado. Parte do que elas pedem ao núcleo ainda não existe para extensões: a seção 10 diz o quê, e o que fazer enquanto isso. Leia a 10 antes de escrever código.

## 1. A pergunta que decide
**A pessoa espera ver isto noutra máquina?** Sim: área sincronizada. Não, porque descreve esta máquina: área local. Decida dado por dado; a mesma extensão costuma ter dos dois.

| Dado | Área | Por quê |
|---|---|---|
| Um registro que a pessoa criou (tarefa, nota, cartão) | sincronizada | é trabalho dela |
| Histórico do que se fez no registro, anexos | sincronizada | faz parte dele |
| Preferência da pessoa | configuração (`contributes.settings`) | já viaja; não crie arquivo |
| pid, porta, janela aberta, log técnico | local | fala desta máquina |
| Cache, índice de busca, miniatura | local | refaz-se do que viajou |
| Chave, senha, token | local, no cofre do sistema | segredo não viaja em claro |
| Caminho absoluto | local | a pasta é outra na outra máquina |
| Lido e não lido, posição da rolagem | local | na dúvida, local: passar a viajar depois é fácil, recolher não |

## 2. O formato da pasta
Cada extensão tem uma pasta só dela na área sincronizada e nunca escreve fora dela. Dentro:

```
<pasta da extensão>/
  registros/
    <id da coisa>/
      registro.json              o corpo: título, estado, número, máquina onde nasceu
      partes/<id da parte>.json  o que se muda em separado (uma pergunta, um item)
      atividade/<id da máquina>.jsonl   o que só cresce, um arquivo por máquina
      anexos/<id do anexo>.<ext>        os bytes; o nome original vai no registro ou na parte
  numeros/
    <bloco>.json                 a reserva de cem números (seção 4)
```

- **Um arquivo por coisa.** Nunca uma lista única com tudo, nem um índice: a lista se monta lendo a pasta, e o índice, se fizer falta, é cache local.
- **O que duas máquinas mudam mora em arquivos diferentes.** Se é comum alguém responder uma pergunta numa máquina enquanto o título muda na outra, a pergunta é uma parte. Arquivos diferentes se juntam sem conflito.
- **Anexo não muda.** Versão nova é anexo novo, com id novo.
- **Identidade:** um id aleatório (UUID), dado uma vez. Título, número, data e nome da máquina não são identidade.
- **Id da máquina:** aleatório, criado uma vez e guardado na área local. O nome do computador não serve: dois podem ter o mesmo.

## 3. Como gravar
1. JSON em UTF-8, com recuo de dois espaços, chaves em ordem alfabética e quebra de linha no fim: o mesmo dado dá sempre os mesmos bytes. Todo `.json` leva `v`, a versão do formato; versão maior que a sua: mostre o que entende e não regrave.
2. Grave o **arquivo inteiro**: escreva num temporário ao lado, com final `.tmp`, e renomeie por cima. Igual ao que já está lá? Não grave.
3. A única exceção é a atividade: acrescente uma linha JSON completa, com quebra no fim, só no arquivo desta máquina. Cada linha leva `id`, `em` (hora UTC) e `maquina`.
4. Quem lê a atividade junta todos os arquivos, ordena por `em` e desempata por `maquina` e pela ordem da linha. A hora só ordena a leitura: relógios diferem, e ela não decide conflito. Ignora a última linha se estiver pela metade.
5. Nomes de arquivo e pasta: letras minúsculas sem acento, dígitos, `-`, `_` e `.`. Sem espaço e sem `:`; nunca dois nomes que só mudam em maiúsculas.
6. Depois de gravar, avise a sincronização de que algo mudou, uma vez por gesto da pessoa. Quando chegar mudança da outra máquina, releia só o que mudou.

## 4. Números curtos
Um `#16` escrito numa conversa tem de apontar para a mesma coisa para sempre. Por isso o número **nunca se repete entre máquinas e nunca muda depois de dado**. É um rótulo; por dentro, tudo se liga pelo id.

Cada máquina reserva **blocos de cem**: o bloco `0001` é de 1 a 100, o `0002` é de 101 a 200. A reserva é um arquivo por bloco, `numeros/0001.json`, com `{ "maquina": "<id da máquina>", "v": 1 }`.

1. **Reservar:** pegue o menor bloco sem arquivo e grave a reserva com o id desta máquina. O bloco só pode ser usado depois que o envio que leva a reserva foi aceito. Gravar o arquivo não basta.
2. **Conferir:** releia o arquivo depois de uma sincronização que terminou bem (se ela falhou, o arquivo ainda é só seu e nada prova). Tem o id desta máquina: o bloco é seu. Tem o de outra: ela chegou primeiro; volte ao passo 1 com o próximo bloco livre.
3. **Dar o número:** o próximo do bloco, gravado em `registro.json`. O último número dado fica na área local, para que apagar uma coisa não devolva o número dela.
4. **Reservar o seguinte antes do fim:** faltando vinte números, por exemplo.

- **Sem bloco e sem rede:** a coisa nasce **sem número**, funciona pelo id e aparece como "sem número ainda". Recebe um na próxima sincronização, dado pela máquina onde nasceu, para que duas não numerem a mesma coisa.
- **Sem rede, com bloco confirmado:** segue numerando dentro dele.
- **Máquina que nunca sincronizou:** numera sozinha, do 1 em diante. Quando se junta, reserva todo bloco que já usou. Bloco perdido para outra: os números já dados ficam como estão, e nenhum novo sai dele.
- **Id da máquina perdido** (computador formatado): é uma máquina nova e reserva blocos novos. O resto do bloco antigo fica sem uso; buraco na numeração é normal.

**O caso que isto não resolve:** duas máquinas que numeraram sozinhas **antes** de se juntar podem ter, cada uma, o seu `#16`. Nada se renumera. Ao procurar por um número que dá em duas coisas, mostre as duas. Se a pessoa tem esse caso, conte a ela antes de migrar.

## 5. Referências
- Para outra coisa que viaja: guarde o id, e o número só como texto de apoio.
- Para algo que não viaja (canal, painel, mesa que não está aqui): guarde o id e o nome que tinha. Sem achar o alvo, mostre o nome e "não existe nesta máquina", sem ação de abrir. Nada quebra e **a referência não se apaga**: ela ainda vale na outra máquina.
- Para um arquivo do computador: copie como anexo se a pessoa precisa dele lá. Senão, guarde o caminho na área local, ligado ao id, e mostre "não existe nesta máquina" na outra.

## 6. Conflitos
Conflito é o mesmo arquivo mudado nas duas máquinas entre uma sincronização e outra. A primeira defesa é o formato da seção 2.

- **A regra:** a pessoa vê as duas versões e escolhe. Nenhuma some sem ela saber.
- **A exceção:** a reserva de números não se pergunta. Vale a que chegou primeiro ao remoto.
- **Hoje:** vale a versão do remoto, também quando o remoto apagou o arquivo. A versão local vai para uma pasta de lixeira nesta máquina, e o relatório da sincronização ganha uma linha.
- **Hoje, também:** o git junta por linhas. Mudanças em linhas distantes do mesmo arquivo se misturam sem aviso, e o resultado pode ser um estado que ninguém escreveu. Campos que só fazem sentido juntos ficam na mesma parte; confira o que leu antes de usar.

## 7. Segredos
O repositório mora no servidor de outra empresa e guarda o passado: o que foi enviado uma vez continua no histórico depois de apagado.

- Senha, chave e token não entram no registro, na atividade nem em anexo. Guarde só o **nome** do segredo.
- Campo sensível que precisa viajar vai cifrado pelo núcleo. Máquina sem a chave mostra "cifrado" e devolve o campo intacto ao regravar. Não invente cifra sua.
- Enquanto o núcleo não cifra campos de extensões, campo sensível fica na área local.

## 8. Migrar o que já é local
O original fica intocado até a prova. Cada passo só começa com o anterior conferido.

| Passo | O que fazer | Como conferir |
|---|---|---|
| 1. Portão | veja na seção 10 se o núcleo já oferece o que falta | falta algo: faça só os passos 2 e 3, e pare |
| 2. Inventário | conte coisas, partes, linhas de atividade e anexos; liste números, caminhos absolutos, segredos e referências | a contagem está escrita e bate com o que a tela mostra |
| 3. Mapa | dê um id aleatório a cada coisa que não tem e grave "id antigo → id novo" na área local | repetir o passo dá o mesmo mapa |
| 4. Parar a escrita | nada grava no original enquanto se copia | dois retratos do original (contagem e hash) são iguais |
| 5. Copiar | escreva no formato da seção 2, com as referências trocadas pelo mapa; número e datas não mudam; o histórico vai para a atividade desta máquina | nenhum erro; o original tem o mesmo hash de antes |
| 6. Reservar | reserve todo bloco que tenha número em uso | cada número em uso cai num bloco com reserva |
| 7. Comparar | arquivo por arquivo: contagem do passo 2, anexos por hash, registros e atividade campo a campo, lidos de volta do disco | zero diferenças; uma só já para a migração |
| 8. Varrer | procure segredo e caminho absoluto na cópia, **antes** de sincronizar | nada encontrado |
| 9. Provar e enviar | faça a prova da seção 9 com uma cópia dos dados; depois, se a pessoa usa a sincronização, sincronize a casa dela | a segunda casa de teste mostra a mesma contagem e o mesmo conteúdo; cada reserva voltou com o id desta máquina (se não, seção 4) |
| 10. Trocar | a extensão passa a ler e gravar só na área nova; uma marca na área local diz que migrou | abrir de novo não migra outra vez; criar e mudar uma coisa só mexe na área nova |

- Falhou antes do passo 10: a extensão segue no original e nada se perdeu. Corrija e repita do 4.
- Leia e grave num lugar só: gravar nos dois cria duas verdades. Cada máquina migra o que é dela. Os ids aleatórios juntam tudo sem choque; os números podem colidir (seção 4).
- Apagar o original é decisão da pessoa, depois da prova.

## 9. Provar com duas casas de teste
1. Uma casa é a pasta de estado de um tether; duas no mesmo computador fazem o papel de duas máquinas. Crie, numa pasta temporária sua, duas pastas vazias (A e B) e um repositório vazio com `git init --bare`, que faz de remoto.
2. Em cada terminal de teste defina **as duas** variáveis, `TETHER_HOME` e `TETHER_USER_DIR`, para pastas daquela casa. Só a primeira não basta: a segunda pode vir herdada e apontar para a pasta da pessoa.
3. Em cada casa: `tether sync connect <repositório> --machine <rótulo>`; depois, `tether sync now --json` a cada rodada. O relatório traz o que chegou, os conflitos e se enviou. Nunca conecte uma casa de teste ao repositório da pessoa.
4. Confira, nesta ordem:
   - criar em A, sincronizar A e depois B: a coisa aparece em B igual, com anexo e atividade;
   - mudar partes diferentes da mesma coisa em A e em B: as duas mudanças ficam; registrar atividade nas duas: cada uma mostra as linhas das duas, em ordem;
   - reservar o mesmo bloco nas duas antes de sincronizar: uma fica com ele, a outra vai para o próximo, nenhum número se repete;
   - sem o remoto (renomeie a pasta dele) e sem bloco: a coisa nasce sem número e ganha um quando ele volta;
   - mudar o mesmo campo nas duas: nenhuma versão some em silêncio;
   - abrir em B uma referência a um canal de A: "não existe nesta máquina".
5. Isso prova os arquivos. Se você só tem o tether instalado, quem vê a tela funcionando é a pessoa.

## 10. O que ainda não existe hoje
**O que há:** a sincronização é um repositório git da pessoa, com um arquivo JSON por coisa. Roda ao abrir o app, 30 s depois de uma mudança de arranjo, configuração, perfis ou atalhos, a cada 15 min, em "Sincronizar agora" e ao sair, se ficou mudança por enviar. Um ciclo tem 120 s. Leva perfis, configuração, atalhos, mesas, arranjo, painéis das mesas e hábitos.

| Falta para extensões | Enquanto isso |
|---|---|
| A pasta sincronizada da extensão | guarde na área local, já no formato da seção 2: migrar vira copiar |
| O aviso "algo mudou", na ida e na volta | nada a fazer; não rode a sincronização por conta própria |
| Saber que o envio da reserva foi aceito, e um id de máquina dado pelo núcleo | numere como máquina que nunca sincronizou; não reserve blocos |
| O conflito na tela | partes pequenas e atividade por máquina |
| Cifrar um campo da extensão | o campo fica na área local |

- **Como saber se já existe:** procure em `references/api/tether-ext.d.ts` a pasta sincronizada da extensão e o aviso de mudança. Não achou: não existe na sua versão. A pasta da pessoa (`userDir`) aparece lá e **não é** essa porta.
- **Não ponha arquivos à mão na pasta sincronizada.** Eles até viajam, mas nada os cifra, nenhum aviso sai e do outro lado nada os lê.
- **Diga à pessoa** que esses dados ainda moram só nesta máquina, e ofereça uma cópia de segurança num lugar que ela escolher. Se precisa viajar já, isso é mudança do núcleo: descreva-a para quem mantém o tether.

## 11. Armadilhas
- **Gravar a cada tecla ou a cada segundo.** Cada versão enviada fica no histórico para sempre. Grave no fim do gesto.
- **Anexo grande.** O primeiro envio tem de caber no ciclo de 120 s, e o repositório nunca emagrece. Some os tamanhos no inventário; se for muito, pergunte à pessoa antes de enviar.
- **Pasta sem `registro.json`.** A coisa foi apagada numa máquina enquanto a outra ainda registrava atividade. Não a mostre e não a recrie.
- **Estado da máquina dentro do registro.** "Aberta no painel 3" faz as duas máquinas brigarem pelo mesmo arquivo. Vai para a área local, ligado pelo id.
- **Pasta local copiada para outro computador.** Leva junto o id da máquina, e duas passam a numerar no mesmo bloco. Num computador novo, o id nasce de novo.
