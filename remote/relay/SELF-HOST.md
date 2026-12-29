# Hospedar o seu próprio relay

Este guia é para quem administra um servidor e quer rodar o relay do tether por conta própria. Você não precisa conhecer o tether por dentro. Tudo o que está aqui existe no código de `remote/relay/`; onde algo não existe, o guia diz.

## 1. O que o relay é e o que ele não é

O relay é uma ponte. A casa (o tether no computador de alguém) e o aparelho (o celular ou navegador que controla a casa) se conectam a ele, e ele repassa as mensagens de um lado para o outro. Ele guarda tudo em memória e nada em disco. Se o processo reinicia, as conexões caem e voltam sozinhas.

**O que ele não faz:**

- Não lê o conteúdo. As mensagens são cifradas de ponta a ponta entre o tether e o aparelho. O relay só enxerga quadros binários opacos.
- Não forja mensagens. Quem hospeda o relay pode negar serviço (derrubar, atrasar, recusar), mas não consegue ler nem inventar o que a casa e o aparelho dizem um ao outro.

**O que ele vê:**

- O endereço IP de quem se conecta (casas e aparelhos).
- Os horários das conexões e das mensagens.
- O tamanho de cada mensagem.
- Quais casas estão online, e quantos aparelhos cada uma tem conectados.

**Quem mais faz parte da confiança:** o app web, a página que o aparelho abre para falar com a casa. Quem hospeda esse app entrega o código que roda no aparelho. Se ele for adulterado, o conteúdo pode ser lido no aparelho. Por isso a confiança no relay próprio é, na prática, a confiança em quem hospeda o relay e o app web (a tela do tether diz o mesmo).

## 2. Requisitos e como subir

Você precisa de:

- Node 24 ou mais novo (`engines` no `package.json` do relay).
- O repositório do tether inteiro, não só a pasta `remote/relay/`: o relay importa o módulo do protocolo de `src/remote/`.
- A dependência `ws`, instalada com `npm ci` dentro de `remote/relay`.

```sh
cd remote/relay && npm ci        # uma vez
cd ../..                         # raiz do repositório
node remote/relay/src/main.ts serve --port 8787 --host localhost --aud relay.exemplo.com --origins https://app.exemplo.com --trust-proxy 127.0.0.1/32,::1/128
```

Cada opção tem uma variável de ambiente equivalente. A opção de linha de comando vence a variável.

| Opção | Variável | Padrão | O que faz |
|---|---|---|---|
| `--port N` | `RELAY_PORT` | `8787` | Porta de escuta (0 a 65535; 0 escolhe uma livre). |
| `--host H` | `RELAY_HOST` | `localhost` | Interface em que escuta. Atrás de um proxy na mesma máquina, deixe `localhost`. Para escutar em outra interface, informe o endereço dela. |
| `--aud A` | `RELAY_AUD` | `localhost:<porta>` | A identidade do relay (seção 3). |
| `--origins a,b` | `RELAY_ORIGINS` | sem conferência | Origens aceitas no lado do aparelho, separadas por vírgula. Cada uma tem de ser idêntica ao cabeçalho `Origin` que o navegador manda, por exemplo `https://app.exemplo.com`. |
| `--trust-proxy CIDR,CIDR` | `RELAY_TRUST_PROXY` | nenhum | Proxies em que o relay acredita para ler o `X-Forwarded-For`. Aceita endereços soltos ou faixas, IPv4 e IPv6. Sem `--origins`, o relay recusa partir (veja abaixo). |
| `--allow-any-origin` | `RELAY_ALLOW_ANY_ORIGIN=1` | desligado | Chave sem valor. Só tem efeito com `--trust-proxy` e sem `--origins`: deixa o relay partir assim mesmo, aceitando qualquer origem. |
| `--bans ARQUIVO` | `RELAY_BANS` | nenhum | Arquivo de banimento do operador (seção 5). |
| `--deny-prefixes ARQUIVO` | `RELAY_DENY_PREFIXES` | nenhum | Arquivo de prefixos de IP recusados (seção 5). |
| (sem opção) | `RELAY_LIMIT_<NOME>` | ver seção 4 | Ajusta um limite. |
| (sem opção) | `RELAY_STATS_MS` | `60000` | Período da linha `relay.stats`, em milissegundos. `0` desliga. |

Detalhes que valem saber:

- Sem `--origins`, o relay não confere a `Origin`. O código descreve isso como "para bancada e testes". Em produção, sempre informe. A conferência vale só para o lado do aparelho (`/v1/device`); o lado da casa (`/v1/house`) não passa por ela.
- **Atrás de proxy, `--origins` é obrigatório.** Com `--trust-proxy` e sem `--origins`, o relay não parte e escreve: "com --trust-proxy, o relay é público e pede --origins (as origens do app); para aceitar qualquer origem mesmo assim, --allow-any-origin". Quem quer mesmo aceitar qualquer origem passa `--allow-any-origin` (ou `RELAY_ALLOW_ANY_ORIGIN=1`); nesse caso ele parte e grava a linha `relay.warning` (seção 6).
- Um valor inválido em qualquer opção, uma entrada malformada em `--trust-proxy`, um arquivo `--bans` ilegível ou uma variável `RELAY_LIMIT_*` com nome desconhecido, com valor fora da faixa ou que tenta mudar uma constante do fio impedem o relay de subir. Isso é de propósito: um erro de digitação não pode deixar um limite diferente do que você acredita ter configurado.
- Existe `npm run serve` dentro de `remote/relay`, que roda `node src/main.ts serve` sem opções (só variáveis de ambiente).

### Rotas

O relay responde só a estas rotas:

- `GET /healthz`: devolve `200 ok` em texto simples. Use como verificação de saúde. Qualquer outra requisição HTTP recebe `404`.
- WebSocket em `/v1/house`: a casa.
- WebSocket em `/v1/device`: o aparelho (confere `Origin` quando `--origins` está definido; falha com `403`).

O subprotocolo WebSocket é `tether-remote.v1`; sem ele a conexão é recusada com `400`. Acima do limite de conexões por IP a resposta é `429`.

### TLS

**O relay não fala TLS.** Não existe opção de certificado no relay. A conexão `wss://` termina no proxy da frente, e o relay recebe `ws://` simples. O tether só aceita `wss://` para qualquer endereço, e `ws://` apenas para `localhost`. Portanto, na internet, o proxy com TLS é obrigatório.

### Exemplo atrás de proxy: Caddy

O arquivo pronto é `remote/relay/Caddyfile.example`: copie, troque os dois domínios de exemplo (`relay.example.org` e `app.example.org`) e rode `caddy run --config Caddyfile`. Ele cobre o relay e a página do app (seção 8). Na parte do relay:

- o `reverse_proxy` repassa o WebSocket sem configuração extra;
- `header_up X-Forwarded-For {remote_host}` põe o endereço do cliente no cabeçalho que o `--trust-proxy` lê, e descarta o que o cliente mandou;
- só `/v1/house`, `/v1/device` e `/healthz` chegam ao relay;
- o log de acesso está desligado (`output discard`), porque guardaria o IP inteiro de cada casa e aparelho.

Rode o relay com:

```sh
node remote/relay/src/main.ts serve --port 8787 --aud relay.example.org \
  --origins https://app.example.org --trust-proxy 127.0.0.1/32,::1/128
```

### Exemplo atrás de proxy: nginx

