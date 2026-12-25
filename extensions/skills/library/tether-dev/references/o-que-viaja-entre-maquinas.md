# O que viaja entre máquinas

Leia antes de guardar qualquer dado que a pessoa perderia se formatasse o computador, e antes de mudar de lugar um dado que já existe. As seções 1 a 9 dizem como o dado é guardado, com as chamadas de `api.synced`. A seção 10 diz como saber se a sua versão as tem e o que ainda não existe: leia-a antes de escrever código.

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
Cada extensão tem uma pasta só dela na área sincronizada e nunca escreve fora dela. Quem a alcança é `api.synced`, na metade do tetherd (`daemon.js`); a janela e o app pedem a ela (`api.requests.handle`). Os caminhos são relativos à pasta, com `/`: `api.synced.readText('numeros/0001.json')`; `readdir('')` lista a raiz. Funciona igual sem a sincronização ligada: a pasta é só local até a pessoa ligar. Dentro:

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
- **`registro.json` é a prova de que a coisa chegou inteira.** Um envio grande vai em passos, e a outra máquina pode receber uma coisa em pedaços. Os arquivos vão em ordem alfabética do caminho, e numa coisa nova o `registro.json` é o último da pasta dela (`anexos`, `atividade`, `partes`, `registro.json`). Pasta sem ele ainda não está pronta, ou foi removida: não a mostre. Para valer:
  - não crie na pasta da coisa nome que venha depois de `registro.json` na ordem alfabética;
  - ao criar a coisa, grave o `registro.json` por último: a sincronização pode passar entre duas gravações.

  Uma coisa que já existia e mudou pode ser vista pela metade até o ciclo seguinte.
- **Anexo não muda.** Versão nova é anexo novo, com id novo.
- **Identidade:** um id aleatório (UUID), dado uma vez. Título, número, data e nome da máquina não são identidade.
- **Id da máquina:** `await api.synced.machine()`, aleatório e sempre o mesmo nesta máquina. Não crie outro. O nome do computador não serve: dois podem ter o mesmo.

## 3. Como gravar
1. JSON em UTF-8, com recuo de dois espaços, chaves em ordem alfabética e quebra de linha no fim: o mesmo dado dá sempre os mesmos bytes. Todo `.json` leva `v`, a versão do formato; versão maior que a sua: mostre o que entende e não regrave.
2. Grave o **arquivo inteiro** com `write(caminho, dado)`: cria as pastas, quem lê vê o arquivo velho ou o novo, nunca metade, e conteúdo igual não regrava (`changed: false`).
3. **Registro que você guarda na memória leva `was`:** `write(caminho, novo, { was: lido })`, com o texto ou os bytes que você leu ou gravou por último, ou `null` se o arquivo não existia. Se a sincronização o trocou nesse meio tempo, nada é gravado e a chamada rejeita com `code: 'changed'`: releia, refaça a mudança por cima do que leu e grave de novo. Sem `was`, você apaga o que a outra máquina escreveu.
4. A única exceção ao arquivo inteiro é a atividade: `appendLine(caminho, linha)` acrescenta uma linha JSON completa, só no arquivo desta máquina. A quebra de linha é dele: não a ponha. Cada linha leva `id`, `em` (hora UTC) e `maquina`.
5. Quem lê a atividade junta todos os arquivos, ordena por `em` e desempata por `maquina` e pela ordem da linha. A hora só ordena a leitura: relógios diferem, e ela não decide conflito. **Pule toda linha que não dá para interpretar:** uma linha cortada por uma queda pode estar no meio do arquivo, não só no fim.
6. Nomes de arquivo e pasta: letras minúsculas sem acento, dígitos, `-`, `_` e `.`. Sem ponto no começo ou no fim, sem final `.tmp`, sem nome reservado do Windows (`con`, `nul`, `aux`, `com1`, também com extensão: `con.json`). O caminho inteiro tem até 512 caracteres. Fora disso a chamada rejeita com `code: 'invalid-path'`: ajuste a extensão do anexo (`.PNG` vira `.png`).
7. **O aviso é automático, nos dois sentidos**, como abaixo. Grave uma vez por gesto da pessoa.

### O aviso
- **Ida:** gravar já pede a sincronização. Com o app aberto, ela roda cerca de 30 s depois da última gravação. Com o app fechado, o que você gravou vai quando ele abrir.
- **Volta:** `onDidChange(({ paths }) => …)` diz os arquivos que chegaram, mudaram ou sumiram: releia esses. `paths` ausente: releia a pasta inteira.
- **O mesmo aviso pode repetir**, também sem mudança: reler duas vezes tem de dar no mesmo. As suas próprias gravações não avisam.
- **Ao ativar, leia a pasta inteira.** O que chegou com o tetherd parado pode não ser avisado.
- **Nunca responda a todo aviso com uma gravação:** duas máquinas ficariam escrevendo uma para a outra sem parar.

