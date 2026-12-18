# Grok Build

Abre o Grok Build (`grok`, da xAI) num painel do tether, com o seu login e o seu modelo. Vem desligado: ligue em Configuração > Extensões. Perfis: "Grok Build" e "Grok Build modo dev" (`--always-approve`, aprova tudo; os hooks e as regras de negar continuam valendo).

## O que o tether faz

- O tether entrega ao Grok uma pasta de plugin só do painel (`--plugin-dir`, junto com `--no-leader`), regravada a cada abertura. Ela soma ao seu config: os seus hooks, servidores MCP e skills continuam valendo. O tether não mexe em `GROK_HOME`, em `GROK_CONFIG`, na chave da xAI nem no `HOME`.
- Fim de turno por reporte do próprio Grok (hooks `UserPromptSubmit`, `Notification` de permissão e `Stop`/`StopFailure`/`StopCancelled`): o tether sabe quando o turno começou, terminou ou espera você, e guarda a última resposta. Um turno interrompido é reportado como terminado. Se o reporte de um turno cancelado chega depois do próximo prompt, o tether o ignora (compara o `promptId`).
- Servidor MCP do tether no `.mcp.json` do plugin. A chave fica só no ambiente do painel (`TETHER_MCP_KEY`), nunca em arquivo. **Não confirmado:** se o Grok troca `${TETHER_MCP_KEY}` por esse valor no `.mcp.json` de um plugin (a documentação só promete isso para o `config.toml`). Se não trocar, o servidor do tether recusa a conexão e as ferramentas do tether faltam nesse painel.
- Skills do tether como um segundo plugin (`tether`), também por `--plugin-dir`.
- Um `--plugin-dir` seu nos argumentos do painel funciona junto: o Grok aceita vários.

## O que o Grok não oferece

- **Confiança na pasta.** Numa pasta que o Grok ainda não conhece, ele pergunta se você confia nela, e os hooks de plugin esperam essa resposta: até lá o tether não recebe o reporte de turno. O tether nunca passa `--trust`; a decisão é sua.
- Comandos com `!` e comandos internos (`/...`) não disparam início nem fim de turno: ficam em silêncio para o tether.
- Atualização: o tether não mexe (`GROK_DISABLE_AUTOUPDATER` é escolha sua).
- Não foi visto um hook disparar de verdade nem o plugin carregar pela tela (TUI) do Grok: o carregamento foi provado pelo modo `grok agent`, sem login e sem chamar modelo.

## Seu ~/.claude

Por padrão o Grok também lê o seu `~/.claude` (hooks, skills, MCP). O hook de turno do tether para o Claude não fica lá (ele vai por `--settings` a cada abertura do Claude), então não há reporte em dobro vindo dele. Hooks seus de Claude rodam dentro do Grok, como para qualquer pessoa.

## .env

Não foi confirmado que o Grok carregue um `.env` sozinho.