```nginx
server {
    listen 443 ssl;
    server_name relay.exemplo.com;
    # ssl_certificate e ssl_certificate_key aqui

    location /v1/house  { proxy_pass http://localhost:8787; include relay-ws.conf; }
    location /v1/device { proxy_pass http://localhost:8787; include relay-ws.conf; }
    location = /healthz { proxy_pass http://localhost:8787; }
}
```

E `relay-ws.conf`:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_read_timeout 120s;
```

O `proxy_read_timeout` de 120 s é uma sugestão deste guia, não vem do código. O relay fecha uma conexão sem nenhum quadro por 90 s (`idleMs`); o padrão do nginx, 60 s, cortaria conexões ociosas antes disso.

### `--trust-proxy`: obrigatório atrás de proxy, perigoso com faixa larga

O relay limita conexões e verificações por endereço IP. Atrás de um proxy, todas as conexões chegam do endereço do proxy.

- **Atrás de proxy, sem `--trust-proxy`:** o relay vê um único IP para todo mundo, e todos dividem o mesmo limite (20 conexões por IP). O serviço trava com poucas casas.
- **Com `--trust-proxy`:** o relay lê o cliente real do `X-Forwarded-For`, de trás para frente, até o primeiro endereço que não é um proxy confiável. O cabeçalho só é lido quando a conexão vem de um endereço da lista; de qualquer outro endereço, ele é ignorado.
- **O perigo é a faixa larga.** Quem está dentro de uma faixa confiável escreve o `X-Forwarded-For` que quiser e escolhe o IP com que é contado, escapando dos limites. Confiar em `172.16.0.0/12` (a ponte do Docker) entrega isso a qualquer contêiner vizinho; confiar em `0.0.0.0/0` entrega a qualquer um.

**Liste só o endereço do proxy**, nunca uma faixa maior do que ele. No exemplo, o proxy roda na mesma máquina e conecta por `127.0.0.1` ou `::1`.

**Proxy em contêiner: dê a ele um endereço fixo** na rede que divide com o relay. Recriado com outro endereço, ele deixa de ser o da lista: o relay para de acreditar no `X-Forwarded-For` e conta todo mundo como uma rede só. O sinal é o `refusedTop` (seção 6) mostrar o bloco da rede interna, por exemplo `172.18.0.0/24`. O conserto é um `ipv4_address` fixo para o proxy, ou uma rede só com o proxy e o relay, e `RELAY_TRUST_PROXY` igual a esse endereço ou a essa rede.

**Com `--trust-proxy`, passe também `--origins`.** O par é o de um relay publicado na internet, e sem a lista de origens qualquer página da internet usa o navegador de quem a visita para abrir `/v1/device`, gastando os limites dos IPs dessas pessoas. Por isso o relay **recusa partir** sem `--origins`, salvo com `--allow-any-origin` (ou `RELAY_ALLOW_ANY_ORIGIN=1`). Com a chave, ele parte e escreve na partida uma linha `relay.warning` com `reason` `trust-proxy-without-origins`.

## 3. O `aud`: a identidade do relay

O `aud` é o nome pelo qual o relay se identifica. A casa e os aparelhos assinam esse nome nas provas que apresentam. Se o `aud` do relay não for igual ao que eles assinaram, a prova não vale.

- O tether calcula o `aud` a partir do endereço do relay: o host em minúsculas, com a porta quando ela existe. Para `wss://relay.exemplo.com/v1/house`, o `aud` é `relay.exemplo.com`. Para `wss://relay.exemplo.com:8443/v1/house`, é `relay.exemplo.com:8443`.
- O `--aud` do relay tem de ser exatamente esse texto. Regras: de 1 a 253 caracteres ASCII visíveis, sem maiúsculas.
- O padrão (`localhost:<porta>`) só serve para bancada. Atrás de proxy, defina sempre.
- **Trocar o endereço do relay muda o `aud` e invalida os aparelhos já pareados.** Cada aparelho precisa parear de novo. Escolha o endereço definitivo antes de pareá-los.

## 4. Limites

Os padrões foram calculados para o uso real (uma casa com até 32 aparelhos, 20 conectados espiando terminais). Para mudar um, defina a variável `RELAY_LIMIT_<NOME>`, com um inteiro positivo. O nome é o do limite em maiúsculas, com `_` antes de cada maiúscula (`connsPerIp` vira `RELAY_LIMIT_CONNS_PER_IP`). Os limites que você mudar aparecem no log na linha `relay.limits`.

**Ao atualizar:** `RELAY_LIMIT_TICKET_DENY_MS` e `RELAY_LIMIT_MAX_DENIED_TICKETS` deixaram de existir. Tire as duas da configuração antes de subir a versão nova: um nome desconhecido impede o relay de partir.

**Cada limite tem uma faixa.** Um valor fora dela impede o relay de subir, e a mensagem diz a faixa (`limite fora da faixa: RELAY_LIMIT_CONNS_PER_IP aceita de 1 a 1000`). O piso evita que um limite vire queda de serviço (uma fila de rota menor que um quadro máximo derrubaria toda foto); o teto evita que ele deixe de limitar. As faixas estão em `LIMIT_RANGES`, em `remote/relay/src/limits.ts`. Algumas são estreitas de propósito, porque sustentam uma defesa: `pairMissPerIp` vai até 20 numa janela de no mínimo 60 s (é o ritmo da busca de um código de pareamento), `bufferedShedPercent` fica entre 25 e 75, `maxBufferedBytes` vai até 4 GiB, `verifiesPerSecond` até 20 000 e `banMemoryMs` tem no mínimo uma hora.

As faixas dos limites das últimas levas (`[mínimo, máximo]`):

| Limite | Faixa |
|---|---|
| `connsPerIp4`, `housesPerIp4` | 1 a 10 000 |
| `pairMissPer48` | 1 a 200 |
| `deviceFlowPercent` | 10 a 100 |
| `verifiesKnownPerSecond` | 1 a 5 000 |
| `verifiesKnownPerHousePercent` | 1 a 100 |
| `verifiesPerIpPerSecondShort` | 1 a 1 000 |
| `verifiesPer48PerSecondShort` | 1 a 10 000 |
| `houseBytesPerHour` | 64 MiB a 256 GiB |
| `houseBytesPerDay` | 256 MiB a 4 096 GiB |

**Os limites também são conferidos uns contra os outros.** Na partida, um limite que passa de outro do qual depende impede o relay de subir, e a mensagem nomeia os dois (`limites em conflito: RELAY_LIMIT_MAX_PENDING não pode passar de RELAY_LIMIT_MAX_CONNS`). As relações: `maxPending`, `connsPerIp4` e `connsPer48` até `maxConns`; os tetos por IP até os do `/48` (conexões, pendentes, casas, pontos de encontro, verificações); as casas até as conexões (`housesPerIp` até `connsPerIp`, `housesPerIp4` até `connsPerIp4`); `verifiesPerIpPerSecondShort` até `verifiesPer48PerSecondShort`; `verifiesKnownPerSecond` até `verifiesPerSecond`; `routeQueueBytes` até `houseBufferedBytes`, e este até `maxBufferedBytes`; `banBaseMs` até `banMaxMs`; `houseBytesPerHour` até `houseBytesPerDay`.

**Constantes do fio: não mudam.** Cinco valores são da especificação, o que casas e aparelhos esperam de qualquer relay, e nenhuma variável os muda (`RELAY_LIMIT_MAX_OUTER`, por exemplo, impede o relay de subir):

