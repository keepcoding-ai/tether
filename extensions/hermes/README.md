# Hermes

Mostra a camada extra de config sobre o kit de CLI de agente (`src/agents/cli-kit/`): o MCP vai num `config.yaml` da pasta do slot, apontada por `HERMES_MANAGED_DIR`, que o hermes mescla por cima do `config.yaml` do usuário sem tocar a casa dele. Skills ficam de fora porque a lista do managed substituiria a do usuário.
