# Extensão de fora: criar, instalar e atualizar

> Os tipos citados aqui moram em [api/tether-ext.d.ts](./api/tether-ext.d.ts). O arquivo é longo: procure pelo nome da peça.

Uma extensão de fora é uma pasta com arquivos prontos. A pessoa a instala em ≡ › Extensões, e dali em diante ela é como as do próprio tether: aparece na lista, na paleta, nas barras e nas pranchetas; liga, desliga, atualiza e sai.

## Quem faz o quê

| Você | A pessoa |
|---|---|
| cria a pasta da extensão num lugar dela, nunca dentro do tether | abre ≡ › **Extensões** › **Instalar de uma pasta…** e escolhe a pasta |
| confere o que dá para conferir sem rodar | lê o cartão (de onde veio, onde roda, o que usa) e clica em **Instalar** |
| diz o caminho completo da pasta e o que reiniciar | reinicia quando quiser |

**Só a pessoa instala, liga, volta à versão anterior e tira.** Não existe comando, ferramenta ou link que faça isso por ela, e não é para você contornar: não clique pela tela dela, não escreva na pasta do tether nem no `settings.json`. Enquanto o cartão ou uma dessas perguntas está aberto, o uso do computador por agentes fica recusado; espere ela responder.

**Diga o risco antes de ela instalar:** não há isolamento. Uma extensão pode fazer no computador tudo o que a pessoa pode, mesmo a que só roda na janela.

## A pasta

```
<id>/
  manifest.json     obrigatório
  renderer.js       a metade da janela   (hosts: "renderer")
  main.js           a metade do app      (hosts: "main")
  daemon.js         a metade do tetherd  (hosts: "daemon")
  style.css         opcional: o estilo da metade da janela
  lib/…, imagens    opcional
```

- **JavaScript pronto, em módulos ES.** O tether não compila nada: sem TypeScript, sem JSX, sem `npm install`. Biblioteca de terceiros entra já embutida em arquivo da pasta; `node_modules` e `.git` não são copiados.
- **Só `import` relativo** (`./lib/x.js`), e, em `main.js` e `daemon.js`, os módulos do Node (`node:fs`). Nada do tether se importa: tudo chega pelo argumento de `activate`.
- **Só as metades de que precisa.** Cada uma que está em `hosts` exige o arquivo dela, com `export function activate(api)` que devolve a lista do que registrou.
- **Limites:** até 2.000 arquivos e 50 MB; sem atalhos (links) dentro dela; numa pasta deste computador, não da rede.
- **Na janela não há internet.** Quem precisa dela usa a metade do app ou a do tetherd.
- **Arranque curto:** cada arquivo tem 5 segundos para carregar. Trabalho demorado começa depois, por gesto.
- **Não dá para fazer de fora:** motor de agente novo, `devOnly`, `retired`, `daemonWhen`, `live` e `migrations`. O tether recusa com a causa.

## O `manifest.json`

É o `ExtensionManifest` dos tipos, só com dados. O que uma extensão de fora precisa dizer:

| Campo | Regra |
|---|---|
| `id` | minúsculas sem acento, números e hífen, começando por letra; diferente dos ids e das guias do tether. Nunca muda: o que a pessoa salvou depende dele |
| `version` | suba a cada entrega: é o que ela vê em "Versão 1.0.0 → 1.1.0" |
| `displayName`, `description` | como ela lê na lista |
| `hosts` | `"renderer"`, `"main"`, `"daemon"`: só os que têm arquivo |
| `engines.tether` | `"^1.0"`, a versão das extensões para a qual foi feita |
| `access` | obrigatório: frases curtas (até 200 letras) com o que ela usa e por quê. Aparecem no cartão como "O autor diz que ela usa". Diga a verdade inteira: arquivos, internet, programas, terminais |
| `requires` | ids de que ela depende. Instalar ou ligar liga também o que falta, e o cartão diz |
| `contributes` | comandos, teclas, pranchetas, guias, configurações. Todo id começa por `<id>.` |

Uma prancheta já ganha o comando de abrir e fechar, `pad.toggle.<id da prancheta>`, que pode ter tecla.

## Um exemplo inteiro

Uma prancheta com um contador que sobrevive ao reinício. Só a janela.

`contador/manifest.json`

```json
{
  "id": "contador",
  "version": "1.0.0",
  "displayName": "Contador",
  "description": "Uma prancheta que conta o que você quiser.",
  "hosts": ["renderer"],
  "engines": { "tether": "^1.0" },
  "access": ["Guarda o número da contagem no próprio tether; não usa arquivos nem internet"],
  "contributes": {
    "settings": {
      "total": { "type": "integer", "default": 0, "title": "Contagem atual" }
    },
    "commands": [
      { "command": "contador.add", "title": "Somar um", "category": "Contador", "icon": "plus" }
    ],
    "pads": [
      { "id": "contador.pad", "title": "Contador", "icon": "list-numbers", "defaultSide": "right", "scope": "global", "order": 90 }
    ]
  }
}
```