| Constante | Valor | O que é |
|---|---|---|
| `maxPreAuth` | 4096 bytes | Maior quadro antes de a conexão provar quem é. Os bytes de uma conexão pendente são contados conforme chegam: passou disso (com folga para o cabeçalho), ela cai na hora, sem esperar o quadro terminar. |
| `maxOuter` | 262 152 bytes | Maior quadro depois de autenticado; é também o `maxPayload` do WebSocket. |
| `authDeadlineMs` | 10 000 | Tempo que uma conexão tem para se autenticar. |
| `failDelayMs` | 500 | Atraso das recusas uniformes (todas parecem iguais e saem no mesmo tempo). Baixar isso desligaria o freio da recusa. |
| `routesPerHouse` | 32 | Aparelhos conectados ao mesmo tempo em uma casa. |

Os limites ajustáveis:

| Limite | Padrão | O que protege | Variável |
|---|---|---|---|
| `idleMs` | 90 000 | Conexão sem nenhum quadro por esse tempo é fechada. | `RELAY_LIMIT_IDLE_MS` |
| `secondHousePingMs` | 5 000 | Tempo que a primeira casa tem para responder quando uma segunda prova a mesma chave. | `RELAY_LIMIT_SECOND_HOUSE_PING_MS` |
| `connsPerIp` | 20 | Conexões simultâneas por bloco IPv6 `/64` (para IPv4, veja `connsPerIp4`). | `RELAY_LIMIT_CONNS_PER_IP` |
| `pendingPerIp` | 5 | Conexões ainda não autenticadas por IP. | `RELAY_LIMIT_PENDING_PER_IP` |
| `housesPerIp` | 6 | Conexões de casa por bloco IPv6 `/64` (autenticadas ou não): três casas, cada uma com uma segunda conexão enquanto reconecta. | `RELAY_LIMIT_HOUSES_PER_IP` |
| `connsPerIp4` | 100 | Conexões simultâneas por endereço IPv4, que um CGNAT divide entre muitos assinantes (o `connsPerIp` vale para o `/64` IPv6). | `RELAY_LIMIT_CONNS_PER_IP4` |
| `housesPerIp4` | 30 | Conexões de casa por endereço IPv4. | `RELAY_LIMIT_HOUSES_PER_IP4` |
| `connsPer48` | 200 | Conexões simultâneas por bloco IPv6 `/48` (dez vezes o limite por `/64`). | `RELAY_LIMIT_CONNS_PER48` |
| `pendingPer48` | 50 | Conexões ainda não autenticadas por bloco IPv6 `/48`. | `RELAY_LIMIT_PENDING_PER48` |
| `housesPer48` | 60 | Conexões de casa por bloco IPv6 `/48`. | `RELAY_LIMIT_HOUSES_PER48` |
| `verifiesPer48PerMinute` | 600 | Verificações de assinatura por bloco IPv6 `/48` por minuto. Acima disso, a recusa uniforme sai sem verificar. | `RELAY_LIMIT_VERIFIES_PER48_PER_MINUTE` |
| `pairMissPerIp` | 5 | Pontos de encontro (pareamento) tentados por IP na janela abaixo: cada pedido de escuta da casa e cada tentativa do aparelho, ache alguém ou não. Perguntar se um código está em uso custa o mesmo que adivinhar um. Uma escuta de código já em uso por outra casa gasta também uma das escutas da hora. Acima disso, todo pareamento desse IP é recusado, dos dois lados. | `RELAY_LIMIT_PAIR_MISS_PER_IP` |
| `pairMissPer48` | 50 | O mesmo, por bloco IPv6 `/48`. | `RELAY_LIMIT_PAIR_MISS_PER48` |
| `pairMissWindowMs` | 60 000 | Janela do limite anterior. | `RELAY_LIMIT_PAIR_MISS_WINDOW_MS` |
| `pairFailPerIp` | 10 | Pareamentos de um IP que acabaram antes de a máquina se provar ao aparelho, na janela abaixo. Acima disso, todo pareamento desse IP é recusado até a janela acabar. A casa não é afetada, e um pareamento que a própria casa encerra não conta para o IP (um vizinho de NAT com uma casa falsa não trava o IP de todos). Cada código de pareamento aceita no máximo 3 entradas; na quarta, o relay descarta a escuta. | `RELAY_LIMIT_PAIR_FAIL_PER_IP` |
| `pairFailWindowMs` | 3 600 000 | Janela do limite anterior. | `RELAY_LIMIT_PAIR_FAIL_WINDOW_MS` |
| `maxPairFailIps` | 10 000 | IPs com pareamentos falhos guardados ao mesmo tempo (o mais antigo sai primeiro). | `RELAY_LIMIT_MAX_PAIR_FAIL_IPS` |
| `routeQueueBytes` | 1 048 576 | Bytes na fila para um aparelho. Acima disso, a rota dele cai. | `RELAY_LIMIT_ROUTE_QUEUE_BYTES` |
| `houseQueueBytes` | 8 388 608 | Bytes na fila para uma casa. Da metade do teto em diante (o menor entre este e `houseBufferedBytes`), os aparelhos pareados dela são pausados até a fila baixar de um quarto. Acima do teto, a rota que escreve cai. | `RELAY_LIMIT_HOUSE_QUEUE_BYTES` |
| `houseBufferedBytes` | 4 194 304 | Bytes em todas as filas de uma casa juntas (a conexão dela e as rotas dos aparelhos). Acima disso cai a maior fila daquela casa (o aparelho lento, não o rápido que recebe); se a maior é a da própria casa, cai a rota que escreve nela. Enquanto for menor que `houseQueueBytes`, é também o teto da fila da casa. | `RELAY_LIMIT_HOUSE_BUFFERED_BYTES` |
| `listensPerHour` | 10 | Pareamentos abertos por casa por hora (um ativo por vez). | `RELAY_LIMIT_LISTENS_PER_HOUR` |
| `houseDiscards` | 3 | Quadros de uma casa para rotas que nunca existiram antes de a conexão dela ser fechada. | `RELAY_LIMIT_HOUSE_DISCARDS` |
| `maxConns` | 10 000 | Conexões no processo inteiro. Cheio, ele não recusa a conexão nova de um IP com poucas: derruba uma do IP (ou `/48`) que tem mais, de preferência uma pendente, depois um aparelho, por último uma casa. Veja a capacidade sob ataque na seção 7. | `RELAY_LIMIT_MAX_CONNS` |
| `maxPending` | 2 000 | Conexões ainda não autenticadas no processo inteiro (20 % de `maxConns`; se mudar `maxConns`, mude este na mesma proporção). Cheio, ele não recusa a conexão nova: derruba a pendente mais antiga do IP (ou `/48`) que tem mais pendentes, de preferência uma que ainda não mandou nada. | `RELAY_LIMIT_MAX_PENDING` |
| `maxRateIps` | 20 000 | IPs (e blocos `/48`) com contadores de taxa guardados ao mesmo tempo. Cheia, a tabela esquece o mais antigo, de preferência um sem conexão aberta; ela nunca recusa um IP novo. | `RELAY_LIMIT_MAX_RATE_IPS` |
| `maxAccounts` | 20 000 | Contas de casa (o que cada casa usou) guardadas ao mesmo tempo. | `RELAY_LIMIT_MAX_ACCOUNTS` |
| `accountTtlMs` | 3 600 000 | Uma conta sem uso por esse tempo é esquecida. | `RELAY_LIMIT_ACCOUNT_TTL_MS` |
| `routeFramesPerSecond` | 1 000 | Quadros repassados por segundo, por casa e por sentido. | `RELAY_LIMIT_ROUTE_FRAMES_PER_SECOND` |
| `routeFramesBurst` | 4 000 | Quadros de uma vez por sentido (4 s na taxa cheia). | `RELAY_LIMIT_ROUTE_FRAMES_BURST` |
| `routeBytesPerSecond` | 4 194 304 | Bytes repassados por segundo, por casa e por sentido. | `RELAY_LIMIT_ROUTE_BYTES_PER_SECOND` |
| `routeBytesBurst` | 41 943 040 | Bytes de uma vez por sentido. | `RELAY_LIMIT_ROUTE_BYTES_BURST` |
| `deviceFlowPercent` | 50 | Cada aparelho tem o próprio limite de taxa no sentido aparelho para casa, esta porcentagem do da casa. Um aparelho pareado que passa do seu é pausado: o relay para de ler a conexão dele até o limite se recompor, sem derrubar nada nem perder quadro. Um aparelho sozinho não esvazia o da casa; se vários juntos esvaziam, são pausados o que mais gastou no segundo e o que está escrevendo. | `RELAY_LIMIT_DEVICE_FLOW_PERCENT` |
| `houseBytesPerHour` | 4 294 967 296 (4 GiB) | Bytes que uma casa repassa por hora, os dois sentidos somados. Passou disso, as rotas dela são recusadas como estouro de limite até a hora acabar. O padrão fica cerca de duas vezes acima de uma casa bem usada (quatro aparelhos espiando fotos de aba por uma hora dão cerca de 2,1 GiB); o teto freia quem repassa um filme, não quem usa. | `RELAY_LIMIT_HOUSE_BYTES_PER_HOUR` |
| `houseBytesPerDay` | 34 359 738 368 (32 GiB) | O mesmo, por dia. | `RELAY_LIMIT_HOUSE_BYTES_PER_DAY` |
| `floodsPerIp` | 5 | Estouros de rotas de **pareamento** de um IP para uma mesma casa, na janela abaixo. Acima disso, todo pareamento desse IP com aquela casa leva a recusa uniforme. Aparelho já pareado nunca é recusado por isso, mesmo atrás do mesmo IP; as outras casas também seguem. | `RELAY_LIMIT_FLOODS_PER_IP` |
| `floodWindowMs` | 600 000 | Janela do limite anterior. | `RELAY_LIMIT_FLOOD_WINDOW_MS` |
| `denyPerMinute` | 30 | Quadros de revogação (`H_DENY`) por minuto, por casa. | `RELAY_LIMIT_DENY_PER_MINUTE` |
| `denyBurst` | 16 | Quadros de revogação de uma vez. | `RELAY_LIMIT_DENY_BURST` |
| `controlPerSecond` | 20 | Quadros de controle da casa por segundo (ping, pong, fechar rota, abrir e cancelar pareamento). | `RELAY_LIMIT_CONTROL_PER_SECOND` |
| `controlBurst` | 100 | Quadros de controle de uma vez. | `RELAY_LIMIT_CONTROL_BURST` |
| `violationsToBan` | 5 | Violações na janela abaixo que banem uma casa. | `RELAY_LIMIT_VIOLATIONS_TO_BAN` |
| `violationWindowMs` | 600 000 | Janela de contagem das violações. | `RELAY_LIMIT_VIOLATION_WINDOW_MS` |
| `violationGapMs` | 1 000 | Excessos da mesma casa dentro desse intervalo não contam de novo: uma enxurrada é uma violação por segundo. | `RELAY_LIMIT_VIOLATION_GAP_MS` |
| `banBaseMs` | 60 000 | Duração do primeiro banimento automático. | `RELAY_LIMIT_BAN_BASE_MS` |
| `banMaxMs` | 3 600 000 | Duração máxima de um banimento automático. | `RELAY_LIMIT_BAN_MAX_MS` |
| `banMemoryMs` | 86 400 000 | Por quanto tempo, depois de um banimento acabar, o relay lembra dele para o próximo ser mais longo. | `RELAY_LIMIT_BAN_MEMORY_MS` |
| `maxAutoBans` | 10 000 | Registros de banimento automático guardados (o mais antigo sai primeiro). | `RELAY_LIMIT_MAX_AUTO_BANS` |
| `maxOperatorBans` | 10 000 | Entradas da lista do operador. O que passar é cortado, e o corte vai para o log. | `RELAY_LIMIT_MAX_OPERATOR_BANS` |
| `maxBufferedBytes` | 268 435 456 | Bytes esperando em todos os sockets juntos. Acima disso, nunca cai quem escreve: as casas que mais ocupam perdem as maiores filas. A fila de um aparelho que não lê cai como rota lenta, sem custo para a casa; só quando o cortado é o socket da própria casa (bytes para a casa que ela não lê) a casa leva uma violação. | `RELAY_LIMIT_MAX_BUFFERED_BYTES` |
| `bufferedShedPercent` | 50 | Depois de estourar `maxBufferedBytes`, o relay corta filas até ficar com esta porcentagem do teto. | `RELAY_LIMIT_BUFFERED_SHED_PERCENT` |
| `verifiesPerIpPerMinute` | 60 | Verificações de assinatura por IP por minuto. Acima disso, a recusa uniforme sai sem verificar. | `RELAY_LIMIT_VERIFIES_PER_IP_PER_MINUTE` |
| `verifiesPerSecond` | 1 000 | Verificações de assinatura por segundo no processo inteiro. Acima disso, a recusa uniforme sai sem verificar, e o aparelho ou a casa tenta de novo. | `RELAY_LIMIT_VERIFIES_PER_SECOND` |
| `verifiesKnownPerSecond` | 200 | Faixa à parte, além da anterior, para casas que o relay já conhece (conta vista na última hora e nenhuma violação nos últimos 10 minutos) e para os aparelhos de uma casa assim que está online. Com o orçamento do processo tomado por estranhos, quem é de casa ainda entra. | `RELAY_LIMIT_VERIFIES_KNOWN_PER_SECOND` |
| `verifiesKnownPerHousePercent` | 10 | Quanto da faixa anterior uma única casa pode tomar em um segundo, em porcentagem. Conta por casa, não por IP: um CGNAT com muitas casas não é freado por isso. Um estranho com casas próprias, conhecidas e bem-comportadas, toma a sua fatia e não a dos outros. | `RELAY_LIMIT_VERIFIES_KNOWN_PER_HOUSE_PERCENT` |
| `verifiesPerIpPerSecondShort` | 1 | Com o orçamento do processo abaixo da metade, cada IP verifica no máximo isso por segundo: o que sobra é dividido, não tomado por quem pede mais rápido. | `RELAY_LIMIT_VERIFIES_PER_IP_PER_SECOND_SHORT` |
| `verifiesPer48PerSecondShort` | 10 | O mesmo, por bloco IPv6 `/48`. | `RELAY_LIMIT_VERIFIES_PER48_PER_SECOND_SHORT` |

