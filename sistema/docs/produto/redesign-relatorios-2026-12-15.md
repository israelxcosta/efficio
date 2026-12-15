# Relatórios do Efficio: proposta de nova cara

Data: 15/12/2026. Proposta só em imagens; nada do sistema foi alterado.

**Onde ver**
- Comparação lado a lado das 9 abas: `after/00-resumo.png`
- Tela atual de cada aba: `before/<aba>.png`
- Tela proposta de cada aba: `after/<aba>.png` (o `.html` ao lado abre no navegador)

**Como ler as prioridades**
- **P0 (impede o uso):** a pessoa não consegue fazer o que veio fazer.
- **P1 (atrapalha muito):** dá para usar, mas confunde ou leva a erro. Precisa entrar antes da próxima versão.
- **P2 (incomoda):** tem um jeito de contornar. Entra na rodada seguinte.
- **P3 (acabamento):** detalhe visual.

**Regras do dono aplicadas em todas as telas**
- Nenhum texto explicando a tela. Só rótulos, valores, erros e selos de situação.
- Texto de relatório nunca em vermelho. O vermelho aparece só nas barras, nas marcas e nos quadradinhos.
- Dinheiro sempre como R$ 1.234,56 e datas como DD/MM/AAAA.
- Cliente sempre pela razão social (por exemplo, "Padaria Pão Quente Ltda").
- Uma família de azul-marinho em tudo. Um vermelho suave só para saídas e para o que está negativo ou atrasado.

---

## Visão geral

**O que está errado hoje**
- **P1** As variações aparecem em verde e vermelho ("+23,8% vs novembro" em vermelho, valores de despesa em vermelho, "Vence em 5 dias" em vermelho). Isso quebra a regra do texto sem vermelho e deixa a tela com cara de alarme.
- **P1** A tela não mostra como o mês se compara com os meses anteriores. O dono vê o número de dezembro, mas não sabe se é bom ou ruim.
- **P2** A rosca de categorias obriga a comparar fatias, que o olho lê mal. Os valores ficam numa legenda separada.
- **P2** "2 insights neste período · Ver no Dashboard inteligente →" é texto explicando a tela.
- **P2** Formas de pagamento aparecem como lista de texto, sem nenhuma proporção visível.
- **P3** Em "Maiores despesas", cada linha tem ícone de polegar, ícone laranja do banco, selo "Fixa" e "Pago no vencimento". É informação demais por linha.

**O que muda e por quê**
- Uma faixa de 5 números no topo com o Resultado em destaque. Cada número tem uma linha de comparação em texto escuro. A cor fica só no triângulo (verde para bom, vermelho para ruim).
- Novo gráfico "Receitas e despesas" dos últimos 6 meses. O mês atual fica destacado e o nome de cada série aparece ao lado das barras, sem legenda solta. Logo abaixo vem uma linha com o Resultado de cada mês, e o mês negativo ganha um quadradinho vermelho.
- A rosca vira uma lista em ranking com barras na mesma escala. "Sem categoria" aparece listrado em cinza, com o link "Classificar".
- "Perfil das despesas" e "Formas de pagamento" viram uma barra de partes do todo com uma linha por item (valor e %).
- "Maiores despesas" fica com 5 linhas limpas: descrição, categoria e fornecedor pela razão social, conta, vencimento, selo de situação, uma barrinha proporcional e o valor.
- Sai o link de insights.

## Evolução

**O que está errado hoje**
- **P1** A tabela pinta as variações do honorário de verde e vermelho ("−R$ 2.480,00" em vermelho, "−1" em vermelho).
- **P1** Linha de ajuda "clique num mês do gráfico ou da tabela para comparar outro" e ícones (i) em todos os títulos. É texto explicando a tela.
- **P1** "Carteira mês a mês" mistura no mesmo eixo a linha de clientes ativos (de 7 a 9) e as barras de +1/−1. As barras ficam espremidas no rodapé e quase não se leem.
- **P2** Em dezembro ninguém entrou nem saiu, então o card "Honorário mensal: novembro → dezembro" mostra cinco linhas de R$ 0,00 e uma frase. Ocupa espaço e não diz nada.
- **P2** A coluna "% recebido" mostra 148% e 135%, porque o dinheiro de um mês entra no mês seguinte. Isso confunde.
- **P2** Os rodapés dos números são cortados ("+15,8% vs no…").
- **P3** A linha tracejada do honorário e o rótulo "R$ 11.460,00 honorário mensal" se sobrepõem às barras de dezembro.

