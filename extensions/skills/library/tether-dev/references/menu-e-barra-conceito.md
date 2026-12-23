# Menu e barra: um conceito, duas construções

Leia antes de planejar qualquer interface com ação. Aqui está **o conceito**: o que é barra, o que é menu, quando usar cada um e o que a pessoa pode mudar. **Como ligar** uma barra e o seu ⋯ pela API está na seção 10.

## 1. Quando usar barra, quando usar menu

Um **menu** é onde a pessoa acha tudo o que pode fazer com uma coisa. Uma **barra** é onde ela alcança, sem abrir nada, o que mais faz. **A barra é a faixa de fixados do menu, levada para a própria coisa**: o cabeçalho, a guia, a linha de uma lista. Por isso a resposta quase nunca é "um ou outro":

| A coisa | O que ela tem |
|---|---|
| está sempre à vista e tem ações (guia, painel, prancheta, linha de lista) | **barra** na própria coisa, com os fixados e o ⋯ no fim, **e** o menu completo no botão direito |
| não tem onde pôr uma barra (um link no texto, um ícone, um nome numa fala) | **menu** no botão direito, com a faixa no topo |
| não tem ação nenhuma | nem barra nem menu |

As duas portas abrem o mesmo menu, com uma diferença:

| Porta | O que abre | Por quê |
|---|---|---|
| **⋯ da barra** | o menu **sem a faixa** | a barra já é a faixa; mostrá-la de novo repete os botões ao lado deles |
| **Botão direito** | o menu **completo, com a faixa** | ali a pessoa não partiu da barra |

**O teste rápido:** se a linha tem um ⋯, ela é uma barra, e os fixados têm de estar nela. Um ⋯ sozinho que abre um menu com faixa é uma barra que ficou escondida dentro do menu.

**Um erro que aconteceu.** Na lista de membros de um canal, a linha de cada membro tinha só o ⋯, e ele abria o menu com a faixa dentro. A pessoa abria um menu para achar os botões que deviam estar na linha. O certo: os fixados (por exemplo, Silenciar e Tirar) na própria linha, o ⋯ no fim abrindo o menu sem a faixa, e o botão direito na linha abrindo o menu completo.

## 2. A base comum

Quatro peças, escritas uma vez, servem ao menu e à barra.

**Ações com id que não muda.** Cada ação e cada grupo têm um id estável (`tab.rename`, `group:Novo`). O rótulo é para a pessoa; o id é para o sistema: é por ele que a marca é gravada e o atalho é achado. Nada compara ações pelo texto. Linha sem id não aceita marca.

**Uma árvore, um desenhista.** As ações de uma coisa formam uma árvore, e o núcleo a desenha. Nenhuma tela desenha menu ou barra à mão: uma coisa nova entra declarando as suas ações. Grupo com um item só mostra o item na linha; grupo vazio some.

**Três marcas da pessoa, independentes,** para ações e grupos:

| Marca | O que faz |
|---|---|
| **Ocultar** | a ação passa a repousar em `Ocultos ›`, não no seu lugar |
| **Estrela** | tira a ação do repouso e a põe nas linhas rápidas, no topo do menu |
| **Alfinete** (pin) | **acrescenta** a ação à faixa ou à barra; não a tira de lugar nenhum |

Elas se combinam. Oculta e com estrela, a ação aparece só nas rápidas. Oculta e com alfinete, aparece na barra e em `Ocultos`. As linhas de fechar só aceitam o alfinete. Uma linha **de menu** que representa um objeto vivo (um item por painel aberto, por exemplo) não aceita marca: o id dela não dura.

**Um documento de estado.** Menu e barra leem as mesmas marcas; marcar num lugar muda o outro na hora (seção 8).

## 3. A ordem do menu

Sempre esta, com um traço entre os blocos:

1. a **faixa** dos fixados, com o ⚙ na ponta direita (fora no ⋯ da barra);
2. as **linhas rápidas** (estrela);
3. o **corpo**: ações próprias da coisa, grupos e ações comuns;
4. os **ajustes**: `Ocultos ›` e `Ações rápidas…`;
5. o **bloco de fechar**, com **Fechar como a última linha, sempre**.

