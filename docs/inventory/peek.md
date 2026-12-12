# Inventário: o ⤢ "Espiar" por tipo de guia

O ⤢ é uma linha só do cabeçalho da guia (`TabStripActions`, `app/renderer/tab-strip.ts`, uma por grupo do dockview; na sanfona é a barra do painel, na prancheta é a barra dela). A regra de quem a ganha é `app/renderer/peek-header-rules.ts` (`headerPeekOffered`); quem a abre é `peekPane(id, { lendVisible: true })` do `main.ts`: o cartão grande por cima, sem trocar de mesa, a guia viva emprestada (sem recarregar, sem cópia), Esc fecha. A linha tem o id do "Espiar" do menu da guia (`tab.peek`), então é a mesma coisa que a pessoa pode fixar de lá, e o menu não a repete.

Antes desta mudança o ⤢ existia em três lugares, cada um com botão e CSS próprios; hoje nenhum monta botão.

| Tipo (id) | O que é | Onde monta o cabeçalho | ⤢ antes | ⤢ agora |
|---|---|---|---|---|
| `terminal` com agente | agente (claude, codex, soul…) | cabeçalho comum (`TabStripActions`) | não (só Alt+clique e o menu) | sim; Esc dentro do terminal continua do programa |
| `terminal` shell | shell / terminal puro | idem | não | sim; idem |
| `note` | nota markdown (editor) | idem | não | sim |
| `md-preview` | prévia de markdown | idem | não | sim |
| `html-preview` | prévia de HTML | idem (a faixa interna `hp-strip` tinha botão próprio) | sim, `pv-expand` | sim, pelo cabeçalho; botão próprio removido |
| `image-preview` | prévia de imagem | idem (faixa `ip-strip` tinha botão próprio) | sim, `pv-expand` | sim, pelo cabeçalho; botão próprio removido |
| `web` | guia de navegador | idem (a barra `br-web-bar` tinha `br-web-expand`) | sim | sim, pelo cabeçalho; o clique duplo no fundo da barra segue |
| `channel` | canal | idem | não | sim |
| `process` | processo de fundo | idem | não | sim |
| `boards` | prancheta de mesa (quadro) | idem | não | sim (`peek: 'fresh'`: o cartão mostra uma cópia) |
| `issues` | issue / quadro de issues | idem | não | sim (`peek: 'fresh'`) |
| `efforts-workbench`, efforts (frente) | bancada e frente | idem | não | sim (a frente é `peek: 'fresh'`) |
| `regency` | regência (árvore) | idem | não | sim |
| `computer-replay` | replay do computer use | idem | não | sim |
| `settings`, `keybindings`, `perf`, `quick-actions`, `extensions` | telas de sistema | idem | não | sim |
| `empty` | guia vazia ("+", o seletor) | idem | não | **não, de propósito**: não há o que ver; o cartão mostraria um seletor em branco |
| marcador de extensão desligada (`DisabledPane`) | lugar guardado de um tipo cuja extensão está desligada | idem | não | **não, de propósito**: não há nada vivo; o cartão só diria que está desligada |
| tipo que declare `peek: 'none'` | (hoje nenhum) | idem | não | **não**: a guia só se revela, nunca é emprestada (`paneLendPlan`) |
| pranchetas laterais: arquivos (explorer), busca, sessões | pranchetas (`ui.pads`), não guias | barra da prancheta | não | fora do escopo: não são guias; as guias que elas abrem (nota, prévia) ganham o ⤢ no cabeçalho da prancheta que as contém |

Desvio conhecido: no terminal, Esc dentro do conteúdo é do programa (a interrupção do agente), então ali o cartão fecha por Esc fora do conteúdo (cabeçalho, rodapé), pelo ✕ ou clicando fora; nos demais tipos Esc fecha em qualquer ponto (`escInContentCloses`).
