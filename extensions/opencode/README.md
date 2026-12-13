# OpenCode (v2)

Mostra a camada de config por variável sobre o kit de CLI de agente (`src/agents/cli-kit/`): tudo do tether (servidores MCP em `mcp.servers`, a pasta de skills, a pasta do plugin do slot que reporta o turno das sessões raiz) entra em `OPENCODE_CONFIG_CONTENT`, somado ao valor que o usuário já tenha sem trocar nada dele. O `--standalone` faz o servidor do painel herdar esse ambiente.