**O que muda e por quê**
- O mês de referência vira um controle de verdade (‹ Dezembro 2026 ›) com o selo "parcial até 15/12/2026". A frase de instrução sai.
- O Honorário mensal recorrente vira o número de destaque, porque é a saúde da carteira. Os outros três números ganham comparação curta ("= igual a novembro", "▲ +15,8% vs novembro").
- "Carteira mês a mês" vira dois gráficos pequenos, um embaixo do outro, com os mesmos meses: "Clientes ativos" (linha em degraus com o número em cada mudança e "8 ativos" no fim) e "Entradas e saídas de clientes" (+1 em azul acima do zero, −1 em vermelho suave abaixo). Cada um tem o próprio eixo, então os dois se leem.
- A ponte do honorário passa a mostrar o período inteiro, de Jan/26 a Dez/26: base, novos (+R$ 3.300,00), reajustes (+R$ 620,00), encerrados (−R$ 3.120,00) e base final. Embaixo ficam "Quem entrou" e "Quem saiu", com razão social, mês e valor, e um quadradinho de cor no lugar do texto colorido. É o mesmo desenho da aba Comparação.
- "Faturado e recebido por mês": barras lado a lado (faturado em azul claro, recebido em azul) e o honorário mensal como linha em degraus no mesmo eixo em R$. Dezembro recebido aparece listrado ("até 15/12"). O selo "Jan e Fev/26 sem faturamento" explica os meses vazios sem frase.
- A tabela perde as colunas "Variação" (repetia novos − encerrados) e "% recebido". Valores negativos ficam em texto escuro com um quadradinho vermelho.

## Categorias

**O que está errado hoje**
- **P1** A matriz pinta células inteiras de verde e de vermelho e coloca um % embaixo de cada número. São dois números por célula, sobre um fundo colorido, e a tabela fica ilegível.
- **P1** Receitas em verde, despesas em vermelho e resultado em verde, como texto, nos números do topo.
- **P1** O gráfico fica no fim da página, depois da tabela, e tem a própria barra de filtros no meio da tela (Despesas/Receitas, Dia/Semana, Realizado). Assim a pessoa não sabe quais filtros valem para quê.
- **P2** O gráfico mistura barras empilhadas com uma linha de total que "salta" de junho para julho. Os textos dos eixos têm 9 a 10px.
- **P3** "Margem" tinha a explicação "resultado ÷ receitas" (removida nesta revisão).

**O que muda e por quê**
- Uma barra de filtros só, no topo, valendo para a página inteira.
- 4 números no topo, todos em texto escuro. O Resultado fica em destaque, com "8 de 10 meses positivos".
- "Despesas por mês" com barras empilhadas: a maior categoria embaixo e o nome de cada categoria escrito ao lado da última barra, sem legenda. Só o mês em curso leva o total escrito (R$ 16.409,53). "Sem categoria" fica listrado.
- "Categorias no período": um ranking com valor, % e um minigráfico de 10 meses por categoria, para ver de relance quem cresceu.
- A matriz fica neutra: sem fundos coloridos e sem % embaixo. O maior mês de cada categoria aparece em negrito e o resultado negativo ganha um quadradinho vermelho. O título da primeira coluna diz "Categoria (R$)", porque repetir "R$" em 130 células não cabe na largura. É a única exceção à regra do R$, e é o padrão de demonstrativo contábil.

## Contatos (refinamento do desenho de 14/12)

**O que está errado hoje**
- **P1** A coluna Resultado está em verde e vermelho, e "Sem contato R$ 69.326,36" está em marrom.
- **P2** A barrinha embaixo de cada nome mistura azul e vermelho na mesma linha e fica longe dos números a que se refere.
- **P2** No gráfico do contato selecionado falta o rótulo de "Nov/26" no eixo, e os números de baixo repetem a tabela ("Receitas R$ 50.408,24", "Despesas R$ 0,00").
- **P3** "Energia Paulista Distribuidora" e "Conecta Fibra Telecom" sem a razão social completa. O título "Lanç." é abreviado.

