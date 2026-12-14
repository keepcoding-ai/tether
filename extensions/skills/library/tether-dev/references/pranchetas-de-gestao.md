# Pranchetas de gestão: Guias, Computador e Processos

> Os caminhos de código citados aqui (`app/`, `src/`, `extensions/`, `test/`, `docs/`) são do repositório do tether: só com o clone. Sem ele, use a API e as regras, e não procure os arquivos.

As três pranchetas mostram o que os agentes abriram e usam: guias de navegador, sessões do computador e processos de fundo. Elas seguem o mesmo molde (`app/renderer/resource-pad.ts`). O contrato de prazos vive em `app/shared/resource-lease.ts`; a retenção dos fechados, em `app/shared/resource-life.ts`. A forma geral de uma prancheta está em [como-fazer-uma-prancheta.md](./como-fazer-uma-prancheta.md).

A premissa: quem abre guias, usa o computador e sobe processos é sempre uma IA. Gerir o estado do recurso é responsabilidade do agente; a pessoa supervisiona e só decide o que nenhum agente resolve.

## Para pessoas

### O que cada prancheta mostra

- **Guias.** Suas guias vêm primeiro (a ativa tem destaque; elas não têm prazo), depois um grupo por agente com o resumo dele. O mesmo site pedido por vários agentes vira um login só. Ctrl+Shift+T reabre a última guia sua fechada.
- **Computador.** Um cartão mostra quem está no mouse agora, com o botão Parar (Ctrl+Alt+Esc). A lista tem uma linha por sessão, não por ação. O detalhe de uma sessão é o replay (abaixo).
- **Processos.** A memória livre fica no topo. Cada linha traz porta, prazo com motivo e memória. O detalhe traz a ficha (dono, para quê, prazo e prorrogações, portas, memória, quem precisa) e a saída.

Nas três: uma linha por item (nome em cima, detalhe apagado embaixo, estado à direita), ações ao passar o mouse, busca e filtro (por dono e por estado) no ⋯. O estado do momento aparece no contexto da barra (por exemplo "4 rodando · 2,2 GB").

### Faixa de pedidos

Pedidos nunca empilham. Na lista, um pedido é só um selo na linha do agente. No topo, uma faixa de uma linha mostra o total por tipo ("7 pedidos · 5 logins · 2 confirmações") e some quando não há pedidos. A faixa abre a fila, uma tela interna da prancheta: os pedidos se agrupam por tipo, têm ação em lote e pedidos iguais de vários agentes viram uma linha só ("Entrar uma vez"). Só sobe o que nenhum agente resolve sozinho: login, confirmação, erro que deixou um agente parado, conflito entre agentes, memória baixa.

### Detalhe e navegação

Lista, detalhe, voltar. O detalhe ocupa a prancheta inteira e a esquerda da barra vira uma trilha ("‹ Computador / nome"). O ‹, o clique no nome da prancheta ou o Esc voltam ao mesmo ponto da lista. A fila de pedidos, os Fechados e o problema usam o mesmo padrão.

### Rodapé de fechados

Uma linha fixa no rodapé mostra "Fechados N" com o prazo de retenção e o botão Limpar; ela some quando N = 0. O clique abre a tela dos fechados. Cada linha diz quem fechou e por quê: fechou ao terminar, prazo vencido, você fechou, dono sumiu, caiu e o agente não religou. A ação de cada linha muda: Reabrir (Guias), Ver (Computador), Saída e Religar (Processos). O ✕ tira só aquele item; Limpar tira todos. A retenção é a configuração `resources.retentionDays` (padrão 30 dias), uma só para todos os recursos.

### Replay (Computador)

O tether grava uma captura pequena (320 px) depois de cada ação que muda a tela, mesmo sem o agente pedir. O detalhe da sessão tem dois modos:

- **Carrossel** (ao entrar): setas ‹ › sobre a imagem, ou ← →.
- **Tocando**: ▶ ou espaço. As imagens passam sozinhas, as setas somem e ❚❚ pausa; ao pausar ou chegar ao fim, volta ao Carrossel. Velocidade 1×, 2× ou 4×.

Em cada imagem: o ponto da ação (amarelo; vermelho quando falhou), a legenda com hora, ação e resultado, e a barra de progresso. A lista de ações embaixo é a navegação manual: clicar numa ação pula para ela. Ações repetidas se juntam ("12 capturas da tela"); o JSON nunca aparece cru.

### Problema

Ao abrir um item com problema, o detalhe mostra, nesta ordem: o problema e o estado dele ("esperando você"); o que cada lado precisa; as opções, cada uma com a consequência e uma recomendada; os botões Aplicar e Adiar; o que já aconteceu (linha do tempo, tentativas do agente, aviso aos donos, quando virou pedido); a ficha do recurso. Uma das opções é sempre "deixar os agentes resolverem", com prazo para voltar a você. Em Processos, os problemas típicos são porta em conflito e memória baixa (livre abaixo de max(1 GB, 8%)).

## Para agentes

### Ciclo de vida

1. **Declare o propósito** ao abrir: toda guia, sessão ou processo seu tem dono e para quê.
2. **Use o prazo padrão** do tipo; peça outro só com motivo.
3. **Renove com motivo** antes de vencer, até o teto do tipo. O tether cobra você (nunca a pessoa) perto do vencimento; sem resposta, fecha o recurso com o motivo "prazo vencido".
4. **Feche o que não usa mais.** Feche (volta pela lista de fechados) o que você ou a pessoa pode retomar; apague o que ninguém mais precisa. Quando um agente morre, o que era dele passa a quem herda a frente; sem herdeiro, o tether fecha.

| Recurso | Padrão | Teto sem frente | Como pedir |
|---|---|---|---|
| Guia | 30 min sem uso | 8 h | `WebLease`, logo depois de `WebNewTab` ou antes de vencer, com motivo |
| Sessão do computador | o controle volta após 5 min parado; 1 h seguida de uso | 1 h | `ComputerSession` com a ação `lease` |
| Processo | 4 h, mesmo rodando | 24 h | `tether proc lease <nome> <tempo> --reason "…"`, ou na partida `tether proc start --lease 8h --lease-reason "…"` |

Acima do teto, só com uma frente que declare o uso. `--lease` sem `--lease-reason` é recusado. O motivo é uma linha de até 200 caracteres. Processos iniciados antes de existirem os prazos aparecem como "sem prazo" até alguém pedir um.

Para fechar ou apagar: `WebCloseTab` e `WebDeleteTab` (guias; `WebClosedTabs` lista as fechadas), as ações `close` e `delete` de `ComputerSession`, e `tether proc stop` / `rm` (processos). Detalhes de processos na skill `tether:processes`.
