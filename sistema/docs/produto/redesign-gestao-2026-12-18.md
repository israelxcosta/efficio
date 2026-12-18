# Gestão de tarefas: proposta de nova cara (Início e relatórios)

Data: 18/12/2026. Proposta só em imagens; nada do sistema foi alterado.

**Onde ver**
- Comparação lado a lado das 5 telas: `after/00-resumo.png`
- Tela atual: `before/<tela>.png` (capturada no demo em 18/12/2026, 1440px; o Início em "Todos os departamentos")
- Tela proposta: `after/<tela>.png` (o `.html` ao lado abre no navegador)
- Telas: `inicio` (Início), `relatorios` (Relatórios de tarefas), `relatorio-cadastro` (Relatório cadastral), `minha-area` (Minha área), `auditoria` (Auditoria mensal)

**Como ler as prioridades** (as mesmas dos relatórios financeiros)
- **P0 (impede o uso):** a pessoa não consegue fazer o que veio fazer.
- **P1 (atrapalha muito):** dá para usar, mas confunde ou leva a erro. Precisa entrar antes da próxima versão.
- **P2 (incomoda):** tem um jeito de contornar. Entra na rodada seguinte.
- **P3 (acabamento):** detalhe visual.

**Regras do dono aplicadas em todas as telas**
- Nenhum texto explicando a tela. Só rótulos, valores, erros e selos de situação.
- Texto nunca em vermelho ou âmbar. A cor aparece só nas barras, nos quadradinhos e nos triângulos.
- Datas como DD/MM/AAAA. Nos eixos, meses como "Jul/26".
- Cliente sempre pela razão social e por inteiro (por exemplo, "Clínica Odontológica Sorriso Pleno Ltda").
- Uma família de azul-marinho para os dados. O vermelho suave é só para atraso, em três degraus: fora da meta (claro), concluída com atraso (médio) e atrasada em aberto (forte e listrado).

---

## Início

**O que está errado hoje**
- **P1** A tela mostra três números diferentes com o mesmo nome: "Atrasadas 18" na faixa, "14 atrasadas" em Situação das tarefas e "8 atrasadas" em Pendências fiscais. Cada um conta uma coisa (todas as abertas, só as da competência, só as obrigações), mas nada diz isso, e o dono não sabe em qual acreditar.
- **P1** Três cards mostram o mesmo desenho e quase a mesma conta: Situação das tarefas, Processos por departamento e Pendências fiscais (concluídas, atrasadas e pendentes em barra empilhada). Pendências fiscais e Processos contam as mesmas obrigações ("12 de 40" e "12 de 41").
- **P1** A Agenda gasta linhas com obrigações já concluídas ("DAS-MEI, Concluída, Meta 15/12") e não diz **quais clientes** faltam no prazo de hoje.
- **P2** São 12 cards e uma faixa de 6 números. Os quatro cards de vencimento (Certificados, Laudos, Convenções, Honorários) fazem uma barra empilhada para 2 a 9 itens cada, com listas de 0 e 1.
- **P2** Frases explicando faixas ("Tarefa vencida em aberto", "Possui 1 ou mais pendências", "Todos os processos em dia") e ícone (i) em 9 títulos.
- **P2** As cores das faixas mudam de card para card: em Convenções, "Em 31 a 60 dias" sai em azul-escuro e chama mais atenção do que o vencido. Em Visão geral dos clientes, "Em dia" é cinza; em Situação, "Concluídas" é azul.
- **P2** Rodapé da faixa cortado ("A mais antiga venceu há 42 dias: Conferência semanal de extratos · Tecnova…"), datas sem o ano ("até 25/12", "18/12") e "Ver todos →" com a seta colada.
- **P3** Processos por departamento e Por responsável ficam com metade do card vazia.

