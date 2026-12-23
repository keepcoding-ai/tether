# Uma prancheta, no código do tether

O contrato e as regras estão em [como-fazer-uma-prancheta.md](../../../../extensions/skills/library/tether-dev/references/como-fazer-uma-prancheta.md): leia primeiro. Aqui está o que só o repositório tem.

- **O contrato:** `extensions/types.ts` (`PadContribution`, o manifesto) e `app/renderer/ext-api.ts` (`PadType`, `PadHost`, `PadView`).
- **Quem desenha a barra:** `buildWrapper`, em `app/renderer/sidebars.ts`. O cartão é `.pad-card`, a barra é `.pad-head`, a primeira linha dele, e o corpo da vista é `.pad-body`. Com painéis dentro, a faixa de abas é o modo prancheta de `tab-strip.ts` (`.pad-head.pad-tabs`).
- **O que o teste barra:** `test/unit/arch.pad-head.test.ts`. Ninguém declara `absorbsHeader` (a opção antiga de a vista desenhar o próprio cabeçalho, aposentada), o contrato não tem opção de cabeçalho e nenhuma extensão nomeia as classes da barra (`pad-card`, `pad-head`, `pad-title`, `pad-context`, `pad-more`, `pad-close`…), nem no código nem no CSS.
- **Pranchetas de recurso** (Guias, Computador, Processos): o molde é `app/renderer/resource-pad.ts`; o contrato de prazos, `app/shared/resource-lease.ts`; a retenção dos fechados, `app/shared/resource-life.ts`. O que cada uma mostra: [pranchetas-de-gestao.md](../../../../extensions/skills/library/tether-dev/references/pranchetas-de-gestao.md).
