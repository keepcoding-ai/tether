# Qwen Code

Abre o Qwen Code (`qwen`) num painel do tether, com o seu login e o seu modelo. Vem desligado: ligue em Configuração > Extensões. Perfis: "Qwen Code" e "Qwen Code modo dev" (`--yolo`, aprova tudo).

## O que o tether faz

- O tether entrega ao Qwen um arquivo de configuração só do painel (`QWEN_CODE_SYSTEM_SETTINGS_PATH`), regravado a cada abertura. Ele soma ao seu config: os seus hooks e servidores MCP continuam valendo. Nele só vão `hooks` e `mcpServers`; nada de modelo, login ou atualização.
- Fim de turno por reporte do próprio Qwen (hooks `UserPromptSubmit`, `Notification` de permissão e `Stop`/`StopFailure`): o tether sabe quando o turno começou, terminou ou espera você, e guarda a última resposta.
- Servidores MCP do tether no mesmo arquivo. A chave fica só no ambiente do painel (`TETHER_MCP_KEY`), nunca em arquivo.
- Skills do tether como texto no prompt de sistema (`--append-system-prompt`), pois o Qwen não tem pasta de skills por abertura.

## O que o Qwen não oferece

- **Esc não avisa.** Se você interrompe um turno com Esc, o Qwen não dispara evento nenhum: o painel segue como "trabalhando" até o próximo prompt ou até um turno terminar.
- **Config de toda a máquina ou variável sua.** Se o seu ambiente já define `QWEN_CODE_SYSTEM_SETTINGS_PATH`, ou existe um `settings.json`/`system-defaults.json` de toda a máquina (Windows `C:\ProgramData\qwen-code`, macOS `/Library/Application Support/QwenCode`, Linux `/etc/qwen-code`), o tether respeita o seu: o painel abre sem a camada do tether, sem MCP e sem reporte de turno (o tether não percebe o fim dos turnos). O `tether doctor` avisa. O tether só confere se o arquivo existe; nunca o lê.
- Skills por pasta própria de cada abertura: não há. Um prompt de skills muito longo pode estourar o limite de linha de comando do Windows.
- Atualização: o tether não mexe; segue como você configurou.
- Hook de subagente: ignorado para início e fim de turno; um pedido de permissão de subagente conta como "espera você".

## .env

O próprio Qwen carrega um `.env` sozinho: sobe a partir da pasta do painel por todas as pastas-mãe, olhando em cada uma `.qwen/.env` e depois `.env`, e para no primeiro que achar (só em pasta em que ele confia); depois lê `~/.qwen/.env` e `~/.env`. Abra o painel numa pasta cujos pais não tenham um `.env` que você não queira passar ao Qwen.