### Muitos aparelhos atrás de um IP (CGNAT, NAT, redes de empresa)

No Brasil o CGNAT é a regra: uma operadora móvel põe milhares de assinantes atrás de um IPv4 só. Por isso um endereço IPv4 tem tetos próprios, maiores que os de um `/64` IPv6 (que é de uma assinante só): `connsPerIp4` (100 conexões) e `housesPerIp4` (30 conexões de casa). O estouro de um pareamento conta por par (IP, casa) e só recusa novos pareamentos, então um vizinho de CGNAT não tranca a entrada dos outros nas casas deles, nem a de um aparelho já pareado na mesma casa.

**O resíduo, com números.** Todos atrás do mesmo IPv4 ainda dividem, por esse IPv4:

- 100 conexões abertas ao mesmo tempo, e 30 delas de casa;
- 5 conexões em aperto de mão ao mesmo tempo (`pendingPerIp`): seis celulares abrindo o app no mesmo instante, o sexto espera a vez e tenta de novo;
- 60 verificações de assinatura por minuto (`verifiesPerIpPerMinute`): umas 60 entradas de aparelho ou de casa por minuto;
- 5 tentativas de ponto de encontro (pareamento) por minuto (`pairMissPerIp`).

Passou disso, quem chega leva `429` ou a recusa uniforme, e tenta de novo depois. Um atacante atrás do mesmo IPv4 consegue gastar essas cotas de todos; para tirar o relay inteiro do ar ele precisa de muitos endereços, e os tetos do processo (`maxConns`, `maxPending`, verificações) abrem espaço à custa da chave que tem mais.