**O que muda e por quê**
- Fica a mesma estrutura de 14/12: filtros, 4 números, ranking à esquerda e o contato escolhido à direita.
- Resultado em texto escuro. O negativo leva um quadradinho vermelho. "Sem contato" em texto escuro, com o link "Vincular".
- A barrinha vira uma barra de dois lados numa coluna própria: despesas para a esquerda (vermelho suave) e receitas para a direita (azul), todas na mesma escala. A legenda fica no cabeçalho do card. "Ordenar por" vira um seletor, para liberar espaço e mostrar a razão social inteira.
- O gráfico do contato usa o mesmo desenho do Fluxo de caixa: receitas acima do zero, despesas abaixo e um traço com o resultado do mês. Todos os meses aparecem no eixo, e o mesmo balão de detalhe mostra o mês.
- Embaixo, números que a tabela não tem: média por mês, último lançamento, participação nas receitas e quanto está em aberto. No topo, o link "Lançamentos".

## Conferência

**O que está errado hoje**
- **P0** A tela serve para conferir quem pagou o mês, mas não mostra o **vencimento** nem a **situação** de cada cliente. O filtro tem as datas de vencimento e a tabela não tem.
- **P1** Não há totais no topo. Para saber quanto falta receber, a pessoa precisa somar de cabeça ou olhar a última linha.
- **P2** "R$ 0,00" em quase todas as células (Empregados, Outros, Recebido) esconde os valores que importam.
- **P2** A quantidade de empregados aparece entre parênteses, pequena, colada ao valor ("R$ 700,00 (14)").

**O que muda e por quê**
- 4 números no topo: A receber no mês (R$ 14.065,00, em destaque), Recebido, Em aberto e Vencido (com um quadradinho vermelho e "desde 10/12/2026").
- Uma barra de partes do todo mostra o mês inteiro: recebido 42%, vencido 8%, vence hoje 1% e a vencer 49%, com o valor de cada parte.
- A tabela ganha as colunas Vencimento e Situação (selos "Recebido", "Vencido há 5 dias", "Vence hoje" e "A vencer", com quadradinho de cor e texto escuro). Fica ordenada por vencimento.
- Zeros viram "—" em cinza. Empregados mostra o valor e, embaixo, "14 empregados". A linha de total soma 25 empregados.
- Um seletor Todos · Em aberto · Recebidos ao lado do filtro de vencimento.

## Comparação

**O que está errado hoje**
- **P1** "Período A / Período B" é linguagem de planilha. Quem usa pensa em "novembro" e "dezembro".
- **P1** Selos verdes e vermelhos de variação ("+417,8%") e diferença em texto vermelho e verde.
- **P2** O gráfico de barras agrupadas e a tabela logo abaixo mostram exatamente os mesmos números.
- **P2** Não fica claro **o que** fez a despesa subir de R$ 13.257,40 para R$ 16.409,53.

**O que muda e por quê**
- Os períodos aparecem com nome e datas: "Novembro 01/11/2026 – 30/11/2026 → Dezembro 01/12/2026 – 31/12/2026".
- 3 números (Receitas, Despesas, Resultado) com a variação em texto escuro, o triângulo colorido e o valor de novembro embaixo.
- Novo "De novembro para dezembro": uma ponte que começa no total de novembro, soma o que mudou ("Sem categoria +R$ 3.174,03", com o selo "novo") e chega a dezembro. As categorias sem mudança ficam numa linha só.
- Gráfico e tabela viram uma tabela só, com as duas barrinhas (novembro em cinza, dezembro em azul) dentro da linha e uma barra de diferença.

## Fluxo de caixa (referência do padrão)

**O que está errado hoje**
- **P1** A coluna Resultado está em verde e vermelho.
- **P1** "Entradas e saídas" e "Saldo acumulado" são dois cards sem ligação. Para cruzar um mês nos dois, a pessoa precisa achá-lo duas vezes.
- **P2** A tabela tem colunas "A receber" e "A pagar" quase sempre com R$ 0,00, e Jan e Fev com tudo zerado.
- **P2** Os eixos aparecem como "25k" e "−25k", sem R$ e com abreviação em inglês.

