# Relay da regência remota

Relay cego da especificação do fio (`fio-spec` v1, seção 5). Prova a casa por desafio, admite o aparelho por bilhete
com prova de posse, e só repassa quadros binários opacos entre `/v1/device` e `/v1/house`. Sem disco, sem fila
offline: tudo em memória, com teto.

**Quer hospedar o seu próprio relay? Leia [SELF-HOST.md](./SELF-HOST.md):** requisitos, proxy com TLS, `aud`, limites,
banimento, logs, capacidade e resíduos conhecidos.

- `src/core.ts`: o núcleo puro (admissão, roteamento, limites), sem socket.
- `src/shell.ts`: a casca HTTP + `ws` (upgrade, subprotocolo `tether-remote.v1`, `Origin`, `permessage-deflate`
  desligado, `maxPayload`), e `GET /healthz`.
- `src/net.ts`: funções puras da entrada (cliente atrás de proxy, chave por IP, arquivo de banimento, variáveis de limite).
- `src/limits.ts`: todos os limites (`RELAY_LIMITS`) e os códigos de fechamento.
- `src/main.ts`: a entrada `serve`.
- `bench/`: a bancada de carga (veja `bench/README.md`).
- `test/`: os testes do núcleo (`core.test.ts`), de `net.ts` (`net.test.ts`) e com sockets (`wire.timing.test.ts`), mais o
  apoio (`fixtures.ts`). Rodam com `npm test` aqui (ou `npm run test:relay` da raiz); `npm run check` é o tsc do
  pacote. A raiz não compila nem testa este pacote.

## Subir em bancada

```sh
cd remote/relay && npm ci        # uma vez: instala ws
cd ../..                         # o relay importa src/remote/: rode da raiz do repositório
node remote/relay/src/main.ts serve --port 8787 --aud localhost:8787
```

Opções de `serve`, cada uma com variável de ambiente (a opção vence): `--port` / `RELAY_PORT` (8787), `--host` /
`RELAY_HOST` (`localhost`), `--aud` / `RELAY_AUD` (`localhost:<porta>`), `--origins` / `RELAY_ORIGINS` (lista separada
por vírgula; sem ela não há conferência de `Origin`, o que só serve para bancada), `--trust-proxy` /
`RELAY_TRUST_PROXY` (proxies cujo `X-Forwarded-For` vale), `--bans` / `RELAY_BANS` (arquivo de banimento do operador).
Também: `RELAY_LIMIT_<NOME>` ajusta um limite e `RELAY_STATS_MS` (60000) é o período da linha `relay.stats`.

Logs: um JSON por linha no stdout. `SIGINT`/`SIGTERM` fecham os sockets e esvaziam os mapas; `SIGHUP` recarrega o
arquivo de banimento (não existe no Windows).

O relay não fala TLS: em produção o `wss://` termina no proxy da frente; `ws://` só em `localhost` (fio-spec 0.3
regra 4). Os exemplos de Caddy e nginx estão no guia.
