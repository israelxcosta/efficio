# Portal do cliente — projeto (rascunho para aprovação, 02/12/2026)

Elaborado com o agente `especialista-portal-cliente-contabil` a partir do código atual. Situação:
**aguardando as decisões do dono (seção 8)**; nada foi construído.

## 1. Intenção

O cliente do escritório acompanha e resolve tudo o que depende dele num lugar só, com o visual que a
landing page mostrava (`apps/web/src/features/site/components/portal-fragments.tsx`, `why-bento.tsx`):

- fazer **solicitações a todos os departamentos**;
- consultar os **documentos da empresa** nas pastas (por mês e departamento);
- ver o **calendário de vencimentos** (impostos, folha e tudo o que estiver programado para ele);
- ver e responder as **pendências pedidas pelo escritório** (documentos);
- preencher o **cadastro de empregado** (admissão);
- receber o **pedido automático de documentos** por e-mail (plano B: um e-mail por cliente por dia,
  cada documento com seu campo de envio);
- acompanhar numa **barra de progresso** os serviços de várias etapas (abertura de empresa, registro
  de empregado, alteração contratual…), inclusive as etapas que são do próprio cliente.

**Sucesso:** menos cobrança manual de documentos pelo WhatsApp, admissões completas na primeira vez,
e o cliente sabendo o que vence sem perguntar.
**Fracasso, mesmo funcionando:** qualquer dado interno ou de outro cliente aparecer no portal.

## 2. O que já existe e é reaproveitado

Tarefas com `client_id` e estado "Aguardando cliente"; `request_channel = 'portal'` (gravado só pelo
servidor); recorrentes por competência e mês de referência; anexos cifrados com verificação de tipo;
entregas com link, protocolo e e-mail HTML; cópia no Drive em
`EFFICIO CONTABILIDADE/<CLIENTE>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>`; convites com token em hash; duas
etapas (TOTP); jobs das 03h e 08h; modelos de processo (checklist); CEP e validação de CPF.

**O que falta:** marca "visível ao cliente"; pedido de documentos na recorrente; usuário do cliente
(o cliente **não pode** ser membro do espaço: os guardas atuais deixam todo membro escrever); RLS por
cliente; arquivo nos documentos permanentes da empresa; calendário além de +2 competências.

## 3. Telas (visual da landing)

Casca: marca + nome da empresa (seletor quando a pessoa tem mais de um CNPJ), barra lateral no
computador e barra inferior no celular (Início · Documentos · Solicitações · Empregados, "+" fixo).

- **Início**: "Sua Empresa · Simples Nacional · obrigações de outubro" com setas de mês; destaque
  **Aguardando você** (pedido mais urgente) com **Enviar arquivo**; lista das obrigações com situação
  (Concluída / Em andamento / Aguardando você / A fazer), vencimento, valor da guia quando houver e o
  anexo para baixar; rodapé "5 de 7 concluídas · 9 documentos"; **Nova solicitação** e **Falar com o
  escritório**. Tocar uma guia mostra **Apurada → Enviada → Paga** (ver decisão 5). Meta interna e
  atraso do escritório nunca aparecem.
- **Calendário de vencimentos**: por mês (lista; grade no computador), guias a pagar, salários até o
  5º dia útil, datas em que o cliente age (envio de documentos, variáveis da folha) e a situação de
  cada item; filtro por departamento.
- **Documentos**: por mês de referência e departamento; anexos visíveis das tarefas e "Enviados por
  você"; pasta **Da empresa** (contrato social, CNPJ, alvará, certidões); cada download registrado.
- **Pendências do escritório**: cada documento pedido com seu campo de envio (câmera ou arquivos,
  vários por item), selo "3 dias de atraso" / "vence amanhã" e **Sem movimento este mês**; abaixo, as
  solicitações aguardando o cliente. O e-mail do pedido abre aqui.
- **Solicitações**: nova (departamento → tipo: Férias, Rescisão, Recálculo de guia, 2ª via,
  Alteração contratual, Outro → assunto, descrição, data desejada, anexos); lista de abertas e
  encerradas; detalhe com a conversa (só mensagens visíveis) e anexos.
- **Cadastro de empregado**: assistente em 4 passos (Dados pessoais · Contrato · Documentos ·
  Revisão e envio), com rascunho e aviso de estado "início em 01/12 · envie até 24/11".