- Se os seus usuários costumam compartilhar rede, suba `RELAY_LIMIT_CONNS_PER_IP4`, e `RELAY_LIMIT_VERIFIES_PER_IP_PER_MINUTE` na mesma proporção (três verificações por conexão que um IP costuma reabrir por minuto).

### IPv6

Para endereços IPv6 o relay conta por bloco `/64`, não por endereço: uma assinante recebe um `/64` inteiro, e contar os endereços um a um deixaria uma única pessoa encher a tabela. Na prática, todos os dispositivos de uma mesma rede IPv6 doméstica dividem o mesmo contador. Acima do `/64` há um segundo contador, por bloco `/48` (um *tunnel broker* entrega um `/48` inteiro de graça), com os limites `*Per48`, dez vezes os do `/64`. Valem as mesmas orientações do NAT. Endereços IPv4 mapeados (`::ffff:a.b.c.d`) são tratados como IPv4.

## 5. Banimento

O relay bane uma casa pelo identificador dela (64 dígitos hexadecimais). Para a casa e para os aparelhos dela, uma casa banida aparece como casa offline: não há mensagem de "você foi banido".

### Automático

Só conta contra a casa o que a própria casa escreve: cada excesso de um limite de taxa no sentido casa para aparelho (quadros, bytes), nos quadros de revogação e nos de controle, o teto de quadros descartados e o corte do socket da própria casa quando ela segura o teto global de buffer sem ler. O excesso no sentido aparelho para casa nunca conta contra a casa: o aparelho pareado é só pausado até o limite se recompor (`deviceFlowPercent`), sem corte e sem castigo; a rota de pareamento, que ainda é de um estranho, cai, e o IP dela conta um excesso (`floodsPerIp`). Assim um aparelho roubado não consegue banir a própria casa e impedir que a revogação chegue ao relay. As regras, todas ajustáveis na seção 4:

- Excessos da mesma casa com menos de 1 s entre eles contam como uma violação só.
- 5 violações em 10 minutos banem a casa.
- O primeiro banimento dura 60 s. Cada novo banimento dentro de 24 h após o fim do anterior dobra a duração, até 1 hora.
- O banimento é por identificador de casa: reconectar não zera.
- O relay guarda até 10 000 registros e descarta o mais antigo.

### Do operador

Um arquivo de texto, uma casa por linha:

```text
# casas banidas
0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  # motivo, se quiser
```

- Cada linha é um identificador de casa: 64 dígitos hexadecimais em minúsculas.
- `#` começa um comentário (linha inteira ou fim de linha). Linhas vazias são ignoradas.
- Linha que não é nenhuma dessas coisas é ignorada e contada em `skipped` no log (o texto dela não vai para o log).
- Arquivo maior que 8 MiB não é lido.
- O arquivo é lido antes de a porta abrir. Se não existir ou não puder ser lido, o relay não sobe.
- Cada banimento do arquivo vale até a próxima recarga.

Para recarregar sem reiniciar, envie `SIGHUP` ao processo (`kill -HUP <pid>`). A lista inteira é substituída; os banimentos automáticos continuam. Uma casa banida que está online perde a conexão na hora. Se o arquivo sumiu ou não pôde ser lido na recarga, a lista anterior fica e o log traz `bans.reload-failed` com o motivo.

**No Windows não existe `SIGHUP`.** O relay registra o tratador mas o sistema nunca o dispara. Para mudar a lista no Windows, reinicie o processo.

**De onde vem o identificador:** o relay não escreve o identificador de nenhuma casa no log (de propósito). Não existe, neste pacote, ferramenta que o liste para o operador. Ele tem de chegar de fora, por exemplo da própria pessoa dona da casa.

### Prefixos recusados

Contra um ataque que vem de um bloco de endereços, o banimento por casa não basta: casas falsas não custam nada. Para isso há uma segunda lista, de prefixos de IP, em `--deny-prefixes ARQUIVO` (ou `RELAY_DENY_PREFIXES`):

```text
# ataque de 29/11, visto no refusedTop do relay.stats
198.51.100.0/24
2001:db8:aa::/48
203.0.113.9
```

- Uma faixa (`CIDR`) ou um endereço solto por linha, IPv4 ou IPv6; `#` começa um comentário; linhas vazias são ignoradas.
- Linha inválida é ignorada e contada em `skipped` na linha `prefixes.loaded` (o texto dela não vai para o log). O relay guarda até 10 000 entradas; o que passar também é contado em `skipped`.
- Uma conexão de dentro de um prefixo da lista leva `403` antes de qualquer outro trabalho, e conta no `refusedTop`.
- O arquivo é lido antes de a porta abrir; se não existir ou não puder ser lido, o relay não sobe. O `SIGHUP` relê este arquivo junto com o de banimento; se ele sumiu na recarga, a lista anterior fica e o log traz `prefixes.reload-failed`.
- **Cuidado com blocos de operadora.** Um `/24` de CGNAT móvel pode ser de milhares de pessoas honestas. Prefira o bloco mais estreito que pega o ataque, e tire da lista quando ele passar.
- **Recarregar não derruba o que já está aberto.** A lista só barra conexões novas. Os sockets já admitidos de um bloco recém-listado continuam abertos até se fecharem sozinhos. Só reiniciar o processo os tira, e reiniciar tira todo mundo. Contra um ataque que já está dentro, a lista segura a reentrada, não expulsa.
- Como o banimento, o `SIGHUP` não existe no Windows. O tratador só é registrado quando há `--bans` ou `--deny-prefixes`.

Para achar o bloco: o campo `refusedTop` de cada `relay.stats` (seção 6).

## 6. Observação

Os logs saem no stdout, um objeto JSON por linha, sempre com `t` (horário em ISO) e `event`. Redirecione para o seu sistema de logs (journald, Docker, arquivo com rotação).

