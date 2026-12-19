# Portal do cliente — projeto (PAUSADO de novo em 19/12/2026)

> **Pausado pelo dono em 19/12/2026** ("vamos pausar o portal e focar em outras demandas"). Ficam guardados: este
> projeto (seção 12 com as decisões pedidas em 18/12, sem resposta), o esboço de 03/12 em
> `docs/prototipos/portal-cliente/2026-12/` e o esboço refeito com impeccable + hallmark em
> `docs/prototipos/portal-cliente/2026-12-18/` (13 telas e DESIGN.md). Nada foi construído. Ao retomar: o dono
> decide os boletos no portal e aprova a direção visual; depois, o plano da F0.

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
  escritório**. Tocar uma guia mostra **Apurada → Enviada → Paga**: o cliente toca **Marcar como paga**
  e anexa o **comprovante (obrigatório)**; a guia fica "Paga em 18/10" com o comprovante. Meta interna e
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

## 4. Visibilidade (decidido: só o liberado)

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
  acesso ao Pessoal, revogado em) — **um acesso por empresa** (único por espaço + `client_id`); a
  mesma pessoa pode ser o acesso de mais de uma empresa (seletor de CNPJ) e `portal_invites` (como os convites atuais, com `client_id`).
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
- Guia paga: na tarefa da obrigação, `paid_at`, quem marcou e o anexo do comprovante (origem
  cliente, visível); valor da guia opcional, informado pela equipe.
- Arquivos no Drive: em `task_attachments`, a chave do arquivo no Drive passa a ser o endereço
  principal e o conteúdo no banco vira temporário (apagado após a cópia confirmada).
- Admissão: registro com estado (rascunho / enviada / em andamento / concluída) e os dados do
  empregado num bloco cifrado (campos essenciais do eSocial S-2200: identificação, endereço,
  dependentes, deficiência, contrato, cargo/CBO, salário, jornada; mais banco/Pix, VT e ASO).
  Os nomes exatos do leiaute S-1.3 serão conferidos no manual oficial antes de implementar.

## 6. Fluxos

- **Convite**: ficha do cliente → aba Portal → Convidar (e-mail sugerido do cadastro); link de 7 dias;
  aceite cria ou usa a conta, exige duas etapas; revogação a qualquer momento; inativar o cliente
  revoga tudo.
- **Pedido automático** (link sem login + portal, sincronizados — decisão 7): job diário às 07h cria
  os pedidos do dia; a tarefa "A fazer" passa a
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

- **Arquivos (decidido: no Drive)**: todo arquivo (envio do cliente e anexo da equipe) é conferido no
  servidor (tipo e tamanho), enviado ao Drive na pasta `<CLIENTE>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>` e o
  conteúdo local é apagado após a confirmação. Portal e links de entrega baixam do Drive pela conta
  do escritório (o cliente não precisa de conta Google; nada é compartilhado pelo Google). Drive
  desconectado ou fora do ar: o arquivo fica no servidor e a rotina diária reenvia antes de apagar.
  O sistema localiza o arquivo pela chave (mover/renomear no Drive não quebra; apagar no Drive mostra
  "arquivo removido do Drive"). Só enxerga arquivos que ele mesmo criou (escopo `drive.file`): os
  documentos "Da empresa" entram pelo sistema. Anexos antigos migram aos poucos pela rotina diária.

## 7. Segurança e LGPD

Login separado do da equipe (sessão própria, cookie em `/api/portal`); papel de banco próprio com RLS
por `workspace_id` + `client_id` + visível; testes de isolamento no padrão dos atuais; **duas etapas
obrigatórias para todo cliente** (cadastradas no primeiro acesso); **Pessoal só para o acesso marcado**
(salários, holerites, admissão);
uploads com a verificação atual (10 MB, tipo pela assinatura; fotos HEIC do iPhone convertidas no
navegador); auditoria de login, convite, envio e download; dados sensíveis do empregado (raça/cor,
deficiência) cifrados com base na obrigação legal; apagar o bloco da admissão 90 dias após concluída
(a confirmar); termo de uso no primeiro acesso.