`contador/renderer.js`

```js
// @ts-check
/** @typedef {import('./tether-ext').TetherUi} TetherUi */

/** @param {TetherUi} ui */
export function activate(ui) {
  const total = () => Number(ui.settings.get('total') ?? 0)
  const add = () => ui.settings.set('total', total() + 1)

  const createView = () => {
    const element = document.createElement('div')
    element.className = 'contador'
    const number = element.appendChild(document.createElement('output'))
    const draw = () => { number.textContent = String(total()) }
    const bar = ui.kit.actionBar({
      menu: 'pad',
      label: 'Ações do contador',
      entries: () => [
        { id: 'contador.add', icon: 'plus', label: 'Somar um', pin: 'primary', run: add },
        { id: 'contador.clear', icon: 'broom', label: 'Zerar', run: () => ui.settings.set('total', 0) },
      ],
    })
    element.append(bar.element)
    const changes = ui.settings.onChange('total', draw)
    draw()
    return {
      element,
      focus: () => bar.element.querySelector('button')?.focus(),
      dispose: () => { changes.dispose(); bar.dispose() },
    }
  }

  return [
    ui.commands.registerCommand('contador.add', add),
    ui.pads.register({ id: 'contador.pad', create: createView }),
  ]
}
```

`contador/style.css`

```css
.contador { display: flex; align-items: center; gap: var(--gap); padding: 12px; color: var(--fg); font: 13px var(--ui); }
```

Copie `api/tether-ext.d.ts` para o lado do `renderer.js`: o editor passa a conferir os tipos.

**Guardar um valor.** Na janela, uma configuração declarada em `contributes.settings`, como acima: sobrevive ao reinício e a pessoa a vê em Configurações. No app, `api.state` guarda qualquer JSON que não seja configuração.

**Falar com as outras metades.** Com o app: `ui.ipc().invoke('canal')` na janela e `api.ipc().handle('canal', fn)` em `main.js`. Com o tetherd: `ui.daemon.request('verbo', args)` na janela e `api.requests.handle('verbo', fn)` em `daemon.js`; `ui.daemon.retrier(again)` pede de novo quando a conexão volta.

**Uma guia sua** (um painel com aba, em vez de prancheta): [como-fazer-uma-guia.md](./como-fazer-uma-guia.md) traz o manifesto e o registro, prontos para copiar.

**As peças da interface** vêm em `ui.kit`: `icon` e `setIcon` (os ícones do app), `actionBar` (a barra com o "⋮", que a pessoa personaliza como as outras), `select` (no lugar do `<select>`), `sumWork` (para não perder o que foi digitado numa guia) e `disposable`. Use-as em vez de refazer: ficam iguais às do app e acompanham o tema.

## Conferir antes de entregar

Você não roda a extensão dentro do tether; quem a vê funcionar primeiro é a pessoa. Confira o que dá:

1. `node --check` em cada `.js`, que acusa erro de escrita sem executar nada.
2. O `manifest.json` contra a tabela acima e os tipos. Se algo escapar, o tether recusa ao escolher a pasta e mostra todos os problemas de uma vez, cada um com o campo e a causa.
3. Toda regra pura (contas, textos, datas) num arquivo à parte, com um teste seu rodado pelo Node.
4. As listas de conferência de [janela-leve.md](./janela-leve.md) e de [menu-e-barra-conceito.md](./menu-e-barra-conceito.md), linha a linha.

## Entregar

Diga à pessoa, com o caminho completo da pasta:

1. Abra ≡ › Extensões e clique em "Instalar de uma pasta…".
2. Escolha a pasta, leia o cartão e clique em "Instalar".
3. Reinicie o app: "Reiniciar o app", na própria tela. Com `daemon.js`, use também "Reiniciar o tetherd…", no menu do app. Quem reinicia é ela.

E diga o que ela deve ver para saber que deu certo: qual prancheta, qual comando na paleta.

**Guarde a pasta de origem.** O tether trabalha com uma cópia: mudar a pasta não muda o que está instalado.

## Atualizar e consertar

- **Versão nova:** mude a pasta de origem, suba `version` e peça que ela use "Atualizar…" na linha da extensão. A versão de antes fica guardada, e "Voltar à versão anterior…" a traz de volta.
- **Não funcionou:** a linha dela em Extensões diz o estado e o motivo ("Desligada por falha", "Falhou ao ativar", "Não carregou"). Peça esse texto à pessoa, corrija a pasta e siga o caminho de "Atualizar…".
- **Uma extensão com defeito não impede o tether de abrir:** ela é desligada, com a causa. Em último caso, abrir o tether com a variável `TETHER_NO_EXTERNAL=1` deixa todas as de fora paradas.
- **Tirar:** "Tirar…" manda a cópia instalada para a Lixeira. As configurações e o lugar das guias ficam, para o caso de ela voltar.