**As recusas e os limites saem agregados.** Um estranho consegue provocar milhares de recusas por segundo, e uma linha para cada uma encheria o disco. Por isso os eventos do núcleo saem uma vez por segundo por tipo, com a contagem em `n`: `{"event":"limit.verify","leg":"device","scope":"ip","n":412}`. O tipo é o evento com os campos de texto dele (`leg`, `scope`, `dir`, `reason`...); os campos numéricos de cada ocorrência não aparecem. Saem como acontecem, sem agregar, os eventos do processo (`relay.*`), dos dois arquivos do operador (`bans.*`, `prefixes.*`), o que o operador fez na lista de banimento (`ban.operator`, `ban.operator-full`, `ban.list`, `ban.lifted`, `ban.truncated`) e `core.error`. O banimento automático (`ban.auto`) e o despejo de registros (`ban.evict`) saem agregados: casas falsas descartáveis conseguem se fazer banir de propósito, muitas por segundo.

**Configure a rotação, mesmo assim.** Com agregação, o volume fica pequeno, mas sem teto de disco ele cresce para sempre:

- **journald:** em `/etc/systemd/journald.conf`, defina `SystemMaxUse=` (por exemplo `SystemMaxUse=1G`) e reinicie o `systemd-journald`.
- **Docker** (quando houver imagem): o driver `json-file` padrão não roda os arquivos. Suba com `--log-opt max-size=10m --log-opt max-file=5`, ou o equivalente `logging.options` no Compose.
- **Arquivo:** `logrotate` com `size` e `rotate`.

**O que o log grava de origem, sem rodeio.** Nenhuma linha traz o endereço IP de uma conexão, o identificador de uma casa, um bilhete ou uma prova. O relay guarda isso só na memória, enquanto precisa. Mas **o log não é "sem IP"**: a cada período, o `relay.stats` grava em `refusedTop` os 5 blocos de rede com mais recusas, com a contagem (por exemplo `198.51.100.0/24=812`): um `/24` quando é IPv4, um `/48` quando é IPv6. Esses blocos entram no log porque é por eles que o operador acha de onde vem um ataque. Três coisas a saber:

- Um `/24` pode ser a rede de uma empresa ou de uma operadora, e **um `/48` IPv6 pode ser de uma pessoa só** (uma assinante recebe um bloco inteiro). Trate o `refusedTop` como dado pessoal em potencial.
- O bloco aparece só quando teve recusas no período, nunca junto de um identificador de casa. Não dá para ligar o bloco a uma casa pelo log.
- Horários e volumes das linhas também dizem algo sobre o uso.

Linhas que o processo principal escreve:

| Evento | Quando | Campos |
|---|---|---|
| `relay.listening` | Ao subir | `port`, `aud`, `origins` (quantidade, ou `any`), `proxies` (quantidade), `bans` e `denyPrefixes` (`file` ou `none`) |
| `relay.limits` | Ao subir, só se você mudou algum limite | os limites mudados e seus valores |
| `relay.warning` | Ao subir, com uma configuração arriscada (hoje: `--trust-proxy` sem `--origins`, que só parte com `--allow-any-origin`) | `reason`, `detail` |
| `relay.stats` | A cada `RELAY_STATS_MS` (60 s) | ver abaixo |
| `relay.stopped` | Ao parar por `SIGINT` ou `SIGTERM` | `signal`, `peers`, `houses`, `routes`, `listens`, `ips` |
| `relay.failed` | Quando não consegue subir | `error` |
| `bans.loaded` | Ao carregar ou recarregar o arquivo | `size`, `skipped` |
| `bans.reload-failed` | Recarga que não funcionou | `reason` |
| `prefixes.loaded` | Ao carregar ou recarregar o arquivo de prefixos | `size`, `skipped` |
| `prefixes.reload-failed` | Recarga do arquivo de prefixos que não funcionou | `reason` |

Campos de `relay.stats`:

- `peers`: conexões abertas agora.
- `houses`: casas online.
- `routes`: aparelhos conectados (rotas abertas).
- `listens`: pareamentos esperando.
- `ips`: endereços (ou blocos `/64`) com conexão aberta.
- `rateIps`: endereços e blocos com contadores de taxa guardados (`maxRateIps`).
- `pending`: conexões ainda não autenticadas (`maxPending`).
- `buffered`: bytes esperando em todos os sockets, como vistos por último (`maxBufferedBytes`).
- `pairFailIps`: endereços com pareamentos falhos guardados.
- `queued`: itens esperando prazo (autenticação e recusas atrasadas).
- `peakBuffered`: maior fila vista em um socket antes de escrever nele.
- `banned`: casas banidas agora (operador e automático).
- `accounts`: contas de casa guardadas.
- `violations`: violações contadas desde que o processo subiu.
- `refusedTop`: os 5 blocos (`/24` IPv4 ou `/48` IPv6) com mais recusas desde a linha anterior, como `198.51.100.0/24=812,2001:db8:aa::/48=40` (e `other=N` se os blocos passaram de 4 096). É por aqui que se descobre de onde vem um ataque, para pôr o bloco na lista de prefixos recusados.
- `rss` e `heapUsed`: memória do processo, em bytes.

Eventos do núcleo, para diagnóstico, agregados como acima. Todos vêm com campos pequenos, nunca com identificadores: `limit.conns`, `limit.prefix`, `limit.flood`, `limit.pair-entries`, `limit.house-buffered`, `limit.buffered-shed`, `limit.rate-evict`, `pair.rv-in-use`, `pair.fail`, `limit.rate`, `limit.deny-rate`, `limit.control`, `limit.deny`, `limit.listen`, `limit.pair-miss`, `limit.routes`, `limit.verify`, `limit.buffered`, `route.pause`, `route.slow`, `route.discard`, `ban.auto`, `ban.operator`, `ban.operator-full`, `ban.lifted`, `ban.list`, `ban.truncated`, `ban.evict`, `account.evict`, `house.up`, `house.down`, `house.replaced`, `house.second-refused`, `house.refused`, `house.error`, `device.refused`, `device.error`, `auth.deadline`, `frame.text`, `frame.unexpected`, `frame.too-big`, `frame.malformed`, `core.error`.

Sinais úteis:

- `limit.conns` com frequência: conexões acima de `connsPerIp`, `housesPerIp`, dos limites por `/48`, de `maxPending` ou de `maxConns` (veja NAT na seção 4).
- `limit.buffered-shed`: o teto global de buffer estourou e o relay cortou as filas de quem mais ocupava. Uma vez ou outra sob carga alta, é o freio funcionando; seguido, com `ban.auto` logo depois, são casas que não leem segurando memória de propósito.
- `route.pause`: o relay parou de ler um aparelho pareado por um tempo. `scope` diz por quê: `route` (passou do próprio limite), `house` (os aparelhos juntos passaram do da casa) ou `queue` (a casa está lenta para ler). Ninguém caiu; seguido, é um aparelho mandando demais ou uma casa com rede ruim.
- `limit.verify` com `scope` `process`: o orçamento de verificações do processo (`verifiesPerSecond`) se esgotou. Em rajada curta (o relay acabou de subir e todas as casas voltam), é esperado; contínuo, é alguém forçando verificações.
- `ban.auto`: uma casa passou dos limites (`strikes` e `ms` dizem quantas vezes e por quanto tempo).
- `core.error`: um defeito no relay custou uma conexão. Guarde a linha e avise os mantenedores.

**Retenção sugerida: 7 dias.** O log não tem IP completo, mas tem blocos de rede (`refusedTop`) e horários, e um bloco pode identificar uma pessoa. Quanto menor a retenção, melhor: 7 dias bastam para ver um ataque e agir. Se o seu proxy guarda log de acesso, ele guarda o IP inteiro: desligue-o ou tire o IP (o `remote/relay/Caddyfile.example` deixa o log de acesso desligado). O relay não grava nada em disco; a retenção dos logs é sua. Um texto de retenção para quem oferece o serviço a terceiros está em rascunho em `docs/remote/legal/retencao-e-banimento.md`.