**O que muda e por quê**
- A faixa de números fica com 5 células (Atrasadas em destaque, Fora da meta, Vencem hoje, Próximos 7 dias, Concluídas em dezembro com "▼ 71% no prazo, −7 p.p."). O card sólido do Próximo prazo legal continua ao lado, como o dono aprovou em 24/11, agora com a data completa e o responsável.
- Novo card **"Obrigações de dezembro"**, que substitui Situação das tarefas, Processos por departamento, Pendências fiscais e Agenda. Ele tem uma barra só (12 concluídas, 7 atrasadas, 7 fora da meta, 14 a fazer) e uma linha por obrigação, em ordem de prazo legal, com o selo "venceu há 11 dias", "hoje" ou "em 3 dias". Cada linha traz **uma fita com um quadradinho por cliente** na cor da situação, a contagem "3 de 4" e o responsável. Ao passar o mouse num quadradinho, abre o balão com a razão social, o prazo, a situação e "Abrir tarefa". As obrigações já fechadas ficam numa linha ("+ 1 concluída: DAS-MEI").
- A palavra "atrasadas" passa a ter um só sentido em cada lugar: na faixa, todas as tarefas abertas depois do prazo; no card das obrigações, a legenda diz "Atrasadas 7" ao lado de "Fora da meta" e "A fazer", e a barra soma 40.
- "Fluxo de tarefas por dia" vira **"Próximos 7 dias"**, com eixo, dia e data ("Seg 21/12") e hoje destacado.
- "Por responsável" vira tabela: pessoa e departamento, uma barra na mesma escala para todos (no prazo em azul, atrasadas listradas em vermelho) e as colunas Em aberto, Atrasadas e Concluídas no mês.
- "Visão geral dos clientes" vira **"Clientes"**: barra de partes e três linhas com contagem e os nomes (razão social), sem as frases de explicação.
- Os quatro cards de vencimento viram uma tabela só, **"Vencimentos dos clientes"**: uma linha por documento e as colunas Vencidos, Até 30 dias, 31 a 60 dias e Em dia. O zero vira "—" em cinza, o vencido ganha o quadradinho vermelho e cada linha tem "Ver".
- De 12 cards para 6. Tudo continua no quadro que se arrasta ("Personalizar").

## Relatórios de tarefas

**O que está errado hoje**
- **P1** Texto vermelho em todas as tabelas: Em aberto, Atraso, "5 atrasadas em aberto" embaixo de cada nome, "Atrasada" e "com atraso" no detalhamento.
- **P1** Quatro tabelas iguais lado a lado (Por departamento, responsável, cliente e categoria). Cada uma tem meia largura, então a razão social é cortada ("Transportadora Rota Sul …", "Construtora Alicerce Eng…", "Clínica Odontológica Sor…"), e o rodapé "Clique no título da coluna para ordenar" se repete nas quatro.
- **P1** "Em aberto 37 + 14 atrasadas" e o card "Por situação" (Em aberto 37, Atrasadas 14) obrigam a somar de cabeça. Não fica claro se as atrasadas estão dentro ou fora das 37 (estão fora, e o (i) "Atrasadas contam à parte de Em aberto" é texto explicando a tela).
- **P2** A frase do topo ("Dezembro de 2026: 17 concluídas, 12 no prazo (71%). Fiscal concentra 2 das 5 entregas com atraso.") repete a faixa de números.
- **P2** Os 7 filtros ocupam uma faixa inteira e todos aparecem cortados ("Todos os departa…", "Todas as prioridad…").
- **P2** "Pontualidade por mês" mostra quantidades, mas não a taxa de cada mês, que é o que o gráfico deveria responder. A taxa do mês não tem comparação com o anterior.
- **P2** Vencimento sem o ano ("04/12 · meta 01/12") e coluna Prioridade com "Média" em quase todas as linhas.
- **P3** "Relatório cadastral" é um botão solto ao lado do período, e leva para outra página sem as abas.