## 4. Números curtos
Um `#16` escrito numa conversa tem de apontar para a mesma coisa para sempre. Por isso o número **nunca se repete entre máquinas e nunca muda depois de dado**. É um rótulo; por dentro, tudo se liga pelo id.

Cada máquina reserva **blocos de cem**: o bloco `0001` é de 1 a 100, o `0002` é de 101 a 200. A reserva é um arquivo por bloco, `numeros/0001.json`, com `{ "maquina": "<id de machine()>", "v": 1 }`.

1. **Reservar:** pegue o menor bloco sem arquivo e grave a reserva com `write(caminho, reserva, { was: null })`. Rejeitou com `code: 'changed'`: já tem dono; tente o próximo.
2. **Conferir:** com `connected()` verdadeiro, gravar não basta. Espere `onDidSend` e releia o arquivo:
   - tem o id desta máquina e `isSent(caminho)` é verdadeiro: **confirmado**, pode usar;
   - tem o id de outra: ela chegou primeiro; volte ao passo 1 com o próximo bloco, e encerre o conflito da reserva que perdeu (seção 6);
   - tem o seu id e `isSent` é falso: ainda não foi; espere o próximo `onDidSend`.

   Faça esta conferência também ao ativar: `onDidSend` pode se perder. `isSent` pergunta ao git; chame quando precisar, não num laço.
3. **Dar o número:** o próximo do bloco, gravado em `registro.json`. O último número dado fica na área local, para que apagar uma coisa não devolva o número dela.
4. **Reservar o seguinte antes do fim:** faltando vinte números, por exemplo.

- **Sem bloco e sem rede:** a coisa nasce **sem número**, funciona pelo id e aparece como "sem número ainda". Recebe um na próxima sincronização, dado pela máquina onde nasceu, para que duas não numerem a mesma coisa.
- **Sem rede, com bloco confirmado:** segue numerando dentro dele.
- **Sincronização desligada** (`connected()` falso): não há por quem esperar. Grave a reserva do mesmo jeito e numere, do 1 em diante. Essa reserva **ainda pode ser perdida quando a pessoa ligar**: daí em diante, só vale confirmada pelo passo 2. Bloco perdido para outra: os números já dados ficam como estão, e nenhum novo sai dele.
- **A reserva vale só naquele repositório.** A pessoa ligou a outro: confira de novo, pelo passo 2, os blocos que você usa.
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
- **O que o núcleo faz:** fica na pasta a versão do remoto, também quando o remoto apagou o arquivo. A que perdeu vai para a lixeira da máquina que perdeu, `<TETHER_HOME>/sync-trash/<hora UTC>/`, com o mesmo caminho. O que foi gravado ali bem durante a junção vai para `<hora UTC>-late/`. Nenhuma das duas viaja, e nada esvazia a lixeira: a versão espera ali até a pessoa decidir, e depois também.
- **O que o relatório diz:** uma linha por arquivo, "Conflito em <caminho>: valeu a versão do remoto; a sua ficou na lixeira (<pasta>)". Em `--json`, `conflicts` traz `path` e `trashed`; não separa a cópia `-late`. A extensão recebe o caminho em `onDidChange`, como qualquer mudança; quem diz que houve conflito é `conflicts()`.
- **Só a máquina que perdeu vê o conflito.** Na outra, `conflicts()` vem vazio. O que a pessoa escolher viaja como qualquer mudança.

### Mostrar as duas versões
A tela da escolha é da extensão. Sem ela, a pessoa só sabe do conflito pelo relatório da sincronização.

1. **Perguntar:** `conflicts()` ao ativar e depois de cada `onDidChange`. Dá `{ id, path, at }`, da mais antiga para a mais nova: `path` é o arquivo, `at` é quando perdeu (hora UTC). O mesmo arquivo pode vir mais de uma vez. Versão igual ao que o arquivo tem agora não vem.
2. **Mostrar lado a lado:** `readLost(id)` dá os bytes da que perdeu; o arquivo em `path` é a que ficou. Se ele não existe, a outra máquina o apagou: a escolha é entre trazer de volta e deixar apagado.
3. **A pessoa escolhe.** Enquanto não escolher, não encerre: a versão continua na lista, também depois de reiniciar.
4. **Gravar a escolhida:** se for a que perdeu, ou uma mistura das duas, `write(path, escolhida, { was: o que você mostrou })`, com `null` se o arquivo não existia. Rejeitou com `code: 'changed'`: o arquivo mudou enquanto ela olhava; mostre de novo. Se for a que já está lá, não grave nada.
5. **Encerrar:** `settle(id)`, nos dois casos e sempre depois de gravar. Ela sai da lista nesta máquina, e o arquivo da lixeira fica.

