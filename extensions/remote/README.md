# remote: o acesso pelo celular e por outro computador

A extensão liga este tether a um servidor de ponte (o relay), pareia aparelhos e diz o que cada um pode. Três partes:

- `daemon.ts` e `daemon/`: os pedidos (`remote.*`, `pair.*`, `device.*`, `code.*`), o registro dos aparelhos, a chave do código e o portal (`src/remoted`), que fala com o relay.
- `renderer.ts` e `renderer/`: o ícone da barra e a tela **Aparelhos**, que a Regência também mostra em "Sistema".
- `rules.ts`: as regras puras dos dois lados.

O contrato da liberação da edição está em [docs/remote/liberar-edicao.md](../../docs/remote/liberar-edicao.md).

## A tela Aparelhos

| Arquivo | O que tem |
|---|---|
| `devices-view.ts` | A tela: o estado, os aparelhos com o "⋯", o servidor, a pergunta antes de um ato, a folha de adicionar aparelho |
| `devices-screen.ts` | As palavras e os estados dela |
| `code-view.ts` | A seção "Código do autenticador" e a folha que faz a chave (o QR e o primeiro código) |
| `code-rules.ts` | As palavras e os estados do código, e o que os jeitos de cada aparelho significam |
| `until-words.ts` | "até 14:35": a mesma frase aqui e no app web |

**A chave do código aparece uma vez.** O `uri` de `code.new` é a chave. Ele vive numa variável de uma função, vira pixels num
canvas e acaba ali: nada de atributo (um `path` de SVG a guardaria na página), estado, log ou área de transferência. O canvas
é esvaziado ao fechar a folha, ao confirmar e quando o prazo acaba. Enquanto o QR está na tela, a janela fica fora de capturas
e de compartilhamentos (`main.ts`, `shield`); sem essa proteção, o QR não aparece.

**Os jeitos de cada aparelho** ("Como libera a edição", no "⋯"): duas chaves e uma frase que diz no que dá: escreve, só lê ou
está trancado (`standing`, em `code-rules.ts`). Ligar ou desligar um jeito pergunta antes quando o aparelho deixa de
escrever, fica trancado ou passa a ler sem confirmar. Com um tetherd de antes, sem `code` no `remote.status`, a seção e as
chaves não aparecem.

## Do outro lado

A tela "Liberar edição" do app web fica em `remote/web/src`: `unlock-rules.ts` (o que oferecer e as palavras de cada erro),
`unlock-view.ts` (o desenho, no painel da sessão trancada e na caixa sobre a casa) e `unlock.ts` (a prova de um ato ou da
janela de 15 minutos).

## Testes

`ext.remote-code-screen`, `ext.remote-devices-screen`, `remote.web-unlock` (unitários) e `remote.unlock` (E2E: as duas telas
de verdade, com relay e casa descartáveis).
