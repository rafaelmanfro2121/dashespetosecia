# Espetos e Cia — sistema de gestão (instruções para o Claude)

Sistema interno da Espetos e Cia (pedidos, clientes, fechamento, Meta Ads).
Vite + React + TypeScript + Tailwind + shadcn, HashRouter, Supabase
`jizaqogargmjpjbjyvwm` (o mesmo banco do site). Publicado no GitHub Pages e
também em `www.espetosecia.com.br/sistema/`, que o build do site
(`espetos-gourmet-showcase`, Cloudflare Pages) monta a partir da `main` deste
repositório. Mudança aqui só chega em `/sistema/` quando o site é publicado de
novo. Comunicação com o dono em português.

## Regra fixa: verificar tudo, tintim por tintim

Pedido do dono: "vamos fazer um negócio bonitinho sempre… sempre usar a
verificação, verificar tudo, tintim por tintim".

- Nada de "pronto", "corrigido" ou "funcionando" sem ter rodado, na mesma
  resposta, o comando que prova, e mostrado o resultado.
- Tudo o que o dono vai **ver** (tela, PDF, impressão) se confere **olhando a
  imagem**, parte por parte, com zoom (PDF em 250 dpi com `pdftoppm`; tela com
  print do Playwright em `deviceScaleFactor` 2 ou 3). Conferir: texto no meio
  da caixa, nada cortado, nada sobreposto, mesmo tamanho de letra entre campos
  iguais, texto comprido inteiro (quebra de linha ou "…", nunca cortado seco).
- Teste com dados **reais e compridos** (nome e endereço longos, vários itens,
  observação com várias linhas, valores com milhar e centavos), não só o caso
  curto.
- Quando der para medir (posição do texto, tamanho do arquivo), medir em vez
  de achar.

| O que afirmar | Comando |
|---|---|
| Tipos ok | `npx tsc --noEmit -p tsconfig.app.json` |
| Testes ok | `npx vitest run` (ler o total: N passed, 0 failed) |
| Build ok | `npm run build` (exit 0) |
| Lint sem erro novo | `npx eslint src`: comparar com o total antes da mudança (há erros antigos) |
| Tela/fluxo ok | Playwright contra `npx vite preview --host 127.0.0.1` (Chromium já instalado), com prints |
| PDF ok | baixar pelo fluxo real no Playwright e renderizar com `pdftoppm -r 250` |

## PDF do pedido (OrdemServicoPage)

- A foto do pedido é feita com `html2canvas`. Ele perde o que foi digitado e
  corta o texto de campos baixos, por isso no `onclone` cada campo vira uma
  caixa de texto (`caixaDoCampo`).
- O Tailwind põe toda `img` em `display: block`, o que faz o html2canvas medir
  errado a linha de base e descer todo texto uns 6 px. Durante a captura entra
  a regra `CSS_MEDIDA_H2C`. Não remover.
- O selo da assinatura (`src/lib/assinaturaPedido.ts`) e a prévia na tela usam
  a mesma lista `linhasDoSelo`. Mudou um, muda o outro junto.

## Banco

O banco é compartilhado com o site: nunca alterar nem apagar tabelas, funções
ou permissões sem combinar com o dono.