- **Processos em andamento** (pedido do dono, 02/12/2026): no Início, um cartão por processo aberto
  da empresa — "Abertura de empresa · 3 de 8 etapas" com a **barra de progresso**, a etapa atual e o
  prazo; tela própria com a linha das etapas (Concluída / Atual / **Aguardando você** / A fazer), datas
  de conclusão e os documentos de cada etapa. Quando a etapa atual é do cliente, o cartão mostra o
  botão **Enviar documentos**, que leva às Pendências. Processos concluídos ficam no histórico.
- **Convite e login**: tela do convite da landing ("Efficio Contabilidade convidou você…",
  Entrar / Criar conta com o e-mail fixo) → senha → duas etapas → Início.

## 4. Visibilidade (recomendado: B)

- **Obrigações**: ocorrências das recorrentes com "Aparece no portal" (ligado por padrão nas voltadas
  ao cliente, desligado nas internas).
- **Tarefas avulsas**: só as criadas pelo portal ou marcadas.
- **Anexos**: visíveis quando enviados por entrega (marca automática), marcados "Mostrar no portal" ou
  enviados pelo cliente. Anexo da equipe nasce interno.
- **Mensagens**: internas por padrão; "Responder ao cliente" grava visível; as do cliente são visíveis.
- **Nunca aparecem**: outros clientes, honorários e financeiro, meta/retrabalho/score, acessos (senha
  do Simples etc.), histórico interno, subtarefas, anotações, auditoria, parâmetros internos.

## 5. Dados novos (linhas gerais)

- `portal_users` (espaço, `user_id` reaproveitando contas com senha e duas etapas, `client_id`,
  acesso ao Pessoal, revogado em) e `portal_invites` (como os convites atuais, com `client_id`).
- Marcas: `client_visible` em recorrentes, tarefas e anexos; origem do anexo (escritório/cliente);
  visibilidade e autor nas mensagens.
- Pedidos: itens na recorrente (rótulo, dia de envio, dia-limite); pedidos por cliente e mês de
  referência com seus itens (aberto / recebido / sem movimento); um e-mail por cliente por dia.
- Solicitações: tarefas com `request_channel = 'portal'`, tipo e data desejada; catálogo de tipos por
  departamento (responsável pela fila, prazo mínimo, modelo de processo).
- Processos (reaproveita `task_flows` / `task_flow_steps` / modelos): em cada etapa do modelo e do
  processo, **quem faz** (escritório ou cliente), **documentos pedidos** (para etapas do cliente) e
  **"Mostrar ao cliente"** (ligado por padrão; desligado esconde a etapa e ela não conta na barra).
  A barra conta as etapas visíveis concluídas sobre o total de visíveis.
- Admissão: registro com estado (rascunho / enviada / em andamento / concluída) e os dados do
  empregado num bloco cifrado (campos essenciais do eSocial S-2200: identificação, endereço,
  dependentes, deficiência, contrato, cargo/CBO, salário, jornada; mais banco/Pix, VT e ASO).
  Os nomes exatos do leiaute S-1.3 serão conferidos no manual oficial antes de implementar.

## 6. Fluxos

- **Convite**: ficha do cliente → aba Portal → Convidar (e-mail sugerido do cadastro); link de 7 dias;
  aceite cria ou usa a conta, exige duas etapas; revogação a qualquer momento; inativar o cliente
  revoga tudo.
- **Pedido automático**: job diário às 07h cria os pedidos do dia; a tarefa "A fazer" passa a
  "Aguardando cliente"; **um e-mail por cliente** (empresa + e-mails adicionais + usuários do portal)
  com um botão "Enviar" por documento; lembretes no mesmo lote (decisão 2); atrasados entram no
  resumo das 08h do responsável. O arquivo enviado vira anexo da tarefa e vai ao Drive pela regra
  atual; com todos os itens recebidos, a tarefa volta a "A fazer" e o responsável é avisado. A equipe
  pode dar baixa "Recebido por WhatsApp".
- **Solicitação → tarefa**: o cliente vem da sessão (nunca do formulário); prazo = maior entre a data
  desejada e o prazo mínimo do tipo; responsável = fila do departamento; com modelo, vira processo;
  respostas visíveis avisam o cliente por e-mail.