**O que muda e por quê**
- Abas **Tarefas | Cadastro**, como nos Relatórios do financeiro. O Relatório cadastral vira a aba Cadastro.
- Três filtros visíveis (Departamento, Responsável, Cliente) e "Mais filtros" para Categoria, Situação, Prioridade e Tipo. A frase do topo sai, e a linha abaixo do título diz só o período ("Vencimento em dezembro de 2026").
- Faixa de 5 números: **No prazo 71%** em destaque, com "▼ −7 p.p. vs novembro". Depois Concluídas, Com atraso ("29% das concluídas"), **Em aberto 51** (já com as atrasadas dentro, "14 atrasadas" com o quadradinho) e Canceladas.
- "Pontualidade por mês" fica com barras empilhadas (no prazo em azul, com atraso em vermelho suave), o total em cima, o nome de cada série ao lado da última barra e, embaixo do eixo, uma linha **"No prazo"** com a taxa de cada mês. Os meses abaixo da média ganham um quadradinho vermelho. Dezembro aparece como "até 18/12".
- "Por situação" soma as 70 tarefas sem sobreposição: concluídas no prazo, concluídas com atraso, em aberto no prazo, atrasadas (listrado) e canceladas.
- As quatro tabelas viram **uma tabela de largura inteira** com o seletor Departamento · Responsável · Cliente · Categoria. A razão social aparece inteira, as concluídas ganham uma barrinha (no prazo e com atraso na mesma escala), a seta "▾" no título mostra a ordenação, e "Filtrar" aplica a linha à página toda.
- O detalhamento ganha a razão social embaixo do título da tarefa, a categoria embaixo do departamento, datas DD/MM/AAAA com a meta embaixo e a situação como selo ("Atrasada há 11 dias", "Concluída com atraso"). A prioridade só aparece como selo quando é Alta ou Urgente.

## Relatório cadastral (aba Cadastro)

**O que está errado hoje**
- **P1** Os números das pendências estão em âmbar e nenhum diz "de quantas" ("Sem certificado digital 6" de 8 empresas).
- **P1** "Empresas com pendências" mostra até 5 etiquetas cinza por linha, em duas linhas e em ordens diferentes. Para saber quem está sem inscrição municipal, a pessoa precisa ler todas as etiquetas.
- **P2** Os títulos dos blocos são rótulos pequenos em cinza dentro de uma faixa, e não o título de card de 16px das outras telas.
- **P2** A empresa com o cadastro completo não aparece em lugar nenhum.
- **P3** A página fica fora dos Relatórios e não tem exportação.

**O que muda e por quê**
- Faixa de 4 números: **Cadastro completo, 1 de 8 empresas** em destaque (com barra), Itens pendentes 23 "em 7 empresas", Certificado digital vencido 1 (com a razão social) e Empresas ativas.
- "Pendências do cadastro" vira um ranking com barra na escala das 8 empresas ("6 de 8"). Os itens zerados ficam em cinza e o vencido fica listrado em vermelho. Clicar na linha filtra a tabela.
- "Empresas por regime tributário" vira uma barra de partes com uma linha por regime (quantidade e %).
- "Empresas" vira uma **grade empresa × item**: uma coluna por item do cadastro, "Falta" com o quadradinho, "Vencido 30/11/2026", "—" onde o item não se aplica ao regime e ✓ cinza onde está tudo certo. Na última coluna, "5 de 7" com barra. A lista fica ordenada de quem tem mais pendências para quem tem menos e mostra todas as empresas, inclusive a completa.

## Minha área

**O que está errado hoje**
- **P1** O card "Para você" repete a faixa e o card Seu ritmo em frases ("Só 0% das suas conclusões deste mês foram no prazo (0 de 1)", "Seu índice no prazo caiu 100 pontos em relação a novembro"). Com uma tarefa só, "caiu 100 pontos" assusta sem motivo.
- **P2** "Seu ritmo" tem um gráfico de 6 meses sem eixo e com duas barras de 1. A barra de dezembro fica toda vermelha, e "Você: 0% no prazo" vem solto embaixo. Não há com o que comparar.
- **P2** "Meu departamento" e "Clientes com mais pendências" falam do mesmo departamento em dois cards separados, e "1 atr." é abreviado.
- **P2** No calendário, os pontinhos de 4px quase não se veem, e um vermelho igual ao de "hoje" se confunde com ele.
- **P2** Minhas tarefas, Anotações e Comentários deixam metade do card vazia, e os horários aparecem só como "agora".
- **P3** Rodapé da faixa cortado ("0% no prazo · novembro: 1").

