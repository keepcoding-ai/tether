# Bancada de carga do relay

Casas que se autenticam, aparelhos admitidos por `D_ADMIT` com bilhete válido, quadros nos dois sentidos com carimbo
de tempo no corpo, e entra e sai contínuo de aparelhos e de casas. O relay roda num processo filho próprio
(`relay-child.ts`, com `--expose-gc`), para a memória medida ser só a dele; os clientes ficam no processo da bancada.

```sh
cd remote/relay && npm ci                        # uma vez
node remote/relay/bench/run.ts                   # padrão: 20 casas × 5 aparelhos, 1 min
node remote/relay/bench/run.ts --houses 100 --devices 10 --minutes 2
node remote/relay/bench/run.ts --houses 500 --devices 20 --minutes 30 --rss-max-mb 1024   # a carga cheia
```

| flag | padrão | o que é |
|---|---|---|
| `--houses` | 20 | casas |
| `--devices` | 5 | aparelhos por casa (até 32, as rotas de uma casa) |
| `--minutes` | 1 | duração da carga, depois da rampa |
| `--churn` | 0.1 | fração dos aparelhos que sai e volta por minuto |
| `--house-churn` | 0.02 | fração das casas que cai e volta por minuto (os aparelhos dela caem junto e voltam depois) |
| `--rate` | 2 | quadros por segundo por rota, em cada sentido |
| `--bytes` | 256 | tamanho do corpo roteado |
| `--ramp` | 200 | sockets novos por segundo, no máximo (rampa e reconexões) |
| `--nat` | 1 | aparelhos atrás de um mesmo endereço |
| `--sample-s` | 5 a 30 | intervalo das amostras |
| `--rss-max-mb` | 512 | teto do RSS do relay |
| `--p99-max-ms` | 250 | teto do p99 de repasse |
| `--heap-diff` | desligado | dois retratos do heap do relay (depois do aquecimento e no fim da carga), ao lado do relatório |
| `--out` | `RELAY_BENCH_OUT_DIR`, senão `tether-relay-bench/` no diretório temporário do sistema | relatório JSON (nunca dentro do repositório) |

Os limites do relay ficam no padrão. A única exceção é `maxConns`, que sobe para 1,25 × os sockets quando a carga
passa de 10 000, porque um processo só segura todos. Cada socket leva um `X-Forwarded-For` sintético (casa
`10.x.y.z`, aparelho `11.x.y.z`) e o relay confia no loopback como proxy, o caminho real atrás do proxy. Assim
`connsPerIp` continua em 20.

## O que cada número quer dizer

- **heap pós-GC**: `heapUsed` do relay depois de dois GC completos, a cada amostra. O veredito faz a regressão linear
  das amostras depois do aquecimento (25% da carga, até 5 min). "Plano" quer dizer crescer menos que 5% do heap médio
  por hora (piso de 256 KiB/h). Um vazamento que pesa em escala, de algumas centenas de bytes por rota que entra e
  sai, fica muito acima disso. "Inconclusivo" aparece com menos de 4 amostras, com menos de 5 min de janela (numa
  janela curta o que se mede é o JIT aquecendo) ou com inclinação dentro de dois erros-padrão. Inconclusivo não
  reprova. O relatório traz também a inclinação sem o espaço de código do V8 e os bytes por entrada de aparelho.
- **RSS**: o máximo do processo do relay em todas as amostras, contra `--rss-max-mb`.
- **repasse**: tempo de quem envia até quem recebe, nos dois sentidos, num histograma de baldes de 2%. A medida
  "sem GC forçado" deixa de fora os quadros que cruzaram um GC pedido pela bancada, e é ela que vai ao veredito. Os
  dois processos rodam na mesma máquina, então o número inclui o laço da bancada (o `atraso do laço p99` de cada
  amostra). No Windows o relógio de timers tem cerca de 15 ms.
- **perdas**: lacunas na sequência de uma rota, mais os quadros não entregues em rota que caiu sem a bancada pedir,
  mais o que faltava 2 s depois de parar o tráfego. Antes de fechar uma rota de propósito a bancada para de enviar
  por 300 ms, e o que ainda estava em voo nesse fechamento sai à parte (`emVooNoFechamentoPlanejado`).
- **carga honesta**: violações, casas banidas, rotas derrubadas por limite (`limit.rate`, `route.slow`), recusas de
  admissão e de casa, upgrades recusados (429). Numa carga honesta tudo isso é zero. Se não for, o achado é sobre os
  limites.

Com `--heap-diff`, `node remote/relay/bench/heap-diff.ts <antes> <depois>` soma tamanho e contagem por construtor ou
tipo nos dois retratos e mostra os 20 que mais cresceram. `--retainers <retrato> "Peer (object)"` mostra quem segura
os objetos de uma linha.

Código de saída 0 quando tudo passa e 1 quando algo reprova. No fim a bancada fecha os clientes, pede ao relay que
pare e espera o processo sair.

## Carga cheia: o que esperar

Medido no Windows com 100 × 10 (1 100 sockets): o relay ficou com cerca de 5 KB de heap e 30 a 60 KB de RSS por
socket, e a bancada com uns 40 KB por socket. Para 500 × 20 (10 500 sockets) isso dá algo entre 450 e 750 MB de RSS
no relay e cerca de 0,5 GB na bancada. A 2 quadros/s por rota são 40 000 quadros/s entre os dois processos, e um
processo só de bancada pode não dar conta. O sinal disso é o aviso "a bancada pulou quadros" e o atraso do laço
subindo. Nesse caso, baixe `--rate`.
