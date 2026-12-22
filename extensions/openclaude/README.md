# OpenClaude

Exemplo de fork do Claude Code sobre a fábrica do núcleo (`src/agents/claude-like.ts`; a API está em `.claude/skills/tether-core/references/mapa-do-nucleo.md`, seção 14): usa `OPENCLAUDE_CONFIG_DIR`/`~/.openclaude`, mantém `CLAUDE_CODE_USE_*` do provedor e reserva `--bare`. Como roda como `node <script>` no Windows, põe skills e o canal da porta depois do script (`channels: 'after-prefix'`, sem ronda).

O condutor (`conductor-claude`, `claudeLikeConductor`) usa a leitura de tela e a calibração da TUI do Claude Code, ainda sem sonda no OpenClaude: o doctor avisa.
