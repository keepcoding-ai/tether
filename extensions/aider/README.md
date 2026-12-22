# Aider

Abre o Aider (`aider`, o assistente de programação em par) num painel do tether, com o seu login e o seu modelo. Vem desligado: ligue em Configuração > Extensões. Perfis: "Aider" e "Aider modo dev" (`--yes-always`, responde sim a toda confirmação). Para usar outro executável, defina `TETHER_AIDER_CMD`.

## O que o tether faz

- Abre o `aider` do jeito de sempre: não troca `HOME`, não passa chave, modelo, métricas, atualização nem arquivo `.env`.
- Passa `--no-gitignore`: abrir um painel nunca mexe no `.gitignore` do seu projeto.
- Guarda o histórico do painel na pasta do tether (`--chat-history-file` e `--input-history-file`), e não na raiz do repositório. Por padrão o Aider escreve esses dois arquivos na raiz do repositório git da pasta do painel, mesmo com `--no-git`. Os arquivos sobrevivem quando o mesmo painel reabre. Se você passar o seu próprio caminho nos argumentos do painel, o seu vale.
- O fim de turno é lido da tela: o Aider anima "Waiting for <modelo>" enquanto espera o modelo, então 4 segundos de silêncio é turno terminado. Uma pergunta de confirmação também fica em silêncio, e o tether a trata como "terminou".

## Retomar a conversa

O Aider não tem id de sessão. Como o histórico é por painel, acrescente `--restore-chat-history` aos argumentos do painel e ele traz de volta a conversa daquele painel. O tether não passa essa opção sozinho: se o histórico for longo, o Aider chama o modelo para resumi-lo assim que abre, por sua conta e custo.

## O que muda para você

- **Sem MCP.** O Aider não tem cliente MCP: os servidores do tether não chegam a ele. Quem quiser falar com um painel Aider fala digitando nele (a porta do tether digita no painel).
- **Sem skills.** O Aider não tem skills: as do tether não chegam a ele.
- **Sem reporte de turno.** O Aider não tem hooks nem eventos. O tether só vê a tela: sabe que o painel parou, não sabe se terminou ou se espera você, e não guarda a última resposta. A opção `--notifications` do Aider fica por sua conta (o tether não a usa para não trocar a sua).
- **Sem prompt inicial.** O Aider interativo não aceita uma primeira mensagem de linha de comando (`--message` envia e sai). A primeira mensagem de um painel novo é digitada pelo tether assim que o processo existe, o que pode ser antes de o Aider acabar de abrir: confira o painel.
- **Abertura lenta.** O Aider leva de 20 a 50 segundos para abrir (mais na primeira vez da máquina). O painel fica em silêncio nesse tempo; o tether não o toma por turno terminado nem por falha.

## Git e .env

- **Commits.** Num repositório git, o Aider commita sozinho as edições que faz, e antes disso commita arquivos seus que estavam alterados, a menos que você desligue (`--no-auto-commits`, `--no-dirty-commits`, nos argumentos do painel ou no seu `.aider.conf.yml`). O tether não muda isso.
- **A pasta `.aider.tags.cache.v4`** (cache do mapa do repositório) continua aparecendo na raiz do projeto: o Aider não tem opção para movê-la.
- **`.env`.** O próprio Aider lê o `.env` da raiz do projeto, por conta dele: sobe da pasta do painel até a raiz do repositório git (mesmo com `--no-git`) e lê também o `.env` da pasta do painel, o da sua pasta pessoal e o `~/.aider/oauth-keys.env`. Os valores desses arquivos valem mais do que as variáveis que o painel já tinha. Não deixe nesses lugares um `.env` que você não queira passar ao Aider.