**O que muda e por quê**
- Faixa de 5 números: Atrasadas em destaque ("venceu em 17/12/2026"), Vencem hoje (zero em cinza), Próximos 7 dias, **Aguardando cliente** (sai de "Para você") e Concluídas em dezembro. O card sólido "Sua atrasada" continua.
- "Para você" sai. O que ele dizia vira número (Aguardando cliente) ou selo na própria tarefa ("Aguardando cliente", "Urgente").
- "Minhas tarefas" mostra as 7, agrupadas por prazo (Atrasadas, Próximos 7 dias, Mais tarde), com a data completa à direita.
- O calendário ganha quadradinhos de 12px com a cor da situação (atrasada listrada, a fazer, aguardando cliente, concluída) e uma legenda. Hoje fica no círculo azul-marinho e o fim de semana em cinza-claro.
- "Seu ritmo" ganha eixo, barras empilhadas (no prazo e com atraso) e, embaixo, duas linhas de taxa: **Você** e **Fiscal** (o departamento). O mês em que você ficou abaixo do departamento ganha um quadradinho vermelho.
- "Meu departamento" junta os dois cards: 4 números (Concluídas 23% "7 de 31", Atrasadas, Fora da meta, Em aberto), a barra da competência e "Clientes com mais pendências" com barra de no prazo e atrasadas.
- Anotações e Comentários com data e hora (DD/MM/AAAA HH:MM) e o nome inteiro de quem comentou.

## Auditoria mensal

**O que está errado hoje**
- **P1** Na lista por cliente, as colunas Departamento, Responsável, Data de conclusão e Concluída por ficam vazias nas linhas de cliente, que são as que aparecem fechadas. Metade da largura não diz nada, e para ver **quais** obrigações faltam é preciso abrir cliente por cliente.
- **P1** Texto vermelho e âmbar ("2 atrasadas", "1 fora da meta", "Prazo legal venceu há 11 dias", "Atrasadas 8" na faixa) e a barra de progresso verde quando o cliente fecha o mês, a única barra verde do sistema.
- **P2** A barra "1/6" mostra quanto foi feito, mas não se o que falta está atrasado ou no prazo.
- **P2** "Por departamento" na faixa mostra só a parte concluída, sem os atrasos.
- **P2** Datas sem o ano ("04/12", "legal 07/12") e "Data de conclusão" e "Concluída por" em duas colunas ("08/12, 15:00" e "Juliana M.").
- **P3** O filtro "Todos os clientes" (com pendências, mês concluído) fica no meio dos selects, longe da lista que ele filtra.

**O que muda e por quê**
- Fica o acordeão Por cliente / Por tarefa que o dono escolheu, com as mesmas colunas nas duas visões.
- Faixa: **Mês concluído, 1 de 8 clientes** em destaque, com o link "7 com pendências". Depois Concluídas 12 de 40 (30%, 1 cancelada), Atrasadas 7 "em 5 clientes", Fora da meta 7 "prazo legal hoje" e Por departamento com a barra inteira (concluídas, atrasadas, fora da meta, a fazer) e "3 de 11".
- A linha de cada cliente ganha a **fita de obrigações**: um quadradinho por obrigação da competência, em ordem de prazo legal, na cor da situação (concluída no prazo, concluída com atraso, atrasada, fora da meta, a fazer). A legenda fica no cabeçalho da lista. Assim dá para ler o mês inteiro sem abrir ninguém, o mesmo desenho da fita de mensalidades da Inadimplência.
- As colunas do cliente passam a ter conteúdo: Obrigações (a fita), Concluídas "1 de 6", Situação (selo "1 atrasada", "1 fora da meta" ou "Mês concluído em 15/12/2026", com o cadeado) e Próximo prazo legal.
- Aberto, o cliente mostra o cabeçalho das obrigações (Obrigação, Departamento, Responsável, Prazo legal com a meta embaixo, Situação, Concluída em). A situação vira selo ("Atrasada há 3 dias", "Fora da meta, prazo hoje", "A fazer"), e "Concluída em" junta data, hora e quem concluiu ("08/12/2026 15:00 · Juliana Martins").
- O filtro Todos · Com pendências · Mês concluído vai para o cabeçalho da lista, ao lado de "Expandir todos".

---

## Padrão comum das telas da gestão

O mesmo desenho dos relatórios financeiros (ver "Padrão comum dos gráficos" na proposta de 15/12), com as regras próprias das tarefas:

1. **Escada de situação, igual em todas as telas.** Concluída no prazo em azul-claro (R6), em andamento em azul (R3), a fazer em contorno cinza, aguardando cliente em cinza, fora da meta em vermelho bem suave, concluída com atraso em vermelho suave e atrasada em aberto em vermelho forte listrado. Cancelada em cinza-neutro. Sem verde nas marcas.
2. **Fita de quadradinhos** (12 a 14px, 3px de espaço): um por cliente (Início) ou um por obrigação (Auditoria), sempre na mesma ordem (razão social ou prazo legal) e com balão de detalhe.
3. **Selo de situação**: pílula neutra, quadradinho da cor e texto escuro ("Atrasada há 11 dias", "hoje", "Mês concluído em 15/12/2026"). "Urgente", "Alta" e "Aguardando cliente" são etiquetas cinza, sem cor.
4. **Uma palavra, uma conta.** "Atrasadas" na faixa conta todas as abertas depois do prazo. Dentro de um card que conta outra coisa, o card diz o quê (Obrigações de dezembro) e a barra fecha a soma.
5. **Partes do todo** numa barra horizontal empilhada com uma linha por parte (contagem e %), nunca rosca. Ranking com barra na mesma escala e "N de M" quando há um total natural (empresas, obrigações).
6. **Taxas embaixo do eixo.** Quando o gráfico mostra quantidades, a taxa ("No prazo 71%") fica numa linha de texto alinhada aos meses, com o quadradinho vermelho no mês ruim. Assim não há segundo eixo.
7. **Datas e nomes completos.** DD/MM/AAAA em listas e selos. "Seg 21/12" e "Jul/26" só em eixo. Pessoa pelo nome inteiro nas tabelas (iniciais só no avatar) e cliente pela razão social, sem corte.
8. **Menos cards, mais tabela.** Quando quatro cards repetem o mesmo desenho (vencimentos, rankings), viram uma tabela com uma linha por item.
9. **Sem texto de ajuda.** Os (i), as frases sob as faixas ("Tarefa vencida em aberto") e os rodapés de instrução saem. Fica só o dado.

---

## Como implementar

Esforço: **P** até meio dia, **M** de 1 a 2 dias, **G** de 3 a 5 dias. Pastas: `apps/web/src/features/tasks` (abreviada como `tasks/`) e `apps/web/src/components` (abreviada como `components/`). Os agentes que estão aplicando a proposta financeira já mexem em `components/charts` (eixo, balão, `StackBar`). Esta rodada **reaproveita** essas peças e só começa depois que elas forem integradas.

### Passo 1: a base comum

| Mudança | Arquivos | Esforço |
|---|---|---|
| Tirar o texto colorido das telas da gestão: estender `.calm-text` a Relatórios de tarefas, Auditoria e Relatório cadastral, e trocar o `text-warning` das pendências por tinta padrão | `styles/index.css`, `tasks/pages/task-reports.tsx`, `tasks/pages/audit.tsx`, `tasks/pages/registry-report.tsx` | P |
| Escada de situação como tokens e um mapa único (estado → cor, listrado), usado por fitas, selos, barras e legendas; a barra verde de "mês concluído" sai | novo `tasks/components/status-marks.tsx` (+ teste), `tasks/components/band-list.tsx` | P |
| `StatusRibbon` (fita de quadradinhos com balão e teclado) e `StatusBadge` (selo neutro com quadradinho) | novo `tasks/components/status-ribbon.tsx`, `tasks/components/task-status.tsx` | M |
| Tirar os (i) e as frases de faixa dos cards da gestão (`info=`, `description` das bandas) | `tasks/components/dashboard-cards.tsx`, `tasks/components/my-area-cards.tsx`, `tasks/pages/home.tsx` | P |
| Datas DD/MM/AAAA em listas e selos (`shortDate` fica só para eixos) | `tasks/due.ts`, `tasks/format.ts`, `tasks/components/task-row.tsx`, `tasks/components/audit-occurrence-row.tsx` | P |
| Linha de taxas embaixo do eixo (mesmo componente do "Resultado" da Visão geral financeira) | `components/charts/` (peça criada na rodada financeira) | P |

### Passo 2: tela por tela (ordem sugerida, da que mais ajuda à que menos)