- **Etapa do cliente num processo**: ao ativar, cria o pedido de documentos da etapa (entra nas
  Pendências e no e-mail do dia, com os mesmos lembretes); quando o cliente envia todos os itens (ou
  marca "não se aplica" com aceite da equipe), a etapa conclui sozinha e a próxima é ativada, como já
  acontece hoje ao concluir uma etapa. A equipe também pode concluir a etapa manualmente (documento
  recebido por outro canal).
- **Admissão → Pessoal**: valida CPF; aplica o processo "Admissão" (conferir dados e documentos → ASO →
  S-2200 → contrato e ficha → devolver ao cliente); documentos que faltam viram pedidos ao cliente;
  S-2200 até o dia anterior ao início (regra geral do eSocial); início próximo demais mostra "prazo
  curto".

## 7. Segurança e LGPD

Login separado do da equipe (sessão própria, cookie em `/api/portal`); papel de banco próprio com RLS
por `workspace_id` + `client_id` + visível; testes de isolamento no padrão dos atuais; duas etapas;
uploads com a verificação atual (10 MB, tipo pela assinatura; fotos HEIC do iPhone convertidas no
navegador); auditoria de login, convite, envio e download; dados sensíveis do empregado (raça/cor,
deficiência) cifrados com base na obrigação legal; apagar o bloco da admissão 90 dias após concluída
(a confirmar); termo de uso no primeiro acesso.

## 8. Decisões do dono (pendentes)

1. **Visibilidade A ou B** (recomendado B) e quais recorrentes nascem visíveis.
2. **Quando o cliente não envia**: lembretes (sugestão: 2 dias antes, no dia, e a cada 3 dias até 3
   vezes), quando avisar o responsável e o proprietário, e se a tarefa passa sozinha a "Aguardando
   cliente".
3. **Calendário**: mostrar também o prazo legal das declarações (reverte a regra de 20/11 do
   onboarding) ou só guias a pagar e datas em que o cliente age (recomendado).
4. **Usuários por empresa**: quantos, se só quem for marcado vê o Pessoal (salários, holerites), se o
   cliente convida colegas, e se as duas etapas são obrigatórias.
5. **Etapa "Paga"**: o cliente marca a guia como paga (com comprovante) e a equipe informa o valor, ou
   o fluxo para em "Enviada".

## 9. Abordagens consideradas

- **Link sem login por e-mail** (como as entregas): rápido, mas inseguro para documentos e dados de
  empregados e sem lugar para calendário e histórico. Descartado.
- **Cliente como membro do espaço**: reaproveitaria login e permissões, mas os guardas atuais deixam
  todo membro escrever nas tarefas; risco alto de vazamento. Descartado.
- **Identidade própria do portal com RLS por cliente** (escolhida): mais trabalho na fundação, mas
  isolamento real e pronto para todas as telas.

## 10. Fases

| Fase | Conteúdo | Esforço |
|---|---|---|
| F0 Fundação | usuários e convites do portal, sessão, RLS com testes, casca `/portal`, convite/aceite/duas etapas, revogação | > 1 semana |
| F1 Ver | marcas "Mostrar no portal", marca automática nas entregas, Início, Calendário, Documentos, processos com barra de progresso | 3–5 dias + 1–2 dias |
| F2 Pendências e pedido automático | itens na recorrente, etapas do cliente nos processos, job das 07h, e-mail diário em lote, envio por item, lembretes, aviso no resumo | > 1 semana |
| F3 Solicitações e conversa | tipos por departamento, tarefa do portal, mensagens visíveis, avisos | 3–5 dias |
| F4 Admissão | assistente, cifra, processo do Pessoal, documentos → pedidos | 3–5 dias |
| F5 Extras | "Paga" e valor da guia, HEIC, calendário .ics, vários CNPJs | 1–2 dias cada |

## 11. Riscos

Armazenamento (extratos e fotos dentro do banco: cota de 2 GB por espaço num VPS de 50 GB; avaliar
servir os envios a partir do Drive); limite diário de e-mails do SMTP da Hostinger; clientes que
continuam no WhatsApp (baixa manual); marcação errada (reduzido pela opção B); fila por departamento
obrigatória; calendário limitado a +2 competências; sem antivírus nos uploads.