- **O atalho e as marcas dividem o mesmo espaço à direita da linha:** em repouso, o atalho; sob o mouse, as marcas. Passar o mouse não muda o tamanho nem a posição de nada.
- **Marcar é editar:** clicar numa marca não fecha o menu, que se rearruma no lugar. Clicar no nome executa e fecha.
- **Sem nenhum fixado,** a faixa convida a fixar ações e mantém o ⚙, para o lugar dele não mudar.

**No ⋯ da barra, as ações fixadas continuam no corpo do menu,** porque é ali que a pessoa as desafixa. O que não volta é a faixa. Não filtre as linhas à mão.

**Linha com controle.** Uma linha pode levar um interruptor ou uma escolha entre poucas opções. Mudar aplica na hora e não fecha o menu. Espaço e Enter alternam; ← e → trocam a opção. O valor mora com o dono da preferência, nunca na linha. Ela aceita as três marcas e, fixada, vira um botão que alterna ou passa à próxima opção.

## 4. O visual do fixado

Cada fixado tem escolhas próprias, guardadas pelo id:

| Escolha | Valores | Padrão |
|---|---|---|
| **Modo** | padrão · secundário · primário · risco · destaque | padrão |
| **Texto** | ligado ou desligado | desligado |
| **Lado na barra** (`side`) | esquerda ou direita | direita |
| **Lado na faixa do menu** (`menuSide`) | esquerda ou direita | esquerda |

- O modo é uma aparência do tema, nunca uma cor fixa: *padrão* não tem fundo, *secundário* tem um contorno discreto, *primário* usa a cor de ação, *risco* a de perigo e *destaque* a de realce.
- O ícone sempre aparece; o texto é opcional. Ação sem ícone é sempre texto.
- Um grupo fixado é um botão com setinha que abre o submenu.
- A dica do botão traz o nome e o atalho.
- **Botão direito no fixado** abre o menu dele: modos, Mostrar texto, lados e, por último, Desafixar. **Arrastar** muda a ordem; na barra e na faixa, soltar no espaço do meio troca o lado. Os dois lados são independentes.

**Quem fixa é a pessoa.** O código declara a ação e, se quiser, um fixado de fábrica. Fixe de fábrica só o que ela faz o tempo todo.

## 5. Quando falta espaço

A barra mede o próprio espaço e recolhe sozinha:

1. os fixados com ícone perdem o texto;
2. depois saem inteiros.

Nos dois passos a ordem é por modo: padrão, secundário, risco, destaque, primário; dentro de um modo, do fim para o começo. **O ⋯ nunca sai**, e o que saiu continua no menu. Não esconda botões por conta própria.

## 6. A barra da prancheta

É a mesma barra, levada ao título da prancheta, e o núcleo é o único que a desenha: a prancheta declara nome, contexto e ações.

- **Uma ordem só:** nome · contexto | fixados | ⋯ | X. O ⋯ e o X existem em toda prancheta, no mesmo lugar, e nunca saem.
- **Com painéis dentro,** as abas ocupam o lugar do nome, numa barra só.
- **Faltou espaço:** o contexto cede primeiro, depois os fixados (seção 5) e por fim o nome, com reticências. Com abas, elas encolhem, e as que não cabem vão para o "+N"; a ativa fica.

O passo a passo está em [como-fazer-uma-prancheta.md](./como-fazer-uma-prancheta.md).

**Ações com estado,** em qualquer barra:

- Liga e desliga é uma ação só, com estado (`checked`): ligada, aparece na cor de ação com um fundo leve.
- **A barra não pula.** A ação que não vale agora fica no lugar, desabilitada.
- A exceção é o par que se troca no mesmo lugar (Pausar ↔ Retomar): os dois dividem um `slot`, e a marca da pessoa vale para ambos.

## 7. Níveis de customização

Quem faz a interface escolhe, por superfície, quanto a pessoa pode mexer:

| Nível | A pessoa pode |
|---|---|
| `fixo` | nada |
| `marcar` | ocultar, estrela, alfinete |
| `ajustar` | + visual do fixado e ordem por arraste |
| `completo` (o padrão) | + o editor: o ⚙ e "Ações rápidas…" |

Fique no `completo`, a menos que haja um motivo para fechar. O nível é da interface, não da pessoa: não mora no documento de estado.

## 8. O documento de estado

Três camadas: **as ações declaradas**, **os fixados de fábrica** e **as marcas da pessoa**. Cada uma guarda só o que difere da de baixo. As marcas ficam por **superfície**, um nome estável para cada tipo de coisa (`pane-header`, `ext:<extensão>:<menu>`):