| Ordem | Tela | O que fazer | Arquivos | Esforço |
|---|---|---|---|---|
| 1 | Auditoria mensal | Fita de obrigações na linha do cliente, colunas preenchidas, selos, "Concluída em" numa coluna, faixa com barra por departamento, filtro de clientes no cabeçalho da lista. Os dados já vêm em `AuditMatrixResponse` (colunas e células); não muda a API | `tasks/pages/audit.tsx`, `tasks/components/audit-occurrence-row.tsx`, `tasks/audit-logic.ts` (+ `audit-list.test.ts`) | M |
| 2 | Início | Card "Obrigações da competência" (substitui Situação, Processos, Pendências fiscais e Agenda), lendo a matriz da auditoria da mesma competência; "Próximos 7 dias" com eixo; "Por responsável" em tabela; "Clientes" sem frases; "Vencimentos dos clientes" (junta os 4 cards). No quadro: novos ids no `HOME_BOARD` e migração dos layouts salvos (cards antigos ocultos viram o novo) | `tasks/pages/home.tsx`, `tasks/components/dashboard-cards.tsx`, `tasks/home-board.ts`, `tasks/dashboard-logic.ts` (+ `dashboard-logic.test.ts`), `tasks/components/dash-slot.tsx`, `features/dashboard/layout/layout-store` | G |
| 3 | Relatórios de tarefas | Abas Tarefas e Cadastro, 3 filtros + "Mais filtros", faixa com "vs novembro" (de `byMonth`), Em aberto com as atrasadas dentro, linha de taxa no gráfico, "Por situação" sem sobreposição, uma tabela de ranking com seletor, detalhamento com razão social e selos | `tasks/pages/task-reports.tsx`, `tasks/reports-logic.ts` (+ teste), `app/routes.tsx` (`?aba=`) | G |
| 4 | Relatório cadastral | Vira a aba Cadastro: faixa de 4 números, ranking "N de 8", regimes em barra de partes, grade empresa × item com "não se aplica" por regime e exportar CSV. A rota `/tarefas/relatorios/cadastro` continua, redirecionando para a aba | `tasks/pages/registry-report.tsx`, `app/routes.tsx` | M |
| 5 | Minha área | Sai "Para você" (Aguardando cliente vai para a faixa), calendário com quadradinhos, "Seu ritmo" com eixo e linhas Você e departamento, "Meu departamento" juntando "Clientes com mais pendências", datas e horas completas. A linha do departamento precisa da taxa mensal do departamento: um campo novo em `TaskMyOverviewResponse` (contrato primeiro, com teste de API) | `tasks/pages/my-area.tsx`, `tasks/components/my-area-cards.tsx`, `tasks/my-area-board.ts`, `tasks/my-area-logic.ts` (+ testes), `packages/shared/src/types.ts`, módulo de tarefas da API | M |

**Total estimado:** base de 2 a 3 dias, mais as telas de 10 a 14 dias.

**Por que essa ordem:** a base comum já resolve a maior parte dos P1 de cor e de texto. A Auditoria vem primeiro porque é a tela de trabalho do fechamento do mês, e a fita de obrigações não precisa de nada novo da API. O Início vem logo depois porque reaproveita a mesma fita e a mesma matriz, e é onde o número "atrasadas" se contradiz hoje. Relatórios e Cadastro entram juntos por causa das abas. A Minha área fica por último porque é a única que pede um campo novo na API.

**Cuidados**
- O quadro do Início e da Minha área é salvo por pessoa no navegador (`effinance.tasks.home-board.v1`, `…my-area-board.v1`): os cards que saem precisam ser mapeados para os novos, ou o layout salvo fica com buracos (usar "Organizar").
- Manter os testes de lógica existentes (`dashboard-logic`, `my-area-logic`, `audit-list`, `band-list`, `dash-slot`). As mudanças são de apresentação, exceto a taxa mensal do departamento na Minha área.
- O card de Honorários continua só para quem tem `finance` (vira uma linha da tabela de vencimentos, oculta sem a permissão).
- Conferir o modo escuro (os tokens da escada já têm par escuro) e o celular em 375px: a fita quebra em duas linhas, as tabelas viram lista por linha e a grade do cadastro vira, no celular, a lista de pendências por empresa.
- Os dados das imagens são os do demo, com o histórico de julho a outubro completado para mostrar os gráficos.