## 7. Capacidade

**Capacidade sob ataque.** Um atacante com muitas chaves (endereços IPv4, ou blocos `/48` IPv6) consegue ocupar conexões admitidas com casas falsas e aparelhos delas, sem violar nada. Com `maxConns` cheio, cada conexão nova toma o lugar de uma da chave que tem mais, então ninguém fica de fora enquanto o atacante tiver mais conexões por chave que os honestos. O que sobra para os honestos, no pior caso, é `maxConns` dividido pelo número de chaves do atacante, por chave: com 10 000 e um atacante de 500 chaves, cada chave fica com cerca de 20 conexões, e uma casa honesta com os seus aparelhos ainda cabe na dela. Contra um atacante com milhares de chaves, a saída é mais processos (ou `maxConns` maior, com memória para isso) e a lista de prefixos recusados (seção 5).

A bancada de carga roda o relay em um processo filho e simula casas e aparelhos reais (admissão com bilhete, quadros nos dois sentidos, entra e sai contínuo).

```sh
cd remote/relay && npm ci                                  # uma vez
cd ../..
node remote/relay/bench/run.ts                             # padrão: 20 casas x 5 aparelhos, 1 min
node remote/relay/bench/run.ts --houses 250 --devices 20 --minutes 5
node remote/relay/bench/run.ts --houses 500 --devices 20 --minutes 30 --rss-max-mb 1024
```

(`npm run bench` dentro de `remote/relay` roda o mesmo `bench/run.ts`.) O relatório sai em JSON na pasta temporária do sistema (`tether-relay-bench/`), ou onde `--out` ou `RELAY_BENCH_OUT_DIR` apontarem. O código de saída é 0 quando tudo passa e 1 quando algo reprova. A lista completa de opções e o que cada número significa estão em `bench/README.md`.

Como ler o veredito:

- **Heap pós-GC:** "plano" é bom (cresce menos que 5% por hora). "Inconclusivo" aparece em janelas curtas (menos de 5 min) e não reprova; para provar que não há vazamento, rode 30 minutos.
- **RSS:** o máximo de memória do processo, contra `--rss-max-mb` (512 por padrão).
- **Repasse (p99):** tempo entre quem envia e quem recebe, contra `--p99-max-ms` (250 por padrão). Como a bancada roda na mesma máquina, o número inclui o atraso do próprio laço dela.
- **Perdas:** deve ser zero.
- **Carga honesta:** violações, casas banidas, rotas derrubadas por limite e recusas devem ser zero. Se não forem, o achado é sobre os limites.

### O que um processo aguenta

**Um processo do relay é uma linha de execução só** (o laço de eventos do Node). Casas e aparelhos dividem essa linha, e a conta é de CPU, não de memória.

- Na medição de referência, um processo repassou cerca de **16 000 quadros por segundo**, perto de **59 µs de CPU por quadro**.
- **250 casas com 20 aparelhos cada** (5 250 conexões), a 1 quadro por segundo por sentido, passam com **p99 de repasse de 27 ms** e zero perdas na bancada.
- **500 casas com 20 aparelhos cada** (10 500 conexões), no mesmo ritmo, **saturam** o processo: o laço não dá conta dos quadros.
- Quadros por segundo são o que conta, não conexões. Um terminal sendo espiado manda muito mais que 1 quadro por segundo, então uma casa em uso pesado gasta a parte de várias casas paradas.

**Acima disso, a saída é mais de um processo.** O repositório **ainda não traz o arranjo de vários processos**: não há balanceador, nem divisão de casas entre processos, nem um relay que se escale por si. O que existe é um processo, e cada processo guarda os seus limites e as suas contas. Dois processos soltos atrás do mesmo endereço não servem: a casa e os aparelhos dela têm de cair no mesmo processo, e nada aqui garante isso. Quem precisar passar de cerca de 250 casas de uso real hoje tem de desenhar essa divisão por conta própria (por exemplo, um relay por grupo de casas, cada um com o seu endereço e o seu `aud`).

Memória: com 5 250 conexões, cerca de 275 MB de RSS. Com 10 500, a estimativa do README da bancada é de 450 a 750 MB, e atenção: o padrão de `maxConns` é 10 000, abaixo disso. A bancada sobe esse limite sozinha acima de 10 000 conexões; em produção você teria de subir `RELAY_LIMIT_MAX_CONNS` também. A carga de 500 x 20 por 30 minutos, com a regra do heap, não deve ser tratada como capacidade comprovada.

## 8. Apontar o tether para o seu relay

Pela tela do tether (a tela de acesso remoto):

1. Escolha "Relay próprio".
2. Em "Endereço do relay", informe o endereço com o caminho da casa, por exemplo `wss://relay.exemplo.com/v1/house`. Só `wss://` é aceito; `ws://` só para `localhost`; sem usuário nem senha no endereço.
3. Em "Endereço do app do celular", informe onde o app web está publicado, por exemplo `https://app.exemplo.com/`. Só `https://` (ou `http://` para `localhost`), sem usuário, senha nem `#`. É esse endereço que o QR do pareamento abre.
4. Clique em "Ligar" (ou "Salvar", se já usa um relay próprio).

Se já havia aparelhos pareados em outro relay, a tela avisa: "Ao trocar de relay, os aparelhos pareados deixam de entrar. Você vai parear cada um de novo." Isso acontece porque os bilhetes dos aparelhos carregam o `aud` do relay (seção 3). Trocar de relay com aparelhos pareados exige confirmação.

**Na linha de comando:** `tether remote on <endereço-do-relay> [--web <endereço-do-app>] [--confirm]` existe, mas é só de bancada: funciona apenas com a variável `TETHER_TEST_REMOTE=1` no ambiente da CLI e do tetherd, e o código a descreve como "uma bandeira de teste, nunca para uso". Para uso real, a tela é o caminho. A CLI de uso normal tem `tether remote status`, `tether remote off` e `tether remote revoke <aparelho>`.

**O app web:** o app que o aparelho abre fica em `remote/web/`. O build (`node remote/web/build.mjs --relay wss://relay.exemplo.com`) grava o endereço do relay (só o host, sem caminho) no app e na política de segurança da página. Publique a pasta gerada (`remote/web/dist` por padrão) em um endereço `https://`, e use esse mesmo endereço em `--origins` e na tela do tether. Este guia não cobre a escolha do servidor estático, mas os cabeçalhos abaixo são obrigatórios.

### Cabeçalhos obrigatórios da origem do app

O app guarda a chave de admissão do aparelho e mostra tudo o que a casa mostra. O servidor que o publica tem de mandar, em toda resposta:

- **Origem dedicada.** O app mora sozinho no seu endereço (por exemplo `https://app.exemplo.com`), sem outro site, outro app nem conteúdo enviado por usuários na mesma origem. Qualquer script nessa origem lê o que o app lê.
- **`Content-Security-Policy` com `frame-ancestors 'none'`**, por cabeçalho (a tag `<meta>` não vale para `frame-ancestors`). Sem isso, outra página põe o app numa moldura e engana o toque da pessoa. Mantenha a política que o build grava no app e acrescente essa diretiva no cabeçalho.
- **`Strict-Transport-Security: max-age=31536000; includeSubDomains`** (HSTS): o navegador nunca mais abre o app por `http://`.
- **`Cross-Origin-Opener-Policy: same-origin`** (COOP): uma janela aberta por outro site não fica com referência ao app.
- **`Referrer-Policy: no-referrer`**: o endereço do app não vaza para os sites em que a pessoa toca.