**Reserva de números:** encerre sozinho. Em cada conflito com `path` em `numeros/`, chame `settle(id)` sem perguntar; de quem é o bloco se vê pelo passo 2 da seção 4.

### Outros cuidados
- **O git** junta por linhas. Mudanças em linhas distantes do mesmo arquivo se misturam sem aviso, e o resultado pode ser um estado que ninguém escreveu. Campos que só fazem sentido juntos ficam na mesma parte; confira o que leu antes de usar.
- **Linha cortada na atividade** não é conflito: pule-a (seção 3).

## 7. Segredos
O repositório mora no servidor de outra empresa e guarda o passado: o que foi enviado uma vez continua no histórico depois de apagado.

- Senha, chave e token não entram no registro, na atividade nem em anexo. Guarde só o **nome** do segredo.
- Campo sensível que precisa viajar vai cifrado pelo núcleo. Máquina sem a chave mostra "cifrado" e devolve o campo intacto ao regravar. Não invente cifra sua.
- Enquanto o núcleo não cifra campos de extensões, campo sensível fica na área local.

## 8. Migrar o que já é local
O original fica intocado até a prova. Cada passo só começa com o anterior conferido.

| Passo | O que fazer | Como conferir |
|---|---|---|
| 1. Portão | veja na seção 10 se a sua versão tem `api.synced` | não tem: faça só os passos 2 e 3, e pare |
| 2. Inventário | conte coisas, partes, linhas de atividade e anexos; liste números, caminhos absolutos, segredos e referências | a contagem está escrita e bate com o que a tela mostra |
| 3. Mapa | dê um id aleatório a cada coisa que não tem e grave "id antigo → id novo" na área local | repetir o passo dá o mesmo mapa |
| 4. Parar a escrita | nada grava no original enquanto se copia | dois retratos do original (contagem e hash) são iguais |
| 5. Montar a cópia | **na área local**, no formato da seção 2, com as referências trocadas pelo mapa; número e datas não mudam; o histórico vai para a atividade desta máquina | nenhum erro; o original tem o mesmo hash de antes |
| 6. Comparar | arquivo por arquivo: contagem do passo 2, anexos por hash, registros e atividade campo a campo, lidos de volta do disco | zero diferenças; uma só já para a migração |
| 7. Varrer | procure segredo e caminho absoluto na cópia, **antes** de levá-la: o que entra na pasta sincronizada sai sozinho em cerca de 30 s | nada encontrado |
| 8. Provar | faça a prova da seção 9 com essa cópia | a segunda casa de teste mostra a mesma contagem e o mesmo conteúdo |
| 9. Levar | reserve todo bloco que tenha número em uso (seção 4) e grave a cópia com `api.synced.write` | relida por `api.synced`, é igual à cópia; cada número em uso cai num bloco com reserva; com a sincronização ligada, `isSent` é verdadeiro e cada reserva voltou com o id desta máquina (se não, seção 4) |
| 10. Trocar | a extensão passa a ler e gravar só na área nova; uma marca na área local diz que migrou | abrir de novo não migra outra vez; criar e mudar uma coisa só mexe na área nova |

- Falhou antes do passo 10: a extensão segue no original e nada se perdeu. Corrija e repita do 4.
- Leia e grave num lugar só: gravar nos dois cria duas verdades. Cada máquina migra o que é dela. Os ids aleatórios juntam tudo sem choque; os números podem colidir (seção 4).
- Apagar o original é decisão da pessoa, depois da prova.