**O que muda e por quê**
- 4 números: saldo em 01/01/2026, entradas, saídas (com "R$ 2.629,90 a pagar em dezembro") e saldo previsto em 31/12/2026 em destaque.
- Um card só: em cima, entradas (azul) para cima e saídas (vermelho suave) para baixo, com um traço do resultado do mês (escuro, ou vermelho quando negativo) e o "a pagar" listrado. Embaixo, o saldo no fim do mês, alinhado aos mesmos meses. Passar o mouse destaca a coluna nos dois gráficos e abre um balão com todos os valores e o link "Ver lançamentos de agosto".
- Os nomes das séries ficam escritos ao lado das barras de dezembro, sem legenda solta.
- A tabela fica mais recente primeiro, sem as colunas quase vazias. O "a pagar" aparece embaixo da saída do mês, e Jan e Fev viram uma linha só ("Jan e Fev/26 sem movimento").

## Recebimentos

**O que está errado hoje**
- **P1** A célula azul-escura "Conferido com o extrato R$ 0,00" é a mais chamativa da tela e mostra um zero.
- **P1** Há duas tabelas para a mesma coisa: "Dia a dia" (totais) e "Recebimentos" (itens). Para conferir o extrato, a pessoa precisa casar as duas na cabeça.
- **P1** Frase de rodapé "Regime de caixa: conta a data do recebimento…" e ícones (i) com explicações.
- **P2** Ícones de polegar verde e o texto "Recebido no vencimento" repetido em todas as linhas.
- **P2** Os valores aparecem colados com pontos ("R$ 6.992,33 · 62% · 2"). As descrições usam apelido ("Honorários ref. 11/2026 - Tecnova") e não a razão social.
- **P2** Não há visão de quando o dinheiro entrou ao longo do mês.

**O que muda e por quê**
- 4 números: Total recebido (em destaque), Conferido com o extrato (com barra "2 de 6"), A conferir (com o link "Conferir") e Sem forma informada (em cinza quando zero).
- Novo "Recebido por dia": uma barra por dia do mês, cheia quando já foi conferida e listrada quando falta conferir, com o valor escrito e a marca "hoje".
- "Formas e contas" num card só, no mesmo desenho da Visão geral (barra de partes e linhas com quantidade, valor e %).
- "Dia a dia" vira uma tabela só: cada dia é uma linha-título com o total e "Conferir dia" (ou o selo "Conferido"), e os recebimentos daquele dia ficam logo abaixo, com a descrição limpa, a razão social, a forma e a conta. O selo "Sem contato" aparece quando falta o cliente.
- "Regime de caixa" vira um selo ao lado do Exportar. A frase sai.

## Inadimplência

**O que está errado hoje**
- **P1** Números do topo em vermelho ("R$ 6.530,00", "R$ 552,24", "2 de 10"), taxas em vermelho no gráfico e valores em aberto em vermelho na lista.
- **P1** Subtítulos longos explicando a tela ("Score de 12 meses · vencimentos de 01/01/2026 a 15/12/2026", "Últimos 3 meses: 45% com atraso (eram 35%…)", "no topo: % com atraso", "8 clientes ativos com mensalidades nos últimos 12 meses ou…").
- **P2** Cada cliente ocupa três linhas de texto pequeno (chance de atrasar, retrabalhos, máx. dias, juros × multa) e 3 ícones de ação.
- **P2** A taxa de atraso escrita em cima de cada barra disputa espaço com as barras.

**O que muda e por quê**
- 4 números em texto escuro. A tendência da taxa de atraso fica num triângulo vermelho e o resto em texto.
- "Carteira por risco": "2 de 10" escuro, uma barra de partes (crítico, risco alto, baixo risco) e uma linha por faixa com selo de quadradinho colorido, nomes e valor em aberto.
- "Como cada mês foi pago": barras empilhadas (no prazo em azul claro, pago com atraso em vermelho suave, vencido em aberto listrado em vermelho) e uma linha "Com atraso" embaixo do eixo, com um quadradinho vermelho só nos meses acima da média.
- Lista "Empresas": uma fita de quadradinhos por cliente (um por mensalidade, com a cor da situação), o score com barrinha e selo de risco, e "Relatório" com o ícone de abrir. Uma linha de texto de apoio por cliente, no máximo.
- Saíram desta revisão o subtítulo "Score de 12 meses", o subtítulo do gráfico e o nome cortado no rodapé de "Média de dias de atraso".

---

## Padrão comum dos gráficos

O mesmo desenho em todas as abas, para que quem aprendeu a ler uma tela saiba ler todas.