## 8. Decisões do dono (03/12/2026)

1. **Visibilidade**: só o liberado (seção 4). Recorrentes do catálogo voltadas ao cliente nascem
   visíveis; internas, não (chamada do construtor, ajustável por recorrente).
2. **Cliente não envia**: lembrete 2 dias antes, no dia e a cada 3 dias (até 3 vezes); 1 dia após o
   prazo, aviso ao responsável no e-mail das 08h; após 5 dias, aviso ao proprietário. A tarefa passa
   sozinha a "Aguardando cliente" (nunca rebaixa uma "Em andamento").
3. **Calendário**: guias a pagar, salários e as datas em que o cliente age; **sem** prazo legal das
   declarações (mantém a regra de 20/11).
4. **Usuários**: **um acesso por empresa**, convidado pelo escritório (o cliente não convida); Pessoal
   só se marcado no convite; **duas etapas obrigatórias para todos**.
5. **Guia paga**: o cliente marca como paga e o **comprovante é obrigatório**.
6. **Arquivos**: no Google Drive do escritório, sem cópia permanente no servidor (seção 6).
7. **Link do e-mail de pedido**: **não exige login**. Cada e-mail traz um link próprio que só mostra e
   aceita os documentos daquele pedido (nada mais da empresa), vale para clientes ainda sem portal e
   para quem recebe pelos e-mails adicionais. O cliente com portal também pode enviar por lá. **Os dois
   caminhos ficam sincronizados**: o estado é do item do pedido; se enviou pelo portal e depois abre o
   link, vê "Enviado pelo portal em 18/10" (e vice-versa: "Enviado pelo link do e-mail em 18/10"), e
   pode acrescentar arquivos enquanto o item estiver aberto.
8. **Aba Empregados**: lista das admissões e pedidos do Pessoal feitos pelo portal (rascunho, enviada,
   em andamento, concluída). Férias e Rescisão: nome do empregado digitado. Sem quadro de empregados
   por enquanto.
9. **Sem a marca Pessoal**: guias (FGTS, INSS/DARF) aparecem; ficam escondidos salários, holerites,
   admissões, variáveis da folha, férias e rescisões.

### Chamadas do construtor (ajustáveis pelo dono)

- **Qual é o Pessoal**: marca "Departamento Pessoal" no cadastro de departamentos (um por espaço). O
  que for do departamento marcado fica escondido de quem não tem a marca, **exceto as guias**.
- **Guias**: entidade própria ligada à tarefa (uma tarefa pode ter várias: FGTS, DARF, IRRF): tipo,
  vencimento (padrão = vencimento da tarefa), valor opcional, arquivo da guia, situação Apurada →
  Enviada (arquivo visível ao cliente) → Paga (data, quem marcou e comprovante obrigatório). Só guias
  entram como "a pagar" no calendário.
- **Processos**: marca "Aparece no portal" no modelo e no processo; **desligada** nos processos que já
  existem e nos modelos atuais (o dono liga em Abertura, Admissão etc.); os criados pelo portal nascem
  ligados. A marca por etapa só vale dentro de processo visível.
- **Link do e-mail**: token em hash, escopo = os itens daquele e-mail; vale até todos os itens fecharem
  ou 30 dias após o prazo; limite de tamanho e tipo igual ao portal; auditoria de cada envio.