## 9. Provar com duas casas de teste
1. Uma casa é a pasta de estado de um tether; duas no mesmo computador fazem o papel de duas máquinas. Crie, numa pasta temporária sua, duas pastas vazias (A e B) e um repositório vazio com `git init --bare`, que faz de remoto.
2. Em cada terminal de teste defina **as duas** variáveis, `TETHER_HOME` e `TETHER_USER_DIR`, para pastas daquela casa. Só a primeira não basta: a segunda pode vir herdada e apontar para a pasta da pessoa. A pasta da extensão numa casa é `<TETHER_USER_DIR>/sync/extensions/<id>/`: na casa de teste, e só nela, você põe os arquivos à mão.
3. Em cada casa: `tether sync connect <repositório> --machine <rótulo>`. **Com o app fechado não há sincronização automática:** cada `tether sync now --json` faz um ciclo inteiro naquela casa, e você o roda a cada rodada. O relatório traz o que chegou, os conflitos e se enviou. Nunca conecte uma casa de teste ao repositório da pessoa.
4. Confira, nesta ordem:
   - criar em A, sincronizar A e depois B: a coisa aparece em B igual, com anexo e atividade;
   - mudar partes diferentes da mesma coisa em A e em B: as duas mudanças ficam; registrar atividade nas duas: cada uma mostra as linhas das duas, em ordem;
   - reservar o mesmo bloco nas duas antes de sincronizar: uma fica com ele, a outra vai para o próximo, nenhum número se repete;
   - sem o remoto (renomeie a pasta dele) e sem bloco: a coisa nasce sem número e ganha um quando ele volta;
   - mudar o mesmo campo nas duas: a que perdeu está na lixeira da casa que perdeu, e só dela;
   - abrir em B uma referência a um canal de A: "não existe nesta máquina".
5. Isso prova os arquivos. `onDidChange`, `onDidSend`, `was` e `conflicts` só rodam com a extensão ativa no tetherd: teste a sua regra com um `api.synced` de mentira, e quem vê a tela funcionando é a pessoa.

## 10. O que existe e o que ainda não existe
**A sincronização** é um repositório git da pessoa, ligado por ela. Roda ao abrir o app, cerca de 30 s depois de uma mudança (também a de uma extensão), a cada 15 min, em "Sincronizar agora" e ao sair, se ficou mudança por enviar. Leva perfis, configuração, atalhos, mesas, arranjo, painéis das mesas, hábitos e a pasta de cada extensão.

**Limites de tempo:**
- O git é interrompido depois de 60 s **em silêncio**, não de 60 s no total. Cada chamada dura no máximo 10 min; com o app aberto, o ciclo inteiro também.
- Um envio grande vai em passos de até 20 MB ou 2.000 arquivos. Interrompido, a próxima sincronização continua de onde parou.
- Um arquivo sozinho maior que 20 MB é um passo só: cortado, recomeça do zero.
- A busca do que veio das outras máquinas não tem passos: cortada, recomeça do zero.

**Para extensões já existem** a pasta, o aviso nos dois sentidos, o id da máquina, a confirmação do envio e as versões que perderam um conflito: tudo em `api.synced`, desde a versão 1.17 da API das extensões.

- **Como saber se a sua tem:** a versão está no alto de `references/api/tether-ext.d.ts` ("Extension API 1.17"), e `DaemonSynced`, no mesmo arquivo, traz cada chamada. Não achou: guarde na área local, já no formato da seção 2, e diga à pessoa que esses dados ainda moram só nesta máquina.
- **No manifesto:** `"engines": { "tether": "^1.17" }`. Um tether mais antigo recusa a extensão com o motivo, em vez de quebrar ao chamar o que não tem.
- **A pasta da pessoa (`userDir`) não é essa porta.** Grave só por `api.synced`: arquivo posto à mão viaja, mas não pede a sincronização nem passa pela conferência de nomes.

| Ainda não existe | Enquanto isso |
|---|---|
| Cifrar um campo da extensão | o campo fica na área local |

Se a pessoa precisa disso já, é mudança do núcleo: descreva-a para quem mantém o tether.

## 11. Armadilhas
- **Gravar a cada tecla ou a cada segundo.** Cada versão enviada fica no histórico para sempre. Grave no fim do gesto.
- **Anexo grande.** Um arquivo de mais de 20 MB vai inteiro ou recomeça, em até 10 min (seção 10), e o repositório nunca emagrece. Some os tamanhos no inventário; se for muito, pergunte à pessoa antes de enviar.
- **Pasta sem `registro.json`.** A coisa ainda está chegando (seção 2), ou foi apagada numa máquina enquanto a outra registrava atividade. Não a mostre e não a recrie.
- **Conflito que ninguém vê.** Extensão que não chama `conflicts()` deixa a pessoa sem saber que perdeu o que escreveu. Se ainda não tem a tela da escolha, ao menos avise.
- **Estado da máquina dentro do registro.** "Aberta no painel 3" faz as duas máquinas brigarem pelo mesmo arquivo. Vai para a área local, ligado pelo id.
- **Casa do tether copiada para outro computador.** Leva junto o id da máquina: as duas respondem o mesmo `machine()`, numeram no mesmo bloco e escrevem na mesma atividade, e nenhuma conferência percebe. Num computador novo, a pessoa instala o tether e liga a sincronização, em vez de copiar a pasta.