Mais dois cuidados, que o `Caddyfile.example` também traz:

- **`Cache-Control: no-cache`** para `index.html`, `sw.js`, `release.json` e `release.sig`: são os arquivos pelos quais o app se atualiza e confere o release assinado, e uma cópia velha em cache atrasaria uma atualização ou uma correção. O resto pode ficar em cache.
- **Sem log de acesso**, ou sem o IP.

O bloco `app.example.org` do `remote/relay/Caddyfile.example` é a receita pronta, com os cabeçalhos acima. (`npm run remote:web:serve` serve a pasta só em `localhost`, para prova no celular; não é para publicar.)

Se o build já entrega uma `Content-Security-Policy` por cabeçalho, junte `frame-ancestors 'none'` a ela em vez de mandar duas.

## 9. Docker

O pacote traz `remote/relay/Dockerfile` (`node:24-alpine`, usuário `node`, só o `ws` como dependência). A imagem oficial ainda não foi publicada, e **ninguém construiu esta imagem até agora**: o Dockerfile e o teste de fumaça existem, mas nunca rodaram contra um Docker de verdade. Construa a sua e rode o teste de fumaça antes de confiar nela. O contexto de build é a **raiz do repositório**, porque o relay importa `src/remote/`; o que entra na imagem é só `src/remote/` e `remote/relay/src/` (a lista está em `remote/relay/Dockerfile.dockerignore`).

```sh
docker build -f remote/relay/Dockerfile -t tether-relay:$(git rev-parse --short HEAD) .

docker run -d --name relay --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:8787:8787 \
  -e RELAY_AUD=relay.exemplo.com \
  -e RELAY_ORIGINS=https://app.exemplo.com \
  -e RELAY_TRUST_PROXY=<endereço-do-proxy> \
  tether-relay:<sha>
```

- **Sistema de arquivos só leitura:** o relay não grava nada em disco, então `--read-only` funciona sem `--tmpfs`. Arquivos de `RELAY_BANS` e `RELAY_DENY_PREFIXES` entram por volume montado `:ro` (`-v /etc/relay/bans.txt:/etc/relay/bans.txt:ro -e RELAY_BANS=/etc/relay/bans.txt`); recarregue com `docker kill -s HUP relay` (a recarga não derruba os sockets já abertos, seção 5).
- **Variáveis que importam:** `RELAY_AUD` (obrigatória na prática, seção 3), `RELAY_ORIGINS` (seção 2), `RELAY_TRUST_PROXY` (só o endereço do proxy; na rede do Docker, o endereço do contêiner dele, nunca a faixa da ponte, seção 2; sem `RELAY_ORIGINS`, o relay não parte), `RELAY_BANS`, `RELAY_DENY_PREFIXES`, `RELAY_LIMIT_*` (seção 4) e `RELAY_STATS_MS`. A imagem já define `RELAY_HOST=0.0.0.0` (dentro do contêiner o relay precisa escutar em todas as interfaces) e `RELAY_PORT=8787`.
- **Porta:** publique só para o proxy. Com o proxy na mesma máquina, `-p 127.0.0.1:8787:8787` mantém o relay fora da internet; o TLS termina no proxy (seção 2).
- **Saúde:** a imagem tem `HEALTHCHECK` contra `/healthz`; `docker ps` mostra `healthy`. Use o mesmo endereço no seu orquestrador.
- **Logs:** saem no stdout, uma linha JSON por evento (seção 6). Configure a rotação do driver: `--log-opt max-size=10m --log-opt max-file=5`.
- **Parada:** `docker stop` manda `SIGTERM`; o relay fecha os sockets e sai com 0.
- **Teste de fumaça:** `node --test remote/relay/test/docker.smoke.ts`, na raiz do repositório, constrói a imagem, sobe, espera ficar saudável, confere a recusa de um quadro inválido e derruba. Sem o comando `docker`, ele pula.

## 10. Resíduos conhecidos

O que este desenho não esconde, mesmo com a cifra de ponta a ponta:

- **Ritmo e tamanho.** Quem observa a rede (o relay, o seu provedor, o proxy) vê quando as mensagens passam e o tamanho delas, e pode inferir atividade sem ler nada: por exemplo, que alguém está digitando, ou que uma foto de aba foi enviada.
- **Número de aparelhos.** O relay sabe quantos aparelhos cada casa tem conectados em cada momento.
- **Teclado "Senha".** O modo "Senha" do teclado não repete o texto na tela, mas o ritmo das teclas continua visível como tráfego, pelo mesmo motivo do primeiro item.
- **Endereços IP e horários** de casas e aparelhos, como na seção 1. No log, só os blocos do `refusedTop` (seção 6).

### Limites aceitos

Dois resíduos que o desenho conhece e aceitou, a terceira leitura de segurança (T8S-4 e T8S-5):

- **Várias rotas do mesmo bilhete somam baldes e podem esvaziar o balde da casa.** Cada rota tem um balde de taxa no sentido aparelho para casa, de `deviceFlowPercent` (50 %) do da casa, e o relay não soma as rotas de um mesmo bilhete. Um aparelho roubado que abre duas ou três rotas com o mesmo bilhete passa de 100 % e esvazia o balde da casa. Os outros aparelhos dessa casa são pausados quando escrevem com o balde vazio, e a conversa deles fica lenta enquanto o abuso durar. **Ninguém é punido nem cai por isso**: a casa não leva violação, e nenhum bilhete é recusado. É degradação, não bloqueio; quem tira o aparelho roubado é a revogação.
- **A tabela do `refusedTop` guarda quem chegou primeiro.** Ela tem 4 096 blocos por período; o que passar vai para `other=N`. Um atacante pode mandar uma recusa de cada um de 4 096 blocos no começo do período para encher a tabela, e o bloco do ataque de verdade fica escondido em `other`. Se o `refusedTop` só mostrar `other=N` com N alto, o operador deve desconfiar disso e olhar o proxy. A recarga da lista de prefixos, por sua vez, não derruba o que já está aberto (seção 5).

### O que ainda falta antes de abrir um serviço a terceiros

O que **já existe** no repositório:

- **Release assinado do app web.** O manifesto `release.json` com a assinatura `release.sig`, e o aparelho confere o que baixou. O método está em `remote/web/RELEASE.md`.
- **Rascunhos jurídicos** em `docs/remote/legal/`: termos de uso, política de privacidade e retenção e banimento. São rascunhos, sem revisão de advogado.
- **Modelo formal do protocolo** em `docs/remote/model/`, para conferência por ferramenta de prova. É modelo do desenho, não prova do código.
- **Dockerfile e teste de fumaça** do relay (seção 9). A imagem nunca foi construída.

O que **falta**:

- Construir e testar a imagem Docker de verdade, e publicá-la com tag fixa.
- Revisão de advogado dos termos, da política de privacidade e da adequação à LGPD.
- Passar de um processo: o arranjo de vários processos (seção 7).
- A carga longa de 500 casas x 20 aparelhos, com a regra do heap, para ter capacidade comprovada.
- Uma ferramenta que entregue ao operador o identificador de uma casa a banir (seção 5).

Para uso próprio ou de um grupo que se conhece, nada disso impede de rodar. Para oferecer o relay ao público, trate como pendência.
