# Crush

Abre o Crush (`crush`, da Charm) num painel do tether, com o seu login e o seu modelo. Vem desligado: ligue em Configuração > Extensões. Perfis: "Crush" e "Crush modo dev" (`--yolo`, não pergunta permissão; os comandos perigosos continuam bloqueados).

## O que o tether faz

- O tether entrega ao Crush uma pasta de configuração só do painel (`CRUSH_GLOBAL_CONFIG`), regravada a cada abertura. O `crush.json` dela soma ao resto: o seu login, o seu modelo e a configuração do projeto continuam valendo. Nele só vão `hooks`, `mcp` e `options.skills_paths`.
- Fim de turno por reporte do próprio Crush (hooks `TurnStart`, `PermissionRequest`/`PermissionResult`, `TurnEnd`, `StopFailure` e `Interrupt`): o tether sabe quando o turno começou, terminou, foi interrompido ou espera você, e guarda a última resposta. Turnos de subagente não disparam esses hooks.
- Servidores MCP do tether no mesmo arquivo. A chave fica só no ambiente do painel (`TETHER_MCP_KEY`), nunca em arquivo. Qualquer outro `$` ou `` ` `` gravado ali é escapado, para o Crush não executar nada por engano.
- Skills do tether numa pasta somada às suas (`options.skills_paths`).
- O painel roda com `CRUSH_CLIENT_SERVER=0`, para cada painel ter o seu próprio Crush e os hooks não se misturarem.

## O que o Crush não oferece

- **A pasta global sua fica escondida.** A variável `CRUSH_GLOBAL_CONFIG` troca a pasta global inteira (`~/.config/crush`, ou `XDG_CONFIG_HOME`), então o tether respeita você: se o seu ambiente já define essa variável, ou se na sua pasta existe `crush.json`, `crushrc`, `plugins`, `themes`, `CRUSH.md` ou o `AGENTS.md` da pasta acima, o painel abre sem a camada do tether, ou seja, sem MCP, sem skills e sem reporte de turno (o tether não percebe o fim dos turnos). O `tether doctor` avisa. O tether só confere se existem; nunca lê. Comandos próprios, suas skills globais, login e modelo não dependem disso.
- **Tema salvo no painel se perde.** Um tema criado ou salvo dentro do Crush grava em `themes/` da pasta do painel, que é refeita a cada abertura. O resto (modelo, login, escolhas da tela) vai para os dados do Crush e fica.
- **Esc pode confundir.** O Crush avisa a interrupção, mas sem número de turno: se você mandar outro prompt no mesmo instante, o aviso de fim do anterior pode chegar depois e o painel parecer parado por um instante.
- Em modo dev (`--yolo`) nenhum pedido de permissão aparece, então o painel nunca mostra "espera você".
- Prompt inicial: o Crush interativo não tem. Escolher o id da sessão: não tem; o tether retoma com `--session`.
- Atualização: o Crush confere o GitHub a cada abertura e não há como desligar; métricas e lista de provedores seguem como você configurou.
- Atalho direto para o `crush.exe` do pacote: o tether abre pelo atalho do npm (`node run-crush.js`).

## .env

O próprio Crush carrega um `.env` sozinho, só da pasta em que o painel abre (não sobe para as pastas-mãe). Não deixe nessa pasta um `.env` que você não queira passar ao Crush.
