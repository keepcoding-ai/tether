# Release assinado do aplicativo web

O aplicativo web da Regência remota só se instala no aparelho de outra pessoa se o release estiver assinado pela chave de
release do Guga. Essa chave mora cifrada no cofre da casa (`TETHER_WEB_RELEASE_KEY`, decisão do Guga em 14/12/2026), nunca
no repositório, no CI, no servidor ou numa mensagem. O service worker traz embutida a metade pública da chave.
Ao instalar uma versão nova, ele confere a assinatura do manifesto (`release.json` + `release.sig`) e o SHA-256 de cada
arquivo antes de guardar qualquer coisa. Se algo não conferir, a instalação é recusada, a versão anterior segue servindo e
o motivo aparece no console (`tether: a versão … do aplicativo foi recusada (…)`).

Sem `--release-key`, o build sai **sem assinatura**. Esse é o caso do desenvolvimento, da bancada e do E2E, e o build avisa
numa linha. Um build sem assinatura não se publica para outras pessoas.

## O caminho da casa: a chave no cofre

A ferramenta é a `tether-web-release.mjs`, em `.systems/tools/` do repositório da casa. Ela cria a chave em memória, grava-a
cifrada no cofre e assina a pasta de um build, sem nunca mostrar a privada. Os comandos estão no cabeçalho dela. As regras:

- **Cada versão só se assina com o "pode publicar" do Guga para aquela versão**, por escrito.
- A chave nasce uma vez. A ferramenta recusa criar outra por cima.
- Ninguém lê nem copia a privada, e ela não passa por argumento de comando, arquivo, log ou conversa. Só a pública sai.
- Quem controla esta máquina pode assinar. É o preço de não usar um meio removível.
- O `.env.keys` abre o cofre: perdê-lo é perder a chave. O Guga guarda uma cópia dele fora da máquina.

**Se a chave se perder:** crie outro par, com outro nome no cofre, faça o build com a pública nova e publique. O `sw.js` novo
chega pela rede, sem passar pelo antigo, e os aparelhos passam a aceitar a chave nova. O pareamento não muda.

**Se a chave vazar, ou houver suspeita:** troque-a do mesmo jeito, logo, e rode o `verify` contra o endereço publicado para
saber se a origem serve o que foi assinado. Até a troca, uma versão falsa com lacre válido passa na conferência.

As seções 1 e 3 descrevem o outro caminho, com a chave num meio removível. Ele continua valendo para quem preferir.

## 1. Gerar o par (uma vez)

Numa máquina de confiança, com a chave privada indo direto para um meio removível (pendrive cifrado, por exemplo):

```sh
node remote/web/sign-release.mjs keygen --private E:/tether-release/release.pem --public E:/tether-release/release.pub
```

- O comando recusa caminho de chave privada dentro do repositório, recusa sobrescrever arquivo existente e só imprime a
  chave pública.
- Faça uma segunda cópia da `release.pem` num lugar offline separado (outro pendrive ou papel num cofre). Perder a chave
  privada obriga a trocar a pública no build, e cada aparelho só aceita a chave nova depois de receber um `sw.js` novo.
- A chave pública (`release.pub`, uma linha base64url) não é segredo. Ela pode ficar no CI, na configuração do deploy ou
  num arquivo do repositório.
- Também serve uma chave gerada pelo openssl: `openssl genpkey -algorithm ed25519 -out release.pem` e
  `openssl pkey -in release.pem -pubout -out release.pub.pem`. O build aceita o PEM público.

## 2. Fazer o build de um release

```sh
node remote/web/build.mjs --relay wss://relay.exemplo --release-key <release.pub ou a chave em base64url>
```

A chave também entra por `REMOTE_WEB_RELEASE_KEY`. O build grava em `remote/web/dist/` o shell, o `sw.js` com a chave
pública embutida e o `release.json`, que é o manifesto ainda sem assinatura. O build pode rodar no CI. A assinatura nunca
roda no CI.

## 3. Assinar (offline, com o meio removível conectado)

Leve a pasta `dist/` inteira até a máquina onde a chave é conectada e rode:

```sh
node remote/web/sign-release.mjs sign --key E:/tether-release/release.pem --dir remote/web/dist
```

O script recusa assinar nestes casos:

- a chave está dentro do repositório;
- a chave não é a do build (`release.json` diz para qual chave ele foi feito);
- algum arquivo da pasta mudou depois do build.

Ele grava `release.sig` (64 bytes) e confere a própria assinatura. Desconecte o meio removível logo depois.

## 4. Publicar

Publique na origem estática a pasta inteira, com `release.json` e `release.sig` incluídos. Depois confira o que a origem
serve de fato:

```sh
node remote/web/sign-release.mjs verify --release-key E:/tether-release/release.pub --url https://app.exemplo/
```

O `verify` faz a mesma conferência do service worker e ainda confere o `sw.js` servido contra o hash do manifesto. Rode-o
também de vez em quando, sem release novo, para ver se a origem continua servindo o que você assinou.

## O que isto cobre e o que não cobre

Cobre:

- um arquivo do shell (`index.html`, `app.js`, `term.js`, `app.css`, ícones, manifesto) trocado na origem, num cache ou num
  espelho enquanto o `sw.js` segue o assinado: o worker recusa a versão;
- um CI ou um deploy sem a chave privada: ele não consegue fazer um release que este worker aceite.

Não cobre:

- **um `sw.js` trocado inteiro.** O navegador busca o `sw.js` direto da rede, sem passar pelo worker em uso, e o worker
  velho não tem como vetar o novo. Quem controla a origem publica um `sw.js` sem conferência (ou com outra chave), e esse
  worker assume quando nenhuma aba estiver usando o antigo. O `verify` periódico é o que acusa isso hoje.
- a primeira visita, que chega antes de existir worker;
- a volta a um release antigo e validamente assinado (não existe contador anti-retrocesso);
- o roubo da chave privada.

Por isso vale a frase da tela: "o relay não lê; quem publica o aplicativo web é parte da confiança".