```json
{
  "version": 1,
  "menus": {
    "ext:channels:member": {
      "pins": [{ "id": "channels.mute", "mode": "primary", "text": true }],
      "starred": ["channels.talk"],
      "hidden": ["channels.deafen"],
      "unpinned": ["channels.remove"]
    }
  }
}
```

- **A superfície é do tipo, não do item:** fixar na linha de um membro vale para todos os membros.
- A superfície `*` vale para todas; uma superfície com nome a sobrescreve lista a lista, mesmo com a lista vazia.
- A ordem da lista é a ordem na tela.
- Só se grava o que difere do padrão.
- Um fixado de fábrica que a pessoa tirou vai para `unpinned` e continua fora, mesmo que ela fixe outras ações. Um fixado de fábrica novo aparece para quem nunca o tirou.
- Id desconhecido não é erro: fica guardado e é ignorado onde não existe.

Id e superfície ficam gravados na pessoa: mudar um deles apaga as marcas dela.

## 9. Desempenho

- Uma mudança de marca avisa só a superfície que ela tocou.
- Menu fechado não custa nada: a árvore nasce quando ele abre.
- A barra só se mede quando o conteúdo ou a largura muda. Fora de vista, marca que ficou velha e paga ao aparecer.
- Numa lista longa, quem faz a lista monta a barra só das linhas à vista.

O porquê dessas regras está em [janela-leve.md](./janela-leve.md).

## 10. Como ligar pela API

**Uma barra:** `ui.kit.actionBar(options)`, numa prancheta, numa guia ou numa linha de lista. Ponha `element` na página, chame `changed()` quando as linhas mudarem e `dispose()` ao sair.

| Opção | O que é |
|---|---|
| `menu` | o nome da barra dentro da extensão (`card`, `task`); a superfície gravada é `ext:<extensão>:<menu>`. Barras com as mesmas ações dividem o mesmo nome, que nunca muda |
| `menuLabel` | como a tela "Ações rápidas…" chama essa barra |
| `label` | o nome acessível da barra ("Ações da tarefa") |
| `entries()` | todas as linhas do ⋯ (`ContextMenuItem`, com `id`); as que têm `pin` são os fixados de fábrica: `'icon'`, `'primary'` (ícone e texto) ou `'highlight'` |
| `tabRows()` | só na barra de uma guia: `() => ui.panes.tabMenuEntries(paneId)` |

- **A barra desenha os fixados contra a mesma lista que o ⋯ mostra.** `ui.kit.actionBar` já garante isso: todo item que a pessoa fixar vira botão, com o ícone e o `run` da linha.
- **Na barra de uma guia, passe `tabRows`.** Assim o ⋯ traz também o menu da guia, com o Espiar fixado de fábrica. Uma linha sua com o mesmo `id` de uma linha da guia aparece uma vez só, no lugar da sua. Só um ⋯ por guia leva o menu dela.
- **`changed()` e não `refresh()`** para o que muda sem gesto: fora de vista, a barra só marca que ficou velha.

**O botão direito:** `ui.menus.context(x, y, linhas, quemAbriu, { menu, label })`, com o mesmo `menu` da barra para as marcas valerem nos dois, abre o menu completo, com a faixa.

**Uma lista de valores** (as opções de um ajuste) não é uma superfície de ações: passe `{ menu, plain: true }` e as linhas saem como vieram, sem marcas nem faixa. Com `above: true`, o `y` é a borda de cima de quem abriu e o menu abre para cima.

**Linhas em menus do tether:** na guia, `ui.panes.tabMenu(provider)`; na guia de agente, `ui.agents.tabMenu(provider)`; na mesa, `ui.desks.menu(provider)`; no menu ≡, `contributes.menus.app`. Quando a linha é a sua forma de uma ação do núcleo (`pane.copy-link`, `pane.move`, `pane.rename`, `pane.close`), diga em `sameAs`.

## 11. Antes de entregar

- [ ] Os fixados estão na própria coisa, e não só dentro do ⋯.
- [ ] O ⋯ da barra abre o menu sem a faixa; o botão direito abre o completo.
- [ ] Toda linha tem id estável, e a superfície é do tipo, não do item.
- [ ] Nada foi desenhado à mão: nem botão na barra, nem menu.
- [ ] Fechar é a última linha.
- [ ] Uma ação do núcleo aparece uma vez só (`sameAs`).