- **Calendário**: mantém a janela atual de geração (até 2 meses à frente); estender fica para depois.
- **Admissão**: bloco cifrado apagado 90 dias após concluída; os documentos ficam na tarefa e no Drive.
- **Termo de uso**: texto redigido pelo construtor para revisão do dono antes da F0 ir ao ar; aceite
  registrado com a versão do termo.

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
| F0 Fundação | usuários e convites do portal, sessão, RLS com testes, casca `/portal`, convite/aceite/duas etapas, revogação; arquivos no Drive (conteúdo local temporário, download pelo Drive) | > 1 semana |
| F1 Ver | marcas "Mostrar no portal", marca automática nas entregas, Início, Calendário, Documentos, processos com barra de progresso | 3–5 dias + 1–2 dias |
| F2 Pendências e pedido automático | itens na recorrente, etapas do cliente nos processos, job das 07h, e-mail diário em lote, envio por item, lembretes, aviso no resumo, guia paga com comprovante | > 1 semana |
| F3 Solicitações e conversa | tipos por departamento, tarefa do portal, mensagens visíveis, avisos | 3–5 dias |
| F4 Admissão | assistente, cifra, processo do Pessoal, documentos → pedidos | 3–5 dias |
| F5 Extras | valor da guia, HEIC, calendário .ics | 1–2 dias cada |

## 11. Riscos

Espaço da conta Google do escritório (15 GB grátis ou o do plano Workspace); Drive desconectado
deixa arquivos temporários no servidor até reconectar; arquivo apagado à mão no Drive some do portal; limite diário de e-mails do SMTP da Hostinger; clientes que
continuam no WhatsApp (baixa manual); marcação errada (reduzido pela opção B); fila por departamento
obrigatória; calendário limitado a +2 competências; sem antivírus nos uploads.

## 12. Atualização de 18/12/2026 (retomada)

**O que mudou no sistema desde 03/12 e muda o portal**

- **Cobrança Bradesco (boletos):** o escritório já gera a remessa CNAB 400 (homologada) e o boleto em PDF
  com a fatura (logo, serviços, "Boletos em aberto"). O portal pode mostrar ao cliente **os boletos dos
  honorários** (2ª via em PDF e situação paga/em aberto), o que hoje a seção 4 proíbe ("honorários e
  financeiro nunca aparecem"). Decisão nova do dono.
- **Entregas ao cliente:** link de 30 dias com protocolo, "Baixar tudo" (ZIP), comprovante de entrega em
  PDF e situação Enviado/Aberto/Baixado. A pasta Documentos do portal reaproveita esse protocolo
  (cada download registrado) e o mesmo download em ZIP.
- **Google Drive:** a cópia dos anexos no Drive já existe (pasta `<CLIENTE>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>`,
  uma pasta por envio, recriação de pasta apagada). Falta a decisão 6: o Drive virar o endereço principal
  e o conteúdo local ser apagado após a cópia. Isso continua na F0.
- **Segurança:** quatro auditorias (a última, de 15/12, focada em dados bancários) com 0 crítico em
  aberto; duas etapas obrigatórias em produção; reautenticação nas ações sensíveis; dados pessoais
  cifrados por campo; RLS por escritório. O portal é a **primeira porta aberta para pessoas de fora do
  escritório**: a F0 começa por um modelo de ameaças do portal e termina com teste de invasão próprio
  (cliente A tentando ver B, link de pedido adivinhado, upload malicioso, sessão da equipe × do portal).
- **Visual:** as telas de 03/12 usam o verde-limão da landing e textos coloridos (verde/âmbar). O sistema
  adotou depois o padrão azul-marinho com texto sem cor (selos com quadradinho de cor). Decisão nova:
  manter a cara da landing no portal ou alinhar ao padrão do sistema.
- **Gestão:** grupos de empresas, conclusão por qualquer membro (registrada), recorrentes por regime e
  grupo. Nada disso muda o desenho do portal; as recorrentes ganham a marca "Aparece no portal".

**Decisões novas pedidas ao dono (18/12)**

1. Boletos dos honorários no portal (2ª via e situação)?
2. Visual do portal: cara da landing (limão) ou padrão do sistema (azul-marinho)?
3. Ordem de entrega: F0 + F1 (ver) primeiro, como está, ou F0 + F2 (pendências/pedido automático) antes?
4. Termo de uso e política de privacidade do portal: redigidos pelo construtor para revisão do dono.