1. **Cores.** Azul-marinho para o que entra e para as séries principais, em tons do escuro para o claro e sempre na mesma ordem. Vermelho suave para saídas, para o que está negativo e para atrasos. Cinza para "comparação", "sem categoria" e "sem forma". Listrado significa "ainda não aconteceu ou está em aberto" (a pagar, a conferir, vencido em aberto, mês parcial).
2. **Texto nunca colorido.** Valores, rótulos e eixos ficam em cinza-escuro ou cinza. A cor aparece só nas barras, nas linhas, nos triângulos (▲▼) e nos quadradinhos ao lado do número.
3. **Eixos.** De 3 a 5 linhas de grade finas e contínuas, a linha do zero um pouco mais forte e as barras sempre começando no zero. Valores no eixo como "R$ 10 mil", nunca "10k". Meses como "Jan/26". Quando um eixo tem negativo, os números levam o sinal "−R$ 10 mil".
4. **Um eixo por gráfico.** Quando há duas grandezas diferentes (dinheiro e quantidade de clientes, movimento do mês e saldo acumulado), são dois gráficos pequenos, um em cima do outro, com os mesmos meses alinhados.
5. **Barras.** No máximo 24px de largura, cantinho arredondado só na ponta, 2px de espaço entre as partes empilhadas. Para "partes do todo", uma barra horizontal empilhada, nunca rosca ou pizza.
6. **Nome escrito ao lado, não legenda.** O nome de cada série fica ao lado da última barra ou do fim da linha. A legenda com quadradinhos só aparece quando não há onde escrever.
7. **Mês destacado.** O mês selecionado ou o mês sob o mouse ganha uma faixa cinza bem clara atrás das barras e o rótulo em negrito. O mês em curso leva "em curso" ou "parcial" embaixo.
8. **Balão de detalhe (tooltip).** Sempre igual: título com o mês por extenso ("Agosto de 2026"), uma linha por série com o quadradinho da cor e o valor alinhado à direita, um filete antes do resultado e, no fim, um link para ver os lançamentos.
9. **Números.** R$ 1.234,56 com sinal de menos de verdade (−R$), "+R$" só onde o sinal informa (resultado, diferença), zero e "—" em cinza, algarismos de mesma largura para alinhar colunas, datas DD/MM/AAAA.
10. **Cards.** Fundo cinza-claro, cards brancos com borda fina e cantos de 20px, título de 16px, sem sombras. Números de topo numa faixa única dividida por filetes, com um número em destaque e uma linha de comparação embaixo de cada um.
11. **Sem texto de ajuda.** Nada de (i) com explicação nem frases de instrução. O que precisa ser dito vira selo de situação ("Jan e Fev/26 sem movimento", "parcial até 15/12/2026", "Regime de caixa").

---

## Como implementar

Esforço: **P** até meio dia, **M** de 1 a 2 dias, **G** de 3 a 5 dias. Pastas: `apps/web/src/features/reports` (abreviada como `reports/`) e `apps/web/src/components/charts` (abreviada como `charts/`).

### Passo 1: a base comum (faz tudo o resto ficar barato)

| Mudança | Arquivos | Esforço |
|---|---|---|
| Tirar o texto colorido dos relatórios: `text-success`/`text-danger`/`text-warning` viram tinta padrão (estender `.calm-text` à página de Relatórios) e um componente `NegativeMark` (quadradinho vermelho) + `TrendMark` (triângulo) | `reports/pages/reports.tsx`, `styles/index.css`, `charts/chart-utils.tsx` | P |
| Tirar os (i) e as frases de ajuda de todos os `CardHeader` dos relatórios (`info=`, `subtitle=` com instrução) | todos os `*-tab.tsx`, `evolution/*`, `receipts/receipts-tab.tsx` | P |
| Eixo único: `moneyAxisFormatter` → "R$ 10 mil" e "−R$ 10 mil"; 3 a 5 linhas por `niceDomain`; linha do zero mais forte; todos os meses no eixo (sem pular rótulo) | `charts/chart-axis.ts`, `charts/chart-scale.ts`, `charts/chart-utils.tsx` (`axisProps`) | P |
| Balão único: `MoneyTooltip` com título por extenso, quadradinho por série, filete antes do resultado e link "Ver lançamentos de …" | `charts/chart-utils.tsx` | M |
| Rótulo escrito ao lado da última barra (`DirectLabels`), com afastamento automático para não encavalar | novo `charts/direct-labels.tsx` | M |
| Destaque do mês (faixa cinza) e marca de resultado do mês (traço) como peças reutilizáveis | novo `charts/month-highlight.tsx`, `charts/result-marker.tsx` | P |
| Barra de dois lados para tabelas (receitas × despesas, diferença) | novo `charts/delta-bar.tsx` | P |
| Ponte (base → mudanças → base) genérica, a partir de `evolution-bridge.tsx` | `reports/evolution/evolution-bridge.tsx` → `charts/bridge.tsx` | M |
| `StackBar` com linhas de valor embaixo (partes do todo) | `charts/stack-bar.tsx` | P |

