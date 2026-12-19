# Portal do cliente Efficio — redesenho (18/12/2026)

Esboço em imagens. Nada do repositório foi alterado. Telas: `html/` (mockups estáticos, abrem direto no navegador) e `png/` (1440px com deviceScaleFactor 2; celular em 390px).

## Direção: "a vez do cliente, em ordem de data"

**Tese.** O cliente abre o portal para saber o que está com ele e até quando. Cada tela começa pelo que está **com você agora** e cada linha começa pela **data** (coluna fixa: DD/MM/AAAA e o dia da semana, "hoje" quando é hoje). O padrão de categoria que recusamos é o painel de SaaS com quatro cartões de número no topo (o esboço de 03/12 tinha esse padrão).

**Por quê.** Quem usa é o dono de uma pequena empresa, no balcão, de dia, quase sempre no celular. Por isso a tela é clara (fundo quase branco), calma e conhecida: lista e tabela, botões comuns, nenhum enfeite. A personalidade vem da marca da Efficio (o azul #004AAD do logotipo, que aqui marca a ação do cliente e o lugar atual) e de uma ordem de leitura própria, não de cor espalhada.

**Mundo.** Papel branco levemente azulado, tinta azul-marinho escura, o azul Efficio como único destaque, as situações só em quadradinhos e barras. A mesma família de letra do sistema interno (Plus Jakarta Sans), para que escritório e cliente reconheçam a mesma casa.

**Marca do portal (assinatura).** (1) a coluna de data que abre cada linha; (2) a barra de etapas segmentada dos processos (um segmento por etapa: concluída, com você, a fazer), repetida na guia (Apurada, Enviada, Paga) e no link do e-mail (2 de 4 recebidos).

## Tokens

Fonte da verdade: `html/tokens.css`.

| Grupo | Valores |
| --- | --- |
| Papel | `paper` oklch(99.3% 0.003 259) · `paper-2` oklch(97.2% 0.008 259) (barra lateral, poços) · `paper-3` oklch(94.6% 0.016 259) |
| Tinta | `ink` oklch(23% 0.035 262) · `ink-2` oklch(35% 0.03 262) · `muted` oklch(47% 0.025 262) (≥ 4,5:1) |
| Filetes | `rule` oklch(91.5% 0.01 259) · `rule-strong` oklch(85% 0.014 259) · borda de campo oklch(64% 0.02 260) (3:1) |
| Destaque | `accent` = #004AAD (oklch 43.7% 0.171 259.2), texto branco; `accent-wash` oklch(95% 0.025 259) para o bloco "Com você agora"; `field` oklch(41% 0.16 259.2) só no convite e nas duas etapas |
| Situações (só marcas) | concluída/paga/recebido verde oklch(63% 0.12 155) · com você = azul Efficio · em andamento/com o escritório azul-acinzentado oklch(67% 0.06 262) · vence hoje/a pagar âmbar oklch(77% 0.14 75) · atrasado/vencido vermelho oklch(58% 0.16 25) · a fazer quadrado vazado |
| Tipografia | Plus Jakarta Sans (variável, arquivo local), pesos 400/600 (800 só no logotipo). Escala fixa 1,125: 12 · 14 · 16 (corpo) · 18 (seções) · 22 · 28 (título da página) · 24 (números). Números tabulares em valores e datas |
| Espaços | 2 · 4 · 8 · 12 · 16 · 24 · 40 · 64 · 96; 40 entre blocos da página |
| Raios | 3 (quadradinho de situação) · 6 (chips, arquivos) · 10 (botões, campos) · 14 (poços, painéis) · 20 (sheet) |
| Sombra | nenhuma em repouso; só a sheet e popovers |
| Movimento | 120–200 ms, ease-out, só cor e escala de pressão (0,97); nada animado ao carregar |

## Componentes

- **Casca**: barra lateral clara 264px (logotipo, seletor de empresa com razão social, CNPJ e regime, 7 seções, usuário e Sair); no celular, barra superior com a empresa e barra inferior Início · Documentos · + · Solicitações · Empregados.
- **Com você agora**: poço azul-claro com linhas separadas por filete: data, o que é, situação, uma ação (Enviar arquivos, Marcar como paga, Enviar documentos).
- **Linha datada / tabela**: data, título + detalhe, valor à direita, situação (quadradinho + texto em tinta), anexo como link sublinhado. No celular a tabela vira blocos com a data à esquerda.
- **Situação**: quadradinho 10px + rótulo; o texto nunca muda de cor.
- **Barra de etapas / barra empilhada**: segmentos de 8–10px com 2px entre eles.
- **Pedido (Pendências)**: grupo por pedido com prazo e atraso; cada item com seu envio (Tirar foto, Escolher arquivos, Sem movimento) aberto na própria linha, sem modal.
- **Sheet** (guia paga): 460px à direita, com Apurada → Enviada → Paga, vencimento, valor, guia, data do pagamento e comprovante obrigatório.
- **Botões**: primário azul (um por tela), contorno, fantasma; 40px (32 nos pequenos) com área de toque de 44px; foco com anel azul instantâneo.

## O que mudou em relação ao esboço de 03/12

1. **Some o verde-limão e o texto colorido.** A casca escura com item ativo limão vira uma barra lateral clara; "Aguardando você", "8 dias de atraso", "Paga" deixam de ser texto verde/âmbar/azul e viram quadradinho de cor + texto em tinta (regra do dono). Fica alinhado ao padrão azul-marinho do sistema, com o azul do logotipo como destaque do portal (responde em parte à decisão 2 da seção 12 do projeto).
2. **O topo deixa de ser 4 cartões de número.** Entra "Com você agora": a lista do que depende do cliente, com data, situação e o botão de agir. Os totais vão para onde servem (rodapé da tabela, faixa de números do Calendário).
3. **Toda linha começa pela data, sempre DD/MM/AAAA.** O esboço usava "20/11", "vence 20/11 · R$ 576,00" e meta-linhas unidas por pontos; agora as informações ficam em colunas (vencimento, obrigação, valor, situação, anexo).
4. Outras: tela nova **Boletos** (opcional); envio de arquivo aberto na linha da pendência em vez de modal; textos explicativos removidos (convite, duas etapas, área de envio); etapas do escritório no processo sem data prevista (não mostra meta interna); Início com processos e próximos pagamentos abaixo das obrigações (no computador ficam abaixo da primeira dobra); acessibilidade: foco visível, rótulos em todos os campos, ícones `aria-hidden`, nada rola na horizontal de 320 a 1920px.

## Passos das skills aplicados

**impeccable** (v4.13.16)
- `context` rodado no projeto: sem PRODUCT.md; o DESIGN.md da raiz de `sistema/` é a análise do Cal.com (referência, não o sistema da Efficio), então a autoridade visual usada foi `docs/design-system.md` + a marca.
- `init` sem canal de pergunta: PRODUCT.md escrito no rascunho (`work/PRODUCT.md`) com cada fato inferido marcado.
- `new-work` → `new-work-world`: modo **Operate**; cena física escrita (dono no balcão, de dia, no celular → claro); sete candidatos do mundo do cliente (boleto/carnê, envelope de guias do mês, folhinha de parede, pasta sanfonada por departamento, carimbo de protocolo "Recebido", app do banco, caderneta de fiado) → direção "folhinha + canhoto" traduzida para Operate (a data lidera, a barra de etapas).
- `concept-seed`: **não rodou**. Ele exige que o dono responda uma pergunta de telemetria antes de sortear (não respondi por ele) e o catálogo fica em impeccable.style, bloqueado nesta rede. Contrato registrado com `seed: none (unavailable)`.
- `craft-floor` lido antes de escrever; `mode-operate`/`operate.md` seguidos (uma família, escala fixa 1,125, cor com papel de estado, controles padrão).
- `detect --json` nos 13 HTML + CSS: **0 achados** (o esboço antigo, no mesmo detector, tem achados de contraste).
- Revisão final: `degraded/finish-reviewer.md` feita no mesmo fio (sem subagentes, por instrução), 2 correções aplicadas.
- Não feitos: instalar o hook (pedido do coordenador), `document`/`.impeccable/design.json` e `surface-brief write` (escreveriam no repositório).

**hallmark** (v2.0.0), verbo `redesign` em profundidade **full**, escopo **app screen**
- Pré-voo e registro do "antes": `sloplint --before` no `portal.html` de 03/12 com renderização (adaptador local `puppeteer-core` → Playwright pré-instalado, sem instalar nada): **129 FAIL, 65 REFLEX** (pontos unindo meta-textos, rótulos em caixa alta espaçada, gradiente, contraste 4,42:1, sem foco visível, rolagem horizontal).
- `theme.mjs deal` (Dusk, Terrazzo, Vantage) visto e recusado: a marca vence no redesenho (logotipo #004AAD, família do sistema); de Terrazzo ficou a disciplina da tabela em colunas. `scaffold --brand --redesign full --scope app` gerou `tokens.css`/`base.css`; carimbo e crítica pré-emissão (P4 H5 E4 S4 R4 V4) no topo de `portal.css`.
- Varredura `sloplint --scope app --render` até limpar: final **0 FAIL, 0 REFLEX aberto**; renúncias registradas no carimbo: 23 (o campo azul só no convite e nas duas etapas) e 39b (seletor de empresa de 88px); 49 dispensado. `--kept`: nada a perder (o esboço não tinha links, campos nem handlers).
- Portões julgados (§ 5) e revisão final em contexto próprio feita no mesmo fio (sem subagentes); entrada no log de rotação em `work/.hallmark/log.json`.

## Decisões do dono

1. **Boletos dos honorários no portal** (tela 13, opcional): hoje a seção 4 do projeto proíbe "honorários e financeiro". Se entrar: mostra vencidos? com "Copiar linha digitável"? só honorários ou também serviços avulsos?
2. **Visual**: confirmar esta direção (padrão do sistema + azul do logotipo) em vez da cara limão da landing.
3. **Cores das situações no portal**: aqui o "concluída/paga" usa verde e o "com você" usa o azul Efficio. O sistema interno evita verde nas marcas (azul claro para concluída); manter diferente no portal ou igualar?
4. **Etapas do escritório nos processos** sem data prevista (para não expor meta interna). Mostrar a data só quando for prazo legal?
5. **Início**: processos e próximos pagamentos ficaram abaixo das obrigações; se o dono quiser os processos visíveis sem rolar no computador, voltam para uma coluna à direita.
6. **Telemetria do impeccable**: a ferramenta pede ao dono que aceite ou recuse o envio anônimo do modelo escolhido antes de sortear direções. Não respondi por ele; enquanto isso, o sorteio de direções não roda.