### Passo 2: aba por aba (ordem sugerida, da que mais ajuda à que menos)

| Ordem | Aba | O que fazer | Arquivos | Esforço |
|---|---|---|---|---|
| 1 | Conferência | Colunas Vencimento e Situação, 4 números no topo, barra do mês, "—" no lugar de R$ 0,00, seletor Todos/Em aberto/Recebidos | `reports/components/client-totals-tab.tsx` | M |
| 2 | Recebimentos | Juntar "Dia a dia" e "Recebimentos" numa tabela agrupada por dia, gráfico "Recebido por dia", card "Formas e contas", fim da célula azul e da frase de rodapé | `reports/receipts/receipts-tab.tsx`, `reports/receipts/receipts-csv.ts` (sem mudança de formato) | G |
| 3 | Fluxo de caixa | Juntar os dois gráficos num card (movimento + saldo), traço de resultado, "a pagar" listrado, tabela enxuta | `reports/components/cashflow-tab.tsx` | M |
| 4 | Visão geral | Gráfico de 6 meses com a linha de resultado, rosca → ranking, perfil e formas como barra de partes, "Maiores despesas" limpa | `reports/components/overview-tab.tsx` (deixa de usar `charts/donut-chart.tsx`) | M |
| 5 | Categorias | Uma barra de filtros, gráfico para cima da página, rótulos ao lado, ranking com minigráficos, matriz neutra sem % nem fundo | `reports/components/categories-tab.tsx`, `reports/category-matrix/category-matrix-card.tsx`, `reports/category-matrix/matrix-logic.ts` | G |
| 6 | Evolução | Mês de referência como controle, carteira em dois gráficos, ponte do período, faturado × recebido com honorário em degraus, tabela sem "Variação" e "% recebido" | `reports/evolution/evolution-tab.tsx`, `evolution-charts.tsx`, `evolution-bridge.tsx`, `evolution-table.tsx`, `evolution-logic.ts` (ponte por período) | G |
| 7 | Comparação | Nomes dos meses no lugar de A/B, ponte "De novembro para dezembro", tabela única com barrinhas | `reports/components/comparison-tab.tsx`, `reports/period-compare.ts` | M |
| 8 | Contatos | Resultado sem cor, barra de dois lados em coluna própria, "Ordenar por" como seletor, gráfico do contato no padrão do Fluxo, números de apoio novos | `reports/components/contacts-tab.tsx`, `reports/contacts-logic.ts` | M |
| 9 | Inadimplência | Números e valores sem vermelho, subtítulos fora, uma linha de apoio por cliente, taxa de atraso numa linha embaixo do gráfico | `reports/components/delinquency-tab.tsx`, `delinquency-gauges.tsx`, `delinquency-chart.tsx`, `delinquency-clients.tsx`, `reports/delinquency-view.ts` | M |

**Total estimado:** base de 3 a 4 dias, mais as abas de 12 a 16 dias.

**Por que essa ordem:** a base comum já resolve sozinha a maior parte dos P1 (texto colorido, ajuda escrita, eixos). Conferência e Recebimentos vêm primeiro porque são as únicas com P0/P1 de tarefa (conferir quem pagou e bater com o extrato). Fluxo de caixa é a referência visual, e as outras abas copiam o desenho dele. Contatos e Inadimplência já foram redesenhadas há pouco e precisam só de acabamento.

**Cuidados**
- Manter os testes de lógica existentes (`*-logic.ts`, `delinquency-view.ts`, `chart-scale.ts`). As mudanças são de apresentação, exceto a ponte por período da Evolução e o agrupamento por dia dos Recebimentos.
- Conferir o modo escuro: os tokens dos gráficos já têm par escuro em `styles/index.css`.
- Conferir no celular (375px): as tabelas largas (Categorias, Evolução, Conferência) viram lista por linha, como a Evolução já faz.
